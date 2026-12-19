// Ctrl+P palette: fuzzy file finder (`name:42` jumps to a line), `@` symbol mode and `>` command mode.
import { invoke } from "@tauri-apps/api/core";
import { app, joinRoot, onDisk, relPath, type Loc, type Tab } from "./state";
import { isShown, jumpTo, view } from "./editor";
import { currentSymbols, gotoSymbol } from "./outlineview";
import { fuzzyMatch, KIND_LABEL, type Sym } from "./outline";
import { applyLoc, captureLoc, openFile } from "./tabs";
import { recentFiles, recordNav } from "./session";
import { allCommands, available, fullTitle, noteUsed, recentCommands, runCommand, shortcut, type Command } from "./commands";
import { fileIcon, iconImg } from "./icons";
import { lineOffsetOf } from "./pager";
import { $, basename, el } from "./util";

type FuzzyHit = { path: string; indices: number[]; recent: boolean };
/** A place to pick (go to definition): root-relative path, line, name columns and the line's text */
export type PaletteLoc = { path: string; line: number; c0: number; c1: number; text: string };

const pal = $("#palette");
const palInput = $<HTMLInputElement>("#palette-input");
const palList = $("#palette-list");
let palSeq = 0;
let palSel = 0;
let palHits: FuzzyHit[] = [];
let palMode: "file" | "symbol" | "command" | "location" | "line" = "file";
/** Line mode: the tab whose (whole-file) lines are asked for */
let palLineTab: Tab | null = null;
let palSyms: { sym: Sym; idx: number[] }[] = [];
/** The active file is still being parsed: its symbols come later (refreshSymbolPalette) */
let palParsing = false;
/** Symbols listed at most */
const MAX_SYMBOLS = 300;
let palCmds: { cmd: Command; idx: number[]; recent: boolean }[] = [];
/** Location mode: every place offered, and those matching the query */
let palLocAll: PaletteLoc[] = [];
let palLocs: { loc: PaletteLoc; idx: number[] }[] = [];
const defaultPlaceholder = palInput.placeholder;
/** Where the cursor was when symbol mode started: Escape goes back there, a pick records it in the history */
let palOrigin: Loc | null = null;
const palCount = () =>
  palMode === "file" ? palHits.length : palMode === "symbol" ? palSyms.length : palMode === "location" ? palLocs.length
    : palMode === "line" ? (lineTarget() == null ? 0 : 1) : palCmds.length;
// the newest query; Enter waits for it so a fast "type + Enter" picks from the right list
let palPending: Promise<void> = Promise.resolve();
const requery = () => { palPending = queryPalette(); };

export const isPaletteInput = (e: Element | null) => e === palInput;
export const paletteOpen = () => !pal.classList.contains("hidden");

export function openPalette(prefix = "") {
  if (!app.root && !prefix) return;
  pal.classList.remove("hidden");
  palOrigin = null; // a palette closed by losing focus leaves a stale one
  palMode = "file";
  palInput.value = prefix;
  palInput.placeholder = defaultPlaceholder;
  palInput.focus();
  requery();
}

/** Ask for a line of a large file shown a page at a time (Ctrl+G there): lines of the whole file. */
export function openLinePrompt(t: Tab) {
  if (!t.page) return;
  pal.classList.remove("hidden");
  palOrigin = null;
  palMode = "line";
  palLineTab = t;
  palInput.value = "";
  palInput.placeholder = `Go to line (1 to ${t.page.index.totalLines.toLocaleString()})`;
  palInput.focus();
  requery();
}

/** The line typed in line mode, if it is one of the file's. */
function lineTarget(): number | null {
  const n = Number(palInput.value.trim().replace(/[,_\s]/g, ""));
  const total = palLineTab?.page?.index.totalLines ?? 0;
  return Number.isInteger(n) && n >= 1 && n <= total ? n : null;
}

