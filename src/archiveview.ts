// What is in a zip archive, as a tree with sizes and dates. Opening a file in it unpacks only that
// file (archive.rs). Rows have a fixed height and only those in view are built, so an archive with
// a hundred thousand files stays quick.
import { invoke } from "@tauri-apps/api/core";
import type { Tab } from "./state";
import { openEntry } from "./tabs";
import { renderHex } from "./hexview";
import { showMenu } from "./menu";
import { fileIcon, folderIcon, iconImg, UI } from "./icons";
import { basename, copyText, el, fmtSize, nativePath } from "./util";

type Entry = { name: string; size: number; packed: number; time: string | null; encrypted: boolean };
type Listing = { entries: Entry[]; total: number };

/** A file or folder in the archive. `path` uses forward slashes; `entry` is missing for folders. */
export type ANode = { name: string; path: string; size: number; entry?: Entry; kids?: ANode[] };

/** Made once: `localeCompare` with options makes a new one for every comparison, which takes seconds
 *  for a folder of many files. */
const byName = new Intl.Collator(undefined, { numeric: true });

/** The entries of an archive as a tree, folders first. Folders need not be listed in the archive
 *  themselves; their size is that of what is in them. */
export function buildTree(entries: Entry[]): ANode {
  const root: ANode = { name: "", path: "", size: 0, kids: [] };
  const folders = new Map<string, ANode>([["", root]]);
  const folder = (path: string): ANode => {
    let f = folders.get(path);
    // (a loop, not recursion: a made-up archive can nest thousands deep)
    const missing: string[] = [];
    while (!f) {
      missing.push(path);
      path = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      f = folders.get(path);
    }
    for (const p of missing.reverse()) {
      const n: ANode = { name: basename(p), path: p, size: 0, kids: [] };
      f.kids!.push(n);
      folders.set(p, n);
      f = n;
    }
    return f;
  };
  for (const entry of entries) {
    // some Windows programs write backslashes
    const path = entryPath(entry.name);
    if (path.endsWith("/")) {
      folder(path.slice(0, -1));
      continue;
    }
    const i = path.lastIndexOf("/");
    folder(i < 0 ? "" : path.slice(0, i)).kids!.push({ name: path.slice(i + 1), path, size: entry.size, entry });
  }
  // a folder is always in the map after the one it is in, so backwards every size is complete when it is added
  const order = [...folders.values()];
  for (const f of order.reverse()) {
    f.size = f.kids!.reduce((a, k) => a + k.size, 0);
    f.kids!.sort((a, b) => Number(!!b.kids) - Number(!!a.kids) || byName.compare(a.name, b.name));
  }
  return root;
}

/** The name of an entry as a path: some Windows programs write backslashes. */
export const entryPath = (name: string) => name.replace(/\\/g, "/");

/** The rows to show: what is in the open folders. */
export function visibleRows(root: ANode, open: Set<string>): { node: ANode; depth: number }[] {
  const out: { node: ANode; depth: number }[] = [];
  const stack = [...root.kids!].reverse().map((node) => ({ node, depth: 0 }));
  for (let r = stack.pop(); r; r = stack.pop()) {
    out.push(r);
    const { node, depth } = r;
    if (node.kids && open.has(node.path)) {
      for (let i = node.kids.length - 1; i >= 0; i--) stack.push({ node: node.kids[i], depth: depth + 1 });
    }
  }
  return out;
}

/** Height of a row, as .ar-row in style.css */
const ROW = 22;
/** Rows built above and below the ones in view */
const OVERSCAN = 20;

/** What each archive tab shows, kept while it is open so coming back finds it as it was */
type Memo = { version: number; listing: Listing; root: ANode; open: Set<string>; sel: string | null; scroll: number };
const memos = new WeakMap<Tab, Memo>();

/** Show the contents of the archive of tab `t` in `host`. */
export async function renderArchive(host: HTMLElement, t: Tab, size: number, signal: AbortSignal) {
  let memo = memos.get(t);
  if (!memo || memo.version !== t.version) {
    const { version } = t;
    let listing: Listing;
    try {
      listing = await invoke<Listing>("archive_list", { path: t.path });
    } catch (e) {
      if (!signal.aborted) showError(host, t, size, signal, String(e));
      return;
    }
    if (signal.aborted) return;
    const root = buildTree(listing.entries);
    // (after a live reload: the same folders stay open)
    const open = memo?.open ?? new Set<string>();
    // an archive often holds a single folder with everything in it
    if (!memo) for (let n = root; n.kids?.length === 1 && n.kids[0].kids; n = n.kids[0]) open.add(n.kids[0].path);
    memo = { version, listing, root, open, sel: memo?.sel ?? null, scroll: memo?.scroll ?? 0 };
    memos.set(t, memo);
  }
  build(host, t, memo, signal);
}

function showError(host: HTMLElement, t: Tab, size: number, signal: AbortSignal, message: string) {
  const box = el("div", "rich-error");
  const b = el("button", "btn", "Show bytes");
  b.onclick = () => { host.replaceChildren(); renderHex(host, t.path, size, signal); };
  box.append(el("div", "alt-title", "Could not read this archive"), el("div", undefined, message), b);
  host.replaceChildren(box);
}

