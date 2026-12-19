// Per-project memory: back/forward history, recently closed tabs, recently opened files,
// recent folders, and the session (open tabs, expanded folders) restored when a folder is reopened.
import { invoke } from "@tauri-apps/api/core";
import { app, onDisk, type Loc } from "./state";
import { activate, applyLoc, captureLoc, fileTab, lazyTab, needsLoad, openFile, preloadLanguage } from "./tabs";
import { tree } from "./sidebar";
import { getState, pathKey, setState } from "./store";
import { setting } from "./settings";
import { basename, serial, toast } from "./util";
import { bookmarks, setBookmarks, type Bookmark } from "./bookmarks";

const NAV_MAX = 50;
const CLOSED_MAX = 20;
const RECENT_MAX = 50;
const ROOTS_MAX = 10;

/** Places to go back / forward to; the last entry is the next one. */
let back: Loc[] = [];
let fwd: Loc[] = [];
let closed: Loc[] = [];
/** Recently shown files of the open folder, absolute paths, newest first */
let recent: string[] = [];

const sameSpot = (a: Loc, b: Loc) => a.path === b.path && (a.line ?? 0) === (b.line ?? 0);

function push(stack: Loc[], loc: Loc, max: number) {
  const top = stack[stack.length - 1];
  if (top && sameSpot(top, loc)) stack[stack.length - 1] = loc;
  else stack.push(loc);
  if (stack.length > max) stack.shift();
}

// ------------------------------------------------------------------ back / forward

/** Remember the place we are about to leave (or `loc`, captured earlier). */
export function recordNav(loc?: Loc) {
  // only a file on disk is a place to go back to (the tab of another may be gone by then)
  if (!loc && (!app.active || !onDisk(app.active))) return;
  push(back, loc ?? captureLoc(app.active!), NAV_MAX);
  fwd = [];
}

/** Back/forward steps run one at a time, so fast key presses don't interleave. */
const navQueue = serial();

/** Go back (-1) or forward (1). */
export const navigate = (dir: -1 | 1) => navQueue(() => step(dir));

async function step(dir: -1 | 1) {
  const from = dir < 0 ? back : fwd;
  const to = dir < 0 ? fwd : back;
  const cur = app.active && onDisk(app.active) ? captureLoc(app.active) : null;
  let loc = from.pop();
  // the place we are at already is not a step
  while (loc && cur && sameSpot(loc, cur)) loc = from.pop();
  if (!loc) return;
  if (cur) push(to, cur, NAV_MAX);
  await showLoc(loc, false);
}

/** Show `loc`, opening its file again if its tab was closed. */
async function showLoc(loc: Loc, pin: boolean) {
  let t = fileTab(loc.path);
  if (!t) {
    await openFile(loc.path, { pin, noHistory: true });
    t = fileTab(loc.path);
    if (!t || app.active !== t) return;
  } else if (t.loading) {
    await t.loading;
    if (!app.tabs.includes(t)) return;
  }
  if (needsLoad(t)) t.restore = loc;
  else applyLoc(t, loc);
  if (pin) t.preview = false;
  activate(t, true, false);
}

// ------------------------------------------------------------------ closed tabs

export function noteClosed(locs: Loc[]) {
  for (const l of locs) {
    closed = closed.filter((c) => c.path !== l.path);
    push(closed, l, CLOSED_MAX);
  }
}

/** Ctrl+Shift+T: open the most recently closed tab again, where it was. */
export const reopenClosed = () => navQueue(async () => {
  const loc = closed.pop();
  if (!loc) return;
  recordNav();
  await showLoc(loc, true);
});

// ------------------------------------------------------------------ recent files

export function touchRecent(path: string) {
  if (recent[0] === path) return;
  recent = [path, ...recent.filter((p) => p !== path)].slice(0, RECENT_MAX);
}

export const recentFiles = () => recent;

// ------------------------------------------------------------------ recent folders

const sameRoot = (a: string, b: string | null) => b != null && pathKey(a) === pathKey(b);

export const recentRoots = () => getState("recentRoots");

/** Session files are read, written and deleted in order (a save always lands before the next load). */
const sessionQueue = serial();

const dropSession = (root: string) => {
  lastSaved.delete(pathKey(root));
  sessionQueue(() => invoke("session_delete", { root })).catch(() => {});
};

export function addRecentRoot(root: string) {
  const list = [root, ...recentRoots().filter((r) => !sameRoot(r, root))];
  // a folder that drops off the list forgets its session too
  for (const gone of list.slice(ROOTS_MAX)) dropSession(gone);
  setState("recentRoots", list.slice(0, ROOTS_MAX));
}

export function removeRecentRoot(root: string) {
  setState("recentRoots", recentRoots().filter((r) => !sameRoot(r, root)));
  if (!sameRoot(root, app.root)) dropSession(root);
}

/** Forget every recent folder except the open one. */
export function clearRecentRoots() {
  for (const r of recentRoots()) if (!sameRoot(r, app.root)) dropSession(r);
  setState("recentRoots", app.root ? [app.root] : []);
}

// ------------------------------------------------------------------ saved session

