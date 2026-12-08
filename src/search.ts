// Sidebar search panel: streaming project search with keyboard navigation of the results,
// file filters (globs), optional context lines and a search history.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { SearchQuery } from "@codemirror/search";
import { app, joinRoot, relPath } from "./state";
import { isShown, view } from "./editor";
import { setResultQuery } from "./find";
import { openFile } from "./tabs";
import { showSideView } from "./sidebar";
import { showMenu } from "./menu";
import { onSetting, setting } from "./settings";
import { getState, setState } from "./store";
import { fileIcon, iconImg, UI } from "./icons";
import { $, basename, dirname, el } from "./util";

type SearchMatch = {
  path: string; line: number; text: string; clipped: boolean;
  ranges: [number, number][]; col: [number, number];
  /** A line around a match, not a match */
  context: boolean;
};

const sInput = $<HTMLInputElement>("#search-input");
const sStatus = $("#search-status");
const sResults = $("#search-results");
const sScope = $("#search-scope");
const sFilter = $<HTMLInputElement>("#search-filter");
const sOpts = { caseSensitive: false, wholeWord: false, regex: false, includeIgnored: false };
const HISTORY_MAX = 30;
// The backend only runs the newest id, so ids must keep growing, even across a page reload.
let searchId = Date.now();
let searchTimer = 0;
/** Per file: its rows, match count and the last line shown (to mark gaps between context blocks) */
let groups = new Map<string, { list: HTMLElement; count: HTMLElement; n: number; last: number }>();
let results: { row: HTMLElement; m: SearchMatch }[] = [];
let activeResult = -1;
let searchDir: string | null = null;

const contextLines = () => (getState("searchContext") ? setting("search.contextLines") : 0);
/** Context lines asked for by the current search (gaps between blocks are marked only then) */
let shownContext = 0;

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function renderScope() {
  sScope.replaceChildren();
  sScope.classList.toggle("hidden", !searchDir);
  if (!searchDir) return;
  const x = el("button", "scope-x");
  x.innerHTML = UI.close;
  x.title = "Search the whole folder";
  x.onclick = () => { setScope(null); runSearch(); sInput.focus(); };
  sScope.append(el("span", "scope-label", "in"), el("span", "scope-path", relPath(searchDir) || basename(searchDir)), x);
}

function setScope(dir: string | null) {
  searchDir = dir === app.root ? null : dir;
  renderScope();
}

/** Stop the running search and empty the panel. */
function clearSearch() {
  searchId++;
  invoke("cancel_search", { id: searchId }).catch(() => {});
  groups = new Map();
  results = [];
  activeResult = -1;
  sResults.replaceChildren();
  sStatus.textContent = "";
  delete sStatus.dataset.pos;
}

/** Forget the search of the previous folder. */
export function resetSearch() {
  clearTimeout(searchTimer);
  clearSearch();
  setScope(null);
}

export async function runSearch() {
  clearTimeout(searchTimer);
  clearSearch();
  const q = sInput.value;
  const id = searchId;
  app.resultQuery = q ? new SearchQuery({ search: q, caseSensitive: sOpts.caseSensitive, wholeWord: sOpts.wholeWord, regexp: sOpts.regex }) : null;
  if (app.shownTab) view.dispatch({ effects: setResultQuery.of(null) });
  if (!q || !app.root) return;
  sStatus.textContent = "Searching…";
  try {
    shownContext = contextLines();
    await invoke("search", { id, opts: { query: q, ...sOpts, dir: searchDir, filter: sFilter.value, context: shownContext } });
  } catch (e) {
    if (id === searchId) sStatus.textContent = String(e);
  }
}

export function searchInFolder(dir: string) {
  setScope(dir);
  focusSearch();
  runSearch();
}

/** Search the whole folder for `text`. */
export function searchFor(text: string) {
  sInput.value = text;
  setScope(null);
  showSideView("search");
  runSearch();
}

/** Show the search panel, seeded with the editor selection if there is a short one. */
export function focusSearch() {
  showSideView("search");
  if (isShown(app.active)) {
    const sel = view.state.selection.main;
    const text = view.state.sliceDoc(sel.from, sel.to);
    if (text && !text.includes("\n") && text.length < 200 && text !== sInput.value) {
      sInput.value = text;
      runSearch();
    }
  }
  sInput.focus();
  sInput.select();
}

