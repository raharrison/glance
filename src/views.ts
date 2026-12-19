// The main content area (editor / rendered view / image and other placeholders / welcome),
// breadcrumbs and the status bar.
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { EditorView } from "@codemirror/view";
import { app, inRoot, onDisk, relPath, type Tab } from "./state";
import { dispatchTab, isShown, jumpTo, setWrap, showState, view, wrapOn } from "./editor";
import { isExternal, previewTopLine, resolvePath, scrollPreviewToLine, scrollToAnchor } from "./mdlinks";
import { MODE_SETTING, PREVIEW_LABEL, renderRich } from "./rich";
import { renderImage } from "./imageview";
import { renderMedia } from "./mediaview";
import { renderFont } from "./fontview";
import { isLogFile, setFollow } from "./follow";
import { renderArchive } from "./archiveview";
import { hasLogView, updateLogView } from "./logview";
import { renderHex } from "./hexview";
import { activate, forceLoad, openEntry, openFile, showPage } from "./tabs";
import { lineOffsetOf, pageCount, pageLines } from "./pager";
import { revealInTree } from "./sidebar";
import { editors, openInEditor, preferredEditor, setPreferredEditor } from "./editors";
import { openRecentRoot, pickFolder } from "./project";
import { recentRoots, recordNav, removeRecentRoot } from "./session";
import { onSetting, setSetting } from "./settings";
import { onThemeChange } from "./theme";
import { keyParts, shortcut } from "./commands";
import { pathKey } from "./store";
import { showMenu } from "./menu";
import { fileIcon, iconImg, UI } from "./icons";
import { hasChanges, toggleDiff } from "./gitstatus";
import { commitTitle, shortSha } from "./git";
import { $, basename, el, fmtSize, nativePath } from "./util";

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
/** Source line to show at the top of the markdown preview being rendered (switching from the source) */
let syncLine: number | null = null;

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
  if (mode !== "alt") clearAlt();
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
      // taken now: a render that is dropped must not leave it for the next one
      const sync = rich.kind === "markdown" ? syncLine : null;
      syncLine = null;
      const ctx = { signal: ctrl.signal, memo: (rich.memo ??= {}), showSource: (line: number) => showSourceAt(tab, line) };
      renderRich(richEl, tab, tab.state!.doc, app.root, ctx)
        .catch((e) => {
          if (ctrl.signal.aborted) return;
          richEl.replaceChildren(el("div", "rich-error", `Could not show this file: ${e}`));
        })
        .then(() => {
          if (ctrl.signal.aborted) return;
          richReady = true;
          // switched from the source: show the line that was at its top
          if (sync != null) scrollPreviewToLine(richEl, sync);
          else richEl.scrollTop = scroll;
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
  // markdown keeps the place: the line at the top of one is put at the top of the other
  const md = t.rich.kind === "markdown";
  const fromPreview = md && app.shownRich === t ? previewTopLine(richEl) : null;
  if (md && isShown(t)) syncLine = view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;
  saveRichScroll(t);
  t.rich.mode = mode;
  if (remember) setSetting(MODE_SETTING[t.rich.kind], mode);
  if (app.active !== t) return;
  activate(t);
  if (mode === "source") {
    if (fromPreview != null && isShown(t)) {
      const line = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, Math.floor(fromPreview))));
      view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start" }) });
    }
    view.focus();
  } else richEl.focus();
}

/** Show a log with its levels and colours or as it is in the file; also how logs open from now on. */
export function setLogMode(t: Tab, mode: "preview" | "source") {
  if (!hasLogView(t) || t.log.mode === mode) return;
  t.log.mode = mode;
  setSetting("log.defaultView", mode);
  dispatchTab(t, updateLogView(t.log));
  renderCrumbs();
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

// links inside the markdown preview (image map areas are links too)
function linkTarget(e: MouseEvent) {
  const a = (e.target as Element).closest("a, area");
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
  if (t.entry) {
    // a link to another file in the same archive ("/" is the top of it)
    const { archive } = t.entry;
    const target = resolvePath(t.path, p, archive);
    if (target.startsWith(archive + "/")) openEntry(archive, target.slice(archive.length + 1), { anchor, pin: !t.preview });
    return;
  }
  openFile(resolvePath(t.path, p, app.root), { anchor, pin: !t.preview });
});
richEl.addEventListener("auxclick", (e) => { linkTarget(e); });