type SavedTab = Loc & { preview?: boolean; pinned?: boolean };
type Saved = {
  /** The folder, for anyone reading the file (the file name is a hash of it) */
  root: string;
  tabs: SavedTab[];
  active: number;
  expanded: string[];
  treeTop: number;
  recent: string[];
  bookmarks: Bookmark[];
};

/** Folder whose session is loaded; saving is off until it is (and while switching folders). */
let sessionRoot: string | null = null;
let saveTimer = 0;
/** What was last written per folder (pathKey), to skip writes when nothing changed */
const lastSaved = new Map<string, string>();

const finite = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A tab from a session file, checked field by field (the file may be old or edited by hand). */
function savedTab(v: unknown): SavedTab | null {
  const o = v as Record<string, unknown> | null;
  if (typeof o?.path !== "string") return null;
  return {
    path: o.path,
    line: finite(o.line),
    col: finite(o.col),
    top: finite(o.top),
    md: o.md === "preview" || o.md === "source" ? o.md : undefined,
    mdScroll: finite(o.mdScroll),
    preview: o.preview === true,
    pinned: o.pinned === true,
  };
}

/** A bookmark from a session file, checked like a tab. */
function savedBookmark(v: unknown): Bookmark | null {
  const o = v as Record<string, unknown> | null;
  const line = finite(o?.line);
  if (typeof o?.path !== "string" || line == null || line < 1) return null;
  return { path: o.path, line: Math.round(line), text: typeof o.text === "string" ? o.text : "" };
}

export function scheduleSave() {
  if (!sessionRoot) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveSession, 400);
}

/** Write the session of the open folder now. */
export async function saveSession() {
  clearTimeout(saveTimer);
  const r = sessionRoot;
  if (!r || r !== app.root) return;
  // versions from git and files inside archives are not kept
  const tabs = app.tabs.filter(onDisk);
  const value: Saved = {
    root: r,
    tabs: tabs.map((t) => ({ ...captureLoc(t), ...(t.preview ? { preview: true } : {}), ...(t.pinned ? { pinned: true } : {}) })),
    active: app.active ? tabs.indexOf(app.active) : -1,
    expanded: tree.expandedPaths(),
    treeTop: Math.round(tree.scrollTop),
    recent,
    bookmarks: bookmarks(),
  };
  const json = JSON.stringify(value);
  const key = pathKey(r);
  if (lastSaved.get(key) === json) return;
  lastSaved.set(key, json);
  try {
    await sessionQueue(() => invoke("session_save", { root: r, value }));
  } catch (e) {
    lastSaved.delete(key);
    toast(String(e));
  }
}

/** Save the session of the folder being left and forget its history. */
export function leaveRoot() {
  saveSession();
  sessionRoot = null;
  back = [];
  fwd = [];
  closed = [];
  recent = [];
  setBookmarks([]);
}

/** Read the saved session of `root` (start it early: restoreSession takes the promise). The active
 *  tab's highlighter starts loading as soon as the session is read. */
export const loadSession = (root: string) =>
  sessionQueue(() => invoke<Partial<Saved> | null>("session_load", { root })).then((s) => {
    const active = Array.isArray(s?.tabs) ? s.tabs[finite(s.active) ?? -1] : undefined;
    if (typeof active?.path === "string") preloadLanguage(basename(active.path));
    return s;
  });

/**
 * Restore the saved session of `root` (just opened, tree listed). `current` says whether
 * `root` is still the folder being opened. Tabs read their files only when first shown.
 */
export async function restoreSession(root: string, current: () => boolean, saved = loadSession(root)) {
  let s: Partial<Saved> = {};
  try {
    s = (await saved) ?? {};
  } catch (e) {
    toast(String(e)); // corrupt: the backend moved it aside
  }
  if (!current()) return;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  recent = strings(s.recent).slice(0, RECENT_MAX);
  const all = (Array.isArray(s.tabs) ? s.tabs : []).map(savedTab);
  // the index counts every saved tab, the ones dropped as invalid too
  let active: SavedTab | undefined = all[finite(s.active) ?? -1] ?? undefined;
  let tabs = all.filter((t): t is SavedTab => !!t);
  const [exist] = await Promise.all([
    tabs.length ? invoke<boolean[]>("paths_exist", { paths: tabs.map((t) => t.path) }).catch(() => tabs.map(() => true)) : [],
    tree.expandPaths(strings(s.expanded)),
  ]);
  if (!current()) return;
  tabs = tabs.filter((_, i) => exist[i]);
  if (active && !tabs.includes(active)) active = undefined;
  // there is at most one preview tab, and none when preview tabs are off
  const pv = tabs.filter((t) => t.preview && !t.pinned);
  for (const t of setting("tabs.preview") ? pv.slice(0, -1) : pv) t.preview = false;
  // pinned tabs first (a file edited by hand may have them anywhere)
  tabs = [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];

  const treeTop = finite(s.treeTop);
  if (treeTop) tree.scrollTop = treeTop;
  app.tabs = tabs.map(({ preview, pinned, ...loc }) => lazyTab(loc, !!preview, !!pinned));
  setBookmarks((Array.isArray(s.bookmarks) ? s.bookmarks : []).map(savedBookmark).filter((b): b is Bookmark => !!b));
  sessionRoot = root;
  activate(active ? app.tabs[tabs.indexOf(active)] : null, true, false);
}
