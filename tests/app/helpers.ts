// Booting the whole frontend against the fake backend, and waiting for it to settle.
import { addFiles, calls } from "../backend";

export const ROOT = "C:/proj";

/** Wait until `cond` holds (polling; the app does its work in promises and timers). */
export async function until(cond: () => unknown, what = "condition", ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Let pending promises and short timers run. */
export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/**
 * Start the app on folder `root` holding `list` (paths relative to it), as main.ts does, and wait until
 * the folder is open. Returns the app's own modules.
 */
export async function boot(list: Record<string, string | Uint8Array>, opts: { root?: string; session?: unknown } = {}) {
  const root = opts.root ?? ROOT;
  addFiles(Object.fromEntries(Object.entries(list).map(([k, v]) => [`${root}/${k}`, v])));
  const backend = await import("../backend");
  if (opts.session) backend.sessions.set(root.toLowerCase(), opts.session);
  (window as unknown as Record<string, unknown>).__GLANCE_ROOT__ = root;
  const { loadStore } = await import("../../src/store");
  await loadStore();
  await import("../../src/app");
  const { app } = await import("../../src/state");
  await until(() => app.root === root && calls.some((c) => c.cmd === "session_load"), "the folder to open");
  await settle();
  return {
    app,
    tabs: await import("../../src/tabs"),
    session: await import("../../src/session"),
    commands: await import("../../src/commands"),
    settings: await import("../../src/settings"),
    editor: await import("../../src/editor"),
    sidebar: await import("../../src/sidebar"),
    project: await import("../../src/project"),
  };
}

/** Open `rel` (relative to the root) and wait for it to load. */
export async function open(m: Awaited<ReturnType<typeof boot>>, rel: string, opts: Record<string, unknown> = {}) {
  await m.tabs.openFile(`${ROOT}/${rel}`, opts);
  const t = m.app.active!;
  if (t.loading) await t.loading;
  await settle();
  return t;
}

/** Press a key combination ("Ctrl+Shift+T") on the window, as the user would. */
export function press(combo: string, target: EventTarget = document.activeElement ?? document.body) {
  const parts = combo.endsWith("++") ? [...combo.slice(0, -2).split("+"), "+"] : combo.split("+");
  const key = parts.pop()!;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const e = new KeyboardEvent("keydown", {
    key: key.length === 1 ? key.toLowerCase() : key === "Esc" ? "Escape" : key,
    ctrlKey: mods.has("ctrl"), shiftKey: mods.has("shift"), altKey: mods.has("alt"),
    bubbles: true, cancelable: true,
  });
  target.dispatchEvent(e);
  return e;
}
