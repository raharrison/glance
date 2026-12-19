// Tabs: opening, loading, live reloading, activating and closing files.
import { invoke } from "@tauri-apps/api/core";
import { EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { languageOfFile } from "./languages";
import { getSearchQuery, searchPanelOpen, setSearchQuery } from "@codemirror/search";
import { app, diskPath, gitCode, onDisk, relPath, type FileContent, type Loc, type Tab } from "./state";
import { clearEditor, extensions, jumpTo, liveState, view } from "./editor";
import { reopenFindPanel, resultQueryOf, setResultQuery } from "./find";
import { MODE_SETTING, richKind } from "./rich";
import { lineOffsetOf, pageCount, pageOfLine, readIndex, readPage, type PageIndex, type Paging } from "./pager";
import { renderCrumbs, renderMain, saveRichScroll, showAnchor, updateStatus } from "./views";
import { renderOutline } from "./outlineview";
import { diffBase, diffExtension, ensureBlame, ensureTabGit, loadMerge, updateTabGit } from "./gitstatus";
import { renderGitView } from "./gitview";
import { commitTitle, gitShow, shortSha, type Commit } from "./git";
import { tree } from "./sidebar";
import { tabBarMenu, tabMenu } from "./contextmenus";
import { fileIcon, iconImg, UI } from "./icons";
import { noteClosed, recordNav, scheduleSave, touchRecent } from "./session";
import { renderBookmarks, syncTab } from "./bookmarks";
import { onSetting, setting } from "./settings";
import { logView, looksLikeLog } from "./logview";
import { isLogFile } from "./follow";
import { entryPath } from "./archiveview";
import { $, basename, dirname, el } from "./util";

export type OpenOpts = {
  /** Keep the tab open (not a preview tab); this is not pinning (Tab.pinned) */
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
  const rev = tab.rev;
  // what the inline diff compares with, if there is one
  const baseP = diffBase(tab).catch(() => null);
  let content: FileContent | undefined;
  let error: string | undefined;
  try {
    content = rev
      ? await gitShow(tab.path, rev.sha, rev.path)
      : tab.entry
      ? await invoke<FileContent>("archive_read", { path: tab.entry.archive, name: tab.entry.name, force: !!tab.force })
      // files with a rendered view are read whole up to a larger size: the view needs all of the text
      : await invoke<FileContent>("read_file", { path: tab.path, force: !!tab.force, whole: !!richKind(tab.name) });
  } catch (e) {
    error = String(e);
  }
  // too big to read at once: a page of it (only of a file on disk)
  let paging: Paging | undefined;
  if (content?.kind === "large" && !content.binary && onDisk(tab)) {
    try {
      // a followed file grows at the end: only its end is read again (not when it got shorter)
      const index = await readIndex(tab.path, tab.follow ? tab.page?.index : undefined);
      const n = Math.max(0, Math.min(pageCount(index) - 1, wantedPage(tab, index)));
      const text = await readPage(tab.path, index, n);
      paging = { index, n };
      content = { kind: "text", content: text, size: content.size, lossy: false, encoding: "UTF-8" };
    } catch (e) {
      [content, error] = [undefined, String(e)];
    }
  }
  tab.pageWant = undefined;
  let state: EditorState | undefined;
  let lang: string | undefined;
  let log: Tab["log"];
  let base: string | null = null;
  if (content?.kind === "text") {
    const text = content.content;
    const big = text.length > BIG_DOC;
    const desc = languageOfFile(tab.name);
    lang = desc?.name;
    let support: Extension | null = null;
    if (desc && !big) {
      try { support = await desc.load(); } catch { /* plain text */ }
    }
    // (a table with a column of times or levels is not a log)
    if (!desc && !richKind(tab.name)) {
      const levels = isLogFile(tab.name) || looksLikeLog(text);
      log = { levels, codes: text.includes("\x1b"), mode: tab.log?.mode ?? setting("log.defaultView") };
      support = logView(log);
      if (levels) lang = "Log";
    }
    base = await baseP;
    if (big && tab.diff) tab.diff = false; // too large to compare
    if (big) base = null;
    if (base != null) await loadMerge();
    const diff = base != null ? diffExtension(base, !!rev) : [];
    const offset = paging ? paging.index.lines[paging.n] - 1 : 0;
    state = EditorState.create({ doc: text, extensions: extensions(support, big, diff, offset) });
    content.content = ""; // the doc lives in the editor state now
  }
  if (seq !== tab.loadSeq) return false;

  // the views still show the previous version: make them pick up the new one
  if (app.shownTab === tab) app.shownTab = null;
  if (app.shownRich === tab) app.shownRich = null;
  Object.assign(tab, { content, error, state, lang, log, topPos: undefined, hunks: undefined, page: paging });
  tab.version++;
  const kind = state && !tab.rich ? richKind(tab.name) : null;
  if (kind) {
    // the changes of a commit only show in the source
    tab.rich = { kind, mode: base != null ? "source" : setting(MODE_SETTING[kind]), scroll: 0 };
  }
  if (state) {
    updateTabGit(tab);
    syncTab(tab);
  }
  return true;
}

/** The page of a large file to read: the one asked for, the last when following the file, the one
 *  shown, or the one a restored position is on. */
function wantedPage(tab: Tab, index: PageIndex): number {
  if (tab.pageWant != null) return tab.pageWant;
  if (tab.follow) return pageCount(index) - 1;
  if (tab.page) return tab.page.n;
  return tab.restore?.line != null ? pageOfLine(index, tab.restore.line) : 0;
}

/** The page read in flight per tab, and a count of the pages asked for */
const pageLoads = new WeakMap<Tab, Promise<boolean>>();
const pageAsks = new WeakMap<Tab, number>();

/**
 * Read page `n` of a paged tab. One page is read at a time per tab; asking again meanwhile only
 * changes which page is read next (F4 held down over the results in a big file must not start a
 * 2 MB read for every step, they would all run at once). False if the read failed, or a newer
 * request took over.
 */
async function loadPage(t: Tab, n: number): Promise<boolean> {
  const my = (pageAsks.get(t) ?? 0) + 1;
  pageAsks.set(t, my);
  for (let p = pageLoads.get(t); p; p = pageLoads.get(t)) {
    await p;
    if (pageAsks.get(t) !== my) return false;
  }
  // set now: a read that finished meanwhile cleared what was asked for before it
  t.pageWant = n;
  const load = loadTab(t);
  pageLoads.set(t, load);
  try {
    return (await load) && pageAsks.get(t) === my;
  } finally {
    if (pageLoads.get(t) === load) pageLoads.delete(t);
  }
}

/** Show page `n` of a paged tab, at its top. */
export async function showPage(t: Tab, n: number) {
  if (!t.page || n < 0 || n >= pageCount(t.page.index) || n === t.page.n) return;
  if (app.active === t) recordNav();
  if (!(await loadPage(t, n)) || !app.tabs.includes(t)) return;
  if (app.active === t) {
    renderMain(true);
    renderCrumbs();
    renderOutline();
    updateStatus();
  }
}

/** Load a tab again, e.g. after "Open anyway". */
export async function forceLoad(t: Tab) {
  t.force = true;
  if (!(await loadTab(t))) return;
  restorePlace(t);
  if (app.active === t) activate(t);
}

/** Files that grow to this size are read again whole rather than added to (and are then paged) */
const APPEND_MAX = 10 * 1024 * 1024;
/** Bytes compared at the start of a file to tell that it only grew */
const HEAD_CHECK = 4096;

/** Bytes of `b` up to the last whole UTF-8 character (a write can stop part way through one). */
function wholeChars(b: Uint8Array): number {
  const i = b.length;
  // step back over continuation bytes to the lead byte of the last character
  let k = i - 1;
  while (k >= 0 && i - k <= 4 && (b[k] & 0xc0) === 0x80) k--;
  if (k < 0) return i;
  const lead = b[k];
  const need = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return i - k < need ? k : i;
}

/** Text of UTF-8 bytes, null if they are not valid UTF-8 */
function utf8(b: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
  } catch {
    return null;
  }
}

