// A stand-in for the Rust backend: the commands the frontend invokes, answered from an in-memory
// folder. Tests put files in with `files`, look at what was asked with `calls`, and push backend
// events with `emitEvent`. Behaviour follows lib.rs / store.rs where the frontend depends on it.
import { emit } from "@tauri-apps/api/event";

export type Call = { cmd: string; args: Record<string, unknown> };

/** Absolute path ("C:/r/a.txt") -> contents. Folders exist through the files in them (and `dirs`). */
export const files = new Map<string, string | Uint8Array>();
/** Empty folders */
export const dirs = new Set<string>();
/** Zip archives: absolute path -> name in the archive -> contents (put a file at the path too) */
export const archives = new Map<string, Record<string, string | Uint8Array>>();
/** Every command invoked, oldest first (plugin and event commands left out) */
export const calls: Call[] = [];
/** Saved sessions per folder (session_save / session_load) */
export const sessions = new Map<string, unknown>();
/** What the backend writes for settings.json and state.json */
export const stored: { settings?: unknown; state?: unknown } = {};
/** Git status the backend reports (git_status) */
export const git = { branch: null as string | null, head: null as string | null, files: [] as [string, string][] };
/** Sizes (bytes) where text is paged, as MAX_TEXT_BYTES / PAGED_TEXT_BYTES in lib.rs, and of a page */
export const limits = { paged: Infinity, whole: Infinity, page: 2 * 1024 * 1024 };
/** Commands that should fail, with their error */
export const failing = new Map<string, string>();

/** Put files into the fake disk. */
export function addFiles(list: Record<string, string | Uint8Array>) {
  for (const [p, c] of Object.entries(list)) files.set(p, c);
}

/** Forget everything (between tests that share a module instance). */
export function resetBackend() {
  files.clear();
  dirs.clear();
  archives.clear();
  calls.length = 0;
  sessions.clear();
  failing.clear();
  delete stored.settings;
  delete stored.state;
  Object.assign(git, { branch: null, head: null, files: [] });
  Object.assign(limits, { paged: Infinity, whole: Infinity, page: 2 * 1024 * 1024 });
}

const isDir = (p: string) =>
  dirs.has(p) || [...files.keys(), ...dirs].some((f) => f.startsWith(p.endsWith("/") ? p : p + "/"));

const ext = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();
const size = (c: string | Uint8Array) => (typeof c === "string" ? new TextEncoder().encode(c).length : c.length);
const bytes = (c: string | Uint8Array) => (typeof c === "string" ? new TextEncoder().encode(c) : c);

