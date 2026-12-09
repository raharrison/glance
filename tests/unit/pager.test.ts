import { afterEach, describe, expect, test } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import { lineOffsetOf, pageCount, pageLines, pageOfLine, readIndex, readPage, type PageIndex } from "../../src/pager";
import type { Tab } from "../../src/state";
import { handle } from "../backend";

const ix: PageIndex = { size: 300, starts: [0, 100, 200], lines: [1, 11, 25], totalLines: 30 };

afterEach(() => mockIPC((cmd, args) => handle(cmd, args as Record<string, unknown>), { shouldMockEvents: true }));

test("pageOfLine", () => {
  expect(pageOfLine(ix, 1)).toBe(0);
  expect(pageOfLine(ix, 10)).toBe(0);
  expect(pageOfLine(ix, 11)).toBe(1);
  expect(pageOfLine(ix, 24)).toBe(1);
  expect(pageOfLine(ix, 25)).toBe(2);
  expect(pageOfLine(ix, 10_000)).toBe(2);
  expect(pageOfLine(ix, 0)).toBe(0);
  expect(pageOfLine({ ...ix, starts: [0], lines: [1] }, 50)).toBe(0);
});

test("pageLines and lineOffsetOf", () => {
  expect(pageCount(ix)).toBe(3);
  expect(pageLines({ index: ix, n: 0 })).toEqual([1, 10]);
  expect(pageLines({ index: ix, n: 1 })).toEqual([11, 24]);
  expect(pageLines({ index: ix, n: 2 })).toEqual([25, 30]);
  // a page that is one long line cut in parts: the next page starts on the same line
  expect(pageLines({ index: { ...ix, lines: [1, 1, 2] }, n: 0 })).toEqual([1, 1]);
  expect(lineOffsetOf({ page: { index: ix, n: 2 } } as Tab)).toBe(24);
  expect(lineOffsetOf({} as Tab)).toBe(0);
});

describe("reading", () => {
  test("readIndex with an earlier index reads from its last page on", async () => {
    const asked: unknown[] = [];
    mockIPC((cmd, args) => {
      asked.push(args);
      return { size: 400, starts: [200, 300], lines: [25, 33], totalLines: 40 };
    });
    expect(await readIndex("C:/big.log", ix)).toEqual({ size: 400, starts: [0, 100, 200, 300], lines: [1, 11, 25, 33], totalLines: 40 });
    expect(asked).toEqual([{ path: "C:/big.log", from: [200, 25] }]);
  });

  test("a file that got shorter is indexed again from the start", async () => {
    const asked: unknown[] = [];
    mockIPC((_cmd, args) => {
      asked.push(args);
      return (args as { from?: unknown }).from
        ? { size: 150, starts: [200], lines: [25], totalLines: 25 }
        : { size: 150, starts: [0, 100], lines: [1, 9], totalLines: 12 };
    });
    expect(await readIndex("C:/big.log", ix)).toEqual({ size: 150, starts: [0, 100], lines: [1, 9], totalLines: 12 });
    expect(asked).toEqual([{ path: "C:/big.log", from: [200, 25] }, { path: "C:/big.log" }]);
  });

  test("readPage drops the line break that leads into the next page", async () => {
    const asked: unknown[] = [];
    mockIPC((_cmd, args) => { asked.push(args); return "a\nb\r\n"; });
    expect(await readPage("C:/f", ix, 0)).toBe("a\nb");
    expect(await readPage("C:/f", ix, 2)).toBe("a\nb\r\n");
    expect(asked).toEqual([{ path: "C:/f", start: 0, end: 100 }, { path: "C:/f", start: 200, end: 300 }]);
  });
});
