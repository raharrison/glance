// The single CodeMirror view. Each text tab owns an EditorState that is swapped in when shown.
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, highlightWhitespace, drawSelection,
} from "@codemirror/view";
import { EditorState, Compartment, Prec, type Extension, type StateEffect } from "@codemirror/state";
import { lineOffset } from "./lineoffset";
import { syntaxHighlighting, bracketMatching, foldGutter, foldKeymap } from "@codemirror/language";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { defaultKeymap } from "@codemirror/commands";
import { createFindPanel, jumpField, setJump, resultHighlight, resultQueryOf, setResultQuery } from "./find";
import { gitGutter } from "./gitgutter";
import { bookmarkGutter } from "./bookmarkgutter";
import { blameField } from "./gitblame";
import { indentGuides } from "./indentguides";
import { defLinks } from "./deflink";
import { stickyScroll } from "./sticky";
import { showMinimap } from "@replit/codemirror-minimap";
import { codeHighlighter, isDarkTheme, onThemeChange } from "./theme";
import { app, type Tab } from "./state";
import { onSetting, setSetting, setting, type SettingKey } from "./settings";
import { $, el } from "./util";
import { UI } from "./icons";

/** Documents above this many characters get no minimap */
const BIG_MINIMAP = 2_000_000;

// every colour is a CSS variable of the current theme (style.css), fonts come from settings (applyFont)
const editorTheme = Prec.highest(EditorView.theme({
  "&": { height: "100%", fontSize: "var(--editor-size, 13px)", color: "var(--fg)", backgroundColor: "var(--bg)" },
  ".cm-content": { caretColor: "var(--ed-cursor)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ed-cursor)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--ed-selection)" },
  "&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket": { backgroundColor: "var(--ed-bracket)" },
  ".cm-tooltip": { border: "none", backgroundColor: "var(--bg-widget)", color: "var(--fg)" },
  ".cm-scroller": { fontFamily: "var(--editor-font, var(--mono))", lineHeight: "var(--editor-line-height, 1.6)" },
  "&.cm-focused": { outline: "none" },
  ".cm-gutters": { borderRight: "none", backgroundColor: "var(--bg)", color: "var(--ed-gutter)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "40px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ed-gutter-active)" },
  ".cm-activeLine": { backgroundColor: "var(--ed-active-line)" },
  ".cm-searchMatch": { backgroundColor: "rgba(229,192,123,0.22)", outline: "1px solid rgba(229,192,123,0.45)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(255,150,50,0.28)", outline: "1px solid #ff9632" },
  ".cm-selectionMatch": { backgroundColor: "rgba(var(--accent-rgb), 0.18)" },
  ".cm-jump-line": { backgroundColor: "rgba(var(--accent-rgb), 0.12)", boxShadow: "inset 2px 0 0 var(--accent)" },
  ".cm-jump-match": { backgroundColor: "rgba(255,150,50,0.28)", outline: "1px solid #ff9632", borderRadius: "2px" },
  ".cm-result-hit": { backgroundColor: "rgba(229,192,123,0.2)", borderRadius: "2px" },
  ".cm-panels": { backgroundColor: "transparent", border: "none" },
}));

export let wrapOn = setting("editor.wordWrap");

/** Extensions that follow settings. They live in each state (a compartment), brought up to date when shown.
 *  Built once per settings change: reusing the same instances keeps a tab switch from rebuilding plugins. */
const prefsComp = new Compartment();
const lineNumbersExt = lineNumbers({ formatNumber: (n, state) => String(n + state.facet(lineOffset)) });
const whitespaceExt = highlightWhitespace();
/** Overview of the whole file at the right edge; left out for files too big to draw quickly */
const minimapExt = showMinimap.compute(["doc"], (state) => state.doc.length > BIG_MINIMAP ? null : {
  create: () => ({ dom: document.createElement("div") }),
  displayText: "blocks",
  showOverlay: "always",
});
// the cursor of a read-only view: hidden (its layer not drawn), steady or blinking
const cursorExts = {
  hidden: [drawSelection({ cursorBlinkRate: 0 }), EditorView.theme({ ".cm-cursorLayer": { display: "none" } })],
  steady: drawSelection({ cursorBlinkRate: 0 }),
  blink: drawSelection(),
};
const buildPrefs = (): Extension => [
  cursorExts[setting("editor.cursor")],
  EditorView.darkTheme.of(isDarkTheme()),
  wrapOn ? EditorView.lineWrapping : [],
  EditorState.tabSize.of(setting("editor.tabSize")),
  setting("editor.lineNumbers") ? lineNumbersExt : [],
  setting("editor.indentGuides") ? indentGuides : [],
  setting("editor.renderWhitespace") ? whitespaceExt : [],
  setting("editor.stickyScroll") ? stickyScroll(setting("editor.stickyScrollMaxLines")) : [],
  setting("editor.minimap") ? minimapExt : [],
];
let prefs = buildPrefs();
const prefKeys: SettingKey[] = [
  "editor.wordWrap", "editor.tabSize", "editor.lineNumbers", "editor.indentGuides", "editor.renderWhitespace",
  "editor.stickyScroll", "editor.stickyScrollMaxLines", "editor.minimap", "editor.cursor",
];

