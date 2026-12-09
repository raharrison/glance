// Large files shown a page at a time, and the search panel stepping through results across files.
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { boot, open, press, ROOT, settle, until } from "./helpers";
import { calls, limits } from "../backend";

let m: Awaited<ReturnType<typeof boot>>;
const P = (rel: string) => `${ROOT}/${rel}`;
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} line ${i + 1}`).join("\n") + "\n";
const docLine = () => m.editor.view.state.doc.lineAt(m.editor.view.state.selection.main.head).number;

beforeAll(async () => {
  m = await boot({
    // about 1.3 KB each: with 400-byte pages, several pages
    "big.log": lines(100, "big"),
    "small.txt": "needle here\nnothing\nneedle again\n",
    "other.txt": "a needle\n",
    "src/deep.txt": "no\nno\nneedle deep\n",
  });
  Object.assign(limits, { paged: 1000, page: 400 });
});
beforeEach(() => { m.tabs.closeAllTabs(); m.tabs.activate(null); });

describe("paging", () => {
  test("a file over the limit opens on its first page, numbered as in the whole file", async () => {
    const t = await open(m, "big.log");
    expect(t.page).toBeDefined();
    expect(t.page!.n).toBe(0);
    expect(t.page!.index.starts.length).toBeGreaterThan(2);
    const text = m.editor.view.state.doc.toString();
    expect(text.startsWith("big line 1\n")).toBe(true);
    // the page's text ends without the break that leads into the next page
    expect(text.endsWith("\n")).toBe(false);
    expect(calls.some((c) => c.cmd === "read_page")).toBe(true);
  });

  test("Alt+PageDown / Alt+PageUp change page; line numbers carry on", async () => {
    const t = await open(m, "big.log");
    press("Alt+PageDown");
    await until(() => t.page?.n === 1, "page 2");
    const first = m.editor.view.state.doc.line(1).text;
    const n = t.page!.index.lines[1];
    expect(first).toBe(`big line ${n}`);
    const { lineOffsetOf } = await import("../../src/pager");
    expect(lineOffsetOf(t)).toBe(n - 1);
    press("Alt+PageUp");
    await until(() => t.page?.n === 0, "page 1");
  });

  test("opening at a line on another page reads that page", async () => {
    const t = await open(m, "big.log");
    await m.tabs.openFile(P("big.log"), { line: 90 });
    await until(() => t.page && t.page.index.lines[t.page.n] <= 90 && t.page.n > 0, "the page with line 90");
    await settle();
    const { lineOffsetOf } = await import("../../src/pager");
    expect(docLine() + lineOffsetOf(t)).toBe(90);
    expect(m.editor.view.state.doc.line(docLine()).text).toBe("big line 90");
  });

  test("files with a rendered view have the larger limit", async () => {
    limits.whole = 100_000;
    const big = Array.from({ length: 200 }, (_, i) => `| ${i} |`).join("\n");
    const { addFiles } = await import("../backend");
    addFiles({ [P("big.md")]: big });
    const t = await open(m, "big.md");
    expect(t.page).toBeUndefined();
    expect(calls.filter((c) => c.cmd === "read_file").at(-1)!.args.whole).toBe(true);
  });
});

describe("search panel", () => {
  const input = () => document.querySelector<HTMLInputElement>("#search-input")!;
  const status = () => document.querySelector("#search-status")!;

  test("results are listed by file, in order, however they arrive; F4 follows the list", async () => {
    press("Ctrl+Shift+F");
    expect(document.activeElement).toBe(input());
    input().value = "needle";
    const { runSearch } = await import("../../src/search");
    await runSearch();
    await until(() => /results in/.test(status().textContent!), "the search to finish");
    expect(status().textContent).toMatch(/^4 results in 3 files/);
    // listed by file in path order, whatever order the batches arrived in
    const listed = [...document.querySelectorAll("#search-results .s-group")].map((g) => g.textContent);
    expect(listed.map((t) => /other|small|deep/.exec(t!)![0])).toEqual(["other", "small", "deep"]);
    const { lineOffsetOf } = await import("../../src/pager");
    const step = async () => {
      press("F4");
      await until(() => m.app.active && !m.app.active.loading, "the result to open");
      await settle(10);
      return `${m.app.active!.name}:${docLine() + lineOffsetOf(m.app.active!)}`;
    };
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push(await step());
    expect(seen).toEqual(["other.txt:1", "small.txt:1", "small.txt:3", "deep.txt:3"]);
    expect(status().getAttribute("data-pos")).toBe("4 / 4");
    // and round to the first again
    expect(await step()).toBe("other.txt:1");
  });

  test("Shift+F4 goes back", async () => {
    press("F4");
    await settle(30);
    const a = `${m.app.active!.name}:${docLine()}`;
    press("F4");
    await settle(30);
    press("Shift+F4");
    await settle(30);
    expect(`${m.app.active!.name}:${docLine()}`).toBe(a);
  });

  test("no results", async () => {
    input().value = "zzz-not-there";
    const { runSearch } = await import("../../src/search");
    await runSearch();
    await until(() => /No results/.test(status().textContent!), "the search to finish");
    expect(document.querySelectorAll("#search-results .s-group")).toHaveLength(0);
  });
});
