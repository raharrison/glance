//! Git integration by shelling out to the git CLI (no window flashes on Windows).
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;

use crate::external::command;
use crate::{decode_text, lock, FileContent, MAX_TEXT_BYTES};

fn run_git_bytes(cwd: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let out = command("git")
        .arg("--no-optional-locks") // never touch .git/index, so our own watcher stays quiet
        .args(["-c", "core.quotepath=off"])
        // a folder being viewed may come from anywhere: its .git/config must not get to run a
        // program (an fsmonitor hook runs on every status / diff)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .current_dir(cwd)
        .output()
        .ok()?;
    out.status.success().then_some(out.stdout)
}

fn run_git(cwd: &Path, args: &[&str]) -> Option<String> {
    run_git_bytes(cwd, args).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Folder and file name of an absolute path (git runs in the folder).
fn split_path(path: &str) -> Option<(&Path, String)> {
    let p = Path::new(path);
    Some((p.parent()?, p.file_name()?.to_string_lossy().into_owned()))
}

/// Path of the file relative to the top of its repository, e.g. "src/main.rs".
fn repo_path(dir: &Path, name: &str) -> Option<String> {
    let prefix = run_git(dir, &["rev-parse", "--show-prefix"])?;
    Some(format!("{}{name}", prefix.trim_end_matches(['\r', '\n'])))
}

/// A revision from the page must not be taken for an option of the git command it is passed to.
fn valid_rev(rev: &str) -> bool {
    !rev.is_empty() && !rev.starts_with('-')
}

/// Run blocking git work off the async runtime (None if it panicked).
async fn spawn<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(f).await.ok()
}

#[derive(Serialize, Default)]
pub struct GitStatus {
    branch: Option<String>,
    /// Commit HEAD points at (None before the first commit)
    head: Option<String>,
    /// (absolute path, status letter): M modified, A added, U untracked, D deleted, R renamed, C conflict
    files: Vec<(String, char)>,
}

/// The last folder asked about and where it sits in its repository (`rev-parse --show-prefix`):
/// status runs after every change, and the answer does not change while the folder is open.
static PREFIX: Mutex<Option<(String, String)>> = Mutex::new(None);

fn status_blocking(root: &str) -> GitStatus {
    let rootp = Path::new(root);
    // where the folder sits inside the repository ("" at the top, "sub/dir/" below it);
    // status paths are relative to the top, so strip this to get folder-relative paths.
    // Comparing relative paths avoids any trouble with drive letter case, junctions or subst drives.
    let cached = lock(&PREFIX).as_ref().filter(|(r, _)| r == root).map(|(_, p)| p.clone());
    let prefix = match cached {
        Some(p) => p,
        None => {
            let Some(p) = run_git(rootp, &["rev-parse", "--show-prefix"]) else {
                return GitStatus::default();
            };
            let p = p.trim_end_matches(['\r', '\n']).to_string();
            *lock(&PREFIX) = Some((root.to_string(), p.clone()));
            p
        }
    };
    // untracked folders are listed as folders, not file by file: a folder of thousands of new
    // files (node_modules without a .gitignore) would otherwise make every refresh slow
    let args = ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=normal"];
    let Some(out) = run_git(rootp, &args) else {
        // not a repository (any more): look the prefix up again next time
        *lock(&PREFIX) = None;
        return GitStatus::default();
    };
    parse_status(&out, &prefix, root.trim_end_matches('/'))
}

