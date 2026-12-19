// Logs in the editor: terminal colour codes are hidden and shown as the colours they stand for, and
// lines of a log are tinted by level. Only how the text is drawn changes, never the text itself, so
// line numbers, pages of large files and following a growing file work as for any other file. Only
// what is in view is looked at, so the size of a log does not matter.
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Compartment, Prec, type Extension, type Range } from "@codemirror/state";
import { parseAnsi, stripAnsi } from "./ansi";
import type { Tab } from "./state";

export type Level = "error" | "warn" | "info" | "debug";

const LEVELS: [Level, string][] = [
  ["error", "fatal|critical|crit|emerg|panic|severe|error|err"],
  ["warn", "warning|warn"],
  ["info", "information|info|notice"],
  ["debug", "debug|trace|verbose"],
];
const NAMES = LEVELS.map(([, names]) => names).join("|");
const levelOf = (name: string) => LEVELS.find(([, names]) => names.split("|").includes(name.toLowerCase()))![0];

/** A date and time, or a time, at the start of a line */
const TIME = /^[[(]?(?:\d{4}[-/.]\d\d[-/.]\d\d(?:[T ,]+|$))?(?:\d\d?:\d\d:\d\d(?:[.,]\d+)?)?(?: ?(?:Z|UTC|[+-]\d\d:?\d\d)\b)?[\])]?/;
/** `level=error`, `"level": "error"` */
const KEYED = new RegExp(`\\b(?:log_?)?(?:level|lvl|severity)"?\\s*[=:]\\s*"?(${NAMES})\\b`, "i");
/** `"level":50`, as pino and bunyan write it */
const NUMBERED = /"level"\s*:\s*(\d\d)\b/;
/** `[error]`, `error:` */
const MARKED = new RegExp(`^[\\s|-]*(?:[[(<](${NAMES})[\\])>]|(${NAMES}):)`, "i");
/** The level straight after the time, in any case */
const AFTER_TIME = new RegExp(`^[\\s|-]*[[(<]?(${NAMES})\\b`, "i");
/** `ERROR` further on, after a thread or logger name: in capitals, or every sentence with "error" would count */
const CAPITALS = new RegExp(`\\b(?:${NAMES.toUpperCase()})\\b`);
/** `E1215 10:00:00.123`, as Google's loggers write it */
const GLOG = /^([IWEF])\d{4} \d\d:\d\d:\d\d/;

/** Characters at the start of a line looked at for its time and level */
const SCAN = 300;

/** What a log line starts with: the end of its time (0 without one), and its level and where that is. */
export function lineInfo(text: string): { time: number; level?: Level; from: number; to: number } {
  const glog = GLOG.exec(text);
  if (glog) return { time: 0, level: ({ I: "info", W: "warn", E: "error", F: "error" } as const)[glog[1] as "I"], from: 0, to: 1 };
  const t = TIME.exec(text)![0];
  // (the pattern also matches nothing, or a lone bracket)
  const time = /\d/.test(t) ? t.trimEnd().length : 0;
  const found = (m: RegExpExecArray, name: string, offset = 0) => {
    const from = offset + m.index + m[0].lastIndexOf(name);
    return { time, level: levelOf(name), from, to: from + name.length };
  };
  let m = KEYED.exec(text);
  if (m) return found(m, m[1]);
  m = NUMBERED.exec(text);
  if (m) {
    const n = Number(m[1]);
    const from = m.index + m[0].length - m[1].length;
    return { time, level: n >= 50 ? "error" : n >= 40 ? "warn" : n >= 30 ? "info" : "debug", from, to: from + m[1].length };
  }
  const rest = text.slice(time);
  m = (time ? AFTER_TIME.exec(rest) : null) ?? MARKED.exec(rest);
  if (m) return found(m, m[1] ?? m[2], time);
  m = CAPITALS.exec(text);
  if (m) return found(m, m[0]);
  return { time, from: 0, to: 0 };
}

/** Lines looked at to tell whether a text is a log */
const SNIFF_LINES = 50;

