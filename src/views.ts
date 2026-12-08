// The main content area (editor / rendered view / image and other placeholders / welcome),
// breadcrumbs and the status bar.
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { EditorView } from "@codemirror/view";
import { app, relPath, type Tab } from "./state";
import { isShown, jumpTo, setWrap, showState, view, wrapOn } from "./editor";
import { isExternal, resolvePath, scrollToAnchor } from "./markdown";
import { MODE_SETTING, PREVIEW_LABEL, renderRich } from "./rich";
import { activate, forceLoad, openFile } from "./tabs";
import { revealInTree } from "./sidebar";
import { editors, openInEditor, preferredEditor, setPreferredEditor } from "./editors";
import { openRecentRoot, pickFolder } from "./project";
import { recentRoots, recordNav, removeRecentRoot } from "./session";
import { onSetting, setSetting } from "./settings";
import { keyParts, shortcut } from "./commands";
import { pathKey } from "./store";
import { showMenu } from "./menu";
import { fileIcon, iconImg, UI } from "./icons";
import { hasChanges, toggleDiff } from "./gitstatus";
import { commitTitle, shortSha } from "./git";
import { $, basename, el, fmtSize, winPath } from "./util";

const editorEl = $("#editor");
const richEl = $("#rich-view");
const altEl = $("#alt-view");
const welcomeEl = $("#welcome");

// ------------------------------------------------------------------ main area

function saveEditor() {
  const t = app.shownTab;
  if (t?.state) {
    t.state = view.state;
    t.topPos = view.lineBlockAtHeight(view.scrollDOM.scrollTop).from;
  }
}

/** Stops the rendering and listeners of what the rich view shows */
let richAbort: AbortController | null = null;
/** The rich view has finished rendering (its scroll position means something) */
let richReady = false;

export function saveRichScroll(t: Tab) {
  if (app.shownRich === t && richReady) t.rich!.scroll = richEl.scrollTop;
}

function clearRich() {
  richAbort?.abort();
  richAbort = null;
  richReady = false;
  richEl.replaceChildren();
}

export function renderMain(restore = true) {
  const t = app.active;
  const mode = !t ? "none" : t.state ? (t.rich?.mode === "preview" ? "rich" : "editor") : "alt";

  if (app.shownRich && (mode !== "rich" || app.shownRich !== t)) {
    saveRichScroll(app.shownRich);
    app.shownRich = null;
  }
  if (mode !== "rich") clearRich();
  // the editor only holds a tab while it is visible: its scroll position can't be read once hidden
  if (app.shownTab && (mode !== "editor" || app.shownTab !== t)) {
    saveEditor();
    app.shownTab = null;
  }

  welcomeEl.classList.toggle("hidden", mode !== "none");
  editorEl.classList.toggle("hidden", mode !== "editor");
  richEl.classList.toggle("hidden", mode !== "rich");
  altEl.classList.toggle("hidden", mode !== "alt");

  if (mode === "none") return renderWelcome();
  if (mode === "alt") return renderAlt(t!);
  if (mode === "rich") {
    if (app.shownRich !== t) {
      const tab = t!;
      clearRich();
      const ctrl = (richAbort = new AbortController());
      app.shownRich = tab;
      const rich = tab.rich!;
      const scroll = restore ? rich.scroll : 0;
      const ctx = { signal: ctrl.signal, memo: (rich.memo ??= {}), showSource: (line: number) => showSourceAt(tab, line) };
      renderRich(richEl, tab, tab.state!.doc.toString(), app.root, ctx)
        .catch((e) => {
          if (ctrl.signal.aborted) return;
          richEl.replaceChildren(el("div", "rich-error", `Could not show this file: ${e}`));
        })
        .then(() => {
          if (ctrl.signal.aborted) return;
          richReady = true;
          richEl.scrollTop = scroll;
        });
    }
    return;
  }
  if (app.shownTab !== t) {
    showState(t!.state!);
    app.shownTab = t;
    // always: the scroller otherwise keeps the offset of the previous document
    if (restore) view.dispatch({ effects: EditorView.scrollIntoView(t!.topPos ?? 0, { y: "start" }) });
  }
}

/** Show a tab's rendered view or its source; `remember` makes it the default for files of its kind. */
export function setRichMode(t: Tab, mode: "preview" | "source", remember = true) {
  if (!t.rich || t.rich.mode === mode) return;
  saveRichScroll(t);
  t.rich.mode = mode;
  if (remember) setSetting(MODE_SETTING[t.rich.kind], mode);
  if (app.active !== t) return;
  activate(t);
  if (mode === "source") view.focus();
  else richEl.focus();
}

/** Leave the rendered view of the active tab for its source at `line`; Back returns to the rendered view.
 *  (Not openFile: that would open the working file in place of a version from git.) */
function showSourceAt(t: Tab, line: number) {
  if (app.active !== t) return;
  recordNav();
  setRichMode(t, "source", false);
  if (isShown(t)) jumpTo(line);
}

export function showAnchor(t: Tab, anchor: string) {
  if (app.shownRich === t) scrollToAnchor(richEl, anchor);
}

