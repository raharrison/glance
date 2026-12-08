// The app, loaded by main.ts once settings are in: global keys, live reload, drag and drop, boot.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { app } from "./state";
import { isShown, onEditorSelection, view } from "./editor";
import { activate, closeTab, cycleTab, openFile, reloadTab } from "./tabs";
import { setMdMode, toggleWrap, updateStatus } from "./views";
import { revealInTree, showSideView, toggleSidebar, tree } from "./sidebar";
import { focusSearch, isSearchInput, nextResult } from "./search";
import { isPaletteInput, openPalette } from "./palette";
import { scheduleOutlineSync } from "./outlineview";
import { scheduleGit } from "./gitstatus";
import { openInEditor } from "./editors";
import { contentMenu } from "./contextmenus";
import { pickFolder, setRoot } from "./project";
import { navigate, recentRoots, reopenClosed, saveSession, scheduleSave } from "./session";
import { flushStore } from "./store";
import { initZoom, zoom } from "./zoom";
import { $, copyText, winPath } from "./util";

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

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const t = app.active;
  if (e.altKey && !mod && !e.shiftKey && (k === "arrowleft" || k === "arrowright")) {
    // stopPropagation: CodeMirror binds Alt+arrows to syntax-wise cursor moves
    e.preventDefault();
    e.stopPropagation();
    navigate(k === "arrowleft" ? -1 : 1);
  }
  else if (mod && e.shiftKey && k === "t") { e.preventDefault(); reopenClosed(); }
  else if (mod && !e.altKey && (k === "=" || k === "+")) { e.preventDefault(); zoom(1); }
  else if (mod && !e.altKey && (k === "-" || k === "_")) { e.preventDefault(); zoom(-1); }
  else if (mod && !e.altKey && !e.shiftKey && k === "0") { e.preventDefault(); zoom(0); }
  else if (mod && !e.shiftKey && k === "p") { e.preventDefault(); openPalette(); }
  else if (mod && e.shiftKey && k === "f") { e.preventDefault(); focusSearch(); }
  else if (mod && e.shiftKey && k === "e") { e.preventDefault(); showSideView("files"); tree.focusTree(); }
  else if (mod && e.shiftKey && k === "v") { e.preventDefault(); if (t?.md) setMdMode(t, t.md.mode === "preview" ? "source" : "preview"); }
  else if (mod && !e.shiftKey && k === "f") {
    // the sidebar search box and the palette keep the key
    if (isSearchInput(document.activeElement) || isPaletteInput(document.activeElement)) return;
    e.preventDefault();
    if (t?.md?.mode === "preview") setMdMode(t, "source");
    if (isShown(t)) { view.focus(); openSearchPanel(view); }
  }
  else if (mod && !e.shiftKey && k === "g") {
    if (t?.md?.mode === "preview") { e.preventDefault(); setMdMode(t, "source"); gotoLine(view); }
  }
  else if (mod && e.shiftKey && k === "o") { e.preventDefault(); openPalette("@"); }
  else if (mod && !e.shiftKey && k === "e") { e.preventDefault(); openInEditor(); }
  else if (e.shiftKey && e.altKey && k === "c") { e.preventDefault(); if (t) copyText(winPath(t.path), "path"); }
  else if (k === "f4") { e.preventDefault(); nextResult(e.shiftKey ? -1 : 1); }
  else if (mod && k === "w") { e.preventDefault(); if (t) closeTab(t); }
  else if (mod && k === "tab") { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
  else if (mod && k === "o") { e.preventDefault(); pickFolder(); }
  else if (mod && k === "b") { e.preventDefault(); toggleSidebar(); }
  else if (e.altKey && k === "z") { e.preventDefault(); toggleWrap(); }
  else if (e.altKey && k === "l") { e.preventDefault(); if (t) revealInTree(t.path); }
  else if (k === "f5" || (mod && k === "r")) { e.preventDefault(); } // no accidental reloads
}, true);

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
