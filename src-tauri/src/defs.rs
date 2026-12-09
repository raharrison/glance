//! Go to definition without a language server: lines in the open folder that look like they
//! define a name (`fn foo`, `class Foo`, `const foo =`, `def foo(`, `foo() {`, ...).
//!
//! A word search for the name (ripgrep's engine) finds the candidate lines, then each line is
//! checked against definition patterns. "Strong" patterns are declarations; "weak" ones (fields,
//! object keys, plain assignments) are only worth showing when no strong one is found.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};
use ignore::WalkState;
use regex::Regex;
use serde::Serialize;

use crate::search::u16span;
use crate::{lock, norm, read, walker, St};

/// Most definitions reported
const MAX_HITS: usize = 500;
/// Longer lines are minified or generated code
const MAX_LINE: usize = 400;
/// Larger files are skipped (bundles, dumps)
const MAX_FILE: u64 = 4 * 1024 * 1024;

#[derive(Serialize, Debug, Clone)]
pub(crate) struct DefHit {
    /// Root-relative, forward slashes
    path: String,
    line: u64,
    /// The name within the line, UTF-16 offsets
    col: (u32, u32),
    /// The line (leading whitespace kept, so `col` applies to it), clipped
    text: String,
    kind: &'static str,
    strong: bool,
    /// Leading whitespace (a tab counts 4): top-level definitions first
    indent: u32,
}

/// An extra check on a pattern match the regex itself can't express.
#[derive(Clone, Copy)]
enum Check {
    None,
    /// `name(...) {` but not a call taking a callback (`describe("x", function() {`)
    NoCallback,
    /// Not inside an open `(`: a parameter `f(cb: () => void)` is not a definition
    NotInParens,
    /// `Type name(` / `Type name;`: the words before the name are types and modifiers, not
    /// `return`, `else`, `new`, ...
    TypeWords,
}

/// Where the kind of a definition comes from.
#[derive(Clone, Copy)]
enum KindOf {
    Is(&'static str),
    /// The keyword the pattern captured as `kw` (`fn` is a function, `struct` a struct, ...)
    Keyword,
}

struct Pat {
    re: Regex,
    kind: KindOf,
    strong: bool,
    check: Check,
}

/// A line that defines the name.
#[derive(Debug, PartialEq)]
pub(crate) struct Found {
    pub kind: &'static str,
    /// A declaration, not a field, object key or plain assignment
    pub strong: bool,
    /// Byte range of the name in the line
    pub start: usize,
    pub end: usize,
}

/// Words that come before an expression, never before a declared name.
const NOT_TYPES: &[&str] = &[
    "return", "else", "new", "await", "yield", "throw", "case", "if", "while", "for", "switch", "delete",
    "typeof", "in", "of", "do", "goto", "echo", "print", "not", "and", "or", "is", "as", "sizeof", "assert",
    "raise", "del", "with", "using", "import", "from", "export", "default",
];

fn kw_kind(kw: &str) -> &'static str {
    match kw.trim_end_matches(['*', '!']) {
        "class" | "object" | "record" | "data" | "newtype" | "extension" => "class",
        "struct" | "union" => "struct",
        "enum" => "enum",
        "trait" | "protocol" | "interface" => "interface",
        "type" => "type",
        "mod" | "module" | "namespace" | "defmodule" => "module",
        "const" | "static" => "constant",
        "let" | "var" | "val" | "my" | "our" | "local" => "variable",
        _ => "function",
    }
}

pub(crate) struct Classifier {
    pats: Vec<Pat>,
}

