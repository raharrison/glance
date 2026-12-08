// Sidebar: file tree, view switching, toolbar buttons and the resize handle.
import { app } from "./state";
import { view } from "./editor";
import { FileTree } from "./tree";
import { openFile } from "./tabs";
import { treeMenu } from "./contextmenus";
import { focusSearch } from "./search";
import { renderOutline } from "./outlineview";
import { pickFolder, refreshProject } from "./project";
import { UI } from "./icons";
import { $ } from "./util";

export const tree = new FileTree(
  $("#tree"),
  (path, pin) => openFile(path, { pin }),
  (path, isDir, x, y) => treeMenu(path, isDir, x, y),
);

const sidebar = $("#sidebar");

export function showSideView(name: "files" | "search" | "outline") {
  sidebar.classList.remove("collapsed");
  document.querySelectorAll<HTMLElement>(".side-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  $("#view-files").classList.toggle("hidden", name !== "files");
  $("#view-search").classList.toggle("hidden", name !== "search");
  $("#view-outline").classList.toggle("hidden", name !== "outline");
  if (name === "outline") renderOutline();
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
  b.onclick = () => (b.dataset.view === "search" ? focusSearch() : showSideView(b.dataset.view as "files" | "outline"));
});

const iconBtn = (id: string, svg: string, fn: () => void) => {
  const b = $(id);
  b.innerHTML = svg;
  b.onclick = fn;
  return b;
};
iconBtn("#btn-open", UI.folder, () => pickFolder());
iconBtn("#btn-collapse", UI.collapse, () => tree.collapseAll());
iconBtn("#btn-reveal", UI.reveal, () => { if (app.active) { tree.reveal(app.active.path); tree.focusTree(); } });
iconBtn("#btn-refresh", UI.refresh, () => refreshProject());
const ignBtn = iconBtn("#btn-ignored", UI.eyeOff, () => {
  tree.showIgnored = !tree.showIgnored;
  ignBtn.innerHTML = tree.showIgnored ? UI.eye : UI.eyeOff;
  ignBtn.classList.toggle("on", tree.showIgnored);
  ignBtn.title = tree.showIgnored ? "Hide ignored files" : "Show ignored files";
  tree.refresh();
});

// resizable sidebar
{
  const split = $("#splitter");
  const saved = Number(localStorage.getItem("sidebarW"));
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
      localStorage.setItem("sidebarW", String(sidebar.offsetWidth));
      view.requestMeasure();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
}
