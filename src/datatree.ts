// JSON / JSONC / YAML as a collapsible tree. Children are only built when a node is opened (and
// then in chunks), so big files stay quick. Double-click or Enter shows the node in the source.
import type { Text } from "@codemirror/state";
import type { RichContext } from "./rich";
import { copyText, el } from "./util";
import { UI } from "./icons";

type Kind = "object" | "array" | "string" | "number" | "boolean" | "null" | "other";

/** A value with where it starts in the text. Objects and arrays have `entries`, the rest `value`. */
export type DNode = { kind: Kind; value?: string; entries?: [string | number, DNode][]; pos: number };

export class ParseError extends Error {
  constructor(message: string, readonly pos: number) { super(message); }
}

// ------------------------------------------------------------------ JSON (with comments and trailing commas)

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** JSON with positions. Comments and trailing commas (JSONC) are accepted. */
export function parseJson(text: string): DNode {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (msg: string): never => { throw new ParseError(msg, i); };

  const ws = () => {
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) i++;
      else if (c === 0x2f && text[i + 1] === "/") {
        const e = text.indexOf("\n", i);
        i = e < 0 ? text.length : e + 1;
      } else if (c === 0x2f && text[i + 1] === "*") {
        const e = text.indexOf("*/", i + 2);
        if (e < 0) fail("Unclosed comment");
        i = e + 2;
      } else return;
    }
  };

  const str = (): string => {
    const start = i++;
    // most strings have no escapes: those are sliced out as they are, the rest left to JSON.parse
    // (several times quicker than JSON.parse for every string in a big file)
    let plain = true;
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === 0x22) break; // "
      if (c === 0x5c) { // backslash
        plain = false;
        i += 2;
      } else if (c < 0x20 || c !== c) {
        // NaN (c !== c): the end of the text
        if (c !== c) fail("Unclosed string");
        // control characters (a line break) are not allowed in strings: JSON.parse reports them
        plain = false;
        i++;
      } else i++;
    }
    i++;
    if (plain) return text.slice(start + 1, i - 1);
    try {
      return JSON.parse(text.slice(start, i));
    } catch {
      i = start;
      return fail("Invalid string");
    }
  };

  const value = (depth: number): DNode => {
    if (depth > 2000) fail("Nested too deeply");
    ws();
    const pos = i;
    const c = text[i];
    if (c === "{" || c === "[") {
      const obj = c === "{";
      const close = obj ? "}" : "]";
      const entries: [string | number, DNode][] = [];
      i++;
      for (;;) {
        ws();
        if (text[i] === close) { i++; break; }
        let key: string | number = entries.length;
        if (obj) {
          if (text[i] !== '"') fail("Expected a key in quotes");
          key = str();
          ws();
          if (text[i] !== ":") fail("Expected a colon");
          i++;
        }
        entries.push([key, value(depth + 1)]);
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === close) { i++; break; }
        else fail(`Expected a comma or ${close}`);
      }
      return { kind: obj ? "object" : "array", entries, pos };
    }
    if (c === '"') return { kind: "string", value: str(), pos };
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (m) {
      i += m[0].length;
      return { kind: "number", value: m[0], pos };
    }
    for (const [word, kind] of [["true", "boolean"], ["false", "boolean"], ["null", "null"]] as const) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return { kind, value: word, pos };
      }
    }
    return fail(c === undefined ? "Unexpected end of file" : "Unexpected character");
  };

  const root = value(0);
  ws();
  if (i < text.length) fail("Unexpected text after the value");
  return root;
}

// ------------------------------------------------------------------ YAML