impl Classifier {
    pub(crate) fn new(name: &str) -> Result<Classifier, regex::Error> {
        let n = format!(r"(?P<n>{})", regex::escape(name));
        // not right after a word character or a dot (so `a.foo` is a use, not a definition)
        let l = r"(?:^|[^\w$.])";
        let e = r"(?:[^\w$]|$)";
        let mods = r"(?:(?:public|private|protected|internal|static|async|override|readonly|abstract|virtual|final|get|set|export|default|declare|pub(?:\([^)]*\))?|unsafe|extern|inline|const|constexpr)\s+)*";
        use KindOf::{Is, Keyword};
        let p = |re: String, kind, strong, check| -> Result<Pat, regex::Error> {
            Ok(Pat { re: Regex::new(&re)?, kind, strong, check })
        };
        let pats = vec![
            // fn foo, class Foo, def foo, type Foo, interface Foo, func Foo, ...
            p(
                format!(
                    r"{l}(?P<kw>function\*?|fn|def|class|struct|enum|union|trait|interface|type|mod|module|namespace|func|fun|record|object|protocol|extension|macro_rules!|defmacro|defn|defun|defp|defmodule|sub|proc|data|newtype)\s+(?:self\.)?\*?\s*{n}{e}"
                ),
                Keyword, true, Check::None,
            )?,
            // Go methods: func (r *T) Foo(
            p(format!(r"^\s*func\s*\([^)]*\)\s*{n}\s*[\[(]"), Is("method"), true, Check::None)?,
            // foo = () => ..., foo: function, this.foo = async (a) => ...
            p(
                format!(
                    r"(?:^|[^\w$])(?:this\.|self\.|exports\.|module\.exports\.)?{n}\s*(?::[^=]*)?[:=]\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]*)?=>|[\w$]+\s*=>)"
                ),
                Is("function"), true, Check::NotInParens,
            )?,
            // const foo =, let mut foo:, static FOO:, var foo;
            p(
                format!(r"{l}(?P<kw>const|let|var|val|static|my|our|local)\s+(?:mut\s+)?{n}\s*(?:[:=;,]|$)"),
                Keyword, true, Check::None,
            )?,
            // class methods and object methods: foo(a, b) {, async foo() {, pub fn is above
            // (between `)` and `{` only a return type, `const`, `throws X`: not `.then(|| {`)
            p(
                format!(r"^\s*{mods}\*?{n}\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?:(?::|->)[^;={{]*|throws\s[^;={{]*|\w+\s*)?\{{\s*$"),
                Is("method"), true, Check::NoCallback,
            )?,
            // typed functions: int foo(, static void Foo(string[] args)
            p(format!(r"^\s*(?P<pre>(?:[\w:<>,*&\[\]]+\s+)+)[*&]*{n}\s*\([^;]*$"), Is("function"), true, Check::TypeWords)?,
            // module-level assignment: FOO = 1, foo := bar
            p(format!(r"^{n}\s*(?::[^=]*)?=(?:[^=>]|$)"), Is("variable"), true, Check::None)?,
            // ---- weak
            // fields, object keys: foo: T, pub foo: T, "foo": 1
            p(format!(r#"^\s*{mods}["']?{n}["']?\??!?\s*:(?:[^:]|$)"#), Is("field"), false, Check::None)?,
            // this.foo = ..., self.foo = ...
            p(format!(r"{l}(?:this|self)\.{n}\s*=(?:[^=]|$)"), Is("field"), false, Check::None)?,
            // typed fields: int foo;, public string Foo { get; set; }
            p(format!(r"^\s*(?P<pre>(?:[\w<>,\[\]?]+\s+)+){n}\s*(?:[;={{]|$)"), Is("field"), false, Check::TypeWords)?,
            // indented assignment: foo = 1 (Python class attributes and locals)
            p(format!(r"^\s+{n}\s*=(?:[^=>]|$)"), Is("variable"), false, Check::None)?,
        ];
        Ok(Classifier { pats })
    }

    /// How `line` defines the name, if it looks like it does.
    pub(crate) fn classify(&self, line: &str) -> Option<Found> {
        if is_import(line) {
            return None;
        }
        for pat in &self.pats {
            let Some(c) = pat.re.captures(line) else { continue };
            let name = c.name("n")?;
            let ok = match pat.check {
                Check::None => true,
                Check::NoCallback => {
                    let rest = &line[name.end()..];
                    !rest.contains("function") && !rest.contains("=>")
                }
                Check::NotInParens => {
                    let before = &line[..name.start()];
                    before.matches('(').count() <= before.matches(')').count()
                }
                Check::TypeWords => c
                    .name("pre")
                    .is_some_and(|pre| pre.as_str().split_whitespace().all(|w| !NOT_TYPES.contains(&w))),
            };
            if !ok {
                continue;
            }
            let kind = match pat.kind {
                KindOf::Is(k) => k,
                KindOf::Keyword => kw_kind(c.name("kw").map_or("", |k| k.as_str())),
            };
            return Some(Found { kind, strong: pat.strong, start: name.start(), end: name.end() });
        }
        None
    }
}

/// Lines that bring a name in from elsewhere: `import { type Foo }`, `use a::Foo;`, `#include`.
fn is_import(line: &str) -> bool {
    let t = line.trim_start();
    let t = t.strip_prefix("pub ").unwrap_or(t);
    ["import ", "import{", "from ", "use ", "#include", "export {", "export type {", "export *", "require "]
        .iter()
        .any(|p| t.starts_with(p))
}

/// Names worth looking up: identifiers (letters, digits, `_`, `$`), not plain numbers.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '$')
        && !name.chars().all(|c| c.is_ascii_digit())
}

/// Generated files that only repeat names defined elsewhere.
fn skip_file(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    [".min.js", ".min.css", ".map", ".lock", "package-lock.json", ".svg"].iter().any(|s| n.ends_with(s))
}

fn hit(path: &str, lnum: u64, line: &str, cls: &Classifier) -> Option<DefHit> {
    if line.len() > MAX_LINE {
        return None;
    }
    let f = cls.classify(line)?;
    let indent = line
        .chars()
        .take_while(|c| c.is_whitespace())
        .map(|c| if c == '\t' { 4 } else { 1 })
        .sum();
    let text: String = line.trim_end().chars().take(MAX_LINE).collect();
    Some(DefHit {
        path: path.to_owned(),
        line: lnum,
        col: (u16span(line, 0, f.start), u16span(line, 0, f.end)),
        text,
        kind: f.kind,
        strong: f.strong,
        indent,
    })
}

/// Every line under `root` that looks like it defines `name`, sorted by path and line. The walk
/// stops early (with what it found so far) once `stop` returns true.
pub(crate) fn search_defs(root: &Path, name: &str, stop: &(dyn Fn() -> bool + Sync)) -> Result<Vec<DefHit>, String> {
    if !valid_name(name) {
        return Ok(Vec::new());
    }
    let cls = Arc::new(Classifier::new(name).map_err(|e| e.to_string())?);
    let matcher = RegexMatcherBuilder::new()
        .fixed_strings(true)
        .word(true)
        .line_terminator(Some(b'\n'))
        .build(name)
        .map_err(|e| e.to_string())?;
    let hits = Arc::new(Mutex::new(Vec::new()));
    let full = Arc::new(AtomicBool::new(false));

    walker(root, false).build_parallel().run(|| {
        let (cls, matcher, hits, full) = (cls.clone(), matcher.clone(), hits.clone(), full.clone());
        let mut searcher = SearcherBuilder::new().binary_detection(BinaryDetection::quit(0)).line_number(true).build();
        Box::new(move |r| {
            if full.load(SeqCst) || stop() {
                return WalkState::Quit;
            }
            let Ok(e) = r else { return WalkState::Continue };
            if !e.file_type().is_some_and(|t| t.is_file())
                || skip_file(&e.file_name().to_string_lossy())
                || e.metadata().is_ok_and(|m| m.len() > MAX_FILE)
            {
                return WalkState::Continue;
            }
            let rel = norm(e.path().strip_prefix(root).unwrap_or(e.path()));
            let mut found = Vec::new();
            let _ = searcher.search_path(
                &matcher,
                e.path(),
                Lossy(|lnum, line| {
                    if let Some(h) = hit(&rel, lnum, line.trim_end_matches(['\r', '\n']), &cls) {
                        found.push(h);
                    }
                    Ok(found.len() < MAX_HITS)
                }),
            );
            if !found.is_empty() {
                let mut all = lock(&hits);
                all.extend(found);
                if all.len() >= MAX_HITS {
                    full.store(true, SeqCst);
                    return WalkState::Quit;
                }
            }
            WalkState::Continue
        })
    });

    let mut out = std::mem::take(&mut *lock(&hits));
    out.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
    out.truncate(MAX_HITS);
    Ok(out)
}

#[tauri::command]
pub(crate) async fn find_definitions(state: St<'_>, name: String) -> Result<Vec<DefHit>, String> {
    let root = read(&state.root).clone().ok_or("No folder open")?;
    // a newer request (F12 pressed again) stops this walk: in a huge folder they would pile up
    let my = state.defs_gen.fetch_add(1, SeqCst) + 1;
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || search_defs(&root, &name, &|| st.defs_gen.load(SeqCst) != my))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (kind, strong) when `line` defines `name`
    fn class(name: &str, line: &str) -> Option<(&'static str, bool)> {
        Classifier::new(name).unwrap().classify(line).map(|f| (f.kind, f.strong))
    }