/// `git status --porcelain=v2 -z --branch` output as a GitStatus: paths under `prefix` (relative to
/// the top of the repository) are made absolute paths under `root`; others are left out.
fn parse_status(out: &str, prefix: &str, root: &str) -> GitStatus {
    let mut st = GitStatus::default();
    let mut recs = out.split('\0');
    while let Some(r) = recs.next() {
        if let Some(h) = r.strip_prefix("# branch.") {
            if let Some(oid) = h.strip_prefix("oid ") {
                st.head = (oid != "(initial)").then(|| oid.to_string());
            } else if let Some(b) = h.strip_prefix("head ") {
                st.branch = Some(if b == "(detached)" { "HEAD (no branch)".to_string() } else { b.to_string() });
            }
            continue;
        }
        // ordinary, renamed / copied (its original path is the next record), unmerged, untracked
        let (code, rel) = match r.as_bytes().first() {
            Some(b'1') => (change_code(r), r.splitn(9, ' ').nth(8)),
            Some(b'2') => {
                recs.next();
                (change_code(r), r.splitn(10, ' ').nth(9))
            }
            Some(b'u') => ('C', r.splitn(11, ' ').nth(10)),
            Some(b'?') => ('U', r.get(2..)),
            _ => continue,
        };
        let Some(rel) = rel.filter(|p| !p.is_empty()) else { continue };
        if let Some(sub) = rel.strip_prefix(prefix) {
            st.files.push((format!("{root}/{sub}"), code));
        }
    }
    st
}

/// Status letter of a changed (not unmerged or untracked) entry from its XY field (`.` is unchanged).
fn change_code(r: &str) -> char {
    let mut xy = r.get(2..4).unwrap_or("..").chars();
    let (x, y) = (xy.next().unwrap_or('.'), xy.next().unwrap_or('.'));
    match (x, y) {
        ('A', 'A') | ('D', 'D') => 'C',
        _ if x == 'D' || y == 'D' => 'D',
        ('A', _) => 'A',
        ('R', _) => 'R',
        _ => 'M',
    }
}

#[tauri::command]
pub async fn git_status(root: String) -> GitStatus {
    spawn(move || status_blocking(&root)).await.unwrap_or_default()
}

#[derive(Serialize)]
pub struct Hunk {
    kind: &'static str,
    start: u32,
    count: u32,
}

fn diff_blocking(path: &str) -> Vec<Hunk> {
    let p = Path::new(path);
    let (Some(dir), Some(name)) = (p.parent(), p.file_name()) else { return vec![] };
    let name = name.to_string_lossy();
    let args = ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "HEAD", "--", &name];
    let Some(out) = run_git(dir, &args) else {
        return vec![];
    };
    let parse = |s: &str| -> (u32, u32) {
        let mut it = s.splitn(2, ',');
        let a = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
        let b = it.next().map_or(1, |v| v.parse().unwrap_or(1));
        (a, b)
    };
    out.lines()
        .filter_map(|l| l.strip_prefix("@@ -"))
        .filter_map(|l| {
            let mut parts = l.split(' ');
            let (_, old_n) = parse(parts.next()?);
            let (new_s, new_n) = parse(parts.next()?.strip_prefix('+')?);
            Some(match (old_n, new_n) {
                (0, n) => Hunk { kind: "add", start: new_s, count: n },
                (_, 0) => Hunk { kind: "del", start: new_s, count: 0 },
                (_, n) => Hunk { kind: "mod", start: new_s, count: n },
            })
        })
        .collect()
}

#[tauri::command]
pub async fn git_diff(path: String) -> Vec<Hunk> {
    spawn(move || diff_blocking(&path)).await.unwrap_or_default()
}


// ---------------------------------------------------------------- file versions

/// The file at `rev`. `repo_path` (relative to the top of the repository) names the file as it was
/// called then; without it, the file's current name is used.
fn show_blocking(path: &str, rev: &str, repo_path: Option<&str>) -> Result<FileContent, String> {
    if !valid_rev(rev) {
        return Err(format!("bad revision: {rev}"));
    }
    let (dir, name) = split_path(path).ok_or("bad path")?;
    let spec = match repo_path {
        Some(rp) => format!("{rev}:{rp}"),
        None => format!("{rev}:./{name}"),
    };
    let size: u64 = run_git(dir, &["cat-file", "-s", &spec])
        .and_then(|s| s.trim().parse().ok())
        .ok_or_else(|| format!("{name} is not in {rev}"))?;
    if size > MAX_TEXT_BYTES {
        // not on disk to read a page at a time: shown as "too large"
        return Ok(FileContent::Large { size, binary: false });
    }
    let bytes = run_git_bytes(dir, &["cat-file", "blob", &spec]).ok_or_else(|| format!("could not read {spec}"))?;
    Ok(decode_text(bytes, size, false))
}

