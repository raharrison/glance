// Sidebar: file tree, view switching, toolbar buttons and the resize handle.
import { app, diskPath } from "./state";
import { view } from "./editor";
import { FileTree } from "./tree";
import { openFile } from "./tabs";
import { treeMenu } from "./contextmenus";
import { focusSearch } from "./search";
import { renderOutline } from "./outlineview";
import { renderGitView } from "./gitview";
import { openRecentRoot, pickFolder, refreshProject } from "./project";
import { clearRecentRoots, recentRoots, scheduleSave } from "./session";
import { getState, pathKey, setState } from "./store";
import { renderMain } from "./views";
import { showMenu } from "./menu";
import { UI } from "./icons";
import { runCommand, shortcut } from "./commands";
import { $, basename, nativePath } from "./util";

export const tree = new FileTree(
  $("#tree"),
  (path, pin) => openFile(path, { pin }),
  (path, isDir, x, y) => treeMenu(path, isDir, x, y),
);

tree.onChange = () => scheduleSave();

const sidebar = $("#sidebar");

export type SideView = "files" | "search" | "outline" | "git";

export function showSideView(name: SideView) {
  sidebar.classList.remove("collapsed");
  document.querySelectorAll<HTMLElement>(".side-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  $("#view-files").classList.toggle("hidden", name !== "files");
  $("#view-search").classList.toggle("hidden", name !== "search");
  $("#view-outline").classList.toggle("hidden", name !== "outline");
  $("#view-git").classList.toggle("hidden", name !== "git");
  if (name === "outline") renderOutline();
  if (name === "git") renderGitView();
}

export function toggleSidebar() {
  sidebar.classList.toggle("collapsed");
  view.requestMeasure();
}

/** Show `path` in the file tree and focus the tree. */
export function revealInTree(path: string) {
  showSideView("files");
  tree.reveal(path);
  tree.focusTree();
}

document.querySelectorAll<HTMLElement>(".side-tab").forEach((b) => {
  b.onclick = () => (b.dataset.view === "search" ? focusSearch() : showSideView(b.dataset.view as SideView));
});

const iconBtn = (id: string, svg: string, fn: () => void) => {
  const b = $(id);
  b.innerHTML = svg;
  b.onclick = fn;
  return b;
};
iconBtn("#btn-open", UI.folder, () => pickFolder());
iconBtn("#btn-collapse", UI.collapse, () => tree.collapseAll());
iconBtn("#btn-settings", UI.gear, () => runCommand("settings.open"));
iconBtn("#btn-reveal", UI.reveal, () => { if (app.active) { tree.reveal(diskPath(app.active)); tree.focusTree(); } });
iconBtn("#btn-refresh", UI.refresh, () => refreshProject());
iconBtn("#btn-git-refresh", UI.refresh, () => runCommand("git.refresh"));
const ignBtn = iconBtn("#btn-ignored", UI.eyeOff, () => {
  tree.showIgnored = !tree.showIgnored;
  ignBtn.innerHTML = tree.showIgnored ? UI.eye : UI.eyeOff;
  ignBtn.classList.toggle("on", tree.showIgnored);
  ignBtn.title = tree.showIgnored ? "Hide ignored files" : "Show ignored files";
  tree.refresh();
});

// the folder name opens the recent folders menu
const rootName = $("#root-name");
rootName.onclick = () => {
  const r = rootName.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, [
    ...recentRoots().map((p) => ({
      label: basename(p) || p,
      shortcut: nativePath(p),
      checked: !!app.root && pathKey(p) === pathKey(app.root),
      action: () => { if (!app.root || pathKey(p) !== pathKey(app.root)) openRecentRoot(p); },
    })),
    "sep",
    { label: "Open Folder…", shortcut: shortcut("folder.open"), action: () => pickFolder() },
    { label: "Clear Recent Folders", action: () => { clearRecentRoots(); if (!app.active) renderMain(); } },
  ]);
};

// resizable sidebar
{
  const split = $("#splitter");
  const saved = getState("sidebarWidth");
  if (saved) sidebar.style.width = `${saved}px`;
  split.onmousedown = (e) => {
    e.preventDefault();
    split.classList.add("drag");
    document.body.classList.add("resizing");
    const move = (ev: MouseEvent) => { sidebar.style.width = `${Math.max(170, Math.min(800, ev.clientX))}px`; };
    const up = () => {
      split.classList.remove("drag");
      document.body.classList.remove("resizing");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setState("sidebarWidth", sidebar.offsetWidth);
      view.requestMeasure();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
}
