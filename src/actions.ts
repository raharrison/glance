// Every command of the app, with its keys. Menus and the palette look them up by id (commands.ts).
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { command } from "./commands";
import { app, diskPath, gitCode, onDisk, relPath } from "./state";
import { isShown, view } from "./editor";
import { closeTab, closeTabs, cycleTab, keepOpen, setPinned, showPage, unpinned } from "./tabs";
import { bookmarks, clearAllBookmarks, clearFileBookmarks, fileHasBookmarks, gotoBookmark, revealBookmarks, toggleBookmark } from "./bookmarks";
import { setLogMode, setRichMode, toggleWrap } from "./views";
import { revealInTree, showSideView, toggleSidebar, tree } from "./sidebar";
import { focusSearch, nextResult } from "./search";
import { openLinePrompt, openPalette } from "./palette";
import { openInEditor, openTerminal, revealInExplorer } from "./editors";
import { pickFolder } from "./project";
import { navigate, reopenClosed } from "./session";
import { setSetting, setting, THEMES } from "./settings";
import { showMenu } from "./menu";
import { zoom } from "./zoom";
import { openSettings, openSettingsFile } from "./settingsview";
import { basename, copyText, toast, nativePath } from "./util";
import { startupTimings } from "./startup";
import { gotoChange, inRepo, toggleDiff } from "./gitstatus";
import { openChange, refreshGitView } from "./gitview";
import { openFile } from "./tabs";
import { goToDefinition } from "./definition";
import { setFollow } from "./follow";
import { hasLogView } from "./logview";

const hasTab = () => !!app.active;
const hasRoot = () => !!app.root;
const editorShown = () => isShown(app.active);
/** Focus is in a text box outside the editor (sidebar search, palette, settings): it keeps keys it has a use for */
const inTextBox = () => {
  const a = document.activeElement;
  return !!a?.closest("input, select, textarea") && !a.closest(".cm-editor");
};

// ------------------------------------------------------------------ files and folders

command({ id: "file.goto", category: "Go", title: "Go to File…", keys: ["Ctrl+P"], run: () => openPalette() });
command({ id: "palette.commands", title: "Show All Commands", keys: ["Ctrl+Shift+P", "F1"], palette: false, run: () => openPalette(">") });
command({ id: "file.gotoSymbol", category: "Go", title: "Go to Symbol in File…", keys: ["Ctrl+Shift+O"], run: () => openPalette("@") });
command({
  id: "file.gotoLine", category: "Go", title: "Go to Line…", keys: ["Ctrl+G"],
  when: () => editorShown() || app.active?.rich?.mode === "preview",
  run: () => {
    const t = app.active!;
    if (t.rich?.mode === "preview") setRichMode(t, "source", false);
    // a large file: lines of the whole file, which may be on another page
    if (t.page) openLinePrompt(t);
    else gotoLine(view);
  },
});
command({
  id: "view.nextPage", category: "View", title: "Next Page of Large File", keys: ["Alt+PageDown"],
  when: () => !!app.active?.page, run: () => showPage(app.active!, app.active!.page!.n + 1),
});
command({
  id: "view.previousPage", category: "View", title: "Previous Page of Large File", keys: ["Alt+PageUp"],
  when: () => !!app.active?.page, run: () => showPage(app.active!, app.active!.page!.n - 1),
});
command({
  id: "editor.gotoDefinition", category: "Go", title: "Go to Definition", keys: ["F12"], when: () => editorShown() && hasRoot(),
  run: () => goToDefinition(),
});
command({ id: "nav.back", category: "Go", title: "Back", keys: ["Alt+Left"], run: () => navigate(-1) });
command({ id: "nav.forward", category: "Go", title: "Forward", keys: ["Alt+Right"], run: () => navigate(1) });

command({ id: "folder.open", category: "File", title: "Open Folder…", keys: ["Ctrl+O"], run: () => pickFolder() });
command({
  id: "file.openInEditor", category: "File", title: "Open in External Editor", keys: ["Ctrl+E"], when: () => !!app.active && !app.active.entry,
  run: () => openInEditor(),
});
command({
  id: "file.copyPath", category: "File", title: "Copy Path", keys: ["Shift+Alt+C"], when: hasTab,
  run: () => copyText(nativePath(app.active!.path), "path"),
});
command({
  id: "file.copyRelativePath", category: "File", title: "Copy Relative Path", when: hasTab,
  run: () => copyText(relPath(app.active!.path), "relative path"),
});
command({
  id: "file.copyName", category: "File", title: "Copy Name", when: hasTab,
  run: () => copyText(basename(app.active!.path), "name"),
});
command({
  id: "file.revealInTree", category: "File", title: "Reveal in Explorer View", keys: ["Alt+L"], when: hasTab,
  run: () => revealInTree(diskPath(app.active!)),
});
command({
  id: "file.revealInExplorer", category: "File", title: "Reveal in File Explorer", when: hasTab,
  run: () => revealInExplorer(diskPath(app.active!)),
});
command({ id: "folder.openTerminal", category: "File", title: "Open Folder in Terminal", when: hasRoot, run: () => openTerminal(app.root!) });

