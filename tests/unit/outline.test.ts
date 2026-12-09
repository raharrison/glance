import { describe, expect, test } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { extractSymbols, fuzzyMatch, symbolsAround, type Sym } from "../../src/outline";

/** Symbols of `text` parsed as file `name` */
async function symbols(name: string, text: string) {
  const desc = LanguageDescription.matchFilename(languages, name)!;
  const state = EditorState.create({ doc: text, extensions: [await desc.load()] });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
  return { state, tree, syms: extractSymbols(state, /\.md$/.test(name), tree) };
}

const brief = (s: Sym[]) => s.map((x) => `${"  ".repeat(x.depth)}${x.kind} ${x.name} @${x.line}`);

describe("extractSymbols", () => {
  test("TypeScript", async () => {
    const { syms } = await symbols("a.ts", `
export function top(a: number) { return a; }
const arrow = () => 1;
const value = 5;
let later = 2;
class Box {
  size = 0;
  open() {}
  handler = () => {};
}
interface Shape { area(): number }
type Id = string;
enum Colour { Red }
`);
    expect(brief(syms)).toEqual([
      "function top @2",
      "function arrow @3",
      "constant value @4",
      "variable later @5",
      "class Box @6",
      "  method open @8",
      "  method handler @9",
      "interface Shape @11",
      "type Id @12",
      "enum Colour @13",
    ]);
  });

  test("Rust", async () => {
    const { syms } = await symbols("a.rs", `
pub struct Point { x: i32 }
impl Point {
    pub fn new() -> Self { Point { x: 0 } }
}
trait Draw { fn draw(&self); }
enum Kind { A }
mod inner { fn helper() {} }
const MAX: u32 = 1;
`);
    expect(brief(syms)).toEqual([
      "struct Point @2",
      "impl impl Point @3",
      "  function new @4",
      "trait Draw @6",
      "  function draw @6",
      "enum Kind @7",
      "module inner @8",
      "  function helper @8",
      "constant MAX @9",
    ]);
  });

  test("Python", async () => {
    const { syms } = await symbols("a.py", "class A:\n    def m(self):\n        pass\n\ndef f():\n    pass\n");
    expect(brief(syms)).toEqual(["class A @1", "  function m @2", "function f @5"]);
  });

  test("markdown headings with their levels", async () => {
    const { syms } = await symbols("a.md", "# Title\n\ntext\n\n## Part one ##\n\n### Deep\n\nSetext\n------\n\n#\n");
    expect(brief(syms)).toEqual(["heading Title @1", "  heading Part one @5", "    heading Deep @7", "  heading Setext @9", "heading (empty heading) @12"]);
  });

  test("JSON: keys two levels deep, nothing inside arrays", async () => {
    const { syms } = await symbols("a.json", '{"name": "x", "deps": {"a": {"deep": 1}}, "list": [{"k": 1}]}');
    expect(brief(syms)).toEqual(["key name @1", "key deps @1", "  key a @1", "key list @1"]);
    const arr = await symbols("b.json", '[{"id": 1}, {"id": 2}]');
    expect(arr.syms).toEqual([]);
  });

  test("YAML keys, not sequence items", async () => {
    const { syms } = await symbols("a.yaml", "server:\n  port: 80\nitems:\n  - name: a\n");
    expect(brief(syms)).toEqual(["key server @1", "  key port @2", "key items @3"]);
  });

  test("CSS selectors", async () => {
    const { syms } = await symbols("a.css", ".a, .b > p { color: red }\n#id { }\n");
    expect(brief(syms)).toEqual(["selector .a, .b > p @1", "selector #id @2"]);
  });
});

test("symbolsAround gives the chain around a position, outermost first", async () => {
  const text = "class Box {\n  open() {\n    const x = 1;\n  }\n}\nfunction other() {}\n";
  const { state, tree } = await symbols("a.ts", text);
  const inOpen = text.indexOf("const x");
  expect(symbolsAround(state, tree, inOpen).map((s) => `${s.kind} ${s.name}`)).toEqual(["class Box", "method open"]);
  expect(symbolsAround(state, tree, text.indexOf("other")).map((s) => s.name)).toEqual(["other"]);
  expect(symbolsAround(state, tree, 0).map((s) => s.name)).toEqual(["Box"]);
});

describe("fuzzyMatch", () => {
  test("subsequence, any case", () => {
    expect(fuzzyMatch("gs", "getState")!.idx).toEqual([0, 3]);
    expect(fuzzyMatch("GS", "getstate")).not.toBeNull();
    expect(fuzzyMatch("xyz", "getState")).toBeNull();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, idx: [] });
  });
  test("runs and word starts score higher; shorter names win ties", () => {
    const run = fuzzyMatch("get", "getState")!.score;
    const spread = fuzzyMatch("get", "gaexxt")!.score;
    expect(run).toBeGreaterThan(spread);
    expect(fuzzyMatch("s", "getState")!.score).toBeGreaterThan(fuzzyMatch("s", "gets")!.score - 1);
    expect(fuzzyMatch("ab", "ab")!.score).toBeGreaterThan(fuzzyMatch("ab", "abxxxxxxxx")!.score);
    expect(fuzzyMatch("st", "get_state")!.score).toBeGreaterThan(fuzzyMatch("st", "gestate")!.score);
  });
});