/** A list of places to pick from (filtered by path as you type); `title` shows in the empty input. */
export function openLocations(title: string, locs: PaletteLoc[]) {
  pal.classList.remove("hidden");
  palOrigin = null;
  palMode = "location";
  palLocAll = locs;
  palInput.value = "";
  palInput.placeholder = title;
  palInput.focus();
  requery();
}

/** Undo the live preview of symbols: put the cursor back where symbol mode started. */
function restoreOrigin() {
  if (palOrigin && app.active?.path === palOrigin.path) applyLoc(app.active, palOrigin);
  palOrigin = null;
}

function closePalette(cancel = false) {
  pal.classList.add("hidden");
  if (cancel) restoreOrigin();
  palOrigin = null;
  palInput.blur();
  if (isShown(app.active)) view.focus();
}

/** Commands that can run now, fuzzy matched on "Category: Title". Recently picked ones first. */
function queryCommands(q: string) {
  const recent = recentCommands();
  const rank = (c: Command) => { const i = recent.indexOf(c.id); return i < 0 ? Infinity : i; };
  const list = allCommands()
    .filter((c) => c.palette !== false && available(c))
    .map((cmd) => ({ cmd, m: fuzzyMatch(q, fullTitle(cmd)), r: rank(cmd) }))
    .filter((x): x is { cmd: Command; m: { score: number; idx: number[] }; r: number } => !!x.m);
  // empty query: recent first, the rest in registration order; otherwise best match, with a nudge for recent ones
  const boost = (r: number) => (r === Infinity ? 0 : 3 - r * 0.1);
  if (q) list.sort((a, b) => b.m.score + boost(b.r) - (a.m.score + boost(a.r)));
  else list.sort((a, b) => (a.r === b.r ? 0 : a.r - b.r));
  palCmds = list.map((x) => ({ cmd: x.cmd, idx: x.m.idx, recent: x.r !== Infinity }));
}

/** Recently shown files inside the folder (root-relative), not counting the active one. */
const recentRel = () =>
  recentFiles().filter((p) => p !== app.active?.path && relPath(p) !== p).map(relPath);

function parsePaletteQuery() {
  const raw = palInput.value;
  const m = raw.match(/^(.*?):(\d+)$/);
  return m ? { q: m[1], line: Number(m[2]) } : { q: raw, line: undefined };
}

/** The symbols of the active file are ready (parsed in the background): list them if they are asked for. */
export function refreshSymbolPalette() {
  if (paletteOpen() && palMode === "symbol") queryPalette();
}

export async function queryPalette() {
  if (palMode === "line") {
    palSeq++;
    palSel = 0;
    renderPalette();
    return;
  }
  if (palMode === "location") {
    palSeq++;
    const q = palInput.value.trim();
    palLocs = palLocAll
      .map((loc) => ({ loc, m: fuzzyMatch(q, loc.path) }))
      .filter((x): x is { loc: PaletteLoc; m: { score: number; idx: number[] } } => !!x.m)
      .map((x) => ({ loc: x.loc, idx: x.m.idx }));
    palSel = 0;
    renderPalette();
    return;
  }
  if (palInput.value.startsWith(">")) {
    palSeq++;
    if (palMode === "symbol") restoreOrigin();
    palMode = "command";
    queryCommands(palInput.value.slice(1).trim());
    palSel = 0;
    renderPalette();
    return;
  }
  if (palInput.value.startsWith("@")) {
    palSeq++;
    if (palMode !== "symbol" || !palOrigin) palOrigin = app.active ? captureLoc(app.active) : null;
    palMode = "symbol";
    const q = palInput.value.slice(1).trim();
    const syms = currentSymbols();
    palParsing = !syms;
    const list = (syms ?? [])
      .map((sym) => ({ sym, m: fuzzyMatch(q, sym.name) }))
      .filter((x): x is { sym: Sym; m: { score: number; idx: number[] } } => !!x.m);
    if (q) list.sort((a, b) => b.m.score - a.m.score);
    // the best ones only: a big data file can have many thousands of keys
    palSyms = list.slice(0, MAX_SYMBOLS).map((x) => ({ sym: x.sym, idx: x.m.idx }));
    palSel = 0;
    renderPalette();
    return;
  }
  if (palMode === "symbol") restoreOrigin(); // "@" deleted: back to files
  palMode = "file";
  const seq = ++palSeq;
  let hits: FuzzyHit[];
  try {
    hits = await invoke<FuzzyHit[]>("fuzzy_find", { query: parsePaletteQuery().q, limit: 80, recent: recentRel() });
  } catch {
    hits = [];
  }
  if (seq !== palSeq) return;
  palHits = hits;
  palSel = 0;
  renderPalette();
}

