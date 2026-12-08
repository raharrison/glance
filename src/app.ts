// The app, loaded by main.ts once settings are in: global keys, live reload, drag and drop, boot.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { app } from "./state";
import { onEditorSelection, view } from "./editor";
import { activate, openFile, reloadTab } from "./tabs";
import { updateStatus } from "./views";
import { tree } from "./sidebar";
import { scheduleOutlineSync } from "./outlineview";
import { scheduleGit } from "./gitstatus";
import { contentMenu } from "./contextmenus";
import { setRoot } from "./project";
import { navigate, recentRoots, saveSession, scheduleSave } from "./session";
import { flushStore } from "./store";
import { initZoom } from "./zoom";
import { handleKey } from "./commands";
import "./actions";
import { $ } from "./util";

onEditorSelection(() => { updateStatus(); scheduleOutlineSync(); scheduleSave(); });

// cursor and scroll positions are part of the saved session
view.scrollDOM.addEventListener("scroll", () => scheduleSave(), { passive: true });
$("#md-view").addEventListener("scroll", () => scheduleSave(), { passive: true });

// the backend holds the window open until everything is saved (or a short timeout passes)
listen("close-requested", async () => {
  await Promise.allSettled([saveSession(), flushStore()]);
  invoke("close_window");
});

// ------------------------------------------------------------------ global keys

window.addEventListener("keydown", handleKey, true);

window.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest("input")) return;
  e.preventDefault();
  if (target.closest(".cm-content, .cm-gutters, #md-view")) contentMenu(e.clientX, e.clientY);
});

// mouse back / forward buttons; preventDefault keeps the webview from navigating its own history
for (const type of ["mousedown", "auxclick"] as const) {
  window.addEventListener(type, (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); }, true);
}
window.addEventListener("mouseup", (e) => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  navigate(e.button === 3 ? -1 : 1);
}, true);

// ------------------------------------------------------------------ live reload

listen<{ paths: string[]; structure: boolean; git: boolean; rescan: boolean }>("fs-changed", ({ payload }) => {
  if (payload.structure) tree.refresh();
  if (payload.git) scheduleGit();
  const changed = new Set(payload.paths);
  for (const t of app.tabs) if (payload.rescan || changed.has(t.path)) reloadTab(t);
});

// ------------------------------------------------------------------ drag and drop

getCurrentWebview().onDragDropEvent(async (ev) => {
  if (ev.payload.type !== "drop") return;
  const p = ev.payload.paths[0];
  if (!p) return;
  if (!(await setRoot(p))) await openFile(p.replace(/\\/g, "/"), { pin: true });
});

// ------------------------------------------------------------------ boot

(async () => {
  initZoom();
  activate(null);
  const init = await invoke<string | null>("initial_root");
  const last = recentRoots()[0];
  if (init && (await setRoot(init))) return;
  if (last && (await setRoot(last))) return;
  activate(null);
})();