/**
 * Add what was written to the end of a tab's file since it was read, if that is all that happened:
 * the file is longer and starts as before. Much cheaper than reading a followed log again every
 * second. Returns null when the file has to be read again (it shrank, was rewritten, is not plain
 * UTF-8, or the tab is paged, compared or rendered), true when text was added, false when there was
 * nothing to add yet.
 */
async function tryAppend(t: Tab, atEnd: boolean): Promise<boolean | null> {
  const c = t.content;
  const st0 = liveState(t);
  if (!st0 || t.page || !onDisk(t) || t.rich || t.diff || c?.kind !== "text" || c.encoding !== "UTF-8" || c.lossy) return null;
  const old = c.size;
  let size: number;
  try {
    [size] = await invoke<[number, number]>("file_stamp", { path: t.path });
  } catch {
    return null;
  }
  // (same size: changed in place)
  if (size <= old || size > APPEND_MAX) return null;
  let head: Uint8Array;
  let tail: Uint8Array;
  try {
    const read = (offset: number, len: number) =>
      invoke<ArrayBuffer>("read_bytes", { path: t.path, offset, len }).then((b) => new Uint8Array(b));
    [head, tail] = await Promise.all([read(0, Math.min(old, HEAD_CHECK)), read(old, size - old)]);
  } catch {
    return null;
  }
  // the start is unchanged (the document has no byte order mark and "\n" for every line break)
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) head = head.subarray(3);
  const start = utf8(head.subarray(0, wholeChars(head)))?.replace(/\r$/, "").replace(/\r\n?/g, "\n");
  if (start == null || st0.doc.sliceString(0, start.length) !== start) return null;
  // hold back a character that is not all there yet, and a "\r" that may be half of a "\r\n"
  let n = wholeChars(tail);
  if (n && tail[n - 1] === 0x0d) n--;
  const text = utf8(tail.subarray(0, n));
  if (text == null) return null;
  // another reload got there first
  const st = liveState(t);
  if (t.content !== c || c.size !== old || !st || st.doc !== st0.doc || !app.tabs.includes(t)) return false;
  if (!n) return false;
  const insert = st.toText(text);
  const len = st.doc.length;
  // crossing the size that turns highlighting off: read again, to get the plain setup
  if (len <= BIG_DOC && len + insert.length > BIG_DOC) return null;
  c.size = old + n;
  if (t.log && text.includes("\x1b")) t.log.codes = true;
  const end = len + insert.length;
  const spec = { changes: { from: len, insert }, selection: t.follow ? { anchor: end } : undefined };
  if (app.shownTab === t) {
    view.dispatch({ ...spec, effects: atEnd ? EditorView.scrollIntoView(end, { y: "end" }) : [] });
  } else {
    t.state = st.update(spec).state;
    if (atEnd) t.topPos = t.state.doc.line(Math.max(1, t.state.doc.lines - 60)).from;
  }
  t.version++;
  updateTabGit(t);
  syncTab(t);
  return true;
}