    #[test]
    fn declarations() {
        let cases = [
            ("foo", "fn foo() {", "function"),
            ("foo", "pub(crate) async fn foo<T>(x: T) -> u32 {", "function"),
            ("Foo", "pub struct Foo {", "struct"),
            ("Foo", "export class Foo extends Bar {", "class"),
            ("Foo", "export interface Foo {", "interface"),
            ("Foo", "type Foo = string | number;", "type"),
            ("Foo", "enum Foo { A, B }", "enum"),
            ("foo", "def foo(self, x):", "function"),
            ("foo", "async def foo():", "function"),
            ("foo", "export function foo(a: number) {", "function"),
            ("foo", "function* foo() {", "function"),
            ("Foo", "func Foo(x int) error {", "function"),
            ("Foo", "func (s *Server) Foo(x int) error {", "method"),
            ("foo", "export const foo = 1;", "constant"),
            ("foo", "let mut foo: Vec<u8> = Vec::new();", "variable"),
            ("FOO", "static FOO: u32 = 3;", "constant"),
            ("foo", "export const foo = async (a, b) => {", "function"),
            ("foo", "  foo: (a) => a + 1,", "function"),
            ("foo", "  this.foo = function () {", "function"),
            ("foo", "  async foo(a, b) {", "method"),
            ("foo", "  private static foo<T>(a: T): void {", "method"),
            ("main", "int main(int argc, char **argv) {", "function"),
            ("Main", "    public static void Main(string[] args)", "function"),
            ("FOO", "FOO = 42", "variable"),
            ("m", "macro_rules! m {", "function"),
            ("Foo", "mod Foo;", "module"),
            ("foo", "  foo(a: number): Promise<void> {", "method"),
            ("foo", "  int foo() const {", "function"),
            ("foo", "  void foo() throws IOException {", "function"),
        ];
        for (name, line, kind) in cases {
            assert_eq!(class(name, line), Some((kind, true)), "{line}");
        }
    }

