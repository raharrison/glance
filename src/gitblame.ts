// Inline blame: who last changed the cursor line, and when, shown at the end of the line.
// The blame of a document is put into its state (setBlame) by gitstatus.ts.
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { commitTitle, isUncommitted, relTime, type Blame, type Commit } from "./git";
import { onSetting, setting } from "./settings";

export const setBlame = StateEffect.define<Blame | null>();
/** Draw again (the setting changed) */
export const redrawBlame = StateEffect.define<null>();

let enabled = setting("git.blame");
onSetting("git.blame", (on) => { enabled = on; });

let onClick: (c: Commit) => void = () => {};
/** What clicking the blame of a line does. */
export function onBlameClick(fn: (c: Commit) => void) { onClick = fn; }

class BlameWidget extends WidgetType {
  constructor(readonly c: Commit) { super(); }
  eq(o: BlameWidget) { return o.c === this.c; }
  toDOM() {
    const c = this.c;
    const s = document.createElement("span");
    s.className = "cm-blame";
    if (isUncommitted(c)) {
      s.textContent = "Uncommitted change";
      s.title = "Not committed yet. Click to show the changes against HEAD";
    } else {
      s.textContent = `${c.author}, ${relTime(c.time)} · ${c.summary}`;
      s.title = `${commitTitle(c)}\n\nClick to show what this commit changed in the file`;
    }
    s.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
    s.onclick = (e) => { e.preventDefault(); onClick(c); };
    return s;
  }
  ignoreEvent() { return true; }
}

function build(state: EditorState, data: Blame | null): DecorationSet {
  if (!enabled || !data) return Decoration.none;
  const line = state.doc.lineAt(state.selection.main.head);
  const i = data.lines[line.number - 1];
  const c = i == null ? undefined : data.commits[i];
  if (!c) return Decoration.none;
  return Decoration.set([Decoration.widget({ widget: new BlameWidget(c), side: 1 }).range(line.to)]);
}

export const blameField = StateField.define<{ data: Blame | null; deco: DecorationSet }>({
  create: () => ({ data: null, deco: Decoration.none }),
  update(v, tr) {
    let data = v.data;
    let redraw = !!tr.selection || tr.docChanged;
    for (const e of tr.effects) {
      if (e.is(setBlame)) { data = e.value; redraw = true; }
      else if (e.is(redrawBlame)) redraw = true;
    }
    if (!redraw) return v;
    return { data, deco: build(tr.state, data) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
