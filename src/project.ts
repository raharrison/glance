// The open folder: switching, refreshing and the file index status.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { app } from "./state";
import { activate, closeAllTabs } from "./tabs";
import { updateStatus } from "./views";
import { tree } from "./sidebar";
import { resetSearch } from "./search";
import { refreshGit, resetGit } from "./gitstatus";
import { paletteOpen, queryPalette } from "./palette";
import { addRecentRoot, leaveRoot, loadSession, removeRecentRoot, restoreSession } from "./session";
import { $, basename, toast } from "./util";
import { setWindowTitle } from "./titlebar";
import { mark } from "./startup";

let rootSeq = 0;

/** Open a folder. Resolves to false if `path` is not a folder. */
export async function setRoot(path: string): Promise<boolean> {
  const seq = ++rootSeq;
  const prev = { ready: app.indexReady, info: app.indexInfo };
  // before the call: for small folders "index-ready" can arrive before open_root returns
  app.indexReady = false;
  app.indexInfo = "Indexing…";
  let r: string;
  try {
    r = await invoke<string>("open_root", { path });
  } catch {
    if (seq === rootSeq) Object.assign(app, { indexReady: prev.ready, indexInfo: prev.info });
    return false;
  }
  if (seq !== rootSeq) return true; // another folder was opened meanwhile
  mark("folder opened");
  leaveRoot();
  app.root = r;
  addRecentRoot(r);
  closeAllTabs();
  const name = basename(r) || r;
  $("#root-name").textContent = name;
  $("#root-name").title = `${r}\nClick for recent folders`;
  setWindowTitle(name);
  resetSearch();
  resetGit();
  activate(null, true, false);
  // the saved session is read while the tree lists the folder
  const saved = loadSession(r);
  saved.catch(() => {}); // reported by restoreSession
  await tree.setRoot(r);
  mark("tree listed");
  if (seq !== rootSeq) return true;
  await restoreSession(r, () => seq === rootSeq, saved);
  mark("session restored");
  if (seq !== rootSeq) return true;
  refreshGit();
  return true;
}

/** Open a folder from the recent list, dropping it from the list if it is gone. */
export async function openRecentRoot(path: string) {
  if (await setRoot(path)) return true;
  removeRecentRoot(path);
  toast(`Folder not found: ${path}`);
  return false;
}

export async function pickFolder() {
  let p: string | null;
  try {
    p = await openDialog({ directory: true, multiple: false });
  } catch (e) {
    return toast(String(e));
  }
  if (typeof p === "string") await setRoot(p);
}

/** Re-index, re-list the tree and refresh git status. */
export async function refreshProject() {
  const r = app.root;
  if (!r) return;
  app.indexReady = false;
  app.indexInfo = "Indexing…";
  updateStatus();
  await invoke<string>("open_root", { path: r }).catch(() => {});
  if (r !== app.root) return;
  await tree.refresh();
  refreshGit();
}

listen<{ count: number; ms: number }>("index-ready", ({ payload }) => {
  mark("file index ready");
  app.indexReady = true;
  app.indexInfo = `${payload.count.toLocaleString()} files indexed in ${payload.ms} ms`;
  updateStatus();
  if (paletteOpen()) queryPalette();
});
