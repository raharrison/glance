// The app, loaded by main.ts once settings are in: global keys, live reload, drag and drop, boot.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { app, diskPath } from "./state";
import { onEditorSelection, view } from "./editor";
import { activate, openFile, reloadTab } from "./tabs";
import { updateStatus } from "./views";
import { tree } from "./sidebar";
import { scheduleOutlineSync } from "./outlineview";
import { scheduleBookmarkSync } from "./bookmarks";
import { ensureBlame, scheduleGit } from "./gitstatus";
import { contentMenu } from "./contextmenus";
import { setRoot } from "./project";
import { showWindow } from "./titlebar";
import { navigate, recentRoots, saveSession, scheduleSave } from "./session";
import { flushStore } from "./store";
import { initZoom } from "./zoom";
import { handleKey } from "./commands";
import "./actions";
import "./fastscroll";
import { $ } from "./util";
import { mark } from "./startup";

mark("app code loaded");

onEditorSelection(() => { updateStatus(); scheduleOutlineSync(); scheduleBookmarkSync(); scheduleSave(); ensureBlame(app.active); });

// cursor and scroll positions are part of the saved session
view.scrollDOM.addEventListener("scroll", () => scheduleSave(), { passive: true });
$("#rich-view").addEventListener("scroll", () => { scheduleSave(); scheduleOutlineSync(); }, { passive: true });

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
  if (target.closest(".cm-content, .cm-gutters, #rich-view")) contentMenu(e.clientX, e.clientY);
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
  // only the folders the changes are in (all of them when events were lost)
  if (payload.structure) tree.refresh(payload.rescan ? undefined : payload.paths);
  if (payload.git) scheduleGit();
  const changed = new Set(payload.paths);
  for (const t of app.tabs) if (!t.rev && (payload.rescan || changed.has(diskPath(t)))) reloadTab(t);
});

// ------------------------------------------------------------------ drag and drop

getCurrentWebview().onDragDropEvent(async (ev) => {
  if (ev.payload.type !== "drop") return;
  const p = ev.payload.paths[0];
  if (!p) return;
  if (!(await setRoot(p))) await openFile(p.replace(/\\/g, "/"), { pin: true });
});

// ------------------------------------------------------------------ boot

/** The folder to open: the one on the command line (handed over with the settings on first load,
 *  asked for after a reload of the page), else the last one. */
async function openStartFolder() {
  const injected = (window as unknown as { __GLANCE_ROOT__?: string | null }).__GLANCE_ROOT__;
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const init = injected !== undefined && nav?.type !== "reload" ? injected : await invoke<string | null>("initial_root").catch(() => null);
  const last = recentRoots()[0];
  if (init && (await setRoot(init))) return;
  if (last && (await setRoot(last))) return;
  activate(null);
}

(async () => {
  initZoom();
  activate(null);
  mark("first render");
  // the window shows once the folder is in (tree, restored tabs, the active file read and highlighted),
  // or after a short wait for a slow one
  // (a failure must not keep the window hidden)
  const ready = openStartFolder().then(() => app.active?.loading).catch((e) => console.error(e));
  await Promise.race([ready, new Promise((r) => setTimeout(r, 300))]);
  showWindow();
  mark("window shown");
})();