/** Stops the listeners and work of what the alt view shows */
let altAbort: AbortController | null = null;
/** Tab and version the alt view shows (it is only built again when either changes) */
let altShown: { tab: Tab; version: number } | null = null;

function clearAlt() {
  altAbort?.abort();
  altAbort = null;
  altShown = null;
  altEl.replaceChildren();
  altEl.classList.remove("fill");
}

/** Files without an editable text: images, PDFs, audio / video, fonts, binary files (hex), errors. */
function renderAlt(t: Tab) {
  if (t.loading) return clearAlt(); // a restored tab reading its file for the first time
  if (altShown?.tab === t && altShown.version === t.version) return;
  clearAlt();
  altShown = { tab: t, version: t.version };
  const signal = (altAbort = new AbortController()).signal;
  const reload = (label: string, cls = "btn") => {
    const b = el("button", cls, label);
    b.onclick = () => forceLoad(t);
    return b;
  };
  // straight from disk; the version defeats the cache after a live reload
  const src = () => `${convertFileSrc(t.path)}?v=${t.version}`;
  const c = t.content;
  if (t.error || !c) {
    altEl.append(el("div", "alt-title", "Could not open file"), el("div", undefined, t.error ?? "unknown error"));
  } else if ((c.kind === "image" || c.kind === "pdf" || c.kind === "media") && !inRoot(t.path)) {
    // the asset protocol serves the open folder only (assets.rs)
    altEl.append(
      el("div", "alt-title", "Outside the open folder"),
      el("div", "alt-info", "Images, PDFs, audio and video are shown only for files inside the open folder."),
    );
  } else if (c.kind === "image") {
    altEl.classList.add("fill");
    const svg = t.name.toLowerCase().endsWith(".svg");
    renderImage(altEl, src(), c.size, signal, svg ? [reload("View source", "text-btn")] : []);
  } else if (c.kind === "pdf") {
    altEl.classList.add("fill");
    const frame = el("iframe", "pdf-frame");
    frame.title = t.name;
    frame.src = src();
    altEl.append(frame);
  } else if (c.kind === "media") {
    altEl.classList.add("fill");
    renderMedia(altEl, t.path, src(), c.size, c.video, signal);
  } else if (c.kind === "font") {
    altEl.classList.add("fill");
    renderFont(altEl, t.path, t.name, c.size, signal);
  } else if (c.kind === "archive") {
    altEl.classList.add("fill");
    renderArchive(altEl, t, c.size, signal);
  } else if (c.kind === "binary" && t.entry) {
    altEl.append(
      el("div", "alt-title", "Not a text file"),
      el("div", "alt-info", `${fmtSize(c.size)}: only text files can be shown from inside an archive`),
      reload("Open as text"),
    );
  } else if (c.kind === "binary" || (c.kind === "large" && c.binary && onDisk(t))) {
    altEl.classList.add("fill");
    // a version from git is not on disk to read bytes from
    if (t.rev) altEl.append(el("div", "alt-title", "Binary file"), el("div", "alt-info", fmtSize(c.size)));
    else renderHex(altEl, t.path, c.size, signal, c.kind === "binary" ? [reload("Open as text", "text-btn")] : []);
  } else if (c.kind === "large") {
    altEl.append(el("div", "alt-title", "Large file"), el("div", "alt-info", `${fmtSize(c.size)}: too large to show from ${t.entry ? "inside an archive" : "git"}`));
  }
}