#[tauri::command]
pub async fn git_show(path: String, rev: String, repo_path: Option<String>) -> Result<FileContent, String> {
    spawn(move || show_blocking(&path, &rev, repo_path.as_deref())).await.unwrap_or_else(|| Err("git failed".into()))
}

// ---------------------------------------------------------------- history

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Commit {
    sha: String,
    author: String,
    /// Unix seconds
    time: i64,
    summary: String,
    /// The file's path in this commit, relative to the top of the repository
    path: String,
    /// The commit to compare with to see what this one changed in the file, and the file's path
    /// there (None for the first commit of the file)
    parent: Option<(String, String)>,
}

const LOG_MAX: &str = "500";
const LOG_FORMAT: &str = "--format=%x1e%H%x1f%an%x1f%at%x1f%P%x1f%s";

fn log_blocking(path: &str) -> Vec<Commit> {
    let Some((dir, name)) = split_path(path) else { return vec![] };
    let Some(current) = repo_path(dir, &name) else { return vec![] };
    let args = ["--literal-pathspecs", "log", "--follow", "-n", LOG_MAX, "--no-color", "--no-textconv", LOG_FORMAT, "--name-status", "--", &name];
    run_git(dir, &args).map_or_else(Vec::new, |out| parse_log(&out, &current))
}

/// Parse `git log --follow --name-status` in LOG_FORMAT, newest first. `current` is the file's
/// path now (relative to the top of the repository).
fn parse_log(out: &str, current: &str) -> Vec<Commit> {
    let mut list: Vec<Commit> = Vec::new();
    for rec in out.split('\x1e').filter(|r| !r.trim().is_empty()) {
        let mut lines = rec.lines();
        let Some(head) = lines.next() else { continue };
        let f: Vec<&str> = head.splitn(5, '\x1f').collect();
        let [sha, author, time, parents, summary] = f[..] else { continue };
        // the file's name just before the newer commit (or now): where a commit lists no file (a merge)
        let later = || list.last().map_or(current.to_string(), |c: &Commit| c.parent.as_ref().map_or(c.path.clone(), |p| p.1.clone()));
        // "M\tpath", "A\tpath" or "R087\told\tnew"
        let status: Option<Vec<&str>> = lines.rfind(|l| !l.is_empty()).map(|l| l.split('\t').collect());
        let (path, old) = match status.as_deref() {
            Some([st, old, new]) if st.starts_with(['R', 'C']) => (new.to_string(), Some(old.to_string())),
            Some([st, p]) if st.starts_with('A') => (p.to_string(), None),
            Some([_, p, ..]) => (p.to_string(), Some(p.to_string())),
            _ => (later(), Some(later())),
        };
        let first_parent = parents.split(' ').next().filter(|p| !p.is_empty());
        list.push(Commit {
            sha: sha.to_string(),
            author: author.to_string(),
            time: time.parse().unwrap_or(0),
            summary: summary.to_string(),
            path,
            parent: first_parent.zip(old).map(|(p, o)| (p.to_string(), o)),
        });
    }
    list
}

#[tauri::command]
pub async fn git_log(path: String) -> Vec<Commit> {
    spawn(move || log_blocking(&path)).await.unwrap_or_default()
}

// ---------------------------------------------------------------- blame

#[derive(Serialize, Default, Debug)]
pub struct Blame {
    commits: Vec<Commit>,
    /// Index into `commits` for each line of the file
    lines: Vec<u32>,
}

/// Who last changed each line: of the file on disk, or of the file at `rev` (named `repo_path` there).
fn blame_blocking(path: &str, rev: Option<&str>, repo_path: Option<&str>) -> Option<Blame> {
    if rev.is_some_and(|r| !valid_rev(r)) {
        return None;
    }
    let (dir, name) = split_path(path)?;
    let target = match repo_path {
        // blame takes a path relative to the folder git runs in
        Some(rp) => format!("{}{rp}", run_git(dir, &["rev-parse", "--show-cdup"])?.trim_end_matches(['\r', '\n'])),
        None => name,
    };
    // textconv filters are programs named by the repository's config: not run for a viewer
    let mut args = vec!["blame", "--porcelain", "--no-textconv"];
    args.extend(rev);
    args.extend(["--", &target]);
    run_git(dir, &args).map(|out| parse_blame(&out))
}

