// Right-click menus of the tree, the tabs and the content area.
import { app, diskPath, relPath, type Tab } from "./state";
import { cursorPos, isShown, view } from "./editor";
import { goToDefinition } from "./definition";
import { activate, closeTab, closeTabs, keepOpen, openFile, setPinned, unpinned } from "./tabs";
import { revealInTree, tree } from "./sidebar";
import { searchFor, searchInFolder } from "./search";
import { editorName, openInEditor, openTerminal, revealInExplorer } from "./editors";
import { showMenu, type MenuItem } from "./menu";
import { setting } from "./settings";
import { available, getCommand, runCommand, shortcut } from "./commands";
import { inRepo } from "./gitstatus";
import { bookmarks, toggleBookmark } from "./bookmarks";
import { lineOffset } from "./lineoffset";
import { stripAnsi } from "./ansi";
import { hasLogView } from "./logview";
import { basename, copyText, dirname, nativePath } from "./util";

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
    { label: "Copy Path", action: () => copyText(nativePath(path), "path") },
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
  // pinned tabs stay open, except when closed one by one
  const others = unpinned(tabs.filter((u) => u !== t));
  const right = unpinned(tabs.slice(i + 1));
  const items: MenuItem[] = [
    { label: "Close", shortcut: t === app.active ? shortcut("tabs.close") : undefined, action: () => closeTab(t) },
    { label: "Close Others", disabled: !others.length, action: () => closeTabs(others) },
    { label: "Close to the Right", disabled: !right.length, action: () => closeTabs(right) },
    { label: "Close All", disabled: !unpinned(tabs).length, action: () => closeTabs(unpinned(tabs)) },
    "sep",
  ];
  if (t.preview) items.push({ label: "Keep Open", action: () => keepOpen(t) });
  items.push(t.pinned ? { label: "Unpin", action: () => setPinned(t, false) } : { label: "Pin", action: () => setPinned(t, true) }, "sep");
  items.push(
    { label: "Copy Path", action: () => copyText(nativePath(t.path), "path") },
    { label: "Copy Relative Path", action: () => copyText(relPath(t.path), "relative path") },
    "sep",
    { label: "Reveal in Explorer View", shortcut: t === app.active ? shortcut("file.revealInTree") : undefined, action: () => revealInTree(diskPath(t)) },
    { label: "Reveal in File Explorer", action: () => revealInExplorer(diskPath(t)) },
    { label: `Open in ${editorName()}`, disabled: !!t.entry, action: () => { activate(t); openInEditor(t.path); } },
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
  // (as Ctrl+C does: hidden colour codes are not copied)
  const copied = hasLogView(t) && t.log.mode === "preview" ? stripAnsi(sel) : sel;
  const line = inEditor ? cursorPos().line : 1;
  const items: MenuItem[] = [
    { label: "Copy", shortcut: "Ctrl+C", disabled: !sel, action: () => copyText(copied, "selection") },
    { label: "Find in Files", shortcut: shortcut("search.focus"), disabled: !sel || sel.includes("\n"), action: () => searchFor(sel) },
  ];
  if (inEditor) {
    // the name right-clicked on, not the one at the cursor
    const pos = view.posAtCoords({ x, y });
    const def = cmd("editor.gotoDefinition");
    items.push("sep", { ...def, action: () => goToDefinition(pos ?? undefined) }, cmd("file.gotoSymbol", "Go to Symbol…"));
    // the line right-clicked on (a click in the gutter is on a line too), not the cursor's
    const ln = pos != null ? view.state.doc.lineAt(pos).number + view.state.facet(lineOffset) : line;
    const marked = bookmarks().some((m) => m.path === t.path && m.line === ln);
    items.push("sep", { ...cmd("bookmarks.toggle", marked ? "Remove Bookmark" : "Add Bookmark"), action: () => toggleBookmark(ln) });
  }
  if (inRepo()) {
    items.push("sep");
    if (t.rev) items.push(cmd("git.openWorkingFile"));
    else if (t.state && !t.entry) items.push({ ...cmd("git.toggleDiff", "Show Changes"), checked: !!t.diff });
    if (inEditor) items.push(cmd("git.nextChange"), cmd("git.previousChange"));
    items.push(cmd("git.fileHistory"));
  }
  items.push(
    "sep",
    { label: `Open in ${editorName()}${inEditor ? ` at Line ${line}` : ""}`, shortcut: shortcut("file.openInEditor"), disabled: !!t.entry, action: () => openInEditor() },
    "sep",
    cmd("file.copyPath"),
    { label: `Copy Relative Path${inEditor ? ":Line" : ""}`, action: () => copyText(relPath(t.path) + (inEditor ? `:${line}` : ""), "relative path") },
  );
  showMenu(x, y, items);
}