// links inside the markdown preview
function linkTarget(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  if (a) e.preventDefault(); // never let the webview navigate or open a window
  return a?.getAttribute("href");
}
richEl.addEventListener("click", (e) => {
  const href = linkTarget(e);
  const t = app.active;
  if (!href || !t) return;
  if (href.startsWith("#")) return showAnchor(t, href.slice(1));
  if (isExternal(href)) {
    if (/^(https?|mailto):/i.test(href)) openUrl(href).catch(() => {});
    return;
  }
  const [p, anchor] = href.split("#");
  openFile(resolvePath(t.path, p, app.root), { anchor, pin: !t.preview });
});
richEl.addEventListener("auxclick", (e) => { linkTarget(e); });

function renderAlt(t: Tab) {
  altEl.replaceChildren();
  if (t.loading) return; // a restored tab reading its file for the first time
  const reload = (label: string) => {
    const b = el("button", "btn", label);
    b.onclick = () => forceLoad(t);
    return b;
  };
  const c = t.content;
  if (t.error || !c) {
    altEl.append(el("div", "alt-title", "Could not open file"), el("div", undefined, t.error ?? "unknown error"));
  } else if (c.kind === "image") {
    const img = el("img");
    const info = el("div", "alt-info", fmtSize(c.size));
    img.onload = () => {
      if (img.naturalWidth <= 64) img.classList.add("pixel");
      info.textContent = `${img.naturalWidth} × ${img.naturalHeight}  ·  ${fmtSize(c.size)}`;
    };
    img.onerror = () => { info.textContent = `Could not display image  ·  ${fmtSize(c.size)}`; };
    // straight from disk; the version defeats the cache after a live reload
    img.src = `${convertFileSrc(t.path)}?v=${t.version}`;
    altEl.append(img, info);
    if (t.name.toLowerCase().endsWith(".svg")) altEl.append(reload("View source"));
  } else if (c.kind === "binary") {
    altEl.append(el("div", "alt-title", "Binary file"), el("div", "alt-info", fmtSize(c.size)), reload("Open as text anyway"));
  } else if (c.kind === "large") {
    altEl.append(el("div", "alt-title", "Large file"), el("div", "alt-info", fmtSize(c.size)), reload("Open anyway"));
  }
}

function renderWelcome() {
  welcomeEl.replaceChildren();
  const logo = el("div", "logo");
  logo.innerHTML = `<svg viewBox="0 0 64 64" width="72" height="72" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M24 18L10 32l14 14M40 18l14 14-14 14M35 14l-6 36"/></svg>`;
  welcomeEl.append(logo);
  if (!app.root) {
    const b = el("button", "btn primary", "Open Folder");
    b.onclick = () => pickFolder();
    welcomeEl.append(b, el("div", "hint", "or drop a folder onto the window"));
    renderRecentRoots(10);
    return;
  }
  const table = el("table", "shortcuts");
  // [label, command ids]: keys come from the command registry
  const rows: [string, string[]][] = [
    ["Go to File", ["file.goto"]],
    ["Show All Commands", ["palette.commands"]],
    ["Go Back / Forward", ["nav.back", "nav.forward"]],
    ["Reopen Closed Tab", ["tabs.reopenClosed"]],
    ["Search in Files", ["search.focus"]],
    ["Find in File", ["editor.find"]],
    ["Go to Line", ["file.gotoLine"]],
    ["Next Search Result", ["search.next"]],
    ["Toggle Preview / Source", ["view.togglePreview"]],
    ["Focus File Tree", ["view.files"]],
    ["Toggle Sidebar", ["view.toggleSidebar"]],
    ["Settings", ["settings.open"]],
  ];
  for (const [d, ids] of rows) {
    const tr = el("tr");
    const td = el("td");
    ids.forEach((id, i) => {
      if (i) td.append(el("span", "kbd-or", "/"));
      for (const part of keyParts(shortcut(id))) td.append(el("kbd", undefined, KEY_GLYPH[part] ?? part));
    });
    tr.append(el("td", undefined, d), td);
    table.append(tr);
  }
  welcomeEl.append(table);
  renderRecentRoots(5);
}

const KEY_GLYPH: Record<string, string> = { Left: "←", Right: "→", Up: "↑", Down: "↓" };

/** Recent folders on the welcome screen (without the open one). */
function renderRecentRoots(max: number) {
  const roots = recentRoots().filter((r) => !app.root || pathKey(r) !== pathKey(app.root)).slice(0, max);
  if (!roots.length) return;
  const box = el("div", "recent-roots");
  box.append(el("div", "recent-head", "Recent"));
  for (const r of roots) {
    const row = el("div", "recent-root");
    row.title = winPath(r);
    row.append(el("span", "recent-name", basename(r) || r), el("span", "recent-path", winPath(r)));
    const x = el("span", "recent-remove");
    x.innerHTML = UI.close;
    x.title = "Remove from list";
    x.onclick = (e) => { e.stopPropagation(); removeRecentRoot(r); renderMain(); };
    row.append(x);
    row.onclick = async () => { if (!(await openRecentRoot(r))) renderMain(); };
    box.append(row);
  }
  welcomeEl.append(box);
}