/** read_file: which viewer a file gets, as in lib.rs. */
function readFile(path: string, force: boolean, whole: boolean) {
  const c = files.get(path);
  if (c === undefined) throw "The system cannot find the file specified. (os error 2)";
  const e = ext(path);
  const n = size(c);
  if (/^(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/.test(e) && !(e === "svg" && force)) return { kind: "image", size: n };
  if (e === "pdf" && !force) return { kind: "pdf", size: n };
  if (/^(mp3|wav|ogg|oga|opus|flac|m4a|aac|weba)$/.test(e) && !force) return { kind: "media", size: n, video: false };
  if (/^(mp4|m4v|webm|ogv|mov)$/.test(e) && !force) return { kind: "media", size: n, video: true };
  if (/^(ttf|otf|woff2?)$/.test(e) && !force) return { kind: "font", size: n };
  if (archives.has(path) && !force) return { kind: "archive", size: n };
  if (n > (whole ? limits.whole : limits.paged)) return { kind: "large", size: n, binary: typeof c !== "string" && c.slice(0, 8192).includes(0) && !force };
  if (typeof c !== "string" && c.slice(0, 8192).includes(0) && !force) return { kind: "binary", size: n };
  const content = typeof c === "string" ? c.replace(/^\uFEFF/, "") : new TextDecoder().decode(c);
  return { kind: "text", content, size: n, lossy: false, encoding: "UTF-8" };
}

function listDir(path: string) {
  const pre = path.endsWith("/") ? path : path + "/";
  const seen = new Map<string, boolean>();
  for (const f of [...files.keys(), ...dirs]) {
    if (!f.startsWith(pre)) continue;
    const rest = f.slice(pre.length);
    const i = rest.indexOf("/");
    const name = i < 0 ? rest : rest.slice(0, i);
    if (name) seen.set(name, i >= 0 || dirs.has(pre + name));
  }
  return [...seen]
    .map(([name, is_dir]) => ({ name, path: pre + name, is_dir }))
    .sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** Fuzzy file find, crudely: files whose relative path contains the query's characters in order. */
function fuzzy(root: string, query: string, limit: number) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const out = [];
  for (const p of [...files.keys()].sort()) {
    if (!p.startsWith(root + "/")) continue;
    const rel = p.slice(root.length + 1);
    const idx: number[] = [];
    let j = 0;
    for (let i = 0; i < rel.length && j < q.length; i++) if (rel[i].toLowerCase() === q[j]) { idx.push(i); j++; }
    if (j === q.length) out.push({ path: rel, indices: idx, recent: false });
  }
  return out.slice(0, limit);
}

/** pages.rs page_index: pages of about `limits.page` bytes, cut after a line break. */
function pageIndex(path: string, from?: [number, number]) {
  const b = bytes(files.get(path) ?? "");
  const [start, line] = from ?? [0, 1];
  const starts = [start];
  const lines = [line];
  let ln = line;
  let pageStart = start;
  for (let i = start; i < b.length; i++) {
    if (b[i] !== 10) continue;
    ln++;
    if (i + 1 - pageStart >= limits.page && i + 1 < b.length) {
      starts.push(i + 1);
      lines.push(ln);
      pageStart = i + 1;
    }
  }
  const totalLines = b.length && b[b.length - 1] !== 10 ? ln : ln - 1;
  return { size: b.length, starts, lines, totalLines: Math.max(totalLines, 1) };
}

type SearchOpts = { query: string; caseSensitive: boolean; dir: string | null };

/** Search: matches are sent in small batches, the files' batches mixed together (they are searched
 *  in parallel by the real backend), then "search-done". */
function runSearch(id: number, o: SearchOpts) {
  const perFile: Record<string, unknown>[][] = [];
  const within = o.dir ?? root!;
  for (const [p, c] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof c !== "string" || !p.startsWith(within + "/")) continue;
    const ms: Record<string, unknown>[] = [];
    c.split("\n").forEach((text, i) => {
      const at = o.caseSensitive ? text.indexOf(o.query) : text.toLowerCase().indexOf(o.query.toLowerCase());
      if (at < 0) return;
      const r = [at, at + o.query.length];
      ms.push({ path: p.slice(root!.length + 1), line: i + 1, text, clipped: false, ranges: [r], col: r, context: false });
    });
    if (ms.length) perFile.push(ms);
  }
  const batches: unknown[][] = [];
  for (let k = 0; perFile.some((f) => f.length > k); k++) for (const f of perFile) if (f[k]) batches.push([f[k]]);
  const total = perFile.reduce((a, f) => a + f.length, 0);
  setTimeout(async () => {
    for (const matches of batches) await emitEvent("search-results", { id, matches });
    await emitEvent("search-done", { id, total, files: perFile.length, truncated: false, ms: 1 });
  }, 0);
}

let root: string | null = null;