function appendHighlighted(parent: HTMLElement, chars: string[], from: number, to: number, set: Set<number>) {
  let buf = "";
  let hl = false;
  const flush = () => {
    if (buf) parent.append(hl ? el("b", undefined, buf) : document.createTextNode(buf));
    buf = "";
  };
  for (let i = from; i < to; i++) {
    const h = set.has(i);
    if (h !== hl) { flush(); hl = h; }
    buf += chars[i];
  }
  flush();
}

function renderPalette() {
  palList.replaceChildren();
  if (palMode === "command") {
    if (!palCmds.length) {
      palList.append(el("div", "pal-empty", "No matching commands"));
      return;
    }
    palCmds.forEach(({ cmd, idx, recent }, i) => {
      const row = el("div", "pal-item" + (i === palSel ? " sel" : ""));
      const name = el("span", "pal-name");
      const chars = Array.from(fullTitle(cmd));
      appendHighlighted(name, chars, 0, chars.length, new Set(idx));
      row.append(name);
      if (recent) row.append(el("span", "pal-recent", "recent"));
      const key = shortcut(cmd.id);
      if (key) row.append(el("span", "pal-key" + (recent ? "" : " push"), key));
      row.onmousedown = (e) => { e.preventDefault(); choosePalette(i); };
      palList.append(row);
    });
    return;
  }
  if (palMode === "line") {
    const n = lineTarget();
    if (n == null) {
      palList.append(el("div", "pal-empty", palInput.value.trim() ? "Not a line of this file" : "Type a line number"));
      return;
    }
    const row = el("div", "pal-item sel", `Go to line ${n.toLocaleString()}`);
    row.onmousedown = (e) => { e.preventDefault(); choosePalette(0); };
    palList.append(row);
    return;
  }
  if (palMode === "location") {
    if (!palLocs.length) {
      palList.append(el("div", "pal-empty", "No matching places"));
      return;
    }
    palLocs.forEach(({ loc, idx }, i) => {
      const chars = Array.from(loc.path);
      const nameStart = Array.from(loc.path.slice(0, loc.path.lastIndexOf("/") + 1)).length;
      const set = new Set(idx);
      const row = el("div", "pal-item" + (i === palSel ? " sel" : ""));
      const name = el("span", "pal-name");
      appendHighlighted(name, chars, nameStart, chars.length, set);
      name.append(el("span", "pal-line", `:${loc.line}`));
      const dir = el("span", "pal-dir");
      appendHighlighted(dir, chars, 0, Math.max(0, nameStart - 1), set);
      const code = el("span", "pal-code");
      // the line with the name picked out
      const t = loc.text.trimStart();
      const lead = loc.text.length - t.length;
      const a = Math.max(0, loc.c0 - lead);
      const b = Math.max(a, loc.c1 - lead);
      code.append(t.slice(0, a), el("b", undefined, t.slice(a, b)), t.slice(b));
      row.append(iconImg(fileIcon(basename(loc.path))), name, code, dir);
      row.title = `${loc.path}:${loc.line}`;
      row.onmousedown = (e) => { e.preventDefault(); choosePalette(i); };
      palList.append(row);
    });
    return;
  }
  if (palMode === "symbol") {
    if (!palSyms.length) {
      const note = !app.active?.state ? "Open a file to see its symbols" : palParsing ? "Parsing…" : "No matching symbols";
      palList.append(el("div", "pal-empty", note));
      return;
    }
    // symbols have document lines; a page of a large file starts part way in
    const off = app.active ? lineOffsetOf(app.active) : 0;
    palSyms.forEach(({ sym, idx }, i) => {
      const row = el("div", "pal-item" + (i === palSel ? " sel" : ""));
      const name = el("span", "pal-name");
      const chars = Array.from(sym.name);
      appendHighlighted(name, chars, 0, chars.length, new Set(idx));
      row.append(el("span", `kind kind-${sym.kind}`, KIND_LABEL[sym.kind]), name, el("span", "pal-dir", `line ${sym.line + off}`));
      row.onmousedown = (e) => { e.preventDefault(); choosePalette(i); };
      palList.append(row);
    });
    return;
  }
  if (!palHits.length) {
    palList.append(el("div", "pal-empty", app.indexReady ? "No matching files" : "Indexing…"));
    return;
  }
  palHits.forEach((h, i) => {
    const chars = Array.from(h.path);
    const nameStart = Array.from(h.path.slice(0, h.path.lastIndexOf("/") + 1)).length;
    const set = new Set(h.indices);
    const row = el("div", "pal-item" + (i === palSel ? " sel" : ""));
    const name = el("span", "pal-name");
    const dir = el("span", "pal-dir");
    appendHighlighted(name, chars, nameStart, chars.length, set);
    appendHighlighted(dir, chars, 0, Math.max(0, nameStart - 1), set);
    row.append(iconImg(fileIcon(basename(h.path))), name, dir);
    if (h.recent) row.append(el("span", "pal-recent", "recent"));
    row.onmousedown = (e) => { e.preventDefault(); choosePalette(i); };
    palList.append(row);
  });
}