    #[test]
    fn uses_are_not_definitions() {
        let cases = [
            ("foo", "foo(1, 2);"),
            ("foo", "  return foo(x);"),
            ("foo", "const x = foo(1);"),
            ("foo", "x.foo(1) {"),
            ("foo", "if (foo(x)) {"),
            ("foo", "  else foo(a, b) {"),
            ("foo", "import { foo } from './foo';"),
            ("foo", "use crate::foo;"),
            ("describe", "describe(\"x\", function () {"),
            ("foo", "  foo(a, () => {"),
            ("foo", "let x = y.foo;"),
            ("foo", "if foo == 1 {"),
            ("foo", "fn bar(foo: u32) {"),
            ("Foo", "impl Display for Foo {"),
            ("root", "export async function restore(root: string, current: () => boolean) {"),
            ("Tab", "import { app, type Tab } from \"./state\";"),
            ("Tab", "export { type Tab } from \"./state\";"),
            ("walker", "    walker(root, false).build_parallel().run(|| {"),
            ("foo", "    foo(x).then(function () {"),
        ];
        for (name, line) in cases {
            assert_eq!(class(name, line).filter(|c| c.1), None, "{line}");
        }
    }

    #[test]
    fn weak_definitions() {
        assert_eq!(class("foo", "  foo: string;"), Some(("field", false)));
        assert_eq!(class("foo", "    pub foo: u32,"), Some(("field", false)));
        assert_eq!(class("foo", "  \"foo\": 1,"), Some(("field", false)));
        assert_eq!(class("foo", "    self.foo = 3"), Some(("field", false)));
        assert_eq!(class("Foo", "    public string Foo { get; set; }"), Some(("field", false)));
        assert_eq!(class("foo", "        foo = 3"), Some(("variable", false)));
        assert_eq!(class("foo", "  return foo;"), None);
        assert_eq!(class("foo", "  foo::bar();"), None);
    }

    #[test]
    fn name_position() {
        let c = Classifier::new("foo").unwrap();
        let f = c.classify("  export function foo() {").unwrap();
        assert_eq!((f.start, f.end), (18, 21));
    }

    #[test]
    fn names() {
        assert!(valid_name("foo_bar$1"));
        assert!(valid_name("über"));
        assert!(!valid_name("12"));
        assert!(!valid_name("a.b"));
        assert!(!valid_name(""));
    }
}

#[cfg(test)]
mod search_tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn finds_definitions_across_files_not_uses_or_imports() {
        let d = TempDir::new("defs");
        d.write("src/lib.rs", "pub fn parse_line(x: &str) {}\nfn other() { parse_line(\"a\") }\n");
        d.write("web/app.ts", "import { parseLine } from './x';\nexport function parse_line() {}\n");
        d.write("web/app.min.js", "function parse_line(){}");
        d.write("out/gen.rs", "fn parse_line() {}\n");
        d.write(".gitignore", "out/\n");
        let hits = search_defs(d.path(), "parse_line", &|| false).unwrap();
        let got: Vec<(&str, u64, &str)> = hits.iter().map(|h| (h.path.as_str(), h.line, h.kind)).collect();
        assert_eq!(got, vec![("src/lib.rs", 1, "function"), ("web/app.ts", 2, "function")]);
        assert_eq!(hits[0].col, (7, 17));
    }

    #[test]
    fn names_that_are_not_identifiers_find_nothing() {
        let d = TempDir::new("defs2");
        d.write("a.rs", "fn x() {}\n");
        for n in ["", "123", "a b", "a.b", "a(b"] {
            assert!(search_defs(d.path(), n, &|| false).unwrap().is_empty(), "{n:?}");
        }
        assert!(search_defs(d.path(), "x", &|| true).unwrap().is_empty());
    }
}