/** YAML (every document of a stream) with positions. */
export async function parseYaml(text: string): Promise<DNode> {
  const Y = await import("yaml");
  const docs = Y.parseAllDocuments(text);
  // a file with no document (empty, only comments) is an empty stream
  if (!docs.length) return { kind: "null", value: "(empty)", pos: 0 };
  for (const d of docs) {
    const e = d.errors[0];
    if (e) throw new ParseError(e.message.split("\n")[0], e.pos[0]);
  }
  const conv = (n: unknown, at: number): DNode => {
    const pos = (n as { range?: [number] } | null)?.range?.[0] ?? at;
    if (Y.isMap(n)) {
      return {
        kind: "object", pos,
        entries: n.items.map((p) => {
          const k = Y.isScalar(p.key) ? String(p.key.value) : String(p.key);
          const kpos = (p.key as { range?: [number] } | null)?.range?.[0] ?? pos;
          return [k, conv(p.value, kpos)] as [string, DNode];
        }),
      };
    }
    if (Y.isSeq(n)) return { kind: "array", pos, entries: n.items.map((v, i) => [i, conv(v, pos)] as [number, DNode]) };
    if (Y.isAlias(n)) return { kind: "other", value: `*${n.source}`, pos };
    if (Y.isScalar(n)) {
      const v = n.value;
      if (v === null || v === undefined) return { kind: "null", value: "null", pos };
      if (typeof v === "string") return { kind: "string", value: v, pos };
      if (typeof v === "number" || typeof v === "bigint") return { kind: "number", value: String(v), pos };
      if (typeof v === "boolean") return { kind: "boolean", value: String(v), pos };
      return { kind: "other", value: v instanceof Date ? v.toISOString() : String(v), pos };
    }
    return { kind: "null", value: "null", pos };
  };
  if (docs.length === 1) return conv(docs[0].contents, 0);
  return { kind: "array", pos: 0, entries: docs.map((d, i) => [i, conv(d.contents, d.range[0])] as [number, DNode]) };
}

export const isYaml = (name: string) => /\.ya?ml$/i.test(name);

// ------------------------------------------------------------------ view

/** Entries rendered at a time when a node opens */
const CHUNK = 200;
/** Rows opened when a file is first shown, breadth first */
const INITIAL_ROWS = 300;
/** Rows "Expand all" opens at most */
const EXPAND_ALL_ROWS = 20_000;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** `a.b[3]["odd key"]` */
const childPath = (parent: string, key: string | number) =>
  typeof key === "number" ? `${parent}[${key}]` : IDENT.test(key) ? (parent ? `${parent}.${key}` : key) : `${parent}[${JSON.stringify(key)}]`;

type Item = { node: DNode; path: string; depth: number; row: HTMLElement; kids?: HTMLElement; shown: number; open: boolean };

function summary(n: DNode): string {
  const len = n.entries!.length;
  if (n.kind === "array") return `[${len} ${len === 1 ? "item" : "items"}]`;
  const keys = n.entries!.slice(0, 4).map(([k]) => String(k));
  return `{ ${keys.join(", ")}${len > 4 ? ", …" : ""} }`;
}

function valueEl(n: DNode): HTMLElement {
  switch (n.kind) {
    case "object":
    case "array": {
      const len = n.entries!.length;
      const open = n.kind === "array" ? "[" : "{";
      const close = n.kind === "array" ? "]" : "}";
      if (!len) return el("span", "dt-sum", open + close);
      // a preview while closed, the count while open
      const s = el("span", "dt-sum");
      s.append(el("span", "dt-closed", summary(n)), el("span", "dt-opened", `${open}${len}${close}`));
      return s;
    }
    case "string": {
      const v = n.value!;
      const s = el("span", "dt-str", JSON.stringify(v.length > 2000 ? v.slice(0, 2000) + "…" : v));
      if (v.length > 80) s.title = v.slice(0, 5000);
      return s;
    }
    case "number":
      return el("span", "dt-num", n.value);
    case "boolean":
    case "null":
      return el("span", "dt-kw", n.value);
    default:
      return el("span", "dt-other", n.value);
  }
}

function errorView(container: HTMLElement, title: string, detail: string, line: number, ctx: RichContext) {
  const box = el("div", "rich-error");
  const b = el("button", "btn", "Show in source");
  b.onclick = () => ctx.showSource(line);
  box.append(el("div", "alt-title", title), el("div", undefined, detail), b);
  container.replaceChildren(box);
}

/** What each document shown parsed to (as YAML or as JSON), or why it did not */
const parsed = new WeakMap<Text, { yaml: boolean; root: DNode | ParseError }>();

