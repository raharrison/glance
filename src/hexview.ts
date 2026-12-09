// Hex view of binary files of any size: offset, 16 bytes in hex, the same bytes as text. Bytes are
// read from disk a chunk at a time as rows come into view; only the rows in view are drawn.
import { invoke } from "@tauri-apps/api/core";
import { el, fmtSize } from "./util";

const PER_ROW = 16;
const ROW_H = 20;
const CHUNK = 64 * 1024;
const MAX_CHUNKS = 64;
/** Scroll height used at most: in bigger files a scroll position maps onto a row */
const MAX_HEIGHT = 4_000_000;

const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const printable = (b: number) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "·");

/** "0x1f" and "1fA" are hex, "4096" decimal. */
export function parseOffset(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  const isHex = t.startsWith("0x") || /[a-f]/.test(t);
  const n = isHex ? parseInt(t.replace(/^0x/, ""), 16) : parseInt(t, 10);
  return Number.isFinite(n) && n >= 0 && /^(0x)?[0-9a-f]+$/.test(t) ? n : null;
}

export function renderHex(host: HTMLElement, path: string, size: number, signal: AbortSignal, extra: HTMLElement[] = []) {
  const rows = Math.max(1, Math.ceil(size / PER_ROW));
  const digits = Math.max(8, size.toString(16).length);
  const chunks = new Map<number, Uint8Array>();
  const pending = new Set<number>();
  let sel = -1;

  const bar = el("div", "rich-bar");
  const info = el("span", "rich-info", `Binary  ·  ${fmtSize(size)}`);
  const selInfo = el("span", "hx-sel");
  const go = el("input", "hx-go");
  go.placeholder = "Go to offset";
  go.spellcheck = false;
  bar.append(info, selInfo, go, ...extra);
  const scroll = el("div", "hx-scroll");
  scroll.tabIndex = 0;
  const sizer = el("div", "hx-sizer");
  const view = el("div", "hx-rows");
  sizer.append(view);
  scroll.append(sizer);
  const wrap = el("div", "hx");
  wrap.append(bar, scroll);
  host.replaceChildren(wrap);

  const height = Math.min(rows * ROW_H + ROW_H, MAX_HEIGHT);
  sizer.style.height = `${height}px`;
  const scaled = height < rows * ROW_H + ROW_H;
  const visible = () => Math.max(1, Math.floor(scroll.clientHeight / ROW_H));
  const maxFirst = () => Math.max(0, rows - visible() + 1);

  /** First row shown, and how far it is scrolled out of view (px) */
  function firstRow(): [number, number] {
    const st = scroll.scrollTop;
    if (!scaled) return [Math.floor(st / ROW_H), st % ROW_H];
    const max = scroll.scrollHeight - scroll.clientHeight;
    return [Math.round((max > 0 ? st / max : 0) * maxFirst()), 0];
  }

  function scrollToRow(r: number) {
    const [first] = firstRow();
    const n = visible();
    if (r >= first && r < first + n - 1) return;
    const target = r < first ? r : r - n + 2;
    if (!scaled) scroll.scrollTop = target * ROW_H;
    else scroll.scrollTop = (target / Math.max(1, maxFirst())) * (scroll.scrollHeight - scroll.clientHeight);
  }

  function fetchChunk(c: number) {
    if (pending.has(c) || chunks.has(c)) return;
    pending.add(c);
    invoke<ArrayBuffer>("read_bytes", { path, offset: c * CHUNK, len: CHUNK })
      .then((buf) => {
        if (signal.aborted) return;
        chunks.set(c, new Uint8Array(buf));
        // keep the newest chunks only
        if (chunks.size > MAX_CHUNKS) chunks.delete(chunks.keys().next().value!);
        scheduleDraw();
        showSel(); // its value may have just arrived
      })
      .catch(() => {})
      .finally(() => pending.delete(c));
  }

  /** The byte at `i`, or undefined while its chunk is being read. */
  function byteAt(i: number): number | undefined {
    const c = Math.floor(i / CHUNK);
    const data = chunks.get(c);
    if (!data) { fetchChunk(c); return undefined; }
    return data[i - c * CHUNK];
  }

  let raf = 0;
  /** Draw at the next frame: scroll events and arriving chunks come many to a frame */
  const scheduleDraw = () => { raf ||= requestAnimationFrame(draw); };

  function draw() {
    cancelAnimationFrame(raf);
    raf = 0;
    const [first, shift] = firstRow();
    view.style.transform = `translateY(${-shift}px)`;
    const frag = document.createDocumentFragment();
    for (let r = first; r < Math.min(rows, first + visible() + 2); r++) {
      const row = el("div", "hx-row");
      const start = r * PER_ROW;
      row.append(el("span", "hx-off", start.toString(16).padStart(digits, "0")));
      const hx = el("span", "hx-hex");
      const asc = el("span", "hx-asc");
      for (let k = 0; k < PER_ROW && start + k < size; k++) {
        const i = start + k;
        const b = byteAt(i);
        const h = el("span", "hx-b" + (k === 8 ? " gap" : "") + (b === 0 ? " zero" : "") + (i === sel ? " sel" : ""), b === undefined ? "··" : hex2(b));
        const a = el("span", "hx-c" + (i === sel ? " sel" : ""), b === undefined ? " " : printable(b));
        h.dataset.i = a.dataset.i = String(i);
        hx.append(h);
        asc.append(a);
      }
      row.append(hx, asc);
      frag.append(row);
    }
    view.replaceChildren(frag);
  }

  function select(i: number) {
    if (i < 0 || i >= size) return;
    sel = i;
    scrollToRow(Math.floor(i / PER_ROW));
    draw();
    showSel();
  }

  /** Offset and value of the selected byte in the bar. */
  function showSel() {
    if (sel < 0) return;
    const i = sel;
    const b = byteAt(i);
    const parts = [`Offset 0x${i.toString(16)} (${i.toLocaleString()})`];
    if (b !== undefined) {
      parts.push(`0x${hex2(b)}  ${b}${b >= 0x20 && b < 0x7f ? `  '${String.fromCharCode(b)}'` : ""}`);
      // little-endian values starting here, when their bytes are read already
      const le = (n: number) => {
        let v = 0;
        for (let k = n - 1; k >= 0; k--) {
          const x = byteAt(i + k);
          if (x === undefined || i + k >= size) return null;
          v = v * 256 + x;
        }
        return v;
      };
      const u16 = le(2);
      const u32 = le(4);
      if (u16 !== null) parts.push(`u16 ${u16}`);
      if (u32 !== null) parts.push(`u32 ${u32}`);
    }
    selInfo.textContent = parts.join("   ·   ");
  }

  scroll.addEventListener("scroll", scheduleDraw, { passive: true, signal });
  const ro = new ResizeObserver(scheduleDraw);
  ro.observe(scroll);
  signal.addEventListener("abort", () => { ro.disconnect(); cancelAnimationFrame(raf); });

  view.addEventListener("mousedown", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
    if (t) select(Number(t.dataset.i));
  });
  // the byte under the mouse, in both columns
  view.addEventListener("mouseover", (e) => {
    view.querySelectorAll(".hover").forEach((x) => x.classList.remove("hover"));
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
    if (t) view.querySelectorAll(`[data-i="${t.dataset.i}"]`).forEach((x) => x.classList.add("hover"));
  });
  view.addEventListener("mouseleave", () => view.querySelectorAll(".hover").forEach((x) => x.classList.remove("hover")));

  scroll.addEventListener("keydown", (e) => {
    const page = (visible() - 1) * PER_ROW;
    const moves: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -PER_ROW, ArrowDown: PER_ROW, PageUp: -page, PageDown: page,
    };
    if (e.key in moves && sel >= 0) select(Math.max(0, Math.min(size - 1, sel + moves[e.key])));
    else if (e.key === "Home" && e.ctrlKey) select(0);
    else if (e.key === "End" && e.ctrlKey) select(size - 1);
    else return;
    e.preventDefault();
  }, { signal });

  go.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const n = parseOffset(go.value);
    if (n === null || n >= size) {
      go.classList.add("bad");
      return;
    }
    go.classList.remove("bad");
    select(n);
    scroll.focus();
  });
  go.addEventListener("input", () => go.classList.remove("bad"));

  draw();
}