/// Parse `git blame --porcelain`: a header line per group of lines ("<sha> <orig> <final> [<count>]"),
/// the commit's details the first time it appears, then each line's text after a tab.
fn parse_blame(out: &str) -> Blame {
    let mut b = Blame::default();
    let mut index = std::collections::HashMap::<&str, u32>::new();
    let mut cur: Option<usize> = None;
    for l in out.lines().filter(|l| !l.starts_with('\t')) {
        let (key, rest) = l.split_once(' ').unwrap_or((l, ""));
        if key.len() == 40 && key.bytes().all(|c| c.is_ascii_hexdigit()) {
            let i = *index.entry(key).or_insert_with(|| {
                b.commits.push(Commit { sha: key.to_string(), ..Commit::default() });
                (b.commits.len() - 1) as u32
            });
            cur = Some(i as usize);
            let line: usize = rest.split(' ').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
            if line > 0 {
                if b.lines.len() < line {
                    b.lines.resize(line, 0);
                }
                b.lines[line - 1] = i;
            }
            continue;
        }
        let Some(c) = cur.map(|i| &mut b.commits[i]) else { continue };
        match key {
            "author" => c.author = rest.to_string(),
            "author-time" => c.time = rest.parse().unwrap_or(0),
            "summary" => c.summary = rest.to_string(),
            "filename" => c.path = rest.to_string(),
            "previous" => c.parent = rest.split_once(' ').map(|(sha, p)| (sha.to_string(), p.to_string())),
            _ => {}
        }
    }
    b
}