/** Put a tab that could not be read for a while (see reloadTab) back where it was, once it has text again. */
function restorePlace(t: Tab) {
  if (!t.state || !t.restore) return;
  const loc = t.restore;
  t.restore = undefined;
  applyLoc(t, loc);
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
  // the end was in view, or the tab follows the file: keep the end in view, like a terminal
  const sc = view.scrollDOM;
  const atEnd = !!t.follow || (shown && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4);
  // a large file at the end of its last page: the new last page (the file may have grown pages)
  if (atEnd && t.page && t.page.n === pageCount(t.page.index) - 1) t.pageWant = Number.MAX_SAFE_INTEGER;
  saveRichScroll(t);

  // grown at the end (a log being written): only the new part is read and added
  const appended = await tryAppend(t, atEnd);
  if (appended !== null) {
    if (appended && app.active === t && app.tabs.includes(t)) {
      renderCrumbs();
      renderOutline();
      updateStatus();
      ensureBlame(t);
    }
    return;
  }

  const place = t.restore || liveState(t) ? captureLoc(t) : undefined;
  if (!(await loadTab(t)) || !app.tabs.includes(t)) return;
  // a file caught half written (an archive being built, say) can't be read: the place is kept for when it can
  if (t.error) t.restore = place;
  if (t.state) {
    const len = t.state.doc.length;
    const effects: StateEffect<unknown>[] = [];
    if (old) {
      const fq = getSearchQuery(old);
      if (fq.search) effects.push(setSearchQuery.of(fq));
      const rq = resultQueryOf(old);
      if (rq) effects.push(setResultQuery.of(rq));
    }
    t.state = t.state.update({ selection: { anchor: t.follow ? len : Math.min(head, len) }, effects }).state;
    const doc = t.state.doc;
    t.topPos = atEnd ? doc.line(Math.max(1, doc.lines - 60)).from : Math.min(top, len);
    if (atEnd) t.restore = undefined;
    restorePlace(t);
  }
  if (app.active === t) {
    renderMain(true);
    if (atEnd && app.shownTab === t) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: "end" }) });
    if (findOpen && app.shownTab === t) reopenFindPanel(view);
    renderCrumbs();
    renderOutline();
    updateStatus();
    ensureBlame(t);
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
    // whole-file lines (a page of a large file starts part way in)
    const off = lineOffsetOf(t);
    Object.assign(loc, { line: l.number + off, col: head - l.from, top: st.doc.lineAt(Math.min(topPos, st.doc.length)).number + off });
  }
  if (t.rich) {
    saveRichScroll(t);
    Object.assign(loc, { md: t.rich.mode, mdScroll: t.rich.scroll });
  }
  return loc;
}

