// Bookmarks: lines marked with Ctrl+F2 (or a click in the bookmark gutter), listed under the file tree,
// visited in order with F2 / Shift+F2. Kept per folder in the session (session.ts).
// Lines are whole-file lines (a page of a large file starts part way in). A file that changes on disk
// keeps its bookmarks on the same line numbers.
import { app, onDisk, relPath, type Tab } from "./state";
import { cursorPos, dispatchTab, isShown, liveState } from "./editor";
import { setBookmarkLines, onBookmarkGutterClick } from "./bookmarkgutter";
import { openFile } from "./tabs";
import { scheduleSave } from "./session";
import { lineOffsetOf } from "./pager";
import { showMenu } from "./menu";
import { fileIcon, iconImg, UI } from "./icons";
import { $, basename, dirname, el } from "./util";

export type Bookmark = { path: string; line: number; /** The line's text when last seen, for the list */ text: string };

const TEXT_MAX = 200;

/** Sorted by file (relative path) then line: the order of the list and of F2 / Shift+F2 */
let marks: Bookmark[] = [];

const order = (a: Bookmark, b: Bookmark) => relPath(a.path).localeCompare(relPath(b.path)) || a.line - b.line;

export const bookmarks = () => marks;

/** Replace every bookmark (a restored session, or none when leaving a folder). */
export function setBookmarks(list: Bookmark[]) {
  marks = [...list].sort(order);
  for (const t of app.tabs) syncTab(t);
  renderBookmarks();
}

/** Bookmarked lines of `t`'s document (document lines, not whole-file lines) */
function docLines(t: Tab): number[] {
  const st = liveState(t);
  if (!st || !onDisk(t)) return [];
  const off = lineOffsetOf(t);
  return marks.filter((m) => m.path === t.path).map((m) => m.line - off).filter((n) => n >= 1 && n <= st.doc.lines);
}

/** Bring the gutter of a tab up to date, and the remembered text of its bookmarks (after a (re)load). */
export function syncTab(t: Tab) {
  const st = liveState(t);
  if (!st || !onDisk(t)) return;
  const lines = docLines(t);
  const off = lineOffsetOf(t);
  let textChanged = false;
  for (const m of marks) {
    const n = m.line - off;
    if (m.path !== t.path || n < 1 || n > st.doc.lines) continue;
    const text = st.doc.line(n).text.trim().slice(0, TEXT_MAX);
    if (text !== m.text) [m.text, textChanged] = [text, true];
  }
  dispatchTab(t, setBookmarkLines.of(lines));
  if (textChanged) { renderBookmarks(); scheduleSave(); }
}

function changed(path: string) {
  for (const t of app.tabs) if (t.path === path) syncTab(t);
  renderBookmarks();
  scheduleSave();
}

/** Bookmark whole-file line `line` of the active file, or remove the bookmark there. */
export function toggleBookmark(line = cursorPos().line) {
  const t = app.active;
  const st = t && liveState(t);
  if (!t || !st || !onDisk(t)) return;
  const i = marks.findIndex((m) => m.path === t.path && m.line === line);
  if (i >= 0) {
    marks.splice(i, 1);
  } else {
    const n = Math.max(1, Math.min(line - lineOffsetOf(t), st.doc.lines));
    marks.push({ path: t.path, line, text: st.doc.line(n).text.trim().slice(0, TEXT_MAX) });
    marks.sort(order);
  }
  changed(t.path);
}

onBookmarkGutterClick((n) => { if (app.active) toggleBookmark(n + lineOffsetOf(app.active)); });

function remove(list: Bookmark[]) {
  const gone = new Set(list);
  marks = marks.filter((m) => !gone.has(m));
  for (const p of new Set(list.map((m) => m.path))) changed(p);
}

export const fileHasBookmarks = (path: string) => marks.some((m) => m.path === path);
export const clearFileBookmarks = (path: string) => remove(marks.filter((m) => m.path === path));
export const clearAllBookmarks = () => remove(marks);

