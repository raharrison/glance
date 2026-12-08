// Outline panel and symbol navigation for the active file.
import { app } from "./state";
import { isShown, jumpTo, liveState, view } from "./editor";
import { extractSymbols, KIND_LABEL, type Sym } from "./outline";
import { recordNav } from "./session";
import { setRichMode } from "./views";
import { $, el } from "./util";

const symCache = new WeakMap<object, Sym[]>();
let outlineSyms: Sym[] = [];
let outlineRaf = 0;
const panel = $("#view-outline");
const list = $("#outline-list");

/** Symbols of the active file (cached per document). */
export function currentSymbols(): Sym[] {
  const t = app.active;
  const st = t && liveState(t);
  if (!t || !st) return [];
  let syms = symCache.get(st.doc);
  if (!syms) {
    syms = extractSymbols(st, t.rich?.kind === "markdown");
    symCache.set(st.doc, syms);
  }
  return syms;
}

/** Jump to a symbol of the active file; `record` adds the place we leave to the back/forward history. */
export function gotoSymbol(s: Sym, record = true) {
  const t = app.active;
  if (!t?.state) return;
  if (record) recordNav();
  if (app.shownRich === t && t.rich?.kind !== "markdown") setRichMode(t, "source", false);
  if (app.shownRich === t) {
    const i = currentSymbols().filter((x) => x.kind === "heading").indexOf(s);
    $("#rich-view").querySelectorAll("h1, h2, h3, h4, h5, h6")[i]?.scrollIntoView({ block: "start" });
    return;
  }
  if (!isShown(t)) return;
  jumpTo(s.line, s.from - view.state.doc.line(s.line).from);
}

export function renderOutline() {
  if (panel.classList.contains("hidden")) return;
  list.replaceChildren();
  const t = app.active;
  outlineSyms = t?.state ? currentSymbols() : [];
  if (!outlineSyms.length) {
    list.append(el("div", "empty-note", !t ? "No file open" : t.state ? "No symbols found in this file" : "No outline for this file"));
    return;
  }
  for (const s of outlineSyms) {
    const row = el("div", "o-row");
    row.style.paddingLeft = `${12 + s.depth * 14}px`;
    row.title = `${s.name}  (line ${s.line})`;
    row.append(el("span", `kind kind-${s.kind}`, KIND_LABEL[s.kind]), el("span", "o-name", s.name), el("span", "o-line", String(s.line)));
    row.onclick = () => gotoSymbol(s);
    list.append(row);
  }
  syncOutline();
}

export function scheduleOutlineSync() {
  if (!outlineRaf) outlineRaf = requestAnimationFrame(() => { outlineRaf = 0; syncOutline(); });
}

/** Highlight the innermost symbol around the cursor. */
function syncOutline() {
  if (panel.classList.contains("hidden") || !outlineSyms.length) return;
  const pos = isShown(app.active) ? view.state.selection.main.head : -1;
  let cur = -1;
  outlineSyms.forEach((s, i) => { if (s.from <= pos && pos <= s.to) cur = i; });
  const rows = list.children;
  for (let i = 0; i < rows.length; i++) rows[i].classList.toggle("current", i === cur);
  rows[cur]?.scrollIntoView({ block: "nearest" });
}
