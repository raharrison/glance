// Git side view: the changed files of the folder and the history of the active file.
import { invoke } from "@tauri-apps/api/core";
import { app, relPath } from "./state";
import { fileTab, openFile, openRevision } from "./tabs";
import { hasChanges, inRepo, refreshGit, setDiff } from "./gitstatus";
import { revealInTree } from "./sidebar";
import { showMenu } from "./menu";
import { fileIcon, folderIcon, iconImg } from "./icons";
import { commitTitle, relTime, shortSha, type Commit } from "./git";
import { $, basename, copyText, dirname, el, nativePath } from "./util";

const panel = $("#view-git");
const changesEl = $("#git-changes");
const changesCount = $("#git-changes-count");
const historyEl = $("#git-history");
const historyTitle = $("#git-history-title");

const STATUS: Record<string, string> = {
  M: "Modified", A: "Added", U: "Untracked", D: "Deleted", R: "Renamed", C: "Conflict",
};

export function renderGitView() {
  if (panel.classList.contains("hidden")) return;
  renderChanges();
  renderHistory();
}

// ------------------------------------------------------------------ changes

/** Open a changed file: with its changes against HEAD shown, or the last committed version of a deleted one. */
export async function openChange(path: string, pin = false) {
  const code = app.gitFiles.get(path);
  if (code === "D") {
    if (!app.gitHead) return;
    const rev: Commit = { sha: app.gitHead, author: "", time: 0, summary: "Deleted: the version in HEAD", path: "" };
    return openRevision(path, rev, { pin });
  }
  await openFile(path, { pin });
  const t = fileTab(path);
  if (t && app.active === t && hasChanges(path)) setDiff(t, true);
}

function changeMenu(path: string, x: number, y: number) {
  const deleted = app.gitFiles.get(path) === "D";
  showMenu(x, y, [
    { label: "Open Changes", action: () => openChange(path, true) },
    { label: "Open File", disabled: deleted, action: () => openFile(path, { pin: true }) },
    "sep",
    { label: "Reveal in Explorer View", disabled: deleted, action: () => revealInTree(path) },
    { label: "Copy Path", action: () => copyText(nativePath(path), "path") },
    { label: "Copy Relative Path", action: () => copyText(relPath(path), "relative path") },
  ]);
}

/** Rows shown at most: a folder with thousands of untracked files stays quick */
const CHANGES_MAX = 1000;

function renderChanges() {
  changesEl.replaceChildren();
  const files = [...app.gitFiles].sort(([a], [b]) => relPath(a).localeCompare(relPath(b)));
  changesCount.textContent = files.length ? String(files.length) : "";
  if (!app.root || !inRepo()) {
    changesEl.append(el("div", "empty-note", app.root ? "Not a git repository" : "No folder open"));
    return;
  }
  if (!files.length) {
    changesEl.append(el("div", "empty-note", "No changes"));
    return;
  }
  for (const [path, code] of files.slice(0, CHANGES_MAX)) {
    const row = el("div", `g-row git-${code}` + (app.active?.path === path && !app.active.rev ? " current" : ""));
    row.title = `${relPath(path)}\n${STATUS[code] ?? code}`;
    // git lists a folder (e.g. a repository inside this one) with a trailing slash
    const folder = path.endsWith("/") ? path.slice(0, -1) : null;
    const name = basename(folder ?? path);
    const icon = folder ? folderIcon(name, false) : fileIcon(name);
    row.append(iconImg(icon), el("span", "name", name), el("span", "g-dir", dirname(relPath(folder ?? path))), el("span", "git-badge", code));
    if (folder) {
      row.onclick = () => revealInTree(folder);
      changesEl.append(row);
      continue;
    }
    row.onclick = () => openChange(path);
    row.ondblclick = () => openChange(path, true);
    row.oncontextmenu = (e) => { e.preventDefault(); changeMenu(path, e.clientX, e.clientY); };
    changesEl.append(row);
  }
  if (files.length > CHANGES_MAX) changesEl.append(el("div", "empty-note", `${files.length - CHANGES_MAX} more not shown`));
}

// ------------------------------------------------------------------ history of the active file

/** The history last fetched: for which file and HEAD; commits null while loading */
type History = { path: string; head: string | null; commits: Commit[] | null };
let hist: History | null = null;

/** The history of `path` at the current HEAD: fetched (and drawn when it arrives) if it isn't yet. */
function historyOf(path: string): History {
  if (hist?.path === path && hist.head === app.gitHead) return hist;
  const h: History = { path, head: app.gitHead, commits: null };
  hist = h;
  invoke<Commit[]>("git_log", { path })
    // git failed: show no commits rather than "Loading…" for good
    .catch(() => [] as Commit[])
    .then((commits) => {
      if (hist !== h) return; // another file (or HEAD) meanwhile
      h.commits = commits;
      renderHistory();
    });
  return h;
}

/** Ask git again for the status and the active file's history, for changes the file watcher missed
 *  (a network drive, say) or a history that could not be read. */
export function refreshGitView() {
  hist = null;
  renderGitView();
  return refreshGit();
}

function historyMenu(path: string, c: Commit, x: number, y: number) {
  showMenu(x, y, [
    { label: "Open Changes in This Commit", action: () => openRevision(path, c, { pin: true }) },
    "sep",
    { label: "Copy Commit Hash", action: () => copyText(c.sha, "commit hash") },
    { label: "Copy Commit Message", action: () => copyText(c.summary, "commit message") },
  ]);
}

function renderHistory() {
  historyEl.replaceChildren();
  const t = app.active;
  historyTitle.textContent = t ? `History: ${t.name}` : "History";
  const note = (s: string) => historyEl.append(el("div", "empty-note", s));
  if (!t) return note("No file open");
  if (!inRepo()) return note(app.root ? "Not a git repository" : "No folder open");
  if (t.entry) return note("A file inside an archive has no history of its own");
  const commits = historyOf(t.path).commits;
  if (!commits) return note("Loading…");
  if (!commits.length) return note("No commits with this file");
  for (const c of commits) {
    const row = el("div", "h-row" + (t.rev?.sha === c.sha ? " current" : ""));
    row.title = commitTitle(c);
    const meta = el("div", "h-meta");
    meta.append(el("span", "h-author", `${c.author}, ${relTime(c.time)}`), el("span", "h-sha", shortSha(c.sha)));
    row.append(el("div", "h-summary", c.summary || "(no message)"), meta);
    row.onclick = () => openRevision(t.path, c);
    row.ondblclick = () => openRevision(t.path, c, { pin: true });
    row.oncontextmenu = (e) => { e.preventDefault(); historyMenu(t.path, c, e.clientX, e.clientY); };
    historyEl.append(row);
  }
  historyEl.querySelector(".current")?.scrollIntoView({ block: "nearest" });
}