/** Go to the next (1) or previous (-1) bookmark after the cursor, across files, wrapping around. */
export function gotoBookmark(dir: 1 | -1) {
  if (!marks.length) return;
  const t = app.active;
  // where we are: the cursor line of the shown file, else before the file's first line
  const here: Bookmark | null = t && onDisk(t) ? { path: t.path, line: isShown(t) ? cursorPos().line : 0, text: "" } : null;
  let next: Bookmark | undefined;
  if (here) {
    next = dir > 0 ? marks.find((m) => order(m, here) > 0) : [...marks].reverse().find((m) => order(m, here) < 0);
  }
  next ??= dir > 0 ? marks[0] : marks[marks.length - 1];
  openBookmark(next);
}

const openBookmark = (m: Bookmark, pin = false) => openFile(m.path, { line: m.line, pin });

// ------------------------------------------------------------------ the list under the file tree

const section = $("#bookmarks");
const list = $("#bookmarks-list");
const count = $("#bookmarks-count");

$("#bookmarks-head").onclick = (e) => {
  if ((e.target as HTMLElement).closest(".icon-btn")) return;
  section.classList.toggle("collapsed");
};
{
  const b = $("#bookmarks-clear");
  b.innerHTML = UI.clearAll;
  b.onclick = () => clearAllBookmarks();
  $("#bookmarks-chevron").innerHTML = UI.chevron;
}

function bookmarkMenu(m: Bookmark, x: number, y: number) {
  showMenu(x, y, [
    { label: "Open", action: () => openBookmark(m, true) },
    "sep",
    { label: "Remove Bookmark", action: () => remove([m]) },
    { label: "Remove Bookmarks in This File", action: () => clearFileBookmarks(m.path) },
    { label: "Remove All Bookmarks", action: () => clearAllBookmarks() },
  ]);
}

/** The rows of the list, with their bookmarks (for marking the current one as the cursor moves) */
let rows: [HTMLElement, Bookmark][] = [];
let syncRaf = 0;

const isCurrent = (m: Bookmark) => {
  const t = app.active;
  return !!t && isShown(t) && onDisk(t) && t.path === m.path && cursorPos().line === m.line;
};

/** Mark the bookmark on the cursor line, once per frame. */
export function scheduleBookmarkSync() {
  if (!marks.length || syncRaf) return;
  syncRaf = requestAnimationFrame(() => {
    syncRaf = 0;
    for (const [row, m] of rows) row.classList.toggle("current", isCurrent(m));
  });
}

export function renderBookmarks() {
  section.classList.toggle("hidden", !marks.length);
  count.textContent = String(marks.length);
  list.replaceChildren();
  rows = [];
  const t = app.active;
  let file = "";
  for (const m of marks) {
    if (m.path !== file) {
      file = m.path;
      const head = el("div", "b-file" + (t?.path === m.path && onDisk(t) ? " current" : ""));
      head.title = relPath(m.path);
      head.append(iconImg(fileIcon(basename(m.path))), el("span", "name", basename(m.path)), el("span", "g-dir", dirname(relPath(m.path))));
      const path = m.path;
      head.onclick = () => openFile(path);
      head.oncontextmenu = (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: "Open File", action: () => openFile(path, { pin: true }) },
          "sep",
          { label: "Remove Bookmarks in This File", action: () => clearFileBookmarks(path) },
          { label: "Remove All Bookmarks", action: () => clearAllBookmarks() },
        ]);
      };
      list.append(head);
    }
    const row = el("div", "b-row" + (isCurrent(m) ? " current" : ""));
    rows.push([row, m]);
    row.title = `${relPath(m.path)}:${m.line}`;
    const x = el("span", "b-remove");
    x.innerHTML = UI.close;
    x.title = "Remove bookmark";
    x.onclick = (e) => { e.stopPropagation(); remove([m]); };
    row.append(el("span", "b-line", String(m.line)), el("span", "b-text", m.text || " "), x);
    row.onclick = () => openBookmark(m);
    row.ondblclick = () => openBookmark(m, true);
    row.oncontextmenu = (e) => { e.preventDefault(); bookmarkMenu(m, e.clientX, e.clientY); };
    list.append(row);
  }
}

/** Show the bookmarks section (expanded) in the files view. */
export function revealBookmarks() {
  section.classList.remove("collapsed");
  list.querySelector(".current")?.scrollIntoView({ block: "nearest" });
}
