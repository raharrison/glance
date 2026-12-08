// The single CodeMirror view. Each text tab owns an EditorState that is swapped in when shown.
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, drawSelection,
} from "@codemirror/view";
import { EditorState, Compartment, Prec, type Extension, type StateEffect } from "@codemirror/state";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter, foldKeymap } from "@codemirror/language";
import { search, searchKeymap, highlightSelectionMatches, gotoLine } from "@codemirror/search";
import { defaultKeymap } from "@codemirror/commands";
import { oneDark } from "@codemirror/theme-one-dark";
import { createFindPanel, jumpField, setJump, resultHighlight, resultQueryOf, setResultQuery } from "./find";
import { gitGutter } from "./gitgutter";
import { app, type Tab } from "./state";
import { onSetting, setSetting, setting } from "./settings";
import { $, el } from "./util";
import { UI } from "./icons";

const editorTheme = Prec.highest(EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.6" },
  "&.cm-focused": { outline: "none" },
  ".cm-gutters": { borderRight: "none", backgroundColor: "var(--bg)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "40px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#c8ccd4" },
  ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.035)" },
  ".cm-searchMatch": { backgroundColor: "rgba(229,192,123,0.22)", outline: "1px solid rgba(229,192,123,0.45)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(255,150,50,0.28)", outline: "1px solid #ff9632" },
  ".cm-selectionMatch": { backgroundColor: "rgba(97,175,239,0.18)" },
  ".cm-jump-line": { backgroundColor: "rgba(97,175,239,0.12)", boxShadow: "inset 2px 0 0 #61afef" },
  ".cm-jump-match": { backgroundColor: "rgba(255,150,50,0.28)", outline: "1px solid #ff9632", borderRadius: "2px" },
  ".cm-result-hit": { backgroundColor: "rgba(229,192,123,0.2)", borderRadius: "2px" },
  ".cm-panels": { backgroundColor: "transparent", border: "none" },
}, { dark: true }));

const wrapComp = new Compartment();
export let wrapOn = setting("editor.wordWrap");
const wrapExt = () => (wrapOn ? EditorView.lineWrapping : []);

let onSelection = () => {};
/** Called whenever the selection of the shown document changes. */
export function onEditorSelection(fn: () => void) { onSelection = fn; }

// shared by every state: building them once keeps tab creation cheap
const common: Extension[] = [
  lineNumbers(),
  gitGutter,
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  foldGutter({
    markerDOM: (open) => {
      const s = el("span", "fold-marker" + (open ? " open" : ""));
      s.innerHTML = UI.chevron;
      return s;
    },
  }),
  drawSelection(),
  EditorState.readOnly.of(true),
  bracketMatching(),
  highlightActiveLine(),
  search({
    top: true,
    createPanel: createFindPanel,
    scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: "center" }),
  }),
  jumpField,
  resultHighlight,
  keymap.of([{ key: "Mod-g", run: gotoLine }, ...searchKeymap, ...foldKeymap, ...defaultKeymap]),
  oneDark,
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  editorTheme,
  EditorView.updateListener.of((u) => { if (u.selectionSet) onSelection(); }),
];

/** Extensions for a document; `big` turns off the costlier extras. */
export function extensions(lang: Extension | null, big: boolean): Extension[] {
  return [common, big ? [] : highlightSelectionMatches(), wrapComp.of(wrapExt()), lang ?? []];
}

export const view = new EditorView({ parent: $("#editor"), state: EditorState.create({ extensions: extensions(null, false) }) });
const blank = view.state;

/** Put a tab's state into the view, bringing view-wide settings up to date. */
export function showState(state: EditorState) {
  view.setState(state);
  const effects: StateEffect<unknown>[] = [wrapComp.reconfigure(wrapExt())];
  // project-search highlights from an older search term
  const q = resultQueryOf(state);
  if (q && q !== app.resultQuery) effects.push(setResultQuery.of(app.resultQuery));
  view.dispatch({ effects });
}

/** Drop the shown document (so a closed tab's text can be freed). */
export function clearEditor() {
  view.setState(blank);
}

export const setWrap = (on: boolean) => setSetting("editor.wordWrap", on);

onSetting("editor.wordWrap", (on) => {
  wrapOn = on;
  view.dispatch({ effects: wrapComp.reconfigure(wrapExt()) });
});

/** The tab is in the editor (not in markdown preview, image view, ...). */
export const isShown = (t: Tab | null): t is Tab => !!t && app.shownTab === t;

/** Current state of a text tab, wherever it lives. */
export const liveState = (t: Tab) => (app.shownTab === t ? view.state : t.state);

/** Select `c0..c1` on `line` (1-based) of the shown document, scroll it to the centre and mark it. */
export function jumpTo(line: number, c0 = 0, c1 = c0, focus = true) {
  const doc = view.state.doc;
  const ln = doc.line(Math.max(1, Math.min(line, doc.lines)));
  const a = Math.min(ln.from + c0, ln.to);
  const b = Math.min(ln.from + c1, ln.to);
  view.dispatch({
    selection: { anchor: a, head: b },
    effects: [EditorView.scrollIntoView(a, { y: "center" }), setJump.of({ from: a, to: b })],
  });
  if (focus) view.focus();
}

/** Line (1-based) and column of the cursor in the shown document. */
export function cursorPos() {
  const head = view.state.selection.main.head;
  const l = view.state.doc.lineAt(head);
  return { line: l.number, col: head - l.from + 1 };
}
