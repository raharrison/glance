// Right-click menus of the tree, the tabs and the content area.
import { app, relPath, type Tab } from "./state";
import { cursorPos, isShown, view } from "./editor";
import { goToDefinition } from "./definition";
import { activate, closeTab, closeTabs, keepOpen, openFile } from "./tabs";
import { revealInTree, tree } from "./sidebar";
import { searchFor, searchInFolder } from "./search";
import { editorName, openInEditor, openTerminal, revealInExplorer } from "./editors";
import { showMenu, type MenuItem } from "./menu";
import { setting } from "./settings";
import { available, getCommand, runCommand, shortcut } from "./commands";
import { inRepo } from "./gitstatus";
import { basename, copyText, dirname, winPath } from "./util";

/** A menu item that runs command `id` as it is, with its title (or `label`) and key; disabled when it can't run. */
const cmd = (id: string, label = getCommand(id).title): Exclude<MenuItem, "sep"> =>
  ({ label, shortcut: shortcut(id), disabled: !available(getCommand(id)), action: () => runCommand(id) });

export function treeMenu(path: string, isDir: boolean, x: number, y: number) {
  const dir = isDir ? path : dirname(path);
  const items: MenuItem[] = [];
  if (!isDir) {
    items.push(
      { label: "Open", action: () => openFile(path, { pin: true }) },
      { label: `Open in ${editorName()}`, shortcut: shortcut("file.openInEditor"), action: () => openInEditor(path) },
      "sep",
    );
  }
  items.push(
    { label: isDir ? "Find in Folder…" : "Find in Containing Folder…", action: () => searchInFolder(dir) },
    { label: "Open in Terminal", action: () => openTerminal(dir) },
    { label: "Reveal in File Explorer", action: () => revealInExplorer(path) },
    "sep",
    { label: "Copy Path", action: () => copyText(winPath(path), "path") },
    { label: "Copy Relative Path", action: () => copyText(relPath(path), "relative path") },
    { label: "Copy Name", action: () => copyText(basename(path), "name") },
  );
  if (isDir) items.push("sep", { label: "Collapse All", action: () => tree.collapseAll() });
  showMenu(x, y, items);
}

const previewToggle = (): MenuItem => ({ ...cmd("tabs.togglePreview", "Preview Tabs"), checked: setting("tabs.preview") });

/** Right-click on the empty part of the tab bar. */
export function tabBarMenu(x: number, y: number) {
  showMenu(x, y, [
    cmd("tabs.reopenClosed"),
    cmd("tabs.closeAll", "Close All"),
    "sep",
    previewToggle(),
  ]);
}

export function tabMenu(t: Tab, x: number, y: number) {
  const tabs = app.tabs;
  const i = tabs.indexOf(t);
  const items: MenuItem[] = [
    { label: "Close", shortcut: t === app.active ? shortcut("tabs.close") : undefined, action: () => closeTab(t) },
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
    { label: "Reveal in Explorer View", shortcut: t === app.active ? shortcut("file.revealInTree") : undefined, action: () => revealInTree(t.path) },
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
    { label: "Find in Files", shortcut: shortcut("search.focus"), disabled: !sel || sel.includes("\n"), action: () => searchFor(sel) },
  ];
  if (inEditor) {
    // the name right-clicked on, not the one at the cursor
    const pos = view.posAtCoords({ x, y });
    const def = cmd("editor.gotoDefinition");
    items.push("sep", { ...def, action: () => goToDefinition(pos ?? undefined) }, cmd("file.gotoSymbol", "Go to Symbol…"));
  }
  if (inRepo()) {
    items.push("sep");
    if (t.rev) items.push(cmd("git.openWorkingFile"));
    else if (t.state) items.push({ ...cmd("git.toggleDiff", "Show Changes"), checked: !!t.diff });
    if (inEditor) items.push(cmd("git.nextChange"), cmd("git.previousChange"));
    items.push(cmd("git.fileHistory"));
  }
  items.push(
    "sep",
    { label: `Open in ${editorName()}${inEditor ? ` at Line ${line}` : ""}`, shortcut: shortcut("file.openInEditor"), action: () => openInEditor() },
    "sep",
    cmd("file.copyPath"),
    { label: `Copy Relative Path${inEditor ? ":Line" : ""}`, action: () => copyText(relPath(t.path) + (inEditor ? `:${line}` : ""), "relative path") },
  );
  showMenu(x, y, items);
}