async function parseDoc(doc: Text, yaml: boolean): Promise<DNode | ParseError> {
  const hit = parsed.get(doc);
  if (hit?.yaml === yaml) return hit.root;
  let root: DNode | ParseError;
  try {
    const text = doc.toString();
    root = yaml ? await parseYaml(text) : parseJson(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    root = e;
  }
  parsed.set(doc, { yaml, root });
  return root;
}

/** Render JSON or YAML document `doc` (of a file called `name`) as a tree into `container`. */
export async function renderTree(container: HTMLElement, doc: Text, name: string, ctx: RichContext) {
  // (offsets in the parsed text are document positions: `toString` joins lines with "\n" as the document counts them)
  const lineOf = (pos: number) => doc.lineAt(Math.max(0, Math.min(pos, doc.length))).number;
  const yaml = isYaml(name);
  const root = await parseDoc(doc, yaml);
  if (ctx.signal.aborted) return;
  if (root instanceof ParseError) {
    const line = lineOf(root.pos);
    return errorView(container, `Not valid ${yaml ? "YAML" : "JSON"}`, `Line ${line}: ${root.message}`, line, ctx);
  }

  // what was open and selected the last time this tab showed its tree
  const fresh = !ctx.memo.tree;
  const memo = (ctx.memo.tree ??= { open: new Set(), sel: null });
  const wasOpen = new Set(memo.open);
  const wasSel = memo.sel;
  // setOpen and select record again what opens and gets selected; paths gone from the file
  // (after a live reload) drop out
  memo.open.clear();

  const items = new WeakMap<HTMLElement, Item>();
  const byPath = new Map<string, Item>();
  let rows = 0;
  let sel: Item | null = null;

  const bar = el("div", "rich-bar");
  const expandBtn = el("button", "text-btn", "Expand all");
  const collapseBtn = el("button", "text-btn", "Collapse all");
  const pathEl = el("span", "dt-path");
  const copy = el("button", "text-btn", "Copy path");
  bar.append(expandBtn, collapseBtn, pathEl, copy);
  const body = el("div", "dt-body");
  body.tabIndex = 0;
  const wrap = el("div", "dtree");
  wrap.append(bar, body);
  const hadFocus = document.activeElement === container;
  container.replaceChildren(wrap);
  if (hadFocus) body.focus({ preventScroll: true });

  function select(it: Item | null, scroll = false) {
    sel?.row.classList.remove("sel");
    sel = it;
    memo.sel = it?.path ?? null;
    it?.row.classList.add("sel");
    pathEl.textContent = it ? it.path || "(root)" : "";
    copy.disabled = !it?.path;
    if (it && scroll) it.row.scrollIntoView({ block: "nearest" });
  }
  select(null);

  function makeNode(node: DNode, key: string | number | null, path: string, depth: number): HTMLElement {
    const box = el("div", "dt-node");
    const row = el("div", "dt-row");
    row.style.paddingLeft = `${8 + depth * 16}px`;
    const tw = el("span", "dt-twisty");
    if (node.entries?.length) tw.innerHTML = UI.chevron;
    row.append(tw);
    if (typeof key === "number") row.append(el("span", "dt-index", String(key)), el("span", "dt-colon", ":"));
    else if (key !== null) row.append(el("span", "dt-key", key), el("span", "dt-colon", ":"));
    row.append(valueEl(node));
    box.append(row);
    const it: Item = { node, path, depth, row, shown: 0, open: false };
    items.set(row, it);
    byPath.set(path, it);
    rows++;
    return box;
  }

  /** Render the next chunk of an open node's entries. */
  function more(it: Item) {
    const entries = it.node.entries!;
    it.kids!.querySelector(":scope > .dt-more")?.remove();
    const end = Math.min(entries.length, it.shown + CHUNK);
    const frag = document.createDocumentFragment();
    for (let i = it.shown; i < end; i++) {
      const [k, v] = entries[i];
      frag.append(makeNode(v, k, childPath(it.path, k), it.depth + 1));
    }
    it.shown = end;
    if (end < entries.length) {
      const left = entries.length - end;
      const m = el("div", "dt-row dt-more", `Show ${Math.min(CHUNK, left)} more of ${left}…`);
      m.style.paddingLeft = `${8 + (it.depth + 1) * 16 + 18}px`;
      m.onclick = () => more(it);
      frag.append(m);
    }
    it.kids!.append(frag);
  }

  /** The items of an open node's rendered entries. */
  const children = (it: Item): Item[] =>
    [...(it.kids?.querySelectorAll<HTMLElement>(":scope > .dt-node > .dt-row") ?? [])].map((r) => items.get(r)!);

  function setOpen(it: Item, open: boolean) {
    if (!it.node.entries?.length || it.open === open) return;
    it.open = open;
    it.row.classList.toggle("open", open);
    if (open) memo.open.add(it.path);
    else memo.open.delete(it.path);
    if (open && !it.kids) {
      it.kids = el("div", "dt-kids");
      it.row.after(it.kids);
      more(it);
    } else {
      it.kids?.classList.toggle("hidden", !open);
    }
  }

  /** Open nodes breadth first until about `budget` more rows show. */
  function openBreadthFirst(start: Item, budget: number) {
    const limit = rows + budget;
    let level = [start];
    while (level.length && rows < limit) {
      const next: Item[] = [];
      for (const it of level) {
        if (rows >= limit) break;
        setOpen(it, true);
        next.push(...children(it).filter((c) => c.node.entries?.length));
      }
      level = next;
    }
  }

  /** Open `it` and its descendants again when they were open before. */
  function reopen(it: Item, was: Set<string>) {
    if (!was.has(it.path)) return;
    setOpen(it, true);
    for (const c of children(it)) reopen(c, was);
  }

  body.append(makeNode(root, null, "", 0));
  const rootItem = byPath.get("")!;
  if (fresh) openBreadthFirst(rootItem, INITIAL_ROWS);
  else {
    reopen(rootItem, wasOpen);
    select((wasSel != null && byPath.get(wasSel)) || null);
  }

  const itemOf = (e: Event) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".dt-row");
    return r ? items.get(r) : undefined;
  };
  /** Rows that show: not inside a closed node (no layout needed to tell) */
  const shownRows = () =>
    [...body.querySelectorAll<HTMLElement>(".dt-row:not(.dt-more)")].filter((r) => !r.closest(".dt-kids.hidden"));

  body.addEventListener("click", (e) => {
    const it = itemOf(e);
    if (!it) return;
    select(it);
    // the second click of a double-click leaves the node as the first one made it
    if (e.detail === 1) setOpen(it, !it.open);
  }, { signal: ctx.signal });
  body.addEventListener("dblclick", (e) => {
    const it = itemOf(e);
    if (it) ctx.showSource(lineOf(it.node.pos));
  }, { signal: ctx.signal });
  body.addEventListener("keydown", (e) => {
    const list = shownRows();
    const i = sel ? list.indexOf(sel.row) : -1;
    const at = (j: number) => {
      const r = list[Math.max(0, Math.min(list.length - 1, j))];
      if (r) select(items.get(r)!, true);
    };
    switch (e.key) {
      case "ArrowDown": at(i + 1); break;
      case "ArrowUp": at(i < 0 ? 0 : i - 1); break;
      case "Home": at(0); break;
      case "End": at(list.length - 1); break;
      case "ArrowRight":
        if (sel?.node.entries?.length && !sel.open) setOpen(sel, true);
        else at(i + 1);
        break;
      case "ArrowLeft":
        if (sel?.open) setOpen(sel, false);
        else if (sel) {
          // to the parent: node > row; its parent node's children box follows the parent's row
          const parentRow = sel.row.parentElement?.parentElement?.previousElementSibling as HTMLElement | null;
          const p = parentRow && items.get(parentRow);
          if (p) select(p, true);
        }
        break;
      case "Enter": if (sel) ctx.showSource(lineOf(sel.node.pos)); break;
      default: return;
    }
    e.preventDefault();
  }, { signal: ctx.signal });

  expandBtn.onclick = () => openBreadthFirst(rootItem, EXPAND_ALL_ROWS);
  collapseBtn.onclick = () => {
    for (const r of body.querySelectorAll<HTMLElement>(".dt-row.open")) {
      const it = items.get(r)!;
      if (it !== rootItem) setOpen(it, false);
    }
    // the selection may be inside a node that just closed
    if (sel?.row.closest(".dt-kids.hidden")) select(null);
  };
  copy.onclick = () => { if (sel?.path) copyText(sel.path, "path"); };
}