let onSelection = () => {};
/** Called whenever the selection of the shown document changes. */
export function onEditorSelection(fn: () => void) { onSelection = fn; }

// shared by every state: building them once keeps tab creation cheap
const common: Extension[] = [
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
  blameField,
  defLinks,
  // (keys of the app's commands, such as Ctrl+G and Ctrl+F, never get here: commands.ts takes them first)
  keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap]),
  syntaxHighlighting(codeHighlighter),
  editorTheme,
  EditorView.updateListener.of((u) => { if (u.selectionSet) onSelection(); }),
];

/** Holds the inline diff of a document (gitstatus.ts), empty when there is none */
export const diffComp = new Compartment();

/** Extensions for a document; `big` turns off the costlier extras; `diff` is the inline diff, if any;
 *  `offset` numbers the lines from offset + 1 (a page of a large file). */
export function extensions(lang: Extension | null, big: boolean, diff: Extension = [], offset = 0): Extension[] {
  return [
    // first, so its gutter is the leftmost one
    bookmarkGutter,
    prefsComp.of(prefs), common, big ? [] : highlightSelectionMatches(), lang ?? [], diffComp.of(diff),
    offset ? lineOffset.of(offset) : [],
  ];
}

export const view = new EditorView({ parent: $("#editor"), state: EditorState.create({ extensions: extensions(null, false) }) });
const blank = view.state;

/** Put a tab's state into the view, bringing view-wide settings up to date. */
export function showState(state: EditorState) {
  view.setState(state);
  const effects: StateEffect<unknown>[] = [];
  // states made or last shown before a settings change still have the old extensions
  if (prefsComp.get(state) !== prefs) effects.push(prefsComp.reconfigure(prefs));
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

onSetting("editor.wordWrap", (on) => { wrapOn = on; });
function rebuildPrefs() {
  prefs = buildPrefs();
  view.dispatch({ effects: prefsComp.reconfigure(prefs) });
}
for (const k of prefKeys) onSetting(k, rebuildPrefs);
// light / dark can change without the setting changing (theme "system")
onThemeChange(rebuildPrefs);

// ------------------------------------------------------------------ fonts

const root = document.documentElement.style;

/** A font setting as a CSS font-family list: a plain name is quoted, a list is used as it is. */
const fontList = (v: string, fallback: string) => {
  v = v.trim();
  if (!v) return null;
  return `${/[,"']/.test(v) ? v : `"${v}"`}, ${fallback}`;
};

function setVar(name: string, value: string | null) {
  if (value == null) root.removeProperty(name);
  else root.setProperty(name, value);
}

function applyFont() {
  setVar("--editor-font", fontList(setting("editor.fontFamily"), "var(--mono)"));
  setVar("--editor-size", `${setting("editor.fontSize")}px`);
  setVar("--editor-line-height", String(setting("editor.lineHeight")));
  setVar("--ui", fontList(setting("ui.fontFamily"), "var(--ui-default)"));
  view.requestMeasure();
}
applyFont();
for (const k of ["editor.fontFamily", "editor.fontSize", "editor.lineHeight", "ui.fontFamily"] as const) onSetting(k, applyFont);

/** The tab is in the editor (not in markdown preview, image view, ...). */
export const isShown = (t: Tab | null): t is Tab => !!t && app.shownTab === t;

/** Current state of a text tab, wherever it lives. */
export const liveState = (t: Tab) => (app.shownTab === t ? view.state : t.state);

/** Apply effects to a tab's state, wherever it lives. */
export function dispatchTab(t: Tab, effects: StateEffect<unknown> | StateEffect<unknown>[]) {
  if (app.shownTab === t) view.dispatch({ effects });
  else if (t.state) t.state = t.state.update({ effects }).state;
}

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
  return { line: l.number + view.state.facet(lineOffset), col: head - l.from + 1 };
}
