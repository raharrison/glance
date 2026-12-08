// Command registry: every action is declared once (id, title, keys) and run from keys, menus and the palette.
// Commands themselves are registered in actions.ts.
import { getState, setState } from "./store";

export type Command = {
  id: string;
  /** Shown in menus and the command palette, e.g. "Reopen Closed Tab" */
  title: string;
  /** Palette prefix, e.g. "View" gives "View: Toggle Word Wrap" */
  category?: string;
  /** Key combinations, written as "Ctrl+Shift+T", "Shift+Alt+C", "F4", "Ctrl++". The first one is shown. */
  keys?: string[];
  /** Whether the command can run now. When false the palette leaves it out, menus disable it and its keys
   *  do nothing (they are still swallowed, so the webview's own meaning of the key never kicks in). */
  when?: () => boolean;
  /** Return false when the command did not handle a key: it then goes on to the focused element. */
  run: () => unknown;
  /** List it in the command palette (default true) */
  palette?: boolean;
};

const commands = new Map<string, Command>();
const byKey = new Map<string, Command>();

const MODS = ["Ctrl", "Shift", "Alt"] as const;
const KEY_NAMES: Record<string, string> = {
  " ": "Space", arrowleft: "Left", arrowright: "Right", arrowup: "Up", arrowdown: "Down",
  escape: "Esc", pageup: "PageUp", pagedown: "PageDown",
};

const keyName = (k: string) => KEY_NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1).toLowerCase());

/** "Ctrl+Shift+T" -> ["Ctrl", "Shift", "T"]; "Ctrl++" -> ["Ctrl", "+"]. */
export function keyParts(combo: string) {
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).split("+").filter(Boolean);
  if (plus) parts.push("+");
  return parts;
}

/** "shift+alt+c" -> "Shift+Alt+C": fixed modifier order, normalised key name. */
function canonical(combo: string) {
  const parts = keyParts(combo);
  const key = parts.pop()!;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  for (const m of mods) if (!MODS.some((n) => n.toLowerCase() === m)) throw new Error(`unknown modifier in "${combo}"`);
  return [...MODS.filter((m) => mods.has(m.toLowerCase())), keyName(key)].join("+");
}

function eventCombo(e: KeyboardEvent) {
  const mods = [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.shiftKey ? "Shift" : "", e.altKey ? "Alt" : ""].filter(Boolean);
  return [...mods, keyName(e.key)].join("+");
}

export function command(c: Command) {
  if (commands.has(c.id)) throw new Error(`command "${c.id}" registered twice`);
  commands.set(c.id, c);
  for (const k of c.keys ?? []) {
    const ck = canonical(k);
    const other = byKey.get(ck);
    if (other) throw new Error(`${ck} is bound to both "${other.id}" and "${c.id}"`);
    byKey.set(ck, c);
  }
}

export function getCommand(id: string) {
  const c = commands.get(id);
  if (!c) throw new Error(`no command "${id}"`);
  return c;
}

/** Every registered command, in registration order. */
export const allCommands = () => [...commands.values()];

export const available = (c: Command) => !c.when || c.when();

/** The key shown for a command ("" if it has none). */
export const shortcut = (id: string) => getCommand(id).keys?.[0] ?? "";

/** "Category: Title" */
export const fullTitle = (c: Command) => (c.category ? `${c.category}: ${c.title}` : c.title);

const RECENT_MAX = 20;

/** Ids of commands recently picked in the palette, most recent first. */
export const recentCommands = () => getState("recentCommands");

/** Remember a command picked in the palette (listed first next time). */
export function noteUsed(id: string) {
  setState("recentCommands", [id, ...recentCommands().filter((r) => r !== id)].slice(0, RECENT_MAX));
}

export function runCommand(id: string) {
  const c = getCommand(id);
  if (available(c)) c.run();
}

/** Run the command bound to a key event. Returns true when the key was used. */
export function handleKey(e: KeyboardEvent): boolean {
  if (e.isComposing) return false; // keys typed into an input method editor
  const c = byKey.get(eventCombo(e));
  if (!c) return false;
  if (available(c) && c.run() === false) return false;
  // stopPropagation as well: CodeMirror has its own bindings for some of these keys (Alt+arrows, Mod-f)
  e.preventDefault();
  e.stopPropagation();
  return true;
}
