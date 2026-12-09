// Persistent storage, backed by JSON files that the backend reads and writes (src-tauri/src/store.rs):
// - settings.json: user preferences (see settings.ts for what they are),
// - state.json: things the app remembers by itself (recent folders, layout),
// - one session file per folder (see session.ts).
// Everything is loaded once at startup, before the rest of the app runs, so reads are synchronous.
import { invoke } from "@tauri-apps/api/core";
import { isWindows, serial, toast } from "./util";

type Obj = Record<string, unknown>;
type File = "settings" | "state";

const data: Record<File, Obj> = { settings: {}, state: {} };
const timers: Partial<Record<File, number>> = {};
const pending = new Set<File>();
/** Writes of a file go one after another, so an older version can never land last */
const queues: Record<File, ReturnType<typeof serial>> = { settings: serial(), state: serial() };

/** Windows paths differ only in case for the same folder. */
export { isWindows };
export const pathKey = (p: string) => (isWindows ? p.toLowerCase() : p);

type Loaded = { settings: Obj; state: Obj; warnings: string[] };

/** Settings and state: handed over by the backend before the page's code runs (store.rs boot_script),
 *  or, after a reload of the page (that copy is then out of date), asked for. */
export async function loadStore() {
  const injected = (window as unknown as { __GLANCE_STORE__?: Loaded }).__GLANCE_STORE__;
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  try {
    const r = injected && nav?.type !== "reload" ? injected : await invoke<Loaded>("store_load");
    data.settings = r.settings;
    data.state = r.state;
    // shown once the page is up
    if (r.warnings.length) setTimeout(() => toast(r.warnings.join("\n"), 8000), 500);
  } catch (e) {
    setTimeout(() => toast(`Could not load settings: ${e}`, 8000), 500);
  }
}

/** The raw contents of a file; only settings.ts and the state accessors below use it. */
export const raw = (f: File) => data[f];

/** Why saving a file is on hold (settings.json is invalid after an outside edit): saving would overwrite it. */
const held: Partial<Record<File, string>> = {};

/** Stop (reason) or resume (null) writing a file. Changes made meanwhile stay pending. */
export function holdSaves(f: File, reason: string | null) {
  if (reason) held[f] = reason;
  else delete held[f];
}

/** Take a file's contents as changed on disk: replaces the data, drops changes not saved yet. */
export function replaceRaw(f: File, value: Obj) {
  data[f] = value;
  pending.delete(f);
  clearTimeout(timers[f]);
}

/** Save a file soon (changes made in quick succession are written once). */
export function saveSoon(f: File) {
  pending.add(f);
  clearTimeout(timers[f]);
  timers[f] = window.setTimeout(() => save(f), 300);
}

async function save(f: File) {
  clearTimeout(timers[f]);
  if (held[f]) {
    if (pending.has(f)) toast(`Not saved: ${held[f]}`, 5000);
    return;
  }
  if (!pending.delete(f)) return;
  try {
    await queues[f](() => invoke("store_save", { file: f, value: data[f] }));
  } catch (e) {
    toast(String(e));
  }
}

/** Write every pending change now (before the window closes). */
export const flushStore = () => Promise.all([...pending].map(save));

// ------------------------------------------------------------------ app state

type AppState = {
  /** Most recent first */
  recentRoots: string[];
  /** Sidebar width in px, null for the default */
  sidebarWidth: number | null;
  /** Command ids picked in the command palette, most recent first */
  recentCommands: string[];
  /** Searches run in the search panel, most recent first */
  searchHistory: string[];
  /** Lines around each search result are shown */
  searchContext: boolean;
};

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const stateCheck: { [K in keyof AppState]: (v: unknown) => AppState[K] } = {
  recentRoots: strings,
  sidebarWidth: (v) => (typeof v === "number" && v > 0 ? v : null),
  recentCommands: strings,
  searchHistory: strings,
  searchContext: (v) => v === true,
};

export const getState = <K extends keyof AppState>(k: K): AppState[K] => stateCheck[k](data.state[k]);

export function setState<K extends keyof AppState>(k: K, v: AppState[K]) {
  data.state[k] = v;
  saveSoon("state");
}
