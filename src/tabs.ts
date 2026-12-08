// Tabs: opening, loading, live reloading, activating and closing files.
import { invoke } from "@tauri-apps/api/core";
import { EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { getSearchQuery, searchPanelOpen, setSearchQuery } from "@codemirror/search";
import { app, relPath, type FileContent, type Loc, type Tab } from "./state";
import { clearEditor, extensions, jumpTo, liveState, view } from "./editor";
import { reopenFindPanel, resultQueryOf, setResultQuery } from "./find";
import { isMarkdown } from "./markdown";
import { renderCrumbs, renderMain, saveMdScroll, showAnchor, updateStatus } from "./views";
import { renderOutline } from "./outlineview";
import { updateTabGit } from "./gitstatus";
import { tree } from "./sidebar";
import { tabBarMenu, tabMenu } from "./contextmenus";
import { fileIcon, iconImg, UI } from "./icons";
import { noteClosed, recordNav, scheduleSave, touchRecent } from "./session";
import { onSetting, setting } from "./settings";
import { $, basename, dirname, el } from "./util";

export type OpenOpts = {
  pin?: boolean; line?: number; c0?: number; c1?: number; focus?: boolean; anchor?: string;
  /** Don't add the place we leave to the back/forward history (used by back/forward itself) */
  noHistory?: boolean;
};

/** Files above this many characters get no syntax highlighting (and no symbols). */
export const BIG_DOC = 3_000_000;

/**
 * Read the file of a tab and build its editor state. Returns false if a newer read of
 * the same tab finished first (the result is then dropped).
 */
async function loadTab(tab: Tab): Promise<boolean> {
  const seq = ++tab.loadSeq;
  let content: FileContent | undefined;
  let error: string | undefined;
  try {
    content = await invoke<FileContent>("read_file", { path: tab.path, force: !!tab.force });
  } catch (e) {
    error = String(e);
  }
  let state: EditorState | undefined;
  let lang: string | undefined;
  if (content?.kind === "text") {
    const text = content.content;
    const big = text.length > BIG_DOC;
    const desc = LanguageDescription.matchFilename(languages, tab.name);
    lang = desc?.name;
    let support: Extension | null = null;
    if (desc && !big) {
      try { support = await desc.load(); } catch { /* plain text */ }
    }
    state = EditorState.create({ doc: text, extensions: extensions(support, big) });
    content.content = ""; // the doc lives in the editor state now
  }
  if (seq !== tab.loadSeq) return false;

  // the views still show the previous version: make them pick up the new one
  if (app.shownTab === tab) app.shownTab = null;
  if (app.shownMd === tab) app.shownMd = null;
  Object.assign(tab, { content, error, state, lang, topPos: undefined, hunks: undefined });
  tab.version++;
  if (state && isMarkdown(tab.name) && !tab.md) {
    tab.md = { mode: setting("markdown.defaultView"), scroll: 0 };
  }
  if (state) updateTabGit(tab);
  return true;
}

/** Load a tab again, e.g. after "Open anyway". */
export async function forceLoad(t: Tab) {
  t.force = true;
  if (await loadTab(t) && app.active === t) activate(t);
}

/** Re-read a file that changed on disk, keeping cursor, scroll position and the find widget. */
export async function reloadTab(t: Tab) {
  if (needsLoad(t)) return; // restored tab that was never shown: it reads the new version when it is
  if (t.loading) await t.loading;
  const old = liveState(t);
  const shown = app.shownTab === t;
  const head = shown ? view.state.selection.main.head : (t.state?.selection.main.head ?? 0);
  const top = shown ? view.lineBlockAtHeight(view.scrollDOM.scrollTop).from : (t.topPos ?? 0);
  const findOpen = shown && searchPanelOpen(view.state);
  saveMdScroll(t);

  if (!(await loadTab(t)) || !app.tabs.includes(t)) return;
  if (t.state) {
    const len = t.state.doc.length;
    const effects: StateEffect<unknown>[] = [];
    if (old) {
      const fq = getSearchQuery(old);
      if (fq.search) effects.push(setSearchQuery.of(fq));
      const rq = resultQueryOf(old);
      if (rq) effects.push(setResultQuery.of(rq));
    }
    t.state = t.state.update({ selection: { anchor: Math.min(head, len) }, effects }).state;
    t.topPos = Math.min(top, len);
  }
  if (app.active === t) {
    renderMain(true);
    if (findOpen && app.shownTab === t) reopenFindPanel(view);
    renderCrumbs();
    renderOutline();
    updateStatus();
  }
}

/** Where the cursor and scroll position of a tab are right now. */
export function captureLoc(t: Tab): Loc {
  if (t.restore) return { ...t.restore, path: t.path }; // not loaded yet
  const loc: Loc = { path: t.path };
  const st = liveState(t);
  if (st) {
    const head = st.selection.main.head;
    const l = st.doc.lineAt(head);
    const topPos = app.shownTab === t ? view.lineBlockAtHeight(view.scrollDOM.scrollTop).from : (t.topPos ?? 0);
    Object.assign(loc, { line: l.number, col: head - l.from, top: st.doc.lineAt(Math.min(topPos, st.doc.length)).number });
  }
  if (t.md) {
    saveMdScroll(t);
    Object.assign(loc, { md: t.md.mode, mdScroll: t.md.scroll });
  }
  return loc;
}

/** Move the cursor and scroll position of a loaded tab to `loc` (the views pick it up on the next render). */
export function applyLoc(t: Tab, loc: Loc) {
  if (t.md && loc.md) {
    t.md.mode = loc.md;
    t.md.scroll = loc.mdScroll ?? 0;
    if (app.shownMd === t) app.shownMd = null; // render again at the new scroll position
  }
  const st = liveState(t);
  if (!st || loc.line == null) return;
  const doc = st.doc;
  const clamp = (n: number) => Math.max(1, Math.min(Math.round(n), doc.lines));
  const ln = doc.line(clamp(loc.line));
  const head = Math.min(ln.from + (loc.col ?? 0), ln.to);
  const top = doc.line(clamp(loc.top ?? loc.line)).from;
  if (app.shownTab === t) {
    view.dispatch({ selection: { anchor: head }, effects: EditorView.scrollIntoView(top, { y: "start" }) });
  } else {
    t.state = st.update({ selection: { anchor: head } }).state;
    t.topPos = top;
  }
}

/** A tab that was restored (or reopened) but not read yet. */
export const needsLoad = (t: Tab) => !t.loading && t.loadSeq === 0;

function startLoad(t: Tab) {
  t.loading = loadTab(t)
    .then((ok) => {
      if (ok && t.restore) applyLoc(t, t.restore);
      t.restore = undefined;
    })
    .finally(() => { t.loading = undefined; });
}

/** A tab for `loc` that reads its file only when it is first shown. */
export const lazyTab = (loc: Loc, preview: boolean): Tab =>
  ({ path: loc.path, name: basename(loc.path), preview, loadSeq: 0, version: 0, restore: loc });

let openSeq = 0;

export async function openFile(path: string, opts: OpenOpts = {}) {
  const seq = ++openSeq;
  let tab = app.tabs.find((t) => t.path === path);
  if (!tab) {
    tab = { path, name: basename(path), preview: !opts.pin && setting("tabs.preview"), loadSeq: 0, version: 0 };
    const pi = app.tabs.findIndex((t) => t.preview);
    if (pi >= 0 && tab.preview) {
      app.tabs[pi] = tab; // the new preview tab replaces the old one
    } else {
      // the active tab may already be gone (a replaced preview tab): then append
      const ai = app.active ? app.tabs.indexOf(app.active) : -1;
      app.tabs.splice(ai >= 0 ? ai + 1 : app.tabs.length, 0, tab);
    }
    startLoad(tab);
  } else {
    if (opts.pin) tab.preview = false;
    if (needsLoad(tab)) startLoad(tab);
  }
  if (tab.loading) {
    // a second open (e.g. the second half of a double-click) waits for the same load
    renderTabs();
    await tab.loading;
    if (seq !== openSeq) return; // superseded by a newer open
    if (!app.tabs.includes(tab)) return; // closed (or replaced) while loading
  }
  // jumping to a line in a markdown file means showing the source
  if (opts.line != null && tab.md) tab.md.mode = "source";
  // a jump within the shown file is a history step too
  if (opts.line != null && tab === app.active && !opts.noHistory) recordNav();
  activate(tab, opts.line == null, !opts.noHistory);
  if (tab.state && app.shownTab === tab) {
    view.dispatch({ effects: setResultQuery.of(opts.line != null ? app.resultQuery : null) });
    if (opts.line != null) jumpTo(opts.line, opts.c0, opts.c1, opts.focus ?? true);
  }
  if (opts.anchor) showAnchor(tab, opts.anchor);
}

/** Show `tab`. With `history`, the place we leave is added to the back/forward history. */
export function activate(tab: Tab | null, restore = true, history = true) {
  if (history && tab !== app.active) recordNav();
  app.active = tab;
  if (tab) {
    touchRecent(tab.path);
    if (needsLoad(tab)) {
      startLoad(tab);
      tab.loading!.then(() => { if (app.active === tab && app.tabs.includes(tab)) activate(tab, true, false); });
    }
  }
  renderTabs();
  renderCrumbs();
  renderMain(restore);
  tree.setActive(tab?.path ?? null);
  if (tab) tree.reveal(tab.path);
  updateStatus();
  renderOutline();
  scheduleSave();
}

/** Close several tabs at once, activating a single neighbour afterwards. */
export function closeTabs(list: Tab[]) {
  const closing = new Set(list);
  if (!closing.size) return;
  noteClosed(app.tabs.filter((t) => closing.has(t)).map(captureLoc));
  const a = app.active;
  let next = a;
  if (a && closing.has(a)) {
    const i = app.tabs.indexOf(a);
    next = app.tabs.slice(i + 1).find((t) => !closing.has(t))
      ?? app.tabs.slice(0, i).reverse().find((t) => !closing.has(t))
      ?? null;
  }
  app.tabs = app.tabs.filter((t) => !closing.has(t));
  if (app.shownTab && closing.has(app.shownTab)) {
    app.shownTab = null;
    clearEditor();
  }
  if (app.shownMd && closing.has(app.shownMd)) app.shownMd = null;
  // the closed tab is remembered for Ctrl+Shift+T, not for back/forward
  if (next !== a) activate(next, true, false);
  else renderTabs();
  scheduleSave();
}

export const closeTab = (t: Tab) => closeTabs([t]);

export function closeAllTabs() {
  app.tabs = [];
  app.active = null;
  app.shownTab = null;
  app.shownMd = null;
  clearEditor();
}

export function cycleTab(dir: number) {
  const n = app.tabs.length;
  if (!n) return;
  const i = app.active ? app.tabs.indexOf(app.active) : 0;
  activate(app.tabs[(i + dir + n) % n]);
}

// turning preview tabs off keeps the current preview tab open as a regular one
onSetting("tabs.preview", (on) => {
  if (on) return;
  for (const t of app.tabs) t.preview = false;
  renderTabs();
  scheduleSave();
});

export function keepOpen(t: Tab) {
  t.preview = false;
  renderTabs();
  scheduleSave();
}

// the tab bar is rebuilt on every click, so double-clicks are detected by timing
let lastTabClick: { tab: Tab | null; time: number } = { tab: null, time: 0 };
const bar = $("#tabbar");
bar.addEventListener("contextmenu", (e) => {
  if (e.target !== bar) return; // a tab has its own menu
  e.preventDefault();
  tabBarMenu(e.clientX, e.clientY);
});

export function renderTabs() {
  bar.replaceChildren();
  const names = new Map<string, number>();
  for (const t of app.tabs) names.set(t.name, (names.get(t.name) ?? 0) + 1);
  for (const t of app.tabs) {
    const d = el("div", "tab" + (t === app.active ? " active" : "") + (t.preview ? " preview" : ""));
    d.title = relPath(t.path) + (t.preview ? "\nPreview tab: double-click to keep open" : "");
    const g = app.gitFiles.get(t.path);
    d.append(iconImg(fileIcon(t.name)), el("span", "tab-name" + (g ? " git-" + g : ""), t.name));
    if ((names.get(t.name) ?? 0) > 1) d.append(el("span", "tab-hint", basename(dirname(t.path))));
    const x = el("span", "tab-close");
    x.innerHTML = UI.close;
    x.onclick = (e) => { e.stopPropagation(); closeTab(t); };
    d.append(x);
    d.onclick = () => {
      const now = performance.now();
      if (lastTabClick.tab === t && now - lastTabClick.time < 450) {
        t.preview = false;
        scheduleSave();
        lastTabClick = { tab: null, time: 0 };
      } else {
        lastTabClick = { tab: t, time: now };
      }
      activate(t);
    };
    d.onauxclick = (e) => { if (e.button === 1) closeTab(t); };
    d.oncontextmenu = (e) => { e.preventDefault(); tabMenu(t, e.clientX, e.clientY); };
    bar.append(d);
  }
  bar.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