function renderSnippet(parent: HTMLElement, m: SearchMatch) {
  const text = m.text;
  let start = m.clipped ? 0 : text.length - text.trimStart().length;
  // context lines have no match: just drop their indentation
  const first = m.ranges[0]?.[0] ?? start;
  if (start > first) start = first;
  if (first - start > 40) { start = first - 30; parent.append("…"); }
  else if (m.clipped) parent.append("…");
  let pos = start;
  for (const [a0, b0] of m.ranges) {
    const a = Math.max(a0, pos);
    const b = Math.min(b0, text.length);
    if (b <= a) continue;
    if (a > pos) parent.append(text.slice(pos, a));
    parent.append(el("mark", undefined, text.slice(a, b)));
    pos = b;
  }
  if (pos < text.length) parent.append(text.slice(pos, pos + 300));
}

function appendMatches(ms: SearchMatch[]) {
  for (const m of ms) {
    let g = groups.get(m.path);
    if (!g) {
      const group = el("div", "s-group");
      const head = el("div", "s-file");
      const chev = el("span", "chev open");
      chev.innerHTML = UI.chevron;
      const count = el("span", "count", "0");
      head.title = m.path;
      head.append(chev, iconImg(fileIcon(basename(m.path))), el("span", "fname", basename(m.path)), el("span", "fdir", dirname(m.path)), count);
      head.onclick = () => { group.classList.toggle("closed"); chev.classList.toggle("open"); };
      const list = el("div", "s-lines");
      group.append(head, list);
      sResults.append(group);
      g = { list, count, n: 0, last: 0 };
      groups.set(m.path, g);
    }
    // with context lines, lines that don't follow on from the previous one start a new block
    if (shownContext && g.last && m.line > g.last + 1) g.list.append(el("div", "s-gap"));
    g.last = m.line;
    const row = el("div", m.context ? "s-line s-ctx" : "s-line");
    const txt = el("span", "s-text");
    renderSnippet(txt, m);
    row.append(el("span", "s-ln", String(m.line)), txt);
    g.list.append(row);
    if (m.context) {
      // context lines open the file there, but are not results (F4 and the arrows skip them)
      row.onclick = () => openFile(joinRoot(m.path), { line: m.line, focus: false });
      row.ondblclick = () => openFile(joinRoot(m.path), { line: m.line, pin: true });
      continue;
    }
    const idx = results.length;
    results.push({ row, m });
    row.onclick = () => { selectResult(idx, false); sResults.focus(); };
    row.ondblclick = () => selectResult(idx, true, true);
    g.n++;
    g.count.textContent = String(g.n);
  }
}

function selectResult(i: number, focusEditor: boolean, pin = false) {
  if (!results.length) return;
  i = (i + results.length) % results.length;
  results[activeResult]?.row.classList.remove("active");
  sResults.querySelector(".s-group.has-active")?.classList.remove("has-active");
  activeResult = i;
  const { row, m } = results[i];
  row.classList.add("active");
  const group = row.closest(".s-group")!;
  group.classList.add("has-active");
  if (group.classList.contains("closed")) {
    group.classList.remove("closed");
    group.querySelector(".chev")?.classList.add("open");
  }
  row.scrollIntoView({ block: "nearest" });
  sStatus.dataset.pos = `${i + 1} / ${results.length}`;
  remember(sInput.value);
  openFile(joinRoot(m.path), { line: m.line, c0: m.col[0], c1: m.col[1], focus: focusEditor, pin });
}

/** F4 / Shift+F4 */
export function nextResult(dir: 1 | -1) {
  selectResult(activeResult + dir, false);
}

sResults.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); selectResult(activeResult + 1, false); }
  else if (e.key === "ArrowUp") { e.preventDefault(); selectResult(activeResult < 0 ? 0 : activeResult - 1, false); }
  else if (e.key === "Enter") { e.preventDefault(); if (activeResult >= 0) selectResult(activeResult, true, true); }
  else if (e.key === "Escape") { e.preventDefault(); sInput.focus(); }
});

