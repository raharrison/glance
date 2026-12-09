// Text files too big to read at once (over 10 MB, or 50 MB for files with a rendered view) are
// shown a page at a time: pages.rs cuts them into pages of about 2 MB at line breaks. Each page is
// an ordinary document whose line numbers continue from the page before (lineOffset); lines passed
// around the app are whole-file lines.
import { invoke } from "@tauri-apps/api/core";
import type { Tab } from "./state";

export type PageIndex = {
  size: number;
  /** Byte offset each page starts at */
  starts: number[];
  /** Line (1-based) each page starts on */
  lines: number[];
  totalLines: number;
};

/** A paged tab: the file's pages and the one shown */
export type Paging = { index: PageIndex; n: number };

export const pageCount = (ix: PageIndex) => ix.starts.length;

/** The page whole-file line `line` is on. */
export function pageOfLine(ix: PageIndex, line: number): number {
  let lo = 0;
  let hi = ix.lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ix.lines[mid] <= line) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Add to a line of the shown page to get its whole-file line. */
export const lineOffsetOf = (t: Tab) => (t.page ? t.page.index.lines[t.page.n] - 1 : 0);

/** Whole-file lines the shown page covers. */
export function pageLines(p: Paging): [number, number] {
  const { lines, totalLines } = p.index;
  const last = p.n + 1 < lines.length ? lines[p.n + 1] - 1 : totalLines;
  return [lines[p.n], Math.max(lines[p.n], last)];
}

/** The pages of a file. With `prev` (an index of it before it grew), only the last page on is read
 *  again; a file that got shorter (rotated, truncated) is read from the start. */
export async function readIndex(path: string, prev?: PageIndex): Promise<PageIndex> {
  if (prev) {
    const k = prev.starts.length - 1;
    const tail = await invoke<PageIndex>("page_index", { path, from: [prev.starts[k], prev.lines[k]] });
    if (tail.size >= prev.size) {
      return {
        size: tail.size,
        starts: [...prev.starts.slice(0, k), ...tail.starts],
        lines: [...prev.lines.slice(0, k), ...tail.lines],
        totalLines: tail.totalLines,
      };
    }
  }
  return invoke<PageIndex>("page_index", { path });
}

/** The text of page `n`. */
export async function readPage(path: string, ix: PageIndex, n: number): Promise<string> {
  const last = n + 1 >= pageCount(ix);
  const text = await invoke<string>("read_page", { path, start: ix.starts[n], end: last ? ix.size : ix.starts[n + 1] });
  // the line break at the end leads into the next page's first line, not an empty line on this one
  return last ? text : text.replace(/\r?\n$/, "");
}
