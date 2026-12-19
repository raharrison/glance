// The tree of what is in an archive (archiveview.ts).
import { expect, test } from "vitest";
import { buildTree, visibleRows, type ANode } from "../../src/archiveview";

const entry = (name: string, size = 1) => ({ name, size, packed: 1, time: null, encrypted: false });
const all = (n: ANode): string[] => n.kids!.flatMap((k) => [`${k.path}${k.kids ? "/" : ""} ${k.size}`, ...(k.kids ? all(k) : [])]);

test("folders come first, are made when not listed, and add up their sizes", () => {
  const t = buildTree([entry("b.txt", 5), entry("src/lib/x.rs", 10), entry("src/a.rs", 2), entry("empty/", 0), entry("f10"), entry("f2")]);
  expect(all(t)).toEqual(["empty/ 0", "src/ 12", "src/lib/ 10", "src/lib/x.rs 10", "src/a.rs 2", "b.txt 5", "f2 1", "f10 1"]);
  expect(t.size).toBe(19);
});

test("backslashes, odd names and deep nesting", () => {
  expect(all(buildTree([entry("dir\\a.txt"), entry("dir\\sub\\", 0)]))).toEqual(["dir/ 1", "dir/sub/ 0", "dir/a.txt 1"]);
  expect(all(buildTree([entry("/abs.txt"), entry("../up.txt")]))).toEqual(["../ 1", "../up.txt 1", "/abs.txt 1"]);
  const deep = buildTree([entry("d/".repeat(20_000) + "x", 3)]);
  expect(deep.size).toBe(3);
});

test("only what is in open folders is shown", () => {
  const t = buildTree([entry("a/b/c.txt"), entry("z.txt")]);
  const shown = (...open: string[]) => visibleRows(t, new Set(open)).map((r) => `${r.depth} ${r.node.path}`);
  expect(shown()).toEqual(["0 a", "0 z.txt"]);
  expect(shown("a/b")).toEqual(["0 a", "0 z.txt"]);
  expect(shown("a", "a/b")).toEqual(["0 a", "1 a/b", "2 a/b/c.txt", "0 z.txt"]);
});
