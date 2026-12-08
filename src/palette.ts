// Ctrl+P palette: fuzzy file finder (`name:42` jumps to a line) and `@` symbol mode.
import { invoke } from "@tauri-apps/api/core";
import { app, joinRoot } from "./state";
import { isShown, jumpTo, view } from "./editor";
import { currentSymbols, gotoSymbol } from "./outlineview";
import { fuzzyMatch, KIND_LABEL, type Sym } from "./outline";
import { openFile } from "./tabs";
import { fileIcon, iconImg } from "./icons";
import { $, basename, el } from "./util";

type FuzzyHit = { path: string; indices: number[] };

const pal = $("#palette");
const palInput = $<HTMLInputElement>("#palette-input");
const palList = $("#palette-list");
let palSeq = 0;
let palSel = 0;
let palHits: FuzzyHit[] = [];
let palMode: "file" | "symbol" = "file";
let palSyms: { sym: Sym; idx: number[] }[] = [];
const palCount = () => (palMode === "file" ? palHits.length : palSyms.length);
// the newest query; Enter waits for it so a fast "type + Enter" picks from the right list
let palPending: Promise<void> = Promise.resolve();
const requery = () => { palPending = queryPalette(); };

export const isPaletteInput = (e: Element | null) => e === palInput;
export const paletteOpen = () => !pal.classList.contains("hidden");

export function openPalette(prefix = "") {
  if (!app.root && !prefix) return;
  pal.classList.remove("hidden");
  palInput.value = prefix;
  palInput.focus();
  requery();
}

function closePalette() {
  pal.classList.add("hidden");
  if (isShown(app.active)) view.focus();
}

function parsePaletteQuery() {
  const raw = palInput.value;
  const m = raw.match(/^(.*?):(\d+)$/);
  return m ? { q: m[1], line: Number(m[2]) } : { q: raw, line: undefined };
}

export async function queryPalette() {
  if (palInput.value.startsWith("@")) {
    palSeq++;
    palMode = "symbol";
    const q = palInput.value.slice(1).trim();
    const list = currentSymbols()
      .map((sym) => ({ sym, m: fuzzyMatch(q, sym.name) }))
      .filter((x): x is { sym: Sym; m: { score: number; idx: number[] } } => !!x.m);
    if (q) list.sort((a, b) => b.m.score - a.m.score);
    palSyms = list.map((x) => ({ sym: x.sym, idx: x.m.idx }));
    palSel = 0;
    renderPalette();
    return;
  }
  palMode = "file";
  const seq = ++palSeq;
  let hits: FuzzyHit[];
  try {
    hits = await invoke<FuzzyHit[]>("fuzzy_find", { query: parsePaletteQuery().q, limit: 80 });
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
  if (palMode === "symbol") {
    if (!palSyms.length) {
      palList.append(el("div", "pal-empty", app.active?.state ? "No matching symbols" : "Open a file to see its symbols"));
      return;
    }
    palSyms.forEach(({ sym, idx }, i) => {
      const row = el("div", "pal-item" + (i === palSel ? " sel" : ""));
      const name = el("span", "pal-name");
      const chars = Array.from(sym.name);
      appendHighlighted(name, chars, 0, chars.length, new Set(idx));
      row.append(el("span", `kind kind-${sym.kind}`, KIND_LABEL[sym.kind]), name, el("span", "pal-dir", `line ${sym.line}`));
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
    row.onmousedown = (e) => { e.preventDefault(); choosePalette(i); };
    palList.append(row);
  });
}

function choosePalette(i: number) {
  if (palMode === "symbol") {
    const s = palSyms[i]?.sym;
    closePalette();
    if (s) gotoSymbol(s);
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
    closePalette();
  }
});
pal.addEventListener("mousedown", (e) => { if (e.target === pal) { e.preventDefault(); closePalette(); } });
