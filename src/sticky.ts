// Sticky scroll: the first lines of the functions, classes and markdown sections that the top line
// is inside stay pinned at the top of the editor. Scopes come from the outline's symbols (the
// syntax tree), so no language server is needed.
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { EditorState, Line } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { language, syntaxTree } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { extractSymbols, symbolsAround } from "./outline";
import { codeHighlighter } from "./theme";
import { lineOffset } from "./lineoffset";

/** A scope: its first line, and the last line it covers (1-based) */
type Scope = { line: number; end: number };

const mdCache = new WeakMap<Tree, Scope[]>();

/** Sections of a markdown document, in order: a heading's section runs up to the next heading of the
 *  same or a higher level. From the syntax tree as far as it is parsed (never waiting for more): what
 *  is above the view is always parsed, and that is where the pinned lines come from. */
function mdScopes(state: EditorState, tree: Tree): Scope[] {
  let list = mdCache.get(tree);
  if (list) return list;
  const doc = state.doc;
  const syms = extractSymbols(state, true, tree);
  list = syms.map((h, i) => {
    let j = i + 1;
    while (j < syms.length && syms[j].depth > h.depth) j++;
    return { line: h.line, end: j < syms.length ? syms[j].line - 1 : doc.lines };
  });
  mdCache.set(tree, list);
  return list;
}

/** Scopes around line `ln` that started on an earlier line, outermost first. Code looks only at the
 *  syntax nodes containing the line (a walk of the whole tree is too slow for big files, and the
 *  tree changes as the parser goes further). */
function scopesAround(state: EditorState, ln: number): Scope[] {
  const tree = syntaxTree(state);
  const doc = state.doc;
  let list: Scope[];
  if (state.facet(language)?.name === "markdown") list = mdScopes(state, tree);
  else list = symbolsAround(state, tree, doc.line(ln).from).map((s) => ({ line: s.line, end: doc.lineAt(s.to).number }));
  // several symbols on one line (`export const x = () => {`): one scope, the outer (first) one
  const seen = new Set<number>();
  return list.filter((s) => s.line < ln && s.end >= ln && !seen.has(s.line) && seen.add(s.line));
}

/** The scopes to pin for the current scroll position, outermost first. */
function pinned(view: EditorView, max: number): Scope[] {
  const top = view.scrollDOM.scrollTop;
  const lh = view.defaultLineHeight;
  if (top < lh) return [];
  // the pinned lines cover the top of the text: the line they are about is the one below them
  let n = 0;
  let chain: Scope[] = [];
  for (let k = 0; k <= max; k++) {
    const ln = view.state.doc.lineAt(view.lineBlockAtHeight(top + n * lh).from).number;
    chain = scopesAround(view.state, ln).slice(0, max);
    if (chain.length === n) break;
    n = chain.length;
  }
  return chain;
}

/** Characters of a pinned line drawn at most (a minified file can have megabytes on one line) */
const LINE_MAX = 1000;

/** The text of a line with syntax highlighting. */
function highlighted(state: EditorState, line: Line): DocumentFragment {
  const frag = document.createDocumentFragment();
  const end = Math.min(line.to, line.from + LINE_MAX);
  let pos = line.from;
  const text = (a: number, b: number) => frag.append(state.sliceDoc(a, b));
  highlightTree(syntaxTree(state), codeHighlighter, (from, to, cls) => {
    from = Math.max(from, pos);
    to = Math.min(to, end);
    if (to <= from) return;
    if (from > pos) text(pos, from);
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = state.sliceDoc(from, to);
    frag.append(s);
    pos = to;
  }, line.from, end);
  if (pos < end) text(pos, end);
  return frag;
}

type Layout = { chain: Scope[]; top: number; width: number; gutter: number; left: number; lh: number };

/** Sticky scroll showing at most `max` lines. */
export const stickyScroll = (max: number) => ViewPlugin.fromClass(
  class {
    dom = document.createElement("div");
    /** What is drawn now, to skip redrawing the same thing */
    drawn = "";

    constructor(readonly view: EditorView) {
      this.dom.className = "cm-sticky";
      this.dom.setAttribute("aria-hidden", "true");
      view.dom.appendChild(this.dom);
      view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
      this.schedule();
    }

    update(u: ViewUpdate) {
      // (the parse going further can bring scopes that were not there yet)
      if (u.docChanged || u.viewportChanged || u.geometryChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) this.schedule();
    }

    schedule = () => {
      this.view.requestMeasure({
        key: this,
        read: (view): Layout => {
          const box = view.dom.getBoundingClientRect();
          const gutters = view.dom.querySelector<HTMLElement>(".cm-gutters");
          return {
            chain: pinned(view, max),
            top: view.scrollDOM.getBoundingClientRect().top - box.top,
            width: view.scrollDOM.clientWidth,
            gutter: gutters?.offsetWidth ?? 0,
            left: view.contentDOM.getBoundingClientRect().left - box.left,
            lh: view.defaultLineHeight,
          };
        },
        write: (m) => this.draw(m),
      });
    };

    draw(m: Layout) {
      const key = JSON.stringify(m);
      if (key === this.drawn) return;
      this.drawn = key;
      const { dom, view } = this;
      dom.replaceChildren();
      dom.style.display = m.chain.length ? "" : "none";
      if (!m.chain.length) return;
      Object.assign(dom.style, { top: `${m.top}px`, width: `${m.width}px` });
      const state = view.state;
      m.chain.forEach((s, i) => {
        const line = state.doc.line(s.line);
        const row = document.createElement("div");
        row.className = "cm-sticky-line";
        row.style.height = `${m.lh}px`;
        const num = document.createElement("div");
        num.className = "cm-sticky-num";
        num.style.width = `${m.gutter}px`;
        if (m.gutter) num.textContent = String(s.line + state.facet(lineOffset));
        const code = document.createElement("div");
        code.className = "cm-line cm-sticky-code";
        code.style.left = `${m.left}px`;
        code.append(highlighted(state, line));
        row.append(num, code);
        row.title = `Line ${s.line + state.facet(lineOffset)}`;
        row.onmousedown = (e) => {
          e.preventDefault();
          // the line goes where it shows now: under the ones pinned above it
          view.dispatch({
            selection: { anchor: line.from },
            effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: i * m.lh }),
          });
          view.focus();
        };
        dom.append(row);
      });
    }

    destroy() {
      this.view.scrollDOM.removeEventListener("scroll", this.schedule);
      this.dom.remove();
    }
  },
);