listen<{ id: number; matches: SearchMatch[] }>("search-results", ({ payload }) => {
  if (payload.id === searchId) appendMatches(payload.matches);
});
listen<{ id: number; total: number; files: number; truncated: boolean; ms: number }>("search-done", ({ payload: p }) => {
  if (p.id !== searchId) return;
  sStatus.textContent = p.total
    ? `${plural(p.total, "result")} in ${plural(p.files, "file")}  ·  ${p.ms} ms` +
      (p.truncated ? "  ·  capped, refine your search" : "")
    : `No results  ·  ${p.ms} ms`;
});

// ------------------------------------------------------------------ history

/** Position while stepping through the history with Alt+Up / Alt+Down (-1: the text being typed) */
let historyPos = -1;
let historyDraft = "";

/** Add a search to the history (when it gets used: Enter, or a result opened). */
function remember(q: string) {
  if (!q.trim()) return;
  const list = getState("searchHistory");
  if (list[0] === q) return;
  setState("searchHistory", [q, ...list.filter((h) => h !== q)].slice(0, HISTORY_MAX));
}

function useHistory(q: string) {
  sInput.value = q;
  runSearch();
  sInput.focus();
}

/** Alt+Up (older, dir 1) / Alt+Down (newer, dir -1) */
function stepHistory(dir: 1 | -1) {
  const list = getState("searchHistory");
  const pos = Math.max(-1, Math.min(historyPos + dir, list.length - 1));
  if (pos === historyPos) return;
  if (historyPos === -1) historyDraft = sInput.value;
  historyPos = pos;
  sInput.value = pos === -1 ? historyDraft : list[pos];
  runSearch();
}

const historyBtn = $("#search-history");
historyBtn.innerHTML = UI.history;
historyBtn.onclick = () => {
  const list = getState("searchHistory");
  const r = historyBtn.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, list.length
    ? [
      ...list.slice(0, 15).map((q) => ({ label: q.length > 60 ? q.slice(0, 60) + "…" : q, action: () => useHistory(q) })),
      "sep" as const,
      { label: "Clear Search History", action: () => setState("searchHistory", []) },
    ]
    : [{ label: "No searches yet", disabled: true, action: () => {} }]);
};

// ------------------------------------------------------------------ inputs and toolbar

for (const input of [sInput, sFilter]) {
  input.addEventListener("input", () => {
    if (input === sInput) historyPos = -1;
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(runSearch, 200);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); remember(sInput.value); runSearch(); }
    else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); stepHistory(e.key === "ArrowUp" ? 1 : -1); }
    else if (e.key === "ArrowDown" && results.length) { e.preventDefault(); sResults.focus(); selectResult(activeResult < 0 ? 0 : activeResult, false); }
    else if (e.key === "Escape" && isShown(app.active)) view.focus();
  });
}

for (const [id, key] of [["#opt-case", "caseSensitive"], ["#opt-word", "wholeWord"], ["#opt-regex", "regex"], ["#opt-ignored", "includeIgnored"]] as const) {
  const b = $(id);
  b.onclick = () => {
    sOpts[key] = !sOpts[key];
    b.classList.toggle("on", sOpts[key]);
    if (key === "includeIgnored") renderIgnoredBtn();
    runSearch();
  };
}
function renderIgnoredBtn() {
  $("#opt-ignored").innerHTML = sOpts.includeIgnored ? UI.eye : UI.eyeOff;
}
renderIgnoredBtn();

const contextBtn = $("#search-context");
contextBtn.innerHTML = UI.context;
const renderContextBtn = () => contextBtn.classList.toggle("on", getState("searchContext"));
renderContextBtn();
contextBtn.onclick = () => {
  setState("searchContext", !getState("searchContext"));
  renderContextBtn();
  runSearch();
};
onSetting("search.contextLines", () => { if (getState("searchContext")) runSearch(); });

function setAllOpen(open: boolean) {
  for (const g of sResults.querySelectorAll(".s-group")) {
    g.classList.toggle("closed", !open);
    g.querySelector(".chev")?.classList.toggle("open", open);
  }
}
$("#search-collapse").innerHTML = UI.collapse;
$("#search-collapse").onclick = () => setAllOpen(false);
$("#search-expand").innerHTML = UI.expand;
$("#search-expand").onclick = () => setAllOpen(true);