function renderWelcome() {
  welcomeEl.replaceChildren();
  const logo = el("div", "logo");
  // the app icon's mark (src-tauri/icons): three fanned pages, a faint watermark
  logo.innerHTML = `<svg viewBox="28 28 200 200" width="88" height="88"><path d="M92 80L44 128L92 176M164 80L212 128L164 176" fill="none" stroke="currentColor" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/><circle cx="128" cy="128" r="24" fill="currentColor"/></svg>`;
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
    row.title = nativePath(r);
    row.append(el("span", "recent-name", basename(r) || r), el("span", "recent-path", nativePath(r)));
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
/** Render the shown markdown preview again (after a setting it depends on changed) */
function rerenderMarkdown(only: () => boolean = () => true) {
  const t = app.shownRich;
  if (t?.rich?.kind !== "markdown" || !only()) return;
  saveRichScroll(t);
  app.shownRich = null;
  renderMain();
}
// diagrams are drawn in the theme's colours: draw them again in the new ones
onThemeChange(() => rerenderMarkdown(() => !!richEl.querySelector(".mermaid-diagram")));
onSetting("markdown.remoteContent", () => rerenderMarkdown());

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
    // inside an archive: the list of what is in it
    const archive = t.entry?.archive;
    c.onclick = () => (archive && target.length >= archive.length ? openFile(archive) : revealInTree(target));
    crumbPath.append(c);
  });

  crumbActions.replaceChildren();
  const toggle = (label: string, current: string, set: (mode: "preview" | "source") => void) => {
    const seg = el("div", "segmented");
    for (const mode of ["preview", "source"] as const) {
      const b = el("button", current === mode ? "on" : "", mode === "preview" ? label : "Source");
      b.title = `Toggle ${label.toLowerCase()} / source (${shortcut("view.togglePreview")})`;
      b.onclick = () => set(mode);
      seg.append(b);
    }
    crumbActions.append(seg);
  };
  if (t.rich && t.state) {
    toggle(PREVIEW_LABEL[t.rich.kind], t.rich.mode, (mode) => setRichMode(t, mode));
  } else if (hasLogView(t)) {
    toggle("Colours", t.log.mode, (mode) => setLogMode(t, mode));
  }
  if (t.page) crumbActions.append(pageNav(t));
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
    d.title = t.diff ? "Hide changes"
      : `Show changes against HEAD (${shortcut("git.nextChange")} / ${shortcut("git.previousChange")}: next / previous change)`;
    d.onclick = () => toggleDiff(t);
    crumbActions.append(d);
  }
  const ed = preferredEditor();
  if (ed && !t.entry) {
    const split = el("div", "split-btn");
    const main = el("button", "split-main");
    main.innerHTML = UI.external;
    main.append(el("span", undefined, ed.name));
    main.title = `Open in ${ed.name} (${shortcut("file.openInEditor")})`;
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
  if (t.state && onDisk(t) && (t.follow || isLogFile(t.name))) {
    const f = el("button", "text-btn" + (t.follow ? " on" : ""), t.follow ? "Following" : "Follow");
    f.title = "Follow the end of the file as it grows (tail -f)";
    f.onclick = () => setFollow(t, !t.follow);
    crumbActions.append(f);
  }
  if (t.state) {
    const w = el("button", "icon-btn" + (wrapOn ? " on" : ""));
    w.innerHTML = UI.wrap;
    w.title = `Toggle word wrap (${shortcut("view.toggleWordWrap")})`;
    w.onclick = toggleWrap;
    crumbActions.append(w);
  }
}

/** Previous / next page of a large file, and which lines the page shows. */
function pageNav(t: Tab) {
  const p = t.page!;
  const count = pageCount(p.index);
  const [a, b] = pageLines(p);
  const nav = el("div", "page-nav");
  const btn = (icon: string, title: string, n: number) => {
    const x = el("button", "icon-btn");
    x.innerHTML = icon;
    x.title = title;
    x.disabled = n < 0 || n >= count;
    x.onclick = () => showPage(t, n);
    return x;
  };
  const label = el("span", "page-label", `Page ${p.n + 1} of ${count}`);
  const [prevKey, nextKey] = [shortcut("view.previousPage"), shortcut("view.nextPage")];
  label.title = `Lines ${a.toLocaleString()} to ${b.toLocaleString()} of ${p.index.totalLines.toLocaleString()}. `
    + `The file is too large to show at once (${prevKey} / ${nextKey}: previous / next page)`;
  nav.append(btn(UI.up, `Previous page (${prevKey})`, p.n - 1), label, btn(UI.down, `Next page (${nextKey})`, p.n + 1));
  return nav;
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
      right.push(`Ln ${(line.number + lineOffsetOf(t)).toLocaleString()}, Col ${head - line.from + 1}${selLen ? ` (${selLen} selected)` : ""}`);
    }
    right.push(t.lang ?? "Plain Text");
    if (t.content?.kind === "text") {
      right.push(t.content.encoding + (t.content.lossy ? " (lossy)" : ""));
      right.push(`${(t.page ? t.page.index.totalLines : t.state.doc.lines).toLocaleString()} lines`);
      right.push(fmtSize(t.content.size));
    }
  }
  statusRight.textContent = right.join("     ");
}