/** Move the cursor and scroll position of a loaded tab to `loc` (the views pick it up on the next render). */
export function applyLoc(t: Tab, loc: Loc) {
  if (t.rich && loc.md) {
    t.rich.mode = loc.md;
    t.rich.scroll = loc.mdScroll ?? 0;
    if (app.shownRich === t) app.shownRich = null; // render again at the new scroll position
  }
  const st = liveState(t);
  if (!st || loc.line == null) return;
  // a large file: the place may be on another page
  if (t.page) {
    const n = pageOfLine(t.page.index, loc.line);
    if (n !== t.page.n) {
      loadPage(t, n).then((ok) => {
        if (!ok || !app.tabs.includes(t)) return;
        applyLoc(t, loc);
        if (app.active === t) { renderMain(); renderCrumbs(); renderOutline(); updateStatus(); }
      });
      return;
    }
  }
  const off = lineOffsetOf(t);
  const doc = st.doc;
  const clamp = (n: number) => Math.max(1, Math.min(Math.round(n - off), doc.lines));
  const ln = doc.line(clamp(loc.line));
  // (a session file edited by hand may hold any number)
  const head = Math.max(ln.from, Math.min(ln.from + Math.round(loc.col ?? 0), ln.to));
  const top = doc.line(clamp(loc.top ?? loc.line)).from;
  if (app.shownTab === t) {
    view.dispatch({ selection: { anchor: head }, effects: EditorView.scrollIntoView(top, { y: "start" }) });
  } else {
    t.state = st.update({ selection: { anchor: head } }).state;
    t.topPos = top;
  }
}

/** Start loading the highlighter for a file early (languages cache their loading), e.g. for the tab a
 *  restored session is about to show. */
