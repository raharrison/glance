// Outline panel and symbol navigation for the active file.
import { app, type Tab } from "./state";
import { isShown, jumpTo, liveState, view } from "./editor";
import { ensureSyntaxTree, language } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import { Tree } from "@lezer/common";
import { extractSymbols, KIND_LABEL, MAX_SYMBOL_DOC, type Sym } from "./outline";
import { refreshSymbolPalette } from "./palette";
import { recordNav } from "./session";
import { setRichMode } from "./views";
import { lineOffsetOf } from "./pager";
import { $, el } from "./util";

/** Symbols of each document whose syntax tree is complete */
const symCache = new WeakMap<Text, Sym[]>();
let outlineSyms: Sym[] = [];
/** Index in `outlineSyms` of the symbol around the cursor */
let outlineCur = -1;
let outlineRaf = 0;
let rowsRaf = 0;
const panel = $("#view-outline");
const list = $("#outline-list");
/** Holds the rows in view, absolutely placed; its height is that of every row */
const rowsBox = el("div", "o-rows");
/** Height of a row (`.o-row` in style.css) */
const ROW = 22;
/** Rows drawn above and below the ones in view */
const OVERSCAN = 10;

/**
 * Symbols of the active file (cached per document), or null while the file is still being parsed:
 * a big file is parsed a little at a time when the app is idle, then the outline and the palette
 * are shown again.
 */
export function currentSymbols(): Sym[] | null {
  const t = app.active;
  const st = t && liveState(t);
  if (!t || !st) return [];
  const doc = st.doc;
  let syms = symCache.get(doc);
  if (syms) return syms;
  // no language (plain text, or too big to highlight): nothing to parse
  const tree = st.facet(language) && doc.length <= MAX_SYMBOL_DOC ? ensureSyntaxTree(st, doc.length, 20) : Tree.empty;
  if (!tree) {
    parseLater(t, doc);
    return null;
  }
  syms = extractSymbols(st, t.rich?.kind === "markdown", tree);
  symCache.set(doc, syms);
  return syms;
}

/** The document being parsed in the background, if any */
let parsing: Text | null = null;

function parseLater(t: Tab, doc: Text) {
  if (parsing === doc) return;
  parsing = doc;
  const step = () => {
    if (parsing !== doc) return;
    const st = app.active === t ? liveState(t) : null;
    // another tab, or the file was read again: whoever asks next starts again (what is parsed is kept)
    if (!st || st.doc !== doc) {
      parsing = null;
      return;
    }
    if (!ensureSyntaxTree(st, doc.length, 20)) {
      requestIdleCallback(step, { timeout: 200 });
      return;
    }
    parsing = null;
    renderOutline();
    refreshSymbolPalette();
  };
  requestIdleCallback(step, { timeout: 200 });
}

/** Jump to a symbol of the active file; `record` adds the place we leave to the back/forward history. */
export function gotoSymbol(s: Sym, record = true) {
  const t = app.active;
  if (!t?.state) return;
  if (record) recordNav();
  if (app.shownRich === t && t.rich?.kind !== "markdown") setRichMode(t, "source", false);
  if (app.shownRich === t) {
    const i = (currentSymbols() ?? []).filter((x) => x.kind === "heading").indexOf(s);
    $("#rich-view").querySelectorAll("h1, h2, h3, h4, h5, h6")[i]?.scrollIntoView({ block: "start" });
    return;
  }
  if (!isShown(t)) return;
  jumpTo(s.line, s.from - view.state.doc.line(s.line).from);
}

export function renderOutline() {
  if (panel.classList.contains("hidden")) return;
  const t = app.active;
  const syms = t?.state ? currentSymbols() : [];
  outlineSyms = syms ?? [];
  outlineCur = -1;
  if (!outlineSyms.length) {
    const note = !t ? "No file open" : !t.state ? "No outline for this file" : syms ? "No symbols found in this file" : "Parsing…";
    list.replaceChildren(el("div", "empty-note", note));
    return;
  }
  rowsBox.style.height = `${outlineSyms.length * ROW}px`;
  if (rowsBox.parentElement !== list) list.replaceChildren(rowsBox);
  syncOutline(true);
}

/** Draw the rows in view (only those: a big file can have many thousands of symbols). */
function drawRows() {
  rowsRaf = 0;
  if (rowsBox.parentElement !== list) return;
  const t = app.active;
  const off = t ? lineOffsetOf(t) : 0;
  const y = list.scrollTop - rowsBox.offsetTop;
  const a = Math.max(0, Math.floor(y / ROW) - OVERSCAN);
  const b = Math.min(outlineSyms.length, Math.ceil((y + list.clientHeight) / ROW) + OVERSCAN);
  const frag = document.createDocumentFragment();
  for (let i = a; i < b; i++) {
    const s = outlineSyms[i];
    const row = el("div", "o-row" + (i === outlineCur ? " current" : ""));
    row.style.top = `${i * ROW}px`;
    row.style.paddingLeft = `${12 + s.depth * 14}px`;
    row.title = `${s.name}  (line ${s.line + off})`;
    row.append(el("span", `kind kind-${s.kind}`, KIND_LABEL[s.kind]), el("span", "o-name", s.name), el("span", "o-line", String(s.line + off)));
    row.onclick = () => gotoSymbol(s);
    frag.append(row);
  }
  rowsBox.replaceChildren(frag);
}

list.addEventListener("scroll", () => { rowsRaf ||= requestAnimationFrame(drawRows); }, { passive: true });

export function scheduleOutlineSync() {
  if (!outlineRaf) outlineRaf = requestAnimationFrame(() => { outlineRaf = 0; syncOutline(); });
}

/** Highlight the innermost symbol around the cursor; `redraw` draws the rows even if it is the same one. */
function syncOutline(redraw = false) {
  if (panel.classList.contains("hidden") || !outlineSyms.length) return;
  const t = app.active;
  let cur = -1;
  if (t && app.shownRich === t && t.rich?.kind === "markdown") {
    // the preview: the last heading at or above its top
    const rich = $("#rich-view");
    const top = rich.scrollTop + 8;
    let k = -1;
    rich.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((h, i) => { if (h.offsetTop <= top) k = i; });
    let n = -1;
    outlineSyms.forEach((s, i) => { if (s.kind === "heading" && ++n === k) cur = i; });
  } else {
    const pos = isShown(t) ? view.state.selection.main.head : -1;
    // markdown: the section the cursor is in; code: the innermost symbol around it
    const md = t?.rich?.kind === "markdown";
    outlineSyms.forEach((s, i) => { if (s.from <= pos && (md || pos <= s.to)) cur = i; });
  }
  if (cur === outlineCur && !redraw) return;
  outlineCur = cur;
  // keep the current row in view
  if (cur >= 0) {
    const y = rowsBox.offsetTop + cur * ROW;
    if (y < list.scrollTop) list.scrollTop = y;
    else if (y + ROW > list.scrollTop + list.clientHeight) list.scrollTop = y + ROW - list.clientHeight;
  }
  drawRows();
}