#[tauri::command]
pub async fn git_blame(path: String, rev: Option<String>, repo_path: Option<String>) -> Option<Blame> {
    spawn(move || blame_blocking(&path, rev.as_deref(), repo_path.as_deref())).await.flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const C: &str = "cccccccccccccccccccccccccccccccccccccccc";

    fn rec(sha: &str, parents: &str, summary: &str, status: &str) -> String {
        format!("\x1e{sha}\x1fAda\x1f1700000000\x1f{parents}\x1f{summary}\n\n{status}\n")
    }

    #[test]
    fn log_follows_renames() {
        let out = [
            rec(C, B, "edit", "M\tsrc/new.rs"),
            rec(B, A, "rename", "R090\tsrc/old.rs\tsrc/new.rs"),
            rec(A, "", "add", "A\tsrc/old.rs"),
        ]
        .concat();
        let log = parse_log(&out, "src/new.rs");
        assert_eq!(log.len(), 3);
        assert_eq!((log[0].path.as_str(), log[0].parent.clone()), ("src/new.rs", Some((B.into(), "src/new.rs".into()))));
        assert_eq!((log[1].path.as_str(), log[1].parent.clone()), ("src/new.rs", Some((A.into(), "src/old.rs".into()))));
        assert_eq!((log[2].path.as_str(), log[2].parent.clone()), ("src/old.rs", None));
        assert_eq!((log[2].author.as_str(), log[2].time, log[2].summary.as_str()), ("Ada", 1700000000, "add"));
    }

    #[test]
    fn log_merge_takes_the_name_before_the_newer_commit() {
        // a merge lists no file: its path comes from the commit after it
        let out = [rec(C, B, "rename", "R100\told.rs\tnew.rs"), rec(B, &format!("{A} {C}"), "merge", "")].concat();
        let log = parse_log(&out, "new.rs");
        assert_eq!(log[1].path, "old.rs");
        assert_eq!(log[1].parent, Some((A.into(), "old.rs".into())), "first parent");
    }

    #[test]
    fn log_summary_keeps_separators_of_its_own() {
        let log = parse_log(&rec(A, "", "fix: a\x1fb", "A\tf"), "f");
        assert_eq!(log[0].summary, "fix: a\x1fb");
    }

    #[test]
    fn blame_maps_lines_to_commits() {
        let out = format!(
            "{A} 1 1 2\nauthor Ada\nauthor-time 1700000000\nsummary first\nfilename f.rs\n\tline one\n\
             {A} 2 2\n\tline two\n\
             {B} 3 3 1\nauthor Bob Smith\nauthor-time 1700000100\nsummary second one\n\
             previous {A} dir/f with space.rs\nfilename f.rs\n\tline three\n"
        );
        let b = parse_blame(&out);
        assert_eq!(b.lines, vec![0, 0, 1]);
        assert_eq!(b.commits.len(), 2);
        let (a, bb) = (&b.commits[0], &b.commits[1]);
        assert_eq!((a.author.as_str(), a.summary.as_str(), a.path.as_str(), &a.parent), ("Ada", "first", "f.rs", &None));
        assert_eq!((bb.author.as_str(), bb.time), ("Bob Smith", 1700000100));
        assert_eq!(bb.parent, Some((A.into(), "dir/f with space.rs".into())));
    }

    #[test]
    fn status_v2() {
        let out = [
            &format!("# branch.oid {A}"),
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +1 -0",
            &format!("1 .M N... 100644 100644 100644 {A} {A} sub/a file.txt"),
            &format!("1 A. N... 000000 100644 100644 {A} {A} sub/new.rs"),
            &format!("1 D. N... 100644 000000 000000 {A} {A} sub/gone.rs"),
            &format!("2 R. N... 100644 100644 100644 {A} {A} R100 sub/to.rs"),
            "sub/from.rs",
            &format!("u UU N... 100644 100644 100644 100644 {A} {A} {A} sub/both.rs"),
            "? sub/untracked dir/",
            "? sub/x.log",
            "? outside.txt",
            "! sub/ignored.txt",
            "",
        ]
        .join("\0");
        let st = parse_status(&out, "sub/", "C:/r/sub");
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.head.as_deref(), Some(A));
        let want = [
            ("C:/r/sub/a file.txt", 'M'),
            ("C:/r/sub/new.rs", 'A'),
            ("C:/r/sub/gone.rs", 'D'),
            ("C:/r/sub/to.rs", 'R'),
            ("C:/r/sub/both.rs", 'C'),
            ("C:/r/sub/untracked dir/", 'U'),
            ("C:/r/sub/x.log", 'U'),
        ];
        let got: Vec<(&str, char)> = st.files.iter().map(|(p, c)| (p.as_str(), *c)).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn status_v2_before_the_first_commit_and_detached() {
        let st = parse_status("# branch.oid (initial)\0# branch.head main\0", "", "C:/r");
        assert_eq!((st.branch.as_deref(), st.head), (Some("main"), None));
        let st = parse_status(&format!("# branch.oid {A}\0# branch.head (detached)\0"), "", "C:/r");
        assert_eq!(st.branch.as_deref(), Some("HEAD (no branch)"));
    }

    #[test]
    fn revisions_are_not_options() {
        assert!(valid_rev("HEAD"));
        assert!(valid_rev(A));
        assert!(valid_rev("HEAD~1"));
        assert!(!valid_rev(""));
        assert!(!valid_rev("--output=x"));
        assert!(!valid_rev("-p"));
    }

    #[test]
    fn blame_ignores_line_text_that_looks_like_a_header() {
        let out = format!("{A} 1 1 1\nauthor Ada\nsummary s\nfilename f\n\t{B} 9 9 9\n");
        let b = parse_blame(&out);
        assert_eq!(b.commits.len(), 1);
        assert_eq!(b.lines, vec![0]);
    }
}

/// The git functions against real repositories made for each test.
#[cfg(test)]
mod repo_tests {
    use super::*;
    use crate::testutil::{have_git, TempDir};

