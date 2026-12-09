// Bookmark markers in the gutter (bookmarks.ts keeps the bookmarks; this only draws them).
// Kept apart from bookmarks.ts so the editor can use it without importing the rest of the app.
import { gutter, GutterMarker, type BlockInfo, type EditorView } from "@codemirror/view";
import { StateEffect, StateField, RangeSet, RangeSetBuilder } from "@codemirror/state";

class BookmarkMarker extends GutterMarker {
  eq() { return true; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "bookmark-mark";
    return s;
  }
}
const MARK = new BookmarkMarker();

/** The bookmarked lines of a document (lines of the document, 1-based) */
export const setBookmarkLines = StateEffect.define<number[]>();

const field = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setBookmarkLines)) continue;
      const doc = tr.state.doc;
      const b = new RangeSetBuilder<GutterMarker>();
      for (const n of [...new Set(e.value)].sort((a, b) => a - b)) {
        if (n >= 1 && n <= doc.lines) b.add(doc.line(n).from, doc.line(n).from, MARK);
      }
      v = b.finish();
    }
    return v;
  },
});

let onClick: (line: number) => void = () => {};
/** Called with the document line (1-based) when the bookmark gutter is clicked. */
export function onBookmarkGutterClick(fn: (line: number) => void) { onClick = fn; }

export const bookmarkGutter = [
  field,
  gutter({
    class: "cm-bookmark-gutter",
    markers: (v) => v.state.field(field),
    initialSpacer: () => MARK,
    domEventHandlers: {
      mousedown(view: EditorView, line: BlockInfo, e: Event) {
        if ((e as MouseEvent).button !== 0) return false;
        onClick(view.state.doc.lineAt(line.from).number);
        return true;
      },
    },
  }),
];