export function preloadLanguage(name: string) {
  languageOfFile(name)?.load().catch(() => {});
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
export const lazyTab = (loc: Loc, preview: boolean, pinned = false): Tab =>
  ({ path: loc.path, name: basename(loc.path), preview: preview && !pinned, pinned, loadSeq: 0, version: 0, restore: loc });

/** How many tabs are pinned (they come first). */
const pinnedCount = () => app.tabs.filter((t) => t.pinned).length;

let openSeq = 0;

/** A new tab, put after the active one (or in place of the preview tab). */
function newTab(path: string, pin: boolean | undefined, from: Pick<Tab, "rev" | "entry"> = {}): Tab {
  const tab: Tab = { path, name: basename(path), preview: !pin && setting("tabs.preview"), loadSeq: 0, version: 0, ...from };
  const pi = app.tabs.findIndex((t) => t.preview);
  if (pi >= 0 && tab.preview) {
    app.tabs[pi] = tab; // the new preview tab replaces the old one
  } else {
    // the active tab may already be gone (a replaced preview tab): then append; never among the pinned tabs
    const ai = app.active ? app.tabs.indexOf(app.active) : -1;
    app.tabs.splice(Math.max(ai >= 0 ? ai + 1 : app.tabs.length, pinnedCount()), 0, tab);
  }
  startLoad(tab);
  return tab;
}

/** The tab of the file `path` on disk (not of one of its versions). */
export const fileTab = (path: string) => app.tabs.find((t) => t.path === path && onDisk(t));

/** Open the file as it was in commit `rev`, with what the commit changed in it. */
export async function openRevision(path: string, rev: Commit, opts: { pin?: boolean } = {}) {
  const tab = app.tabs.find((t) => t.path === path && t.rev?.sha === rev.sha);
  await showTab(tab ?? newTab(path, opts.pin, { rev }), opts.pin);
}

/** Open the file `name` (as the archive names it) inside the zip archive at `archive`. */
export async function openEntry(archive: string, name: string, opts: { pin?: boolean; anchor?: string } = {}) {
  // the list stays open next to what is opened from it, rather than being replaced as a preview tab
  const list = fileTab(archive);
  if (list) list.preview = false;
  // (by path: a link has forward slashes where the archive may have backslashes)
  const path = `${archive}/${entryPath(name)}`;
  let tab = app.tabs.find((t) => t.entry?.archive === archive && t.path === path);
  tab ??= newTab(path, opts.pin, { entry: { archive, name } });
  if ((await showTab(tab, opts.pin)) && opts.anchor) showAnchor(tab, opts.anchor);
}

/** Show a tab that is not a file on disk once it has loaded; false if another was opened meanwhile. */
async function showTab(tab: Tab, pin?: boolean): Promise<boolean> {
  const seq = ++openSeq;
  if (pin) tab.preview = false;
  if (tab.loading) {
    renderTabs();
    await tab.loading;
    if (seq !== openSeq || !app.tabs.includes(tab)) return false;
  }
  activate(tab);
  return true;
}

export async function openFile(path: string, opts: OpenOpts = {}) {
  const seq = ++openSeq;
  let tab = fileTab(path);
  if (!tab) {
    tab = newTab(path, opts.pin);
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
  // jumping to a line of a file with a rendered view means showing the source
  if (opts.line != null && tab.rich) tab.rich.mode = "source";
  // a jump within the shown file is a history step too
  if (opts.line != null && tab === app.active && !opts.noHistory) recordNav();
  // a large file: the line (of the whole file) may be on another page
  let line = opts.line;
  if (line != null && tab.page) {
    const n = pageOfLine(tab.page.index, line);
    if (n !== tab.page.n) {
      if (!(await loadPage(tab, n)) || seq !== openSeq || !app.tabs.includes(tab)) return;
    }
    line -= lineOffsetOf(tab);
  }
  activate(tab, line == null, !opts.noHistory);
  if (tab.state && app.shownTab === tab) {
    view.dispatch({ effects: setResultQuery.of(line != null ? app.resultQuery : null) });
    if (line != null) jumpTo(line, opts.c0, opts.c1, opts.focus ?? true);
  }
  if (opts.anchor) showAnchor(tab, opts.anchor);
}

/** Hidden tabs keep their editor state while they are among this many most recently shown tabs */
const KEEP_TABS = 10;
/** and while the text of those kept adds up to at most this many characters */
const KEEP_CHARS = 20_000_000;
/** The most recently shown tabs are kept whatever their size */
const KEEP_RECENT = 3;
/** When each tab was last shown (a counter) */
const shownAt = new WeakMap<Tab, number>();
let shownClock = 0;

/** Let go of the editor state of tabs not shown for a while: they read their file again (and go back
 *  to where they were) when next shown, as restored tabs do. Memory otherwise grows with every file
 *  opened. Pinned and followed tabs are kept. */
function unloadOldTabs() {
  const loaded = app.tabs
    .filter((t) => t.state && t !== app.active && t !== app.shownTab && t !== app.shownRich && !t.loading && !t.pinned && !t.follow)
    .sort((a, b) => (shownAt.get(b) ?? 0) - (shownAt.get(a) ?? 0));
  let chars = 0;
  loaded.forEach((t, i) => {
    chars += t.state!.doc.length;
    // the last few are always kept, whatever their size (switching between big files stays quick);
    // (the active tab is one of the kept ones)
    if (i < KEEP_RECENT - 1 || (i < KEEP_TABS - 1 && chars <= KEEP_CHARS)) return;
    t.restore = captureLoc(t);
    // loadSeq 0: needsLoad, and a reload still in flight drops what it read
    Object.assign(t, { state: undefined, content: undefined, hunks: undefined, topPos: undefined, page: undefined, blameKey: undefined, loadSeq: 0 });
  });
}

/** Show `tab`. With `history`, the place we leave is added to the back/forward history. */
export function activate(tab: Tab | null, restore = true, history = true) {
  if (history && tab !== app.active) recordNav();
  app.active = tab;
  if (tab) shownAt.set(tab, ++shownClock);
  if (tab) {
    if (onDisk(tab)) touchRecent(tab.path);
    if (needsLoad(tab)) {
      startLoad(tab);
      tab.loading!.then(() => { if (app.active === tab && app.tabs.includes(tab)) activate(tab, true, false); });
    }
  }
  renderTabs();
  renderCrumbs();
  renderMain(restore);
  tree.setActive(tab ? diskPath(tab) : null);
  if (tab) tree.reveal(diskPath(tab));
  updateStatus();
  renderOutline();
  renderGitView();
  renderBookmarks();
  ensureBlame(tab);
  ensureTabGit(tab);
  unloadOldTabs();
  scheduleSave();
}

/** Close several tabs at once, activating a single neighbour afterwards. */
export function closeTabs(list: Tab[]) {
  const closing = new Set(list);
  if (!closing.size) return;
  // versions from git and files inside archives are not reopened
  noteClosed(app.tabs.filter((t) => closing.has(t) && onDisk(t)).map(captureLoc));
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
  if (app.shownRich && closing.has(app.shownRich)) app.shownRich = null;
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
  app.shownRich = null;
  clearEditor();
}

export function cycleTab(dir: number) {
  const n = app.tabs.length;
  if (!n) return;
  const i = app.active ? app.tabs.indexOf(app.active) : -1;
  // no tab active (a restored session without one): the first or the last
  activate(app.tabs[i < 0 ? (dir > 0 ? 0 : n - 1) : (i + dir + n) % n]);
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

/** Pin (or unpin) a tab: pinned tabs sit at the left, in the order they were pinned; an unpinned tab
 *  goes to just after them. */
export function setPinned(t: Tab, on: boolean) {
  if (!!t.pinned === on || !app.tabs.includes(t)) return;
  app.tabs.splice(app.tabs.indexOf(t), 1);
  const at = pinnedCount();
  t.pinned = on;
  if (on) t.preview = false;
  app.tabs.splice(at, 0, t);
  renderTabs();
  scheduleSave();
}

/** The tabs "Close Others / All / to the Right" close: not the pinned ones. */
export const unpinned = (list: Tab[]) => list.filter((t) => !t.pinned);

// the tab bar is rebuilt on every click, so double-clicks are detected by timing
let lastTabClick: { tab: Tab | null; time: number } = { tab: null, time: 0 };

const bar = $("#tabbar");
bar.addEventListener("contextmenu", (e) => {
  if (e.target !== bar) return; // a tab has its own menu
  e.preventDefault();
  tabBarMenu(e.clientX, e.clientY);
});

// ------------------------------------------------------------------ drag to reorder
// Pointer events rather than HTML5 drag and drop: the window's file drop handling takes those over.

const DRAG_START_PX = 5;
let drag: { tab: Tab; pointer: number; x0: number; active: boolean; to: number } | null = null;
/** Set when a drag ends, so the click that may follow the release doesn't count; cleared by the next press */
let justDragged = false;

const tabEls = () => [...bar.querySelectorAll<HTMLElement>(".tab")];

function clearDropMarks() {
  for (const e of tabEls()) e.classList.remove("drop-before", "drop-after", "dragging");
}

/** Where the dragged tab would go: the index among the tabs, for pointer position `x`. */
function dropIndex(x: number) {
  const els = tabEls();
  for (let i = 0; i < els.length; i++) {
    const r = els[i].getBoundingClientRect();
    if (x < r.left + r.width / 2) return i;
  }
  return els.length;
}

function onDragMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.pointer) return;
  if (!drag.active) {
    if (Math.abs(e.clientX - drag.x0) < DRAG_START_PX) return;
    drag.active = true;
    document.body.classList.add("tab-dragging");
  }
  // scroll the tab bar when dragging near its ends
  const r = bar.getBoundingClientRect();
  if (e.clientX < r.left + 24) bar.scrollLeft -= 12;
  else if (e.clientX > r.right - 24) bar.scrollLeft += 12;
  drag.to = dropIndex(e.clientX);
  clearDropMarks();
  const els = tabEls();
  els[app.tabs.indexOf(drag.tab)]?.classList.add("dragging");
  if (drag.to < els.length) els[drag.to].classList.add("drop-before");
  else els[els.length - 1]?.classList.add("drop-after");
}

function endDrag(e: Event) {
  const d = drag;
  if (!d || (e instanceof PointerEvent && e.pointerId !== d.pointer)) return;
  drag = null;
  window.removeEventListener("pointermove", onDragMove, true);
  window.removeEventListener("pointerup", endDrag, true);
  window.removeEventListener("pointercancel", endDrag, true);
  window.removeEventListener("keydown", cancelDragKey, true);
  document.body.classList.remove("tab-dragging");
  clearDropMarks();
  if (!d.active) return;
  justDragged = true;
  const from = app.tabs.indexOf(d.tab);
  if (e.type !== "pointerup" || from < 0) return; // cancelled, or the tab closed meanwhile
  // the index counts the dragged tab itself: dropping it next to itself changes nothing
  let to = d.to > from ? d.to - 1 : d.to;
  // pinned tabs stay among the pinned ones, the others after them
  const pc = pinnedCount() - (d.tab.pinned ? 1 : 0);
  to = d.tab.pinned ? Math.min(to, pc) : Math.max(to, pc);
  if (to === from) return;
  app.tabs.splice(from, 1);
  app.tabs.splice(to, 0, d.tab);
  d.tab.preview = false; // a tab moved on purpose is one to keep
  renderTabs();
  scheduleSave();
}

function cancelDragKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || !drag) return;
  e.preventDefault();
  e.stopPropagation();
  endDrag(e);
}