    /// A repository with two commits: `a.txt` (edited in the second), `sub/b.txt`, `old.txt` renamed
    /// to `new.txt` in the second.
    fn repo() -> Option<TempDir> {
        if !have_git() {
            eprintln!("git not installed: skipped");
            return None;
        }
        let d = TempDir::new("git");
        d.git(&["init", "-q"]);
        d.write("a.txt", "one\ntwo\nthree\n");
        d.write("sub/b.txt", "bee\n");
        d.write("old.txt", "a file that will be renamed\nwith enough lines\nto be found\n");
        d.git(&["add", "."]);
        d.git(&["commit", "-q", "-m", "first"]);
        d.write("a.txt", "one\nTWO\nthree\nfour\n");
        d.git(&["mv", "old.txt", "new.txt"]);
        d.git(&["commit", "-qam", "second"]);
        Some(d)
    }

    fn codes(st: &GitStatus) -> Vec<(String, char)> {
        let mut v = st.files.clone();
        v.sort();
        v
    }

    #[test]
    fn status_of_a_repository() {
        let Some(d) = repo() else { return };
        d.write("a.txt", "changed\n");
        d.write("added.txt", "x");
        d.git(&["add", "added.txt"]);
        std::fs::remove_file(d.join("sub/b.txt")).unwrap();
        d.write("fresh/one.txt", "1");
        d.write("fresh/two.txt", "2");
        let st = status_blocking(&d.s(""));
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.head.as_ref().map(|h| h.len()), Some(40));
        assert_eq!(
            codes(&st),
            vec![
                (d.s("a.txt"), 'M'),
                (d.s("added.txt"), 'A'),
                // an untracked folder is one entry, not a file each
                (d.s("fresh/"), 'U'),
                (d.s("sub/b.txt"), 'D'),
            ]
        );
    }

    #[test]
    fn status_of_a_folder_inside_a_repository_only_lists_that_folder() {
        let Some(d) = repo() else { return };
        d.write("a.txt", "changed\n");
        d.write("sub/b.txt", "changed\n");
        let st = status_blocking(&d.s("sub"));
        assert_eq!(codes(&st), vec![(d.s("sub/b.txt"), 'M')]);
    }

    #[test]
    fn status_outside_a_repository_is_empty() {
        if !have_git() {
            return;
        }
        let d = TempDir::new("nogit");
        d.write("a.txt", "x");
        let st = status_blocking(&d.s(""));
        assert!(st.branch.is_none() && st.head.is_none() && st.files.is_empty());
    }

    #[test]
    fn status_before_the_first_commit() {
        if !have_git() {
            return;
        }
        let d = TempDir::new("fresh");
        d.git(&["init", "-q"]);
        d.write("a.txt", "x");
        let st = status_blocking(&d.s(""));
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.head, None);
        assert_eq!(codes(&st), vec![(d.s("a.txt"), 'U')]);
    }

    #[test]
    fn diff_hunks_against_head() {
        let Some(d) = repo() else { return };
        // HEAD: one, TWO, three, four. Now: a line added at the top, TWO changed, four deleted
        d.write("a.txt", "zero\none\nTWO 2\nthree\n");
        let h: Vec<(&str, u32, u32)> = diff_blocking(&d.s("a.txt")).iter().map(|h| (h.kind, h.start, h.count)).collect();
        assert_eq!(h, vec![("add", 1, 1), ("mod", 3, 1), ("del", 4, 0)]);
        // unchanged and untracked files: nothing
        assert!(diff_blocking(&d.s("sub/b.txt")).is_empty());
        d.write("untracked.txt", "x");
        assert!(diff_blocking(&d.s("untracked.txt")).is_empty());
    }

    #[test]
    fn file_versions() {
        let Some(d) = repo() else { return };
        let text = |r: Result<FileContent, String>| match r {
            Ok(FileContent::Text { content, .. }) => content,
            other => panic!("expected text, got {:?}", other.map(|_| ())),
        };
        assert_eq!(text(show_blocking(&d.s("a.txt"), "HEAD", None)), "one\nTWO\nthree\nfour\n");
        assert_eq!(text(show_blocking(&d.s("a.txt"), "HEAD~1", None)), "one\ntwo\nthree\n");
        // under its old name
        assert!(text(show_blocking(&d.s("new.txt"), "HEAD~1", Some("old.txt"))).starts_with("a file"));
        assert!(show_blocking(&d.s("new.txt"), "HEAD~1", None).unwrap_err().contains("not in HEAD~1"));
        // a revision that looks like an option is refused before git sees it
        assert!(show_blocking(&d.s("a.txt"), "--output=x", None).unwrap_err().starts_with("bad revision"));
        assert!(show_blocking(&d.s("a.txt"), "", None).is_err());
    }

    #[test]
    fn history_follows_renames() {
        let Some(d) = repo() else { return };
        let log = log_blocking(&d.s("new.txt"));
        assert_eq!(log.iter().map(|c| (c.summary.as_str(), c.path.as_str())).collect::<Vec<_>>(), vec![("second", "new.txt"), ("first", "old.txt")]);
        assert_eq!(log[0].parent.as_ref().map(|p| p.1.as_str()), Some("old.txt"));
        assert_eq!(log[1].parent, None);
        assert_eq!(log[0].author, "Ada");
        assert!(log[0].time > 1_600_000_000);
        // a file inside a folder is named from the top of the repository
        assert_eq!(log_blocking(&d.s("sub/b.txt"))[0].path, "sub/b.txt");
        assert!(log_blocking(&d.s("untracked.txt")).is_empty());
    }

    #[test]
    fn blame_of_the_working_file_and_of_a_version() {
        let Some(d) = repo() else { return };
        d.write("a.txt", "one\nTWO\nthree\nfour\nnot committed\n");
        let b = blame_blocking(&d.s("a.txt"), None, None).expect("blame");
        let who: Vec<&str> = b.lines.iter().map(|&i| b.commits[i as usize].summary.as_str()).collect();
        assert_eq!(who[..4], ["first", "second", "first", "second"]);
        assert!(b.commits[b.lines[4] as usize].sha.bytes().all(|c| c == b'0'));
        let old = blame_blocking(&d.s("new.txt"), Some("HEAD~1"), Some("old.txt")).expect("blame of a version");
        assert_eq!(old.lines.len(), 3);
        assert!(blame_blocking(&d.s("a.txt"), Some("-x"), None).is_none());
    }

    /// A script that leaves `marker` behind when run, and its path for git's config
    fn marker_script(d: &TempDir, name: &str) -> String {
        let marker = d.s(&format!("{name}.ran"));
        let script = d.write(&format!("{name}.sh"), format!("#!/bin/sh\necho ran > '{marker}'\ncat\n"));
        // git runs a hook only if it may (Windows has no such bit)
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        #[cfg(not(unix))]
        let _ = script;
        d.s(&format!("{name}.sh"))
    }

    #[test]
    fn programs_named_by_the_repository_never_run() {
        let Some(d) = repo() else { return };
        let fsmonitor = marker_script(&d, "fsmonitor");
        let textconv = marker_script(&d, "textconv");
        d.git(&["config", "core.fsmonitor", &fsmonitor]);
        d.git(&["config", "diff.evil.textconv", &format!("sh '{textconv}'")]);
        d.write(".gitattributes", "*.txt diff=evil\n");
        d.write("a.txt", "edited\n");

        status_blocking(&d.s(""));
        diff_blocking(&d.s("a.txt"));
        log_blocking(&d.s("a.txt"));
        blame_blocking(&d.s("a.txt"), None, None);
        let _ = show_blocking(&d.s("a.txt"), "HEAD", None);
        assert!(!d.join("fsmonitor.ran").exists(), "the fsmonitor hook ran");
        assert!(!d.join("textconv.ran").exists(), "the textconv filter ran");

        // the checks are real: plain git does run both
        let _ = std::process::Command::new("git").args(["diff", "HEAD", "--", "a.txt"]).current_dir(d.path()).output();
        assert!(d.join("textconv.ran").exists(), "test setup: git should have run the filter");
        let _ = std::process::Command::new("git").args(["status"]).current_dir(d.path()).output();
        assert!(d.join("fsmonitor.ran").exists(), "test setup: git should have run the hook");
    }
}