/** The handler given to mockIPC. */
export function handle(cmd: string, args: Record<string, unknown> = {}): unknown {
  if (cmd.startsWith("plugin:")) return plugin(cmd, args);
  calls.push({ cmd, args });
  const fail = failing.get(cmd);
  if (fail !== undefined) throw fail;
  switch (cmd) {
    case "initial_root": return null;
    case "store_load": return { settings: stored.settings ?? {}, state: stored.state ?? {}, warnings: [] };
    case "store_save": stored[args.file as "settings" | "state"] = structuredClone(args.value); return null;
    case "store_file_path": return `C:/data/${args.file}.json`;
    case "session_load": return sessions.get(String(args.root).toLowerCase()) ?? null;
    case "session_save": sessions.set(String(args.root).toLowerCase(), structuredClone(args.value)); return null;
    case "session_delete": sessions.delete(String(args.root).toLowerCase()); return null;
    case "open_root": {
      const p = String(args.path).replace(/\\/g, "/").replace(/\/$/, "");
      if (!isDir(p)) throw `Not a directory: ${args.path}`;
      root = p;
      const count = [...files.keys()].filter((f) => f.startsWith(p + "/")).length;
      setTimeout(() => emitEvent("index-ready", { count, ms: 1 }), 0);
      return p;
    }
    case "list_dir": return listDir(String(args.path));
    case "read_file": return readFile(String(args.path), !!args.force, !!args.whole);
    case "archive_list": {
      const a = archives.get(String(args.path));
      if (!a) throw "invalid Zip archive";
      const entries = Object.entries(a).map(([name, c]) => ({ name, size: size(c), packed: 1, time: "2026-01-31 12:30", encrypted: false }));
      return { entries, total: entries.length };
    }
    case "archive_read": {
      const a = archives.get(String(args.path)) ?? {};
      const path = (n: string) => n.replace(/\\/g, "/");
      const c = a[String(args.name)] ?? Object.entries(a).find(([n]) => path(n) === path(String(args.name)))?.[1];
      if (c === undefined) throw "This file is no longer in the archive";
      if (typeof c !== "string" && !args.force) return { kind: "binary", size: size(c) };
      return { kind: "text", content: typeof c === "string" ? c : new TextDecoder().decode(c), size: size(c), lossy: false, encoding: "UTF-8" };
    }
    case "page_index": return pageIndex(String(args.path), args.from as [number, number] | undefined);
    case "read_page": {
      const b = bytes(files.get(String(args.path)) ?? "");
      return new TextDecoder().decode(b.slice(Number(args.start), Number(args.end)));
    }
    case "paths_exist": return (args.paths as string[]).map((p) => files.has(p));
    case "file_stamp": {
      const c = files.get(String(args.path));
      if (c === undefined) throw "not found";
      return [size(c), 0];
    }
    case "read_bytes": {
      const c = files.get(String(args.path));
      if (c === undefined) throw "not found";
      const off = Number(args.offset);
      return bytes(c).slice(off, off + Number(args.len)).buffer;
    }
    case "fuzzy_find": return root ? fuzzy(root, String(args.query), Number(args.limit)) : [];
    case "git_status": return structuredClone(git);
    case "git_diff": return [];
    case "git_log": return [];
    case "git_blame": return null;
    case "git_show": throw "not in git";
    case "detect_editors": return [];
    case "find_definitions": return [];
    case "search": runSearch(args.id as number, args.opts as SearchOpts); return null;
    case "cancel_search": return null;
    case "startup_marks": return { uptime: 0, marks: [] };
    case "close_window": return null;
    case "open_in_editor": case "open_terminal": return null;
    default: throw `fake backend: no command ${cmd}`;
  }
}

/** Plugin commands (window, webview, clipboard, opener, dialog): accepted and ignored. */
const clipboard: string[] = [];
export const copied = () => clipboard[clipboard.length - 1];
function plugin(cmd: string, args: Record<string, unknown>): unknown {
  if (cmd === "plugin:clipboard-manager|write_text") { clipboard.push(String(args.text)); return null; }
  if (cmd === "plugin:dialog|open") return null;
  if (cmd.startsWith("plugin:window|is_")) return false;
  if (cmd === "plugin:window|scale_factor") return 1;
  if (cmd === "plugin:window|theme") return "dark";
  return null;
}

/** Send an event from the "backend" to the page (fs-changed, index-ready, ...). */
export const emitEvent = (event: string, payload: unknown) => emit(event, payload);