function startDrag(t: Tab, e: PointerEvent) {
  if (drag || e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
  justDragged = false;
  drag = { tab: t, pointer: e.pointerId, x0: e.clientX, active: false, to: app.tabs.indexOf(t) };
  window.addEventListener("pointermove", onDragMove, true);
  window.addEventListener("pointerup", endDrag, true);
  window.addEventListener("pointercancel", endDrag, true);
  window.addEventListener("keydown", cancelDragKey, true);
}

export function renderTabs() {
  bar.replaceChildren();
  const names = new Map<string, number>();
  for (const t of app.tabs) names.set(t.name, (names.get(t.name) ?? 0) + 1);
  for (const t of app.tabs) {
    const d = el("div", "tab" + (t === app.active ? " active" : "") + (t.preview ? " preview" : "") + (t.pinned ? " pinned" : ""));
    d.title = relPath(t.path) + (t.rev ? `\n\n${commitTitle(t.rev)}` : "") + (t.preview ? "\n\nPreview tab: double-click to keep open" : "")
      + (t.pinned ? "\n\nPinned" : "");
    const g = !onDisk(t) ? undefined : gitCode(app.gitFiles, t.path);
    d.append(iconImg(fileIcon(t.name)), el("span", "tab-name" + (g ? " git-" + g : ""), t.name));
    if (t.rev) d.append(el("span", "tab-hint tab-rev", shortSha(t.rev.sha)));
    else if (t.entry) d.append(el("span", "tab-hint", basename(t.entry.archive)));
    else if ((names.get(t.name) ?? 0) > 1) d.append(el("span", "tab-hint", basename(dirname(t.path))));
    // a pinned tab shows its pin instead of the close button: clicking it unpins
    const x = el("span", "tab-close");
    x.innerHTML = t.pinned ? UI.pin : UI.close;
    x.title = t.pinned ? "Unpin" : "Close";
    x.onclick = (e) => { e.stopPropagation(); if (t.pinned) setPinned(t, false); else closeTab(t); };
    d.append(x);
    d.onpointerdown = (e) => startDrag(t, e);
    d.onclick = () => {
      if (justDragged) { justDragged = false; return; }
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
    // middle-click leaves pinned tabs open (Ctrl+W or the menu still close them)
    d.onauxclick = (e) => { if (e.button === 1 && !t.pinned) closeTab(t); };
    d.oncontextmenu = (e) => { e.preventDefault(); tabMenu(t, e.clientX, e.clientY); };
    bar.append(d);
  }
  bar.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