export const toggleWrap = () => setWrap(!wrapOn);
onSetting("editor.wordWrap", () => renderCrumbs());

// ------------------------------------------------------------------ breadcrumbs + view actions

const crumbs = $("#crumbs");
const crumbPath = $("#crumb-path");
const crumbActions = $("#crumb-actions");

export function renderCrumbs() {
  const t = app.active;
  crumbs.classList.toggle("hidden", !t);
  if (!t) return;
  crumbPath.replaceChildren();
  const rel = relPath(t.path);
  const segs = rel.split("/");
  // folder path of each crumb; files outside the folder show their absolute path
  let acc = rel !== t.path && app.root ? app.root.replace(/\/$/, "") : "";
  segs.forEach((s, i) => {
    if (i) { const sep = el("span", "crumb-sep"); sep.innerHTML = UI.chevron; crumbPath.append(sep); }
    acc = acc ? `${acc}/${s}` : s;
    const c = el("span", "crumb" + (i === segs.length - 1 ? " last" : ""));
    if (i === segs.length - 1) c.append(iconImg(fileIcon(s)));
    c.append(el("span", undefined, s));
    const target = acc;
    c.onclick = () => revealInTree(target);
    crumbPath.append(c);
  });

  crumbActions.replaceChildren();
  if (t.rich && t.state) {
    const seg = el("div", "segmented");
    for (const mode of ["preview", "source"] as const) {
      const b = el("button", t.rich.mode === mode ? "on" : "", mode === "preview" ? PREVIEW_LABEL[t.rich.kind] : "Source");
      b.title = "Toggle preview / source (Ctrl+Shift+V)";
      b.onclick = () => setRichMode(t, mode);
      seg.append(b);
    }
    crumbActions.append(seg);
  }
  if (t.rev) {
    const chip = el("span", "rev-chip");
    chip.title = commitTitle(t.rev);
    chip.append(el("span", "rev-sha", shortSha(t.rev.sha)), el("span", "rev-summary", t.rev.summary));
    crumbActions.append(chip);
    if (app.gitFiles.get(t.path) !== "D") {
      const b = el("button", "text-btn", "Open File");
      b.title = "Open the working file";
      b.onclick = () => openFile(t.path, { pin: true });
      crumbActions.append(b);
    }
  } else if (t.state && (t.diff || hasChanges(t.path))) {
    const d = el("button", "icon-btn" + (t.diff ? " on" : ""));
    d.innerHTML = UI.diff;
    d.title = t.diff ? "Hide changes" : "Show changes against HEAD (Alt+F5 / Shift+Alt+F5: next / previous change)";
    d.onclick = () => toggleDiff(t);
    crumbActions.append(d);
  }
  const ed = preferredEditor();
  if (ed) {
    const split = el("div", "split-btn");
    const main = el("button", "split-main");
    main.innerHTML = UI.external;
    main.append(el("span", undefined, ed.name));
    main.title = `Open in ${ed.name} (Ctrl+E)`;
    main.onclick = () => openInEditor();
    const more = el("button", "split-more");
    more.innerHTML = UI.down;
    more.title = "Choose editor";
    more.onclick = () => {
      const r = more.getBoundingClientRect();
      showMenu(r.left - 120, r.bottom + 4, editors.map((e) => ({
        label: e.name,
        checked: e.id === ed.id,
        action: () => { setPreferredEditor(e.id); renderCrumbs(); openInEditor(undefined, undefined, undefined, e.id); },
      })));
    };
    split.append(main, more);
    crumbActions.append(split);
  }
  if (t.state) {
    const w = el("button", "icon-btn" + (wrapOn ? " on" : ""));
    w.innerHTML = UI.wrap;
    w.title = "Toggle word wrap (Alt+Z)";
    w.onclick = toggleWrap;
    crumbActions.append(w);
  }
}

// ------------------------------------------------------------------ status bar

const statusLeft = $("#status-left");
const statusRight = $("#status-right");

export function updateStatus() {
  statusLeft.replaceChildren();
  if (app.gitBranch) {
    const b = el("span", "branch");
    b.innerHTML = UI.branch;
    b.append(app.gitBranch);
    statusLeft.append(b);
  }
  if (app.root) statusLeft.append(el("span", undefined, `${app.root}${app.indexInfo ? "   ·   " + app.indexInfo : ""}`));
  const right: string[] = [];
  const t = app.active;
  if (t?.state) {
    if (isShown(t)) {
      const s = view.state;
      const head = s.selection.main.head;
      const line = s.doc.lineAt(head);
      const selLen = Math.abs(s.selection.main.to - s.selection.main.from);
      right.push(`Ln ${line.number}, Col ${head - line.from + 1}${selLen ? ` (${selLen} selected)` : ""}`);
    }
    right.push(t.lang ?? "Plain Text");
    if (t.content?.kind === "text") {
      right.push(t.content.encoding + (t.content.lossy ? " (lossy)" : ""));
      right.push(`${t.state.doc.lines.toLocaleString()} lines`);
      right.push(fmtSize(t.content.size));
    }
  }
  statusRight.textContent = right.join("     ");
}