// ------------------------------------------------------------------ tabs

command({ id: "tabs.close", category: "Tabs", title: "Close Tab", keys: ["Ctrl+W"], when: hasTab, run: () => closeTab(app.active!) });
// pinned tabs are left open by these
const otherTabs = () => unpinned(app.tabs.filter((t) => t !== app.active));
command({
  id: "tabs.closeOthers", category: "Tabs", title: "Close Other Tabs", when: () => !!app.active && otherTabs().length > 0,
  run: () => closeTabs(otherTabs()),
});
command({
  id: "tabs.closeAll", category: "Tabs", title: "Close All Tabs", when: () => unpinned(app.tabs).length > 0,
  run: () => closeTabs(unpinned(app.tabs)),
});
command({ id: "tabs.pin", category: "Tabs", title: "Pin Tab", when: () => !!app.active && !app.active.pinned, run: () => setPinned(app.active!, true) });
command({ id: "tabs.unpin", category: "Tabs", title: "Unpin Tab", when: () => !!app.active?.pinned, run: () => setPinned(app.active!, false) });
command({ id: "tabs.reopenClosed", category: "Tabs", title: "Reopen Closed Tab", keys: ["Ctrl+Shift+T"], run: () => reopenClosed() });
command({ id: "tabs.next", category: "Tabs", title: "Next Tab", keys: ["Ctrl+Tab"], run: () => cycleTab(1) });
command({ id: "tabs.previous", category: "Tabs", title: "Previous Tab", keys: ["Ctrl+Shift+Tab"], run: () => cycleTab(-1) });
command({
  id: "tabs.keepOpen", category: "Tabs", title: "Keep Tab Open", when: () => !!app.active?.preview,
  run: () => keepOpen(app.active!),
});
command({
  id: "tabs.togglePreview", category: "Tabs", title: "Toggle Preview Tabs",
  run: () => setSetting("tabs.preview", !setting("tabs.preview")),
});

// ------------------------------------------------------------------ bookmarks

const hasBookmarks = () => bookmarks().length > 0;
command({
  id: "bookmarks.toggle", category: "Bookmarks", title: "Toggle Bookmark", keys: ["Ctrl+F2"],
  when: () => editorShown() && onDisk(app.active!), run: () => toggleBookmark(),
});
command({ id: "bookmarks.next", category: "Bookmarks", title: "Next Bookmark", keys: ["F2"], when: hasBookmarks, run: () => gotoBookmark(1) });
command({ id: "bookmarks.previous", category: "Bookmarks", title: "Previous Bookmark", keys: ["Shift+F2"], when: hasBookmarks, run: () => gotoBookmark(-1) });
command({
  id: "bookmarks.show", category: "Bookmarks", title: "Show Bookmarks", when: hasBookmarks,
  run: () => { showSideView("files"); revealBookmarks(); },
});
command({
  id: "bookmarks.clearFile", category: "Bookmarks", title: "Remove Bookmarks in File",
  when: () => !!app.active && fileHasBookmarks(app.active.path), run: () => clearFileBookmarks(app.active!.path),
});
command({ id: "bookmarks.clearAll", category: "Bookmarks", title: "Remove All Bookmarks", when: hasBookmarks, run: () => clearAllBookmarks() });

// ------------------------------------------------------------------ find and search

command({
  id: "editor.find", category: "Find", title: "Find in File", keys: ["Ctrl+F"],
  when: () => !!app.active,
  run: () => {
    if (inTextBox()) return false;
    const t = app.active!;
    if (t.rich?.mode === "preview") setRichMode(t, "source", false);
    if (!isShown(t)) return;
    view.focus();
    openSearchPanel(view);
  },
});
command({ id: "search.focus", category: "Find", title: "Search in Files", keys: ["Ctrl+Shift+F"], run: () => focusSearch() });
command({ id: "search.next", category: "Find", title: "Next Search Result", keys: ["F4"], run: () => nextResult(1) });
command({ id: "search.previous", category: "Find", title: "Previous Search Result", keys: ["Shift+F4"], run: () => nextResult(-1) });

// ------------------------------------------------------------------ view

