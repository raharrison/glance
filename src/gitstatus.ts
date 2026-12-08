// Git status colours (tree, tabs), branch name and gutter hunks for open files.
import { invoke } from "@tauri-apps/api/core";
import { app, type Tab } from "./state";
import { view } from "./editor";
import { setGitHunks, type Hunk } from "./gitgutter";
import { renderTabs } from "./tabs";
import { updateStatus } from "./views";
import { tree } from "./sidebar";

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
  tree.setGit(app.gitFiles);
}

export async function refreshGit() {
  const r = app.root;
  if (!r) return;
  const seq = ++gitSeq;
  const st = await invoke<{ branch: string | null; files: [string, string][] }>("git_status", { root: r });
  if (seq !== gitSeq || r !== app.root) return; // a newer refresh (or another folder) won
  app.gitFiles = new Map(st.files);
  app.gitBranch = st.branch;
  tree.setGit(app.gitFiles);
  renderTabs();
  updateStatus();
  for (const t of app.tabs) updateTabGit(t);
}

/** Refresh the changed-line markers of a tab. */
export async function updateTabGit(t: Tab) {
  if (!t.state) return;
  const code = app.gitFiles.get(t.path);
  const hunks = code === "M" || code === "R" || code === "C" ? await invoke<Hunk[]>("git_diff", { path: t.path }) : [];
  if (!hunks.length && !t.hunks?.length) return;
  t.hunks = hunks;
  const effects = setGitHunks.of(hunks);
  if (app.shownTab === t) view.dispatch({ effects });
  else if (t.state) t.state = t.state.update({ effects }).state;
}
