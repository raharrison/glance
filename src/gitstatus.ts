// Git for the open folder and its tabs: status colours (tree, tabs), branch name, gutter hunks,
// the inline diff against HEAD, inline blame and going to the next / previous change.
import { invoke } from "@tauri-apps/api/core";
import type { Extension } from "@codemirror/state";
import { app, onDisk, type Tab } from "./state";
import { diffComp, dispatchTab, isShown, jumpTo, liveState, view } from "./editor";
import { setGitHunks, type Hunk } from "./gitgutter";
import { onBlameClick, redrawBlame, setBlame } from "./gitblame";
import { gitText, isUncommitted, type Blame } from "./git";
import { renderTabs, openRevision, BIG_DOC } from "./tabs";
import { renderCrumbs, setRichMode, updateStatus } from "./views";
import { renderGitView } from "./gitview";
import { tree } from "./sidebar";
import { onSetting, setting } from "./settings";
import { toast } from "./util";

let gitTimer = 0;
let gitSeq = 0;

export function scheduleGit() {
  clearTimeout(gitTimer);
  gitTimer = window.setTimeout(refreshGit, 300);
}

export function resetGit() {
  gitSeq++;
  clearTimeout(gitTimer);
  app.gitFiles = new Map();
  app.gitBranch = null;
  app.gitHead = null;
  tree.setGit(app.gitFiles);
  renderGitView();
}

/** The open folder is in a git repository. */
export const inRepo = () => app.gitBranch != null;

/** The file has changes against HEAD to show (it is modified, renamed or in conflict). */
export function hasChanges(path: string) {
  const code = app.gitFiles.get(path);
  return code === "M" || code === "R" || code === "C";
}

export async function refreshGit() {
  const r = app.root;
  if (!r) return;
  const seq = ++gitSeq;
  let st: { branch: string | null; head: string | null; files: [string, string][] };
  try {
    st = await invoke("git_status", { root: r });
  } catch {
    return; // git unavailable or the folder is gone: keep what is shown
  }
  if (seq !== gitSeq || r !== app.root) return; // a newer refresh (or another folder) won
  const headMoved = st.head !== app.gitHead;
  app.gitFiles = new Map(st.files);
  app.gitBranch = st.branch;
  app.gitHead = st.head;
  tree.setGit(app.gitFiles);
  renderTabs();
  updateStatus();
  for (const t of app.tabs) {
    // only the tab in view asks git for its changed lines now; the others when they are next shown
    // (every save in a burst of changes would otherwise run git diff for every open file)
    if (t === app.active) updateTabGit(t);
    else staleHunks.add(t);
    // a commit, checkout or reset: the diff compares with a different HEAD now
    if (headMoved && t.diff) refreshDiff(t);
  }
  ensureBlame(app.active);
  renderCrumbs();
  renderGitView();
}

/** Tabs whose changed-line markers may be out of date */
const staleHunks = new WeakSet<Tab>();

/** Refresh the changed-line markers of a tab being shown if git changed since it was last shown. */
export function ensureTabGit(t: Tab | null) {
  if (t && staleHunks.has(t)) updateTabGit(t);
}

/** Refresh the changed-line markers of a tab. */
export async function updateTabGit(t: Tab) {
  staleHunks.delete(t);
  // a page of a large file: git's line numbers are the whole file's
  if (!t.state || !onDisk(t) || t.page) return;
  const version = t.version;
  let hunks: Hunk[] = [];
  if (hasChanges(t.path)) {
    try {
      hunks = await invoke<Hunk[]>("git_diff", { path: t.path });
    } catch {
      return;
    }
  }
  // the file was read again meanwhile: the newer read asks for its own hunks
  if (t.version !== version || !t.state) return;
  if (!hunks.length && !t.hunks?.length) return;
  t.hunks = hunks;
  dispatchTab(t, setGitHunks.of(hunks));
}

// ------------------------------------------------------------------ inline diff

type Merge = typeof import("@codemirror/merge");
let merge: Merge | null = null;
/** The merge package is loaded on first use (it is not needed to start). */
export const loadMerge = async () => (merge ??= await import("@codemirror/merge"));

/** The inline diff extension for a document compared with `base` (call loadMerge first). */
export function diffExtension(base: string, gutter: boolean): Extension {
  return merge!.unifiedMergeView({ original: base, mergeControls: false, gutter, syntaxHighlightDeletions: true });
}

/** Text a tab's diff compares with: the parent version for a commit, HEAD for a working file with the
 *  diff on; null for none. */
export function diffBase(t: Tab): Promise<string | null> {
  const p = t.rev?.parent;
  if (t.rev) return Promise.resolve(p === undefined ? null : p === null ? "" : gitText(t.path, p[0], p[1]));
  return t.diff ? gitText(t.path, "HEAD") : Promise.resolve(null);
}

