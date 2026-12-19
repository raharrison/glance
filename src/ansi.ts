// Terminal colour codes (ANSI escape sequences) in text: where they are and what they mean.

/** An escape sequence: a CSI code such as `ESC[31m`, an OSC one (window titles, links) up to its end
 *  mark, or a short one: `ESC7`, or `ESC(B` (a character set, part of what `tput sgr0` writes). One that
 *  is cut off does not match and stays visible. */
const ESCAPE = /\x1b(?:\[([0-?]*)[ -/]*([@-~])|\][^\x07\x1b\n]*(?:\x07|\x1b\\)|[ -/]+[0-~]|[0-Z\\^_`-~])/g;

/** `text` without its escape sequences. */
export const stripAnsi = (text: string) => (text.includes("\x1b") ? text.replace(ESCAPE, "") : text);

/** How text looks at some point: colours as CSS, unset for the default ones. */
export type Style = {
  fg?: string; bg?: string;
  bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; inverse?: boolean;
};

/** One of the 16 basic colours: theme variables, so they stay readable on light and dark backgrounds */
const basic = (n: number) => `var(--ansi-${n})`;

/** A colour of the 256 colour palette: the basic ones, a 6x6x6 cube and 24 greys. */
function palette(n: number): string | undefined {
  if (!(n >= 0 && n <= 255)) return undefined;
  if (n < 16) return basic(n);
  if (n >= 232) return rgb(Array(3).fill(8 + (n - 232) * 10));
  const c = n - 16;
  return rgb([Math.floor(c / 36), Math.floor(c / 6) % 6, c % 6].map((v) => (v ? 55 + v * 40 : 0)));
}

function rgb(c: number[]): string | undefined {
  return c.length === 3 && c.every((v) => v >= 0 && v <= 255) ? `rgb(${c.join(", ")})` : undefined;
}

/** `style` after the colour code with parameters `params` ("1;31"). */
export function applySgr(style: Style, params: string): Style {
  let s = { ...style };
  const codes = params.split(";");
  for (let i = 0; i < codes.length; i++) {
    const sub = codes[i].split(":").map(Number);
    const n = sub[0]; // (an empty parameter is 0)
    if (n === 38 || n === 48) {
      // 38;5;n and 38;2;r;g;b, or with colons (38:2::r:g:b, where a colour space can come first)
      let color: string | undefined;
      if (sub.length > 1) {
        color = sub[1] === 5 ? palette(sub[2]) : rgb(sub.slice(2).slice(-3));
      } else if (codes[i + 1] === "5") {
        color = palette(Number(codes[i + 2]));
        i += 2;
      } else if (codes[i + 1] === "2") {
        color = rgb(codes.slice(i + 2, i + 5).map(Number));
        i += 4;
      }
      s[n === 38 ? "fg" : "bg"] = color;
    } else if (n === 0) s = {};
    else if (n === 1) s.bold = true;
    else if (n === 2) s.dim = true;
    else if (n === 3) s.italic = true;
    else if (n === 4) s.underline = sub[1] !== 0;
    else if (n === 7) s.inverse = true;
    else if (n === 9) s.strike = true;
    else if (n === 22) s.bold = s.dim = undefined;
    else if (n === 23) s.italic = undefined;
    else if (n === 24) s.underline = undefined;
    else if (n === 27) s.inverse = undefined;
    else if (n === 29) s.strike = undefined;
    else if (n >= 30 && n <= 37) s.fg = basic(n - 30);
    else if (n === 39) s.fg = undefined;
    else if (n >= 40 && n <= 47) s.bg = basic(n - 40);
    else if (n === 49) s.bg = undefined;
    else if (n >= 90 && n <= 97) s.fg = basic(n - 82);
    else if (n >= 100 && n <= 107) s.bg = basic(n - 92);
  }
  return s;
}

/** Black, white, their bright versions, and the default text colour */
const isNeutral = (fg?: string) => !fg || [0, 7, 8, 15].some((n) => fg === basic(n));

/** Text colour that can be read on background `bg`. */
function textOn(bg: string): string {
  const c = bg.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  // the basic colours are all made to stand out from the theme's background
  if (!c) return "var(--bg)";
  return 0.299 * Number(c[1]) + 0.587 * Number(c[2]) + 0.114 * Number(c[3]) > 140 ? "#000" : "#fff";
}

/** A style as inline CSS, "" for plain text. */
export function styleCss(s: Style): string {
  let { fg, bg } = s;
  if (s.inverse) [fg, bg] = [bg ?? "var(--bg)", fg ?? "var(--fg)"];
  // black, white and plain text are adjusted to the theme's background: on another one they may vanish
  else if (bg && isNeutral(fg)) fg = textOn(bg);
  const line = [s.underline && "underline", s.strike && "line-through"].filter(Boolean).join(" ");
  return [
    fg && `color: ${fg}`, bg && `background-color: ${bg}`, s.bold && "font-weight: bold", s.dim && "opacity: 0.7",
    s.italic && "font-style: italic", line && `text-decoration: ${line}`,
  ].filter(Boolean).join("; ");
}

/** The escape sequences in `text` and the styled stretches between them, as offsets. */
export function parseAnsi(text: string): { codes: [number, number][]; spans: { from: number; to: number; css: string }[] } {
  const codes: [number, number][] = [];
  const spans: { from: number; to: number; css: string }[] = [];
  let style: Style = {};
  let css = "";
  let at = 0;
  const upTo = (to: number) => { if (css && to > at) spans.push({ from: at, to, css }); };
  for (const m of text.matchAll(ESCAPE)) {
    upTo(m.index);
    at = m.index + m[0].length;
    codes.push([m.index, at]);
    // (codes with a "?" or ">" in front are other commands)
    if (m[2] === "m" && /^[\d;:]*$/.test(m[1])) css = styleCss((style = applySgr(style, m[1])));
  }
  upTo(text.length);
  return { codes, spans };
}
