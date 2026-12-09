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
/** The results of one file. Its lines are put in the page as they are needed: when the group is
 *  open, the first GROUP_LINES results, then more on request (a click on "more", or stepping to them). */
type Group = {
  el: HTMLElement; list: HTMLElement; count: HTMLElement; chev: HTMLElement; n: number; last: number;
  open: boolean;
  /** Matches (with their index in `results`, -1 for context lines) not drawn yet, in order */
  pending: { m: SearchMatch; idx: number }[];
  /** Results drawn, and how many may be */
  drawn: number;
  limit: number;
  /** The "more results" row at the end, while there are pending ones */
  more: HTMLElement | null;
  /** Indexes in `results` of this file's results, in order */
  items: number[];
};
let groups = new Map<string, Group>();
/** Every result in order; `row` is null until it is drawn. `k` is its place in its file's results. */
let results: { row: HTMLElement | null; m: SearchMatch; g: Group; k: number }[] = [];
/** Files shown open as results arrive; the rest start closed (10,000 results would otherwise put
 *  tens of thousands of elements in the page) */
const OPEN_GROUPS = 50;
/** Results of a file drawn when it opens, and at each "more" */
const GROUP_LINES = 100;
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
  shownOrder = null;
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
  const touched = new Set<Group>();
  for (const m of ms) {
    let g = groups.get(m.path);
    if (!g) {
      const open = groups.size < OPEN_GROUPS;
      const group = el("div", "s-group" + (open ? "" : " closed"));
      const head = el("div", "s-file");
      const chev = el("span", "chev" + (open ? " open" : ""));
      chev.innerHTML = UI.chevron;
      const count = el("span", "count", "0");
      head.title = m.path;
      head.append(chev, iconImg(fileIcon(basename(m.path))), el("span", "fname", basename(m.path)), el("span", "fdir", dirname(m.path)), count);
      const list = el("div", "s-lines");
      group.append(head, list);
      sResults.append(group);
      const gg: Group = { el: group, list, count, chev, n: 0, last: 0, open, pending: [], drawn: 0, limit: open ? GROUP_LINES : 0, more: null, items: [] };
      head.onclick = () => setGroupOpen(gg, !gg.open);
      groups.set(m.path, (g = gg));
    }
    const idx = m.context ? -1 : results.length;
    if (!m.context) {
      results.push({ row: null, m, g, k: g.n });
      g.items.push(idx);
      g.n++;
      shownOrder = null;
    }
    g.pending.push({ m, idx });
    touched.add(g);
  }
  for (const g of touched) {
    g.count.textContent = String(g.n);
    flushGroup(g);
  }
}

/** Draw the pending lines of a group up to its limit, and the "more" row if some are left. */
function flushGroup(g: Group) {
  g.more?.remove();
  g.more = null;
  let i = 0;
  // (context lines come with the result they belong to)
  while (i < g.pending.length && (g.pending[i].idx < 0 || g.drawn < g.limit)) {
    const { m, idx } = g.pending[i++];
    drawMatch(g, m, idx);
    if (idx >= 0) g.drawn++;
  }
  g.pending.splice(0, i);
  const left = g.n - g.drawn;
  if (left > 0 && g.limit > 0) {
    g.more = el("div", "s-line s-more", `${left.toLocaleString()} more ${left === 1 ? "result" : "results"}…`);
    g.more.onclick = () => { g.limit += 1000; flushGroup(g); };
    g.list.append(g.more);
  }
}

/** Put a line of the results in the page. */
function drawMatch(g: Group, m: SearchMatch, idx: number) {
  // with context lines, lines that don't follow on from the previous one start a new block
  if (shownContext && g.last && m.line > g.last + 1) g.list.append(el("div", "s-gap"));
  g.last = m.line;
  const row = el("div", m.context ? "s-line s-ctx" : "s-line");
  const txt = el("span", "s-text");
  renderSnippet(txt, m);
  row.append(el("span", "s-ln", String(m.line)), txt);
  g.list.append(row);
  if (idx < 0) {
    // context lines open the file there, but are not results (F4 and the arrows skip them)
    row.onclick = () => openFile(joinRoot(m.path), { line: m.line, focus: false });
    row.ondblclick = () => openFile(joinRoot(m.path), { line: m.line, pin: true });
    return;
  }
  results[idx].row = row;
  if (idx === activeResult) row.classList.add("active");
  row.onclick = () => { selectResult(idx, false); sResults.focus(); };
  row.ondblclick = () => selectResult(idx, true, true);
}

function setGroupOpen(g: Group, open: boolean) {
  g.open = open;
  if (open) {
    g.limit = Math.max(g.limit, GROUP_LINES);
    flushGroup(g);
  }
  g.el.classList.toggle("closed", !open);
  g.chev.classList.toggle("open", open);
}

/** Indexes in `results` in the order they are listed: file by file. (Results arrive in the order
 *  they are found, files searched side by side mixed together; F4 must not jump between files.) */
let shownOrder: number[] | null = null;
const listed = () => (shownOrder ??= [...groups.values()].flatMap((g) => g.items));

/** Select the result `dir` steps from the active one in the list (the first or last if none is). */
function stepResult(dir: number, focusEditor = false) {
  const order = listed();
  if (!order.length) return;
  const at = activeResult < 0 ? (dir > 0 ? -1 : order.length) : order.indexOf(activeResult);
  selectResult(order[(at + dir + order.length) % order.length], focusEditor);
}

function selectResult(i: number, focusEditor: boolean, pin = false) {
  if (!results[i]) return;
  results[activeResult]?.row?.classList.remove("active");
  sResults.querySelector(".s-group.has-active")?.classList.remove("has-active");
  activeResult = i;
  const { m, g, k } = results[i];
  // stepping past the lines drawn so far draws more
  if (!results[i].row) g.limit = Math.max(g.limit, k + GROUP_LINES);
  setGroupOpen(g, true);
  const row = results[i].row!;
  row.classList.add("active");
  g.el.classList.add("has-active");
  row.scrollIntoView({ block: "nearest" });
  sStatus.dataset.pos = `${listed().indexOf(i) + 1} / ${results.length}`;
  remember(sInput.value);
  openFile(joinRoot(m.path), { line: m.line, c0: m.col[0], c1: m.col[1], focus: focusEditor, pin });
}

/** F4 / Shift+F4 */
export function nextResult(dir: 1 | -1) {
  stepResult(dir);
}

sResults.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); stepResult(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); if (activeResult < 0) stepResult(1); else stepResult(-1); }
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
    else if (e.key === "ArrowDown" && results.length) { e.preventDefault(); sResults.focus(); if (activeResult < 0) stepResult(1); else selectResult(activeResult, false); }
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
  for (const g of groups.values()) setGroupOpen(g, open);
}
$("#search-collapse").innerHTML = UI.collapse;
$("#search-collapse").onclick = () => setAllOpen(false);
$("#search-expand").innerHTML = UI.expand;
$("#search-expand").onclick = () => setAllOpen(true);