function choosePalette(i: number) {
  if (palMode === "command") {
    const c = palCmds[i]?.cmd;
    closePalette();
    if (c) { noteUsed(c.id); runCommand(c.id); }
    return;
  }
  if (palMode === "line") {
    const n = lineTarget();
    const t = palLineTab;
    closePalette();
    if (n != null && t) openFile(t.path, { line: n });
    return;
  }
  if (palMode === "location") {
    const l = palLocs[i]?.loc;
    closePalette();
    if (l && app.root) openFile(joinRoot(l.path), { line: l.line, c0: l.c0, c1: l.c1 });
    return;
  }
  if (palMode === "symbol") {
    const s = palSyms[i]?.sym;
    const origin = palOrigin;
    palOrigin = null;
    closePalette();
    if (s) {
      // (as recordNav does for the active tab: only a file on disk is a place to go back to)
      if (origin && app.active && onDisk(app.active)) recordNav(origin);
      gotoSymbol(s, !origin);
    }
    return;
  }
  const h = palHits[i];
  if (!h || !app.root) return;
  const { line } = parsePaletteQuery();
  closePalette();
  openFile(joinRoot(h.path), { line });
}

palInput.addEventListener("input", requery);
palInput.addEventListener("blur", () => pal.classList.add("hidden"));
palInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = palCount();
    if (!n) return;
    palSel = (palSel + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
    palList.querySelectorAll(".pal-item").forEach((r, i) => r.classList.toggle("sel", i === palSel));
    palList.children[palSel]?.scrollIntoView({ block: "nearest" });
    // live preview of the symbol while arrowing
    if (palMode === "symbol" && isShown(app.active)) {
      const s = palSyms[palSel]?.sym;
      if (s) jumpTo(s.line, s.from - view.state.doc.line(s.line).from, undefined, false);
    }
  } else if (e.key === "Enter") {
    e.preventDefault();
    palPending.then(() => { if (paletteOpen()) choosePalette(palSel); });
  } else if (e.key === "Escape") {
    e.preventDefault();
    closePalette(true);
  }
});
pal.addEventListener("mousedown", (e) => { if (e.target === pal) { e.preventDefault(); closePalette(true); } });
