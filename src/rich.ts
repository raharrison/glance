// Rendered views of files, shown instead of the source: markdown preview, JSON / YAML tree,
// CSV / TSV table. The code of each loads the first time one is shown. Each renderer keeps what it
// parsed per document (a `Text` is replaced, never changed, when the file changes), so showing a
// tab again does not parse its file again.
import type { Text } from "@codemirror/state";
import type { RichKind, Tab } from "./state";
import { isMarkdown } from "./mdlinks";

/** The rendered view a file has, if any. */
export function richKind(name: string): RichKind | null {
  if (isMarkdown(name)) return "markdown";
  if (/\.(json|jsonc|geojson|webmanifest|har|ya?ml)$/i.test(name)) return "tree";
  if (/\.(csv|tsv|tab|psv)$/i.test(name)) return "table";
  return null;
}

/** The setting that says how files of a kind open (and that switching a file remembers). */
export const MODE_SETTING = {
  markdown: "markdown.defaultView",
  tree: "tree.defaultView",
  table: "table.defaultView",
} as const satisfies Record<RichKind, string>;

/** Name of the rendered view on its button. */
export const PREVIEW_LABEL: Record<RichKind, string> = { markdown: "Preview", tree: "Tree", table: "Table" };

/** What a rendered view keeps per tab while the tab is open, so switching tabs or a live reload
 *  brings it back as it was (not saved in the session) */
export type RichMemo = {
  /** Paths of the open tree nodes (`""` is the root) and of the selected one */
  tree?: { open: Set<string>; sel: string | null };
  table?: { sortCol: number; sortDir: 1 | -1; header: boolean };
};

export type RichContext = {
  /** Aborted when the view shows something else: drop listeners, stop work */
  signal: AbortSignal;
  /** The tab's memo, for the renderer to read and update */
  memo: RichMemo;
  /** Show the source at `line` (1-based) */
  showSource: (line: number) => void;
};

/** Render document `doc` of tab `t` into `container`. */
export async function renderRich(container: HTMLElement, t: Tab, doc: Text, root: string | null, ctx: RichContext) {
  switch (t.rich!.kind) {
    case "markdown": {
      const { renderMarkdown } = await import("./markdown");
      if (!ctx.signal.aborted) renderMarkdown(container, doc, t.path, root, !!t.entry);
      return;
    }
    case "tree": {
      const { renderTree } = await import("./datatree");
      if (!ctx.signal.aborted) await renderTree(container, doc, t.name, ctx);
      return;
    }
    case "table": {
      const { renderTable } = await import("./table");
      if (!ctx.signal.aborted) renderTable(container, doc, t.name, ctx);
      return;
    }
  }
}
