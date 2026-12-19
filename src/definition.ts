// Go to definition by text: the folder is searched for lines that look like they define the name
// under the cursor (defs.rs), no language server needed. One good hit jumps straight there,
// several open a picker.
import { invoke } from "@tauri-apps/api/core";
import { app, joinRoot, onDisk, relPath } from "./state";
import { isShown, view } from "./editor";
import { onDefinitionClick } from "./deflink";
import { openFile } from "./tabs";
import { openLocations } from "./palette";
import { toast } from "./util";

type DefHit = {
  path: string; line: number; col: [number, number]; text: string; kind: string; strong: boolean; indent: number;
};

/** File types that share names (a .ts file uses what a .js file defines, a .c file what a .h file defines). */
const FAMILIES = [
  ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "astro"],
  ["c", "h", "cc", "cpp", "cxx", "hpp", "hh", "hxx", "inl", "m", "mm"],
  ["py", "pyi", "pyx"],
  ["java", "kt", "kts", "scala", "groovy"],
  ["cs", "fs", "vb"],
  ["rb", "rake", "erb"],
  ["ex", "exs", "heex"],
  ["sh", "bash", "zsh"],
  ["css", "scss", "sass", "less"],
];

function family(path: string) {
  const ext = /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? "";
  return FAMILIES.find((f) => f.includes(ext))?.[0] ?? ext;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The file brings `name` in from elsewhere: `import { name }`, `use a::{name}`, `from a import name`. */
export function imports(text: string, name: string) {
  const n = `(?<![\\w$])${escapeRe(name)}(?![\\w$])`;
  const start = `^[ \\t]*(?:import\\b|from\\s|(?:pub(?:\\([^)]*\\))?\\s+)?use\\s|export\\s*(?:type\\s*)?[{*]|#include)`;
  // on the line itself, or inside a bracket opened on it (`import {` / `use a::{` / `from a import (`)
  // that may run over several lines
  return new RegExp(`${start}[^\\n]*${n}`, "m").test(text) || new RegExp(`${start}[^;\\n]*[{(][^})]*${n}`, "m").test(text);
}

/** Where a definition should come in a list: top-level ones first. */
const rank = (h: DefHit) => (h.indent > 0 ? 1 : 0);

type Where = {
  /** Root-relative path of the working file we are in (null in a version from git) */
  here: string | null;
  /** Its language family */
  fam: string;
  line: number;
  /** The file imports the name (worked out only when needed) */
  imported: () => boolean;
};

/** Narrow the hits down to the likely ones, best first. */
function pick(hits: DefHit[], { here, fam, line, imported }: Where): DefHit[] {
  const strong = hits.filter((h) => h.strong);
  let list = strong.length ? strong : hits;

  // a definition in this file wins, unless the file imports the name: the nearest one above
  // (a local of the function we are in), else the first one
  if (here) {
    const local = list.filter((h) => h.path === here);
    if (local.length && !imported()) {
      const above = local.filter((h) => h.line <= line);
      return [above.length ? above[above.length - 1] : local[0]];
    }
  }
  // the same language
  const same = list.filter((h) => family(h.path) === fam);
  if (same.length) list = same;
  // locals of other files never are what a name refers to
  const notLocal = list.filter((h) => h.indent === 0 || !["variable", "constant"].includes(h.kind));
  if (notLocal.length) list = notLocal;
  return [...list].sort((a, b) => rank(a) - rank(b));
}

const go = (h: DefHit) => openFile(joinRoot(h.path), { line: h.line, c0: h.col[0], c1: h.col[1] });

let seq = 0;

/** Go to the definition of the name at `pos` of the shown document (default: the cursor). */
export async function goToDefinition(pos?: number) {
  const t = app.active;
  if (!isShown(t) || !app.root) return;
  const state = view.state;
  const w = state.wordAt(pos ?? state.selection.main.head);
  if (!w) {
    toast("No name at the cursor");
    return;
  }
  const name = state.sliceDoc(w.from, w.to);
  const ln = state.doc.lineAt(w.from);
  const col = w.from - ln.from;
  // a version from git (or a file in an archive) is not a working file the hits come from
  const here = onDisk(t) ? relPath(t.path) : null;

  const my = ++seq;
  const slow = setTimeout(() => toast(`Looking for ${name}…`), 400);
  let hits: DefHit[];
  try {
    hits = await invoke<DefHit[]>("find_definitions", { name });
  } catch (e) {
    toast(String(e));
    return;
  } finally {
    clearTimeout(slow);
  }
  if (my !== seq || app.active !== t) return;

  const isSelf = (h: DefHit) => h.path === here && h.line === ln.number && h.col[0] === col;
  const onSelf = hits.some(isSelf);
  const list = pick(hits.filter((h) => !isSelf(h)), {
    here,
    fam: family(t.path),
    line: ln.number,
    imported: () => imports(state.sliceDoc(0, Math.min(state.doc.length, 300_000)), name),
  });
  if (!list.length) {
    toast(onSelf ? `This is the only definition of ${name}` : `No definition found for ${name}`);
    return;
  }
  if (list.length === 1) {
    go(list[0]);
    return;
  }
  openLocations(`${list.length} definitions of ${name}`, list.map((h) => ({
    path: h.path, line: h.line, c0: h.col[0], c1: h.col[1], text: h.text,
  })));
}

onDefinitionClick((pos) => goToDefinition(pos));
