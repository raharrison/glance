// VS Code style floating find widget + decorations for jump targets and search hits.
import { EditorView, Decoration, ViewPlugin, type DecorationSet, type Panel, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField, RangeSetBuilder, type EditorState } from "@codemirror/state";
import {
  SearchQuery, getSearchQuery, setSearchQuery, findNext, findPrevious, closeSearchPanel, openSearchPanel,
} from "@codemirror/search";
import { UI } from "./icons";

const MAX_COUNT = 9999;

// set while re-opening the widget after a live reload, so it doesn't steal focus
let quiet = false;

/** Re-open the find widget without moving focus into it. */
export function reopenFindPanel(view: EditorView) {
  quiet = true;
  try { openSearchPanel(view); } finally { quiet = false; }
}

export function createFindPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "find-widget";

  const input = document.createElement("input");
  input.className = "find-input";
  input.placeholder = "Find";
  input.spellcheck = false;
  input.setAttribute("main-field", "true");

  const btn = (cls: string, title: string, html: string) => {
    const b = document.createElement("button");
    b.className = cls;
    b.title = title;
    b.innerHTML = html;
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the input
    return b;
  };
  const bCase = btn("find-opt", "Match case (Alt+C)", "Aa");
  const bWord = btn("find-opt", "Match whole word (Alt+W)", "<u>ab</u>");
  const bRe = btn("find-opt", "Use regular expression (Alt+R)", ".*");
  const bPrev = btn("find-nav", "Previous match (Shift+Enter)", UI.up);
  const bNext = btn("find-nav", "Next match (Enter)", UI.down);
  const bClose = btn("find-nav", "Close (Escape)", UI.close);
  const count = document.createElement("span");
  count.className = "find-count";

  const field = document.createElement("div");
  field.className = "find-field";
  field.append(input, bCase, bWord, bRe);
  dom.append(field, count, bPrev, bNext, bClose);

  let q = getSearchQuery(view.state);
  const on = (b: HTMLElement) => b.classList.contains("on");
  const sync = () => {
    input.value = q.search;
    bCase.classList.toggle("on", q.caseSensitive);
    bWord.classList.toggle("on", q.wholeWord);
    bRe.classList.toggle("on", q.regexp);
  };
  sync();

  let countTimer = 0;
  const updateCount = () => {
    clearTimeout(countTimer);
    countTimer = window.setTimeout(() => {
      const st = view.state;
      const query = getSearchQuery(st);
      dom.classList.remove("nomatch");
      if (!query.search) { count.textContent = "No results"; return; }
      if (!query.valid) { count.textContent = "Invalid pattern"; dom.classList.add("nomatch"); return; }
      const sel = st.selection.main;
      let total = 0;
      let cur = 0;
      const cursor = query.getCursor(st);
      for (let r = cursor.next(); !r.done; r = cursor.next()) {
        total++;
        if (r.value.from === sel.from && r.value.to === sel.to) cur = total;
        if (total >= MAX_COUNT) break;
      }
      const plus = total >= MAX_COUNT ? "+" : "";
      if (!total) { count.textContent = "No results"; dom.classList.add("nomatch"); }
      else count.textContent = cur ? `${cur} of ${total}${plus}` : `${total}${plus} results`;
    }, 16);
  };

  const commit = (jump: boolean) => {
    const nq = new SearchQuery({
      search: input.value, caseSensitive: on(bCase), wholeWord: on(bWord), regexp: on(bRe),
    });
    if (!nq.eq(q)) {
      q = nq;
      view.dispatch({ effects: setSearchQuery.of(nq) });
    }
    if (jump && nq.valid && nq.search) {
      view.dispatch({ selection: { anchor: view.state.selection.main.from } });
      findNext(view);
    }
    updateCount();
  };
  const toggle = (b: HTMLElement) => { b.classList.toggle("on"); commit(true); };

  input.addEventListener("input", () => commit(true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(view); }
    else if (e.key === "Escape") { e.preventDefault(); closeSearchPanel(view); view.focus(); }
    else if (e.altKey && e.key.toLowerCase() === "c") { e.preventDefault(); toggle(bCase); }
    else if (e.altKey && e.key.toLowerCase() === "w") { e.preventDefault(); toggle(bWord); }
    else if (e.altKey && e.key.toLowerCase() === "r") { e.preventDefault(); toggle(bRe); }
  });
  bCase.onclick = () => toggle(bCase);
  bWord.onclick = () => toggle(bWord);
  bRe.onclick = () => toggle(bRe);
  bPrev.onclick = () => findPrevious(view);
  bNext.onclick = () => findNext(view);
  bClose.onclick = () => { closeSearchPanel(view); view.focus(); };

  return {
    dom,
    top: true,
    mount() {
      if (!quiet) { input.focus(); input.select(); }
      updateCount();
    },
    destroy() { clearTimeout(countTimer); },
    update(u: ViewUpdate) {
      const nq = getSearchQuery(u.state);
      const changed = !nq.eq(q);
      if (changed) { q = nq; sync(); }
      if (changed || u.docChanged || u.selectionSet) updateCount();
    },
  };
}

// ---------------------------------------------------------------- jump highlight
// Marks the line + match we jumped to (from search results / go-to-line) so it
// stays visible even when the editor does not have focus.

export const setJump = StateEffect.define<{ from: number; to: number } | null>();

export const jumpField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setJump)) continue;
      if (!e.value) { deco = Decoration.none; continue; }
      const { from, to } = e.value;
      const line = tr.state.doc.lineAt(from);
      const b = new RangeSetBuilder<Decoration>();
      b.add(line.from, line.from, Decoration.line({ class: "cm-jump-line" }));
      if (to > from) b.add(from, to, Decoration.mark({ class: "cm-jump-match" }));
      deco = b.finish();
    }
    if (tr.isUserEvent("select.pointer")) deco = Decoration.none;
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---------------------------------------------------------------- project-search hits
// Highlights every occurrence of the sidebar search term in the open file.

export const setResultQuery = StateEffect.define<SearchQuery | null>();

const resultQueryField = StateField.define<SearchQuery | null>({
  create: () => null,
  update(q, tr) {
    for (const e of tr.effects) if (e.is(setResultQuery)) q = e.value;
    return q;
  },
});

const hitMark = Decoration.mark({ class: "cm-result-hit" });

const resultHits = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.field(resultQueryField) !== u.state.field(resultQueryField)) {
        this.decorations = this.build(u.view);
      }
    }
    build(view: EditorView) {
      const q = view.state.field(resultQueryField);
      if (!q || !q.valid || !q.search) return Decoration.none;
      const b = new RangeSetBuilder<Decoration>();
      for (const { from, to } of view.visibleRanges) {
        const c = q.getCursor(view.state, from, to);
        for (let r = c.next(); !r.done; r = c.next()) if (r.value.to > r.value.from) b.add(r.value.from, r.value.to, hitMark);
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

export const resultHighlight = [resultQueryField, resultHits];

export const resultQueryOf = (s: EditorState) => s.field(resultQueryField, false) ?? null;