/** Bumped per tab on every diff change, so a slow older fetch never wins */
const diffSeq = new WeakMap<Tab, number>();
const nextSeq = (t: Tab) => { const n = (diffSeq.get(t) ?? 0) + 1; diffSeq.set(t, n); return n; };

/** Put a diff against `base` into a tab's state, or take it out (null). */
function applyDiff(t: Tab, base: string | null) {
  if (!liveState(t) || !merge) return; // without the merge package loaded there is no diff to take out
  dispatchTab(t, diffComp.reconfigure(base != null ? diffExtension(base, !!t.rev) : []));
}

/** Fetch the base text again (HEAD moved) and redraw the diff. */
async function refreshDiff(t: Tab) {
  const seq = nextSeq(t);
  const base = await diffBase(t);
  if (seq !== diffSeq.get(t) || !t.diff || !app.tabs.includes(t)) return;
  applyDiff(t, base);
}

/** Show or hide the changes of a working file against HEAD. */
export async function setDiff(t: Tab, on: boolean) {
  if (!onDisk(t) || !t.state || !!t.diff === on) return;
  if (on && t.page) return toast("Large files shown a page at a time can't be compared");
  const seq = nextSeq(t);
  let base: string | null = null;
  if (on) {
    if (t.state.doc.length > BIG_DOC) return toast("The file is too large to compare");
    [base] = await Promise.all([gitText(t.path, "HEAD"), loadMerge()]);
    if (seq !== diffSeq.get(t) || !app.tabs.includes(t)) return;
    if (base == null) return toast("The version in HEAD is not text");
    // the changes only show in the source (without making source the default for markdown files)
    if (t.rich?.mode === "preview") setRichMode(t, "source", false);
  }
  t.diff = on;
  applyDiff(t, base);
  renderCrumbs();
}

export const toggleDiff = (t: Tab) => setDiff(t, !t.diff);

// ------------------------------------------------------------------ next / previous change

/** Start lines of the changes in the shown document: the diff's chunks, else the gutter's hunks. */
function changeLines(t: Tab): number[] {
  const doc = view.state.doc;
  const chunks = merge?.getChunks(view.state)?.chunks;
  if (chunks) return chunks.map((c) => doc.lineAt(Math.min(c.fromB, doc.length)).number);
  return (t.hunks ?? []).map((h) => Math.max(1, h.start));
}

/** Go to the next (1) or previous (-1) change in the shown file, wrapping around. */
export function gotoChange(dir: 1 | -1) {
  const t = app.active;
  if (!isShown(t)) return;
  const lines = [...new Set(changeLines(t))].sort((a, b) => a - b);
  if (!lines.length) return toast("No changes");
  const cur = view.state.doc.lineAt(view.state.selection.main.head).number;
  const next = dir > 0 ? lines.find((l) => l > cur) ?? lines[0] : [...lines].reverse().find((l) => l < cur) ?? lines[lines.length - 1];
  jumpTo(next);
}

// ------------------------------------------------------------------ inline blame

/** What a blame is valid for: the version of the document and, for a working file, HEAD. */
const blameKey = (t: Tab) => `${t.version}:${t.rev ? "" : app.gitHead}`;

/** Fetch the blame of a tab's document, once per version (and HEAD). */
export async function ensureBlame(t: Tab | null) {
  if (!t?.state || t.entry || t.page || !setting("git.blame") || t.state.doc.length > BIG_DOC) return;
  const code = app.gitFiles.get(t.path);
  // a file git has no history of yet: nothing to blame
  if (!t.rev && (!inRepo() || code === "U" || code === "A")) return;
  const key = blameKey(t);
  if (t.blameKey === key) return;
  t.blameKey = key;
  let b: Blame | null;
  try {
    b = await invoke<Blame | null>("git_blame", { path: t.path, rev: t.rev?.sha ?? null, repoPath: t.rev?.path || null });
  } catch {
    return; // not asked again for this version: the cursor moving would retry it on every step
  }
  // the file may have been reloaded (or HEAD moved) meanwhile: this blame is for an older version then
  if (blameKey(t) !== key || t.blameKey !== key || !app.tabs.includes(t)) return;
  dispatchTab(t, setBlame.of(b));
}

// clicking the inline blame of a line shows that commit's changes (or the uncommitted ones)
onBlameClick((c) => {
  const t = app.active;
  if (!t) return;
  if (isUncommitted(c)) setDiff(t, true);
  else openRevision(t.path, c);
});

onSetting("git.blame", (on) => {
  if (on) ensureBlame(app.active);
  for (const t of app.tabs) if (liveState(t)) dispatchTab(t, redrawBlame.of(null));
});
