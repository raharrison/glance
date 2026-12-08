// Line numbering of documents that start part way through a file.
import { Facet } from "@codemirror/state";

/** Line number of a document's first line, minus one: a page of a large file (pager.ts) is numbered
 *  as the lines it shows are in the whole file */
export const lineOffset = Facet.define<number, number>({ combine: (v) => v[0] ?? 0 });