/** Whether a text file that is not named like a log is one: most of its first lines have a time or a level. */
export function looksLikeLog(text: string): boolean {
  const lines = stripAnsi(text.slice(0, 20_000)).split("\n", SNIFF_LINES).filter((l) => l.trim());
  const hits = lines.filter((l) => {
    const i = lineInfo(l.slice(0, SCAN));
    // (a date alone can start the lines of a diary or a table)
    return i.level ? i.time > 0 || i.from < 40 : /:\d\d/.test(l.slice(0, i.time));
  });
  return lines.length >= 3 && hits.length >= lines.length * 0.5;
}

const hidden = Decoration.replace({});
const timeMark = Decoration.mark({ class: "log-time" });
const levelMarks = Object.fromEntries(LEVELS.map(([l]) => [l, Decoration.mark({ class: `log-${l}` })])) as Record<Level, Decoration>;
const lineMarks: Partial<Record<Level, Decoration>> = {
  error: Decoration.line({ class: "log-line-error" }),
  warn: Decoration.line({ class: "log-line-warn" }),
};

/** Characters above the view read for a colour that was set there and still holds */
const LOOK_BACK = 20_000;

function build(view: EditorView, levels: boolean): { all: DecorationSet; codes: DecorationSet } {
  const { doc } = view.state;
  const out: Range<Decoration>[] = [];
  const codes: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    const start = Math.max(0, from - LOOK_BACK);
    const text = doc.sliceString(start, to);
    if (text.includes("\x1b")) {
      const ansi = parseAnsi(text);
      for (const [a, b] of ansi.codes) if (start + b > from) codes.push(hidden.range(start + a, start + b));
      for (const s of ansi.spans) {
        if (start + s.to <= from) continue;
        out.push(Decoration.mark({ attributes: { style: s.css } }).range(Math.max(from, start + s.from), start + s.to));
      }
    }
    if (!levels) continue;
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      const head = doc.sliceString(line.from, Math.min(line.to, line.from + SCAN));
      const colored = head.includes("\x1b");
      const i = lineInfo(colored ? stripAnsi(head) : head);
      const tint = i.level && lineMarks[i.level];
      if (tint) out.push(tint.range(line.from));
      // a line with colours of its own keeps them
      if (colored) continue;
      if (i.time) out.push(timeMark.range(line.from, line.from + i.time));
      if (i.level) out.push(levelMarks[i.level].range(line.from + i.from, line.from + i.to));
    }
  }
  const hide = Decoration.set(codes, true);
  return { all: hide.update({ add: out, sort: true }), codes: hide };
}

const plugin = (levels: boolean) => ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    codes: DecorationSet;
    constructor(view: EditorView) { ({ all: this.decorations, codes: this.codes } = build(view, levels)); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) ({ all: this.decorations, codes: this.codes } = build(u.view, levels));
    }
  },
  {
    decorations: (v) => v.decorations,
    // the cursor steps over a hidden code as one character
    provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.codes ?? Decoration.none),
  },
);

const extension = (levels: boolean): Extension => [
  // before the marks for control characters (highlightSpecialChars), which would show the escape character
  Prec.high(plugin(levels)),
  // copied text is what is seen
  EditorView.clipboardOutputFilter.of(stripAnsi),
];

/** Colour codes shown as colours, for any plain text */
const ansiColors = extension(false);
/** Colour codes, and times and levels marked, for logs */
const logColors = extension(true);

const comp = new Compartment();
const shown = (log: NonNullable<Tab["log"]>) => (log.mode === "source" ? [] : log.levels ? logColors : ansiColors);

/** The extension for a plain text document that `log` describes. */
export const logView = (log: NonNullable<Tab["log"]>): Extension => comp.of(shown(log));
/** The effect that brings a document up to date after `log.mode` changed. */
export const updateLogView = (log: NonNullable<Tab["log"]>) => comp.reconfigure(shown(log));

/** The tab has colours to switch off (plain text without any looks the same either way). */
export const hasLogView = (t: Tab | null): t is Tab & { log: NonNullable<Tab["log"]> } =>
  !!t?.state && !!t.log && (t.log.levels || t.log.codes);