command({ id: "view.files", category: "View", title: "Show Files", keys: ["Ctrl+Shift+E"], run: () => { showSideView("files"); tree.focusTree(); } });
command({ id: "view.outline", category: "View", title: "Show Outline", run: () => showSideView("outline") });
command({ id: "view.toggleSidebar", category: "View", title: "Toggle Sidebar", keys: ["Ctrl+B"], run: () => toggleSidebar() });
command({ id: "view.collapseFolders", category: "View", title: "Collapse All Folders", when: hasRoot, run: () => tree.collapseAll() });
command({
  id: "view.toggleFollow", category: "View", title: "Toggle Follow File End (tail -f)",
  when: () => !!app.active?.state && onDisk(app.active), run: () => setFollow(app.active!, !app.active!.follow),
});
command({ id: "view.toggleWordWrap", category: "View", title: "Toggle Word Wrap", keys: ["Alt+Z"], run: () => toggleWrap() });
const toggle = (k: "editor.lineNumbers" | "editor.indentGuides" | "editor.renderWhitespace") => () => setSetting(k, !setting(k));
command({ id: "view.toggleLineNumbers", category: "View", title: "Toggle Line Numbers", run: toggle("editor.lineNumbers") });
command({ id: "view.toggleIndentGuides", category: "View", title: "Toggle Indent Guides", run: toggle("editor.indentGuides") });
command({ id: "view.toggleWhitespace", category: "View", title: "Toggle Whitespace", run: toggle("editor.renderWhitespace") });
command({
  id: "view.togglePreview", category: "View", title: "Toggle Preview / Source", keys: ["Ctrl+Shift+V"],
  when: () => !!app.active?.rich || hasLogView(app.active),
  run: () => {
    if (inTextBox()) return false; // paste as plain text
    const t = app.active!;
    if (!t.rich) return setLogMode(t, t.log!.mode === "preview" ? "source" : "preview");
    setRichMode(t, t.rich!.mode === "preview" ? "source" : "preview");
  },
});
// Ctrl+Shift+= types "+", and so does the numpad key
command({ id: "view.zoomIn", category: "View", title: "Zoom In", keys: ["Ctrl+=", "Ctrl+Shift++", "Ctrl++"], run: () => zoom(1) });
command({ id: "view.zoomOut", category: "View", title: "Zoom Out", keys: ["Ctrl+-", "Ctrl+Shift+_"], run: () => zoom(-1) });
command({ id: "view.zoomReset", category: "View", title: "Reset Zoom", keys: ["Ctrl+0"], run: () => zoom(0) });

// ------------------------------------------------------------------ git

const workingText = () => !!app.active?.state && onDisk(app.active);
command({ id: "view.git", category: "View", title: "Show Git", keys: ["Ctrl+Shift+G"], run: () => showSideView("git") });
command({ id: "git.refresh", category: "Git", title: "Refresh Git Status", when: hasRoot, run: () => refreshGitView() });
command({
  id: "git.toggleDiff", category: "Git", title: "Toggle Changes (Compare with HEAD)",
  when: () => inRepo() && workingText(), run: () => toggleDiff(app.active!),
});
command({
  id: "git.openChanges", category: "Git", title: "Open Changes",
  when: () => inRepo() && !!app.active && onDisk(app.active) && !!gitCode(app.gitFiles, app.active.path),
  run: () => openChange(app.active!.path, true),
});
command({ id: "git.nextChange", category: "Git", title: "Next Change", keys: ["Alt+F5"], when: editorShown, run: () => gotoChange(1) });
command({ id: "git.previousChange", category: "Git", title: "Previous Change", keys: ["Shift+Alt+F5"], when: editorShown, run: () => gotoChange(-1) });
command({ id: "git.fileHistory", category: "Git", title: "Show File History", when: () => inRepo() && hasTab(), run: () => showSideView("git") });
command({
  id: "git.toggleBlame", category: "Git", title: "Toggle Inline Blame",
  run: () => setSetting("git.blame", !setting("git.blame")),
});
command({
  id: "git.openWorkingFile", category: "Git", title: "Open Working File",
  when: () => !!app.active?.rev && app.gitFiles.get(app.active.path) !== "D",
  run: () => openFile(app.active!.path, { pin: true }),
});

// ------------------------------------------------------------------ preferences

command({ id: "settings.open", category: "Preferences", title: "Open Settings", keys: ["Ctrl+,"], run: () => openSettings() });
command({
  id: "settings.theme", category: "Preferences", title: "Colour Theme…",
  run: () => showMenu(window.innerWidth / 2 - 90, 60, THEMES.map((th) => ({
    label: th.label, checked: setting("ui.theme") === th.value, action: () => setSetting("ui.theme", th.value),
  }))),
});
command({
  id: "settings.openJson", category: "Preferences", title: "Open Settings File (JSON)",
  run: () => openSettingsFile(),
});

command({
  id: "dev.startupTimings", category: "Developer", title: "Startup Timings",
  run: async () => {
    const t = await startupTimings().catch((e) => { toast(String(e)); return null; });
    if (t) toast(t.map((x) => `${Math.round(x.ms).toString().padStart(5)} ms  ${x.name}`).join("\n"), 15000);
  },
});

// swallows the webview's own reload keys, so a stray F5 doesn't reset the app
command({ id: "app.blockReload", title: "Block Reload", keys: ["F5", "Shift+F5", "Ctrl+F5", "Ctrl+R", "Ctrl+Shift+R"], palette: false, run: () => {} });
