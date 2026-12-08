// Changed-line markers in the gutter (added / modified / deleted vs HEAD).
import { gutter, GutterMarker } from "@codemirror/view";
import { StateEffect, StateField, RangeSet, RangeSetBuilder } from "@codemirror/state";

export type Hunk = { kind: "add" | "mod" | "del"; start: number; count: number };

class GitMarker extends GutterMarker {
  constructor(readonly kind: string) { super(); }
  eq(o: GitMarker) { return o.kind === this.kind; }
  toDOM() {
    const s = document.createElement("span");
    s.className = `git-mark git-${this.kind}`;
    return s;
  }
}
const M: Record<string, GitMarker> = {
  add: new GitMarker("add"),
  mod: new GitMarker("mod"),
  del: new GitMarker("del"),
  delTop: new GitMarker("del-top"),
};

export const setGitHunks = StateEffect.define<Hunk[]>();

const field = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setGitHunks)) continue;
      const doc = tr.state.doc;
      const lines = new Map<number, GitMarker>();
      for (const h of e.value) {
        if (h.kind === "del") {
          const n = Math.min(Math.max(h.start, 1), doc.lines);
          if (!lines.has(n)) lines.set(n, h.start === 0 ? M.delTop : M.del);
        } else {
          for (let n = h.start; n < h.start + h.count && n <= doc.lines; n++) lines.set(n, M[h.kind]);
        }
      }
      const b = new RangeSetBuilder<GutterMarker>();
      for (const n of [...lines.keys()].sort((a, b) => a - b)) {
        const from = doc.line(n).from;
        b.add(from, from, lines.get(n)!);
      }
      v = b.finish();
    }
    return v;
  },
});

export const gitGutter = [
  field,
  gutter({ class: "cm-git-gutter", markers: (v) => v.state.field(field), initialSpacer: () => M.add }),
];