function build(host: HTMLElement, t: Tab, memo: Memo, signal: AbortSignal) {
  const { listing, root, open } = memo;
  const files = listing.entries.filter((e) => !entryPath(e.name).endsWith("/"));
  const packed = files.reduce((a, e) => a + e.packed, 0);

  const bar = el("div", "rich-bar");
  const expand = el("button", "text-btn", "Expand all");
  const collapse = el("button", "text-btn", "Collapse all");
  let info = `${files.length.toLocaleString()} ${files.length === 1 ? "file" : "files"}, ${fmtSize(root.size)} (${fmtSize(packed)} packed)`;
  if (listing.total > listing.entries.length) info += `, the first ${listing.entries.length.toLocaleString()} entries of ${listing.total.toLocaleString()}`;
  bar.append(el("span", "rich-info", info), expand, collapse);
  const body = el("div", "ar-body");
  body.tabIndex = 0;
  const spacer = el("div", "ar-spacer");
  const win = el("div", "ar-win");
  spacer.append(win);
  body.append(spacer);
  const view = el("div", "archive");
  view.append(bar, body);
  host.replaceChildren(view);

  let rows = visibleRows(root, open);

  function draw() {
    const first = Math.max(0, Math.floor(body.scrollTop / ROW) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((body.scrollTop + body.clientHeight) / ROW) + OVERSCAN);
    win.style.transform = `translateY(${first * ROW}px)`;
    win.replaceChildren(...rows.slice(first, last).map(rowEl));
  }

  function rowEl({ node, depth }: { node: ANode; depth: number }) {
    const isOpen = !!node.kids && open.has(node.path);
    const row = el("div", "ar-row" + (isOpen ? " open" : "") + (memo.sel === node.path ? " sel" : ""));
    const name = el("div", "ar-name");
    name.style.paddingLeft = `${8 + Math.min(depth, 40) * 16}px`;
    const tw = el("span", "dt-twisty");
    if (node.kids?.length) tw.innerHTML = UI.chevron;
    name.append(tw, iconImg(node.kids ? folderIcon(node.name, isOpen) : fileIcon(node.name)), el("span", "ar-label", node.name || "(no name)"));
    const e = node.entry;
    row.title = node.path + (e?.encrypted ? "\nProtected with a password" : "");
    row.append(name, el("span", "ar-size", fmtSize(node.size)), el("span", "ar-time", e?.time ?? ""));
    row.onclick = () => { select(node); run(node); };
    row.oncontextmenu = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      select(node);
      const full = `${t.path}/${node.path}`;
      showMenu(ev.clientX, ev.clientY, [
        ...(e ? [{ label: "Open", action: () => openEntry(t.path, e.name, { pin: true }) }, "sep" as const] : []),
        { label: "Copy Path", action: () => copyText(nativePath(full), "path") },
        { label: "Copy Path in Archive", action: () => copyText(node.path, "path in archive") },
        { label: "Copy Name", action: () => copyText(node.name, "name") },
      ]);
    };
    return row;
  }

  function changed() {
    rows = visibleRows(root, open);
    spacer.style.height = `${rows.length * ROW}px`;
    draw();
  }

  function toggle(node: ANode, on = !open.has(node.path)) {
    if (on) open.add(node.path);
    else open.delete(node.path);
    changed();
  }

  const run = (node: ANode) => { if (node.entry) openEntry(t.path, node.entry.name); else toggle(node); };

  function select(node: ANode, scroll = false) {
    memo.sel = node.path;
    if (scroll) {
      const top = rows.findIndex((r) => r.node === node) * ROW;
      if (top < body.scrollTop) body.scrollTop = top;
      else if (top + ROW > body.scrollTop + body.clientHeight) body.scrollTop = top + ROW - body.clientHeight;
    }
    draw();
  }

  expand.onclick = () => {
    const stack = [root];
    for (let n = stack.pop(); n; n = stack.pop()) for (const k of n.kids!) if (k.kids) { open.add(k.path); stack.push(k); }
    changed();
  };
  collapse.onclick = () => { open.clear(); changed(); };

  body.addEventListener("scroll", () => { memo.scroll = body.scrollTop; draw(); }, { signal });
  body.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const i = rows.findIndex((r) => r.node.path === memo.sel);
    const cur = rows[i];
    const go = (n: number) => { if (rows.length) select(rows[Math.max(0, Math.min(rows.length - 1, n))].node, true); };
    const page = Math.max(1, Math.floor(body.clientHeight / ROW) - 1);
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? 0 : i - 1);
    else if (e.key === "PageDown") go(i + page);
    else if (e.key === "PageUp") go(i - page);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(rows.length - 1);
    else if (e.key === "Enter" && cur) run(cur.node);
    else if (e.key === "ArrowRight" && cur?.node.kids) {
      if (open.has(cur.node.path)) { if (cur.node.kids.length) go(i + 1); } else toggle(cur.node, true);
    } else if (e.key === "ArrowLeft" && cur) {
      if (cur.node.kids && open.has(cur.node.path)) toggle(cur.node, false);
      else for (let k = i - 1; k >= 0; k--) if (rows[k].depth < cur.depth) { go(k); break; }
    } else return;
    e.preventDefault();
  }, { signal });
  const ro = new ResizeObserver(draw);
  ro.observe(body);
  signal.addEventListener("abort", () => ro.disconnect());

  // (read first: setting the height can fire a scroll event that records 0)
  const { scroll } = memo;
  changed();
  body.scrollTop = scroll;
  draw();
}
