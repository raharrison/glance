// Right-click menus of the tree, the tabs and the content area.
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { app, relPath, type Tab } from "./state";
import { cursorPos, isShown, view } from "./editor";
import { activate, closeTab, closeTabs, keepOpen, openFile } from "./tabs";
import { revealInTree, tree } from "./sidebar";
import { searchFor, searchInFolder } from "./search";
import { openPalette } from "./palette";
import { openInEditor, preferredEditor } from "./editors";
import { showMenu, type MenuItem } from "./menu";
import { reopenClosed } from "./session";
import { setSetting, setting } from "./settings";
import { basename, copyText, dirname, toast, winPath } from "./util";

const editorName = () => preferredEditor()?.name ?? "Editor";
const revealInExplorer = (path: string) => revealItemInDir(winPath(path)).catch((e) => toast(String(e)));

export function treeMenu(path: string, isDir: boolean, x: number, y: number) {
  const dir = isDir ? path : dirname(path);
  const items: MenuItem[] = [];
  if (!isDir) {
    items.push(
      { label: "Open", action: () => openFile(path, { pin: true }) },
      { label: `Open in ${editorName()}`, shortcut: "Ctrl+E", action: () => openInEditor(path) },
      "sep",
    );
  }
  items.push(
    { label: isDir ? "Find in Folder…" : "Find in Containing Folder…", action: () => searchInFolder(dir) },
    { label: "Open in Terminal", action: () => invoke("open_terminal", { dir }).catch((e) => toast(String(e))) },
    { label: "Reveal in File Explorer", action: () => revealInExplorer(path) },
    "sep",
    { label: "Copy Path", shortcut: "Shift+Alt+C", action: () => copyText(winPath(path), "path") },
    { label: "Copy Relative Path", action: () => copyText(relPath(path), "relative path") },
    { label: "Copy Name", action: () => copyText(basename(path), "name") },
  );
  if (isDir) items.push("sep", { label: "Collapse All", action: () => tree.collapseAll() });
  showMenu(x, y, items);
}

const previewToggle = (): MenuItem => ({
  label: "Preview Tabs",
  checked: setting("tabs.preview"),
  action: () => setSetting("tabs.preview", !setting("tabs.preview")),
});

/** Right-click on the empty part of the tab bar. */
export function tabBarMenu(x: number, y: number) {
  showMenu(x, y, [
    { label: "Reopen Closed Tab", shortcut: "Ctrl+Shift+T", action: () => reopenClosed() },
    { label: "Close All", disabled: !app.tabs.length, action: () => closeTabs(app.tabs) },
    "sep",
    previewToggle(),
  ]);
}

export function tabMenu(t: Tab, x: number, y: number) {
  const tabs = app.tabs;
  const i = tabs.indexOf(t);
  const items: MenuItem[] = [
    { label: "Close", shortcut: "Ctrl+W", action: () => closeTab(t) },
    { label: "Close Others", disabled: tabs.length < 2, action: () => closeTabs(tabs.filter((u) => u !== t)) },
    { label: "Close to the Right", disabled: i === tabs.length - 1, action: () => closeTabs(tabs.slice(i + 1)) },
    { label: "Close All", action: () => closeTabs(tabs) },
    "sep",
  ];
  if (t.preview) items.push({ label: "Keep Open", action: () => keepOpen(t) }, "sep");
  items.push(
    { label: "Copy Path", action: () => copyText(winPath(t.path), "path") },
    { label: "Copy Relative Path", action: () => copyText(relPath(t.path), "relative path") },
    "sep",
    { label: "Reveal in Explorer View", shortcut: "Alt+L", action: () => revealInTree(t.path) },
    { label: "Reveal in File Explorer", action: () => revealInExplorer(t.path) },
    { label: `Open in ${editorName()}`, action: () => { activate(t); openInEditor(t.path); } },
    "sep",
    previewToggle(),
  );
  showMenu(x, y, items);
}

export function contentMenu(x: number, y: number) {
  const t = app.active;
  if (!t) return;
  const inEditor = isShown(t);
  const sel = inEditor
    ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)
    : window.getSelection()?.toString() ?? "";
  const line = inEditor ? cursorPos().line : 1;
  const items: MenuItem[] = [
    { label: "Copy", shortcut: "Ctrl+C", disabled: !sel, action: () => copyText(sel, "selection") },
    { label: "Find in Files", shortcut: "Ctrl+Shift+F", disabled: !sel || sel.includes("\n"), action: () => searchFor(sel) },
  ];
  if (inEditor) items.push({ label: "Go to Symbol…", shortcut: "Ctrl+Shift+O", action: () => openPalette("@") });
  items.push(
    "sep",
    { label: `Open in ${editorName()}${inEditor ? ` at Line ${line}` : ""}`, shortcut: "Ctrl+E", action: () => openInEditor() },
    "sep",
    { label: "Copy Path", action: () => copyText(winPath(t.path), "path") },
    { label: `Copy Relative Path${inEditor ? ":Line" : ""}`, action: () => copyText(relPath(t.path) + (inEditor ? `:${line}` : ""), "relative path") },
  );
  showMenu(x, y, items);
}
