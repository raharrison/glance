// Indent guides: a faint vertical line at each indentation level of the visible lines.
// Each indented line gets a class and two CSS variables (levels, step in columns); style.css draws the
// lines with a repeating gradient in `ch` units, so they follow the editor font.
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder, type EditorState, type Text } from "@codemirror/state";

/** How far to look for a non-blank neighbour of a blank line */
const BLANK_SCAN = 200;

/** Indentation of a line in columns, or null for a blank line. */
function indentOf(text: string, tabSize: number): number | null {
  let col = 0;
  for (const ch of text) {
    if (ch === " ") col++;
    else if (ch === "\t") col += tabSize - (col % tabSize);
    else return col;
  }
  return null;
}

const units = new WeakMap<Text, number>();

/** The indentation step of a document: the most common increase between consecutive lines
 *  (2, 3, 4 or 8 spaces), or the tab size for tab-indented or undecided documents. */
function indentUnit(state: EditorState): number {
  const doc = state.doc;
  // 0: no space unit found, follow the tab size (which can change)
  const known = units.get(doc);
  if (known !== undefined) return known || state.tabSize;
  const counts = new Map<number, number>();
  let tabs = 0;
  let spaces = 0;
  let prev = 0;
  for (let i = 1; i <= Math.min(doc.lines, 3000); i++) {
    const text = doc.line(i).text;
    if (text[0] === "\t") tabs++;
    else if (text[0] === " ") spaces++;
    const ind = indentOf(text, state.tabSize);
    if (ind == null) continue;
    const d = ind - prev;
    if (d === 2 || d === 3 || d === 4 || d === 8) counts.set(d, (counts.get(d) ?? 0) + 1);
    prev = ind;
  }
  let unit = 0;
  if (spaces > tabs) {
    let best = 0;
    for (const [d, n] of counts) if (n > best) { best = n; unit = d; }
  }
  units.set(doc, unit);
  return unit || state.tabSize;
}

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const tabSize = state.tabSize;
  const unit = indentUnit(state);
  const builder = new RangeSetBuilder<Decoration>();
  const cache = new Map<number, number | null>();
  const indentAt = (n: number) => {
    let v = cache.get(n);
    if (v === undefined) cache.set(n, (v = indentOf(doc.line(n).text, tabSize)));
    return v;
  };
  // a blank line takes the smaller indentation of its neighbours, so guides run through it
  const blankIndent = (n: number) => {
    let before = 0;
    let after = 0;
    for (let i = n - 1; i >= Math.max(1, n - BLANK_SCAN); i--) { const v = indentAt(i); if (v != null) { before = v; break; } }
    for (let i = n + 1; i <= Math.min(doc.lines, n + BLANK_SCAN); i++) { const v = indentAt(i); if (v != null) { after = v; break; } }
    return Math.min(before, after);
  };
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      const ind = indentAt(line.number) ?? blankIndent(line.number);
      const levels = Math.floor(ind / unit);
      if (levels > 0) {
        builder.add(line.from, line.from, Decoration.line({
          attributes: { class: "cm-indent", style: `--indent-levels: ${levels}; --indent-unit: ${unit}` },
        }));
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const indentGuides = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);
