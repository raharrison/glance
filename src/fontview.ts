// Font files (TTF, OTF, WOFF, WOFF2): the font is loaded from its bytes with the FontFace API and shown
// as editable sample text at several sizes and a grid of its characters. TTF / OTF files also show
// their names (family, style, version, designer) and glyph count, read from the font's own tables.
import { invoke } from "@tauri-apps/api/core";
import { el, fmtSize } from "./util";

const SIZES = [12, 16, 20, 24, 32, 48, 64, 96];
const PANGRAM = "The quick brown fox jumps over the lazy dog";
const CHARS = [
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789",
  "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
  "ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝßàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿ",
  "€£¥©®°±µ¶§«»‹›–\u2014‘’“”•…→←↑↓≤≥≠∞",
];

/** The sample text typed in, kept for the next font opened */
let sample = PANGRAM;
let fontSeq = 0;

type FontNames = { family?: string; style?: string; full?: string; version?: string; designer?: string; glyphs?: number };

/** Names and glyph count from an uncompressed (TTF / OTF) font; empty for WOFF / WOFF2 and collections. */
export function fontNames(buf: ArrayBuffer): FontNames {
  const out: FontNames = {};
  try {
    const d = new DataView(buf);
    const tag = (o: number) => String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));
    const sig = d.getUint32(0);
    if (sig !== 0x00010000 && tag(0) !== "OTTO" && tag(0) !== "true") return out;
    const tables = new Map<string, number>();
    const n = d.getUint16(4);
    for (let i = 0; i < n; i++) tables.set(tag(12 + i * 16), d.getUint32(12 + i * 16 + 8));
    const maxp = tables.get("maxp");
    if (maxp != null) out.glyphs = d.getUint16(maxp + 4);
    const name = tables.get("name");
    if (name == null) return out;
    const count = d.getUint16(name + 2);
    const strings = name + d.getUint16(name + 4);
    // Windows English names first (UTF-16 BE), then Mac Roman ones
    const found = new Map<number, [number, string]>();
    for (let i = 0; i < count; i++) {
      const r = name + 6 + i * 12;
      const [platform, , lang, id, len, off] = [0, 2, 4, 6, 8, 10].map((k) => d.getUint16(r + k));
      let rank: number;
      if (platform === 3 && lang === 0x409) rank = 3;
      else if (platform === 3) rank = 2;
      else if (platform === 1 && lang === 0) rank = 1;
      else continue;
      if ((found.get(id)?.[0] ?? 0) >= rank) continue;
      let s = "";
      if (platform === 3) for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(d.getUint16(strings + off + k));
      else for (let k = 0; k < len; k++) s += String.fromCharCode(d.getUint8(strings + off + k));
      found.set(id, [rank, s]);
    }
    const get = (id: number) => found.get(id)?.[1];
    // typographic family / style (16, 17) when present, else the basic ones
    Object.assign(out, {
      family: get(16) ?? get(1), style: get(17) ?? get(2), full: get(4), version: get(5), designer: get(9),
    });
  } catch { /* a damaged font: show what we have */ }
  return out;
}

export function renderFont(host: HTMLElement, path: string, name: string, size: number, signal: AbortSignal) {
  const family = `glance-font-${++fontSeq}`;
  const bar = el("div", "rich-bar");
  const info = el("span", "rich-info", `Font  ·  ${fmtSize(size)}`);
  const input = el("input", "fv-input");
  input.value = sample;
  input.placeholder = "Sample text";
  input.spellcheck = false;
  input.title = "Sample text";
  bar.append(info, input);
  const body = el("div", "fv");
  host.replaceChildren(bar, body);

  const lines: HTMLElement[] = [];
  const render = (face: FontFace, names: FontNames) => {
    const head = el("div", "fv-head");
    const title = el("div", "fv-title", names.full ?? names.family ?? name);
    title.style.fontFamily = family;
    head.append(title);
    const meta = [names.family && names.style ? `${names.family}, ${names.style}` : null, names.version, names.designer,
      names.glyphs ? `${names.glyphs.toLocaleString()} glyphs` : null].filter(Boolean);
    if (meta.length) head.append(el("div", "fv-meta", meta.join("  ·  ")));
    body.append(head);

    const waterfall = el("div", "fv-sizes");
    for (const px of SIZES) {
      const row = el("div", "fv-row");
      const line = el("div", "fv-sample", sample);
      line.style.fontFamily = family;
      line.style.fontSize = `${px}px`;
      lines.push(line);
      row.append(el("span", "fv-px", `${px}`), line);
      waterfall.append(row);
    }
    body.append(waterfall);

    const grid = el("div", "fv-chars");
    grid.style.fontFamily = family;
    for (const set of CHARS) {
      const g = el("div", "fv-set");
      for (const ch of set) {
        const c = el("span", "fv-char", ch);
        c.title = `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
        g.append(c);
      }
      grid.append(g);
    }
    body.append(grid);
    signal.addEventListener("abort", () => document.fonts.delete(face));
  };

  input.oninput = () => {
    sample = input.value;
    for (const l of lines) l.textContent = sample || PANGRAM;
  };

  invoke<ArrayBuffer>("read_bytes", { path, offset: 0, len: size })
    .then(async (buf) => {
      const face = new FontFace(family, buf);
      await face.load();
      if (signal.aborted) return;
      document.fonts.add(face);
      render(face, fontNames(buf));
    })
    .catch((e) => {
      if (signal.aborted) return;
      body.replaceChildren(el("div", "alt-title", "Could not load font"), el("div", "alt-info", String(e)));
    });
}
