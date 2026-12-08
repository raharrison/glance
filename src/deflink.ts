// Ctrl+hover underlines the name under the mouse; Ctrl+click on it goes to its definition
// (definition.ts sets what a click does, so this module stays free of app imports).
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";

type Range = { from: number; to: number };

let onClick: (pos: number) => void = () => {};
/** What Ctrl+click on a name does; gets the start of the name. */
export function onDefinitionClick(fn: (pos: number) => void) { onClick = fn; }

const setLink = StateEffect.define<Range | null>();
const linkMark = Decoration.mark({ class: "cm-def-link" });

const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setLink)) deco = e.value ? Decoration.set([linkMark.range(e.value.from, e.value.to)]) : Decoration.none;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The name under the point (x, y), only when the point is really on it (not past the end of the line). */
function wordAtCoords(view: EditorView, x: number, y: number): Range | null {
  const pos = view.posAtCoords({ x, y });
  if (pos == null) return null;
  const w = view.state.wordAt(pos);
  if (!w) return null;
  const a = view.coordsAtPos(w.from, 1);
  const b = view.coordsAtPos(w.to, -1);
  if (!a || !b || x < a.left || x > b.right || y < Math.min(a.top, b.top) || y > Math.max(a.bottom, b.bottom)) return null;
  return { from: w.from, to: w.to };
}

const hover = ViewPlugin.fromClass(
  class {
    x = 0;
    y = 0;
    inside = false;
    ctrl = false;
    cur: Range | null = null;

    constructor(readonly view: EditorView) {
      window.addEventListener("keydown", this.onKey);
      window.addEventListener("keyup", this.onKey);
      window.addEventListener("blur", this.onBlur);
    }

    onKey = (e: KeyboardEvent) => { this.ctrl = e.ctrlKey; this.refresh(); };
    onBlur = () => { this.ctrl = false; this.refresh(); };

    refresh() {
      const w = this.ctrl && this.inside ? wordAtCoords(this.view, this.x, this.y) : null;
      if (w?.from === this.cur?.from && w?.to === this.cur?.to) return;
      this.cur = w;
      this.view.dispatch({ effects: setLink.of(w) });
    }

    destroy() {
      window.removeEventListener("keydown", this.onKey);
      window.removeEventListener("keyup", this.onKey);
      window.removeEventListener("blur", this.onBlur);
    }
  },
  {
    eventHandlers: {
      mousemove(e) {
        this.x = e.clientX;
        this.y = e.clientY;
        this.inside = true;
        this.ctrl = e.ctrlKey;
        this.refresh();
      },
      mouseleave() { this.inside = false; this.refresh(); },
      mousedown(e, view) {
        if (e.button !== 0 || !e.ctrlKey || e.shiftKey || e.altKey) return false;
        const w = wordAtCoords(view, e.clientX, e.clientY);
        if (!w) return false;
        e.preventDefault(); // no extra selection range
        onClick(w.from);
        return true;
      },
    },
  },
);

export const defLinks = [linkField, hover];
