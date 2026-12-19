// User preferences: the schema (type, default, description of every setting) and typed access.
// Stored in settings.json as a flat object of the settings that differ from their default,
// e.g. { "tabs.preview": false }. Unknown keys are kept as they are.
import { listen } from "@tauri-apps/api/event";
import { holdSaves, raw, replaceRaw, saveSoon } from "./store";
import { toast } from "./util";

type Meta = { section: string; title: string; description: string };

export type Def<T> = Meta & {
  default: T;
  valid: (v: unknown) => v is T;
} & (
  | { kind: "boolean" }
  | { kind: "number"; min: number; max: number; step: number }
  | { kind: "string" }
  | { kind: "choice"; choices: readonly { value: T; label: string }[] }
);

const bool = (d: boolean, m: Meta): Def<boolean> =>
  ({ ...m, kind: "boolean", default: d, valid: (v): v is boolean => typeof v === "boolean" });

/** A number from `min` to `max`; `step` 1 means whole numbers only. */
const num = (d: number, min: number, max: number, step: number, m: Meta): Def<number> => ({
  ...m, kind: "number", min, max, step, default: d,
  valid: (v): v is number => typeof v === "number" && v >= min && v <= max && (step !== 1 || Number.isInteger(v)),
});

const str = (d: string, m: Meta): Def<string> =>
  ({ ...m, kind: "string", default: d, valid: (v): v is string => typeof v === "string" });

const choice = <T extends string>(choices: readonly { value: T; label: string }[], d: NoInfer<T>, m: Meta): Def<T> =>
  ({ ...m, kind: "choice", choices, default: d, valid: (v): v is T => choices.some((c) => c.value === v) });

/**
 * Colour themes; their colours are in style.css (`:root[data-theme="..."]`), see theme.ts.
 * "system" has no colours of its own: it shows One Light or One Dark, following Windows' light / dark mode.
 */
export const THEMES = [
  { value: "system", label: "System (One Light / One Dark)", dark: null },
  { value: "one-dark", label: "One Dark", dark: true },
  { value: "one-light", label: "One Light", dark: false },
  { value: "dimmed", label: "Dimmed", dark: true },
  { value: "midnight", label: "Midnight", dark: true },
] as const;

// Listed in this order in the settings panel, grouped by section
export const schema = {
  "ui.theme": choice(THEMES, "one-dark", {
    section: "Appearance",
    title: "Colour theme",
    description: "Colours of the whole window, editor and markdown preview included. "
      + "System: One Light or One Dark, following the light / dark mode of Windows.",
  }),
  "ui.fontFamily": str("", {
    section: "Appearance",
    title: "UI font family",
    description: "Font of everything outside the editor. Empty: Segoe UI. Use Zoom to make the whole window bigger or smaller.",
  }),
  "window.customTitleBar": bool(true, {
    section: "Appearance",
    title: "Custom title bar",
    description: "A taller title bar in the theme's colours, drawn by Glance. Off: the standard Windows title bar.",
  }),
  "window.zoom": num(1, 0.5, 2.5, 0.1, {
    section: "Appearance",
    title: "Zoom",
    description: "Zoom factor of the whole window (Ctrl+= / Ctrl+- / Ctrl+0).",
  }),
  "editor.fontFamily": str("", {
    section: "Editor",
    title: "Font family",
    description: "Font of the editor, e.g. Fira Code, or a CSS list like \"Fira Code\", Consolas. "
      + "Empty: Cascadia Code, JetBrains Mono or Consolas.",
  }),
  "editor.fontSize": num(13, 8, 32, 1, {
    section: "Editor",
    title: "Font size",
    description: "Font size of the editor in pixels (Ctrl+= zooms the whole window instead).",
  }),
  "editor.lineHeight": num(1.6, 1, 3, 0.1, {
    section: "Editor",
    title: "Line height",
    description: "Height of a line as a multiple of the font size.",
  }),
  "editor.tabSize": num(4, 1, 16, 1, {
    section: "Editor",
    title: "Tab size",
    description: "Width of a tab character in columns.",
  }),
  "editor.wordWrap": bool(false, {
    section: "Editor",
    title: "Word wrap",
    description: "Wrap long lines to the width of the editor (Alt+Z).",
  }),
  "editor.lineNumbers": bool(true, {
    section: "Editor",
    title: "Line numbers",
    description: "Show line numbers in the gutter.",
  }),
  "editor.indentGuides": bool(true, {
    section: "Editor",
    title: "Indent guides",
    description: "Draw a faint vertical line at each indentation level. The step is detected per file "
      + "(2, 4, ... spaces), falling back to the tab size.",
  }),
  "editor.renderWhitespace": bool(false, {
    section: "Editor",
    title: "Show whitespace",
    description: "Show spaces as dots and tabs as arrows.",
  }),
  "editor.stickyScroll": bool(true, {
    section: "Editor",
    title: "Sticky scroll",
    description: "Keep the first lines of the functions, classes and sections the top line is inside pinned "
      + "at the top of the editor while scrolling. Click one to go there.",
  }),
  "editor.stickyScrollMaxLines": num(5, 1, 10, 1, {
    section: "Editor",
    title: "Sticky scroll lines",
    description: "Most lines sticky scroll pins at the top.",
  }),
  "editor.minimap": bool(true, {
    section: "Editor",
    title: "Minimap",
    description: "Show a small overview of the whole file at the right edge of the editor. Drag it to scroll.",
  }),
  "editor.cursor": choice([
    { value: "hidden", label: "Hidden" }, { value: "steady", label: "Steady" }, { value: "blink", label: "Blinking" },
  ], "hidden", {
    section: "Editor",
    title: "Cursor",
    description: "How the text cursor is drawn. Hidden by default, as files can't be edited; it still moves with "
      + "the arrow keys and the active line shows where it is.",
  }),
  "editor.fastScrollSensitivity": num(5, 2, 20, 1, {
    section: "Editor",
    title: "Fast scroll speed",
    description: "How many times faster the mouse wheel scrolls with Ctrl held, in the editor and everywhere else.",
  }),
  "tabs.preview": bool(true, {
    section: "Tabs",
    title: "Preview tabs",
    description: "Opening a file with a single click shows it in a preview tab (italic) that the next file replaces. "
      + "Double-click a file or tab to keep it. Turn off to always open a regular tab.",
  }),
  "markdown.defaultView": choice([{ value: "preview", label: "Preview" }, { value: "source", label: "Source" }], "preview", {
    section: "Viewers",
    title: "Open markdown files in",
    description: "How markdown files open. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "markdown.remoteContent": bool(false, {
    section: "Viewers",
    title: "Load remote images in markdown",
    description: "Show images, audio and video that markdown previews link from the internet (badges, screenshots). "
      + "Off: opening a document never contacts other servers, and only images from the open folder are shown.",
  }),
  "tree.defaultView": choice([{ value: "preview", label: "Tree" }, { value: "source", label: "Source" }], "source", {
    section: "Viewers",
    title: "Open JSON and YAML files in",
    description: "How JSON, JSONC and YAML files open: a collapsible tree or the source. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "table.defaultView": choice([{ value: "preview", label: "Table" }, { value: "source", label: "Source" }], "preview", {
    section: "Viewers",
    title: "Open CSV and TSV files in",
    description: "How CSV and TSV files open: a table or the source. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "log.defaultView": choice([{ value: "preview", label: "Colours" }, { value: "source", label: "Source" }], "preview", {
    section: "Viewers",
    title: "Open logs in",
    description: "How logs, and plain text with terminal colour codes, open: with levels and colours shown, or as they "
      + "are in the file. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "search.contextLines": num(2, 1, 5, 1, {
    section: "Search",
    title: "Context lines",
    description: "Lines shown before and after each search result when context is turned on in the search panel.",
  }),
  "git.blame": bool(true, {
    section: "Git",
    title: "Inline blame",
    description: "Show who last changed the cursor line, and when, at the end of the line. "
      + "Click it to see what that commit changed in the file.",
  }),
  "external.editor": str("", {
    section: "Open in Editor",
    title: "Editor",
    description: "Editor used by Open in Editor (Ctrl+E). Empty: the first one found.",
  }),
};

export type SettingKey = keyof typeof schema;
export type SettingValue<K extends SettingKey> = (typeof schema)[K]["default"];

const listeners = new Map<SettingKey, Set<(v: never) => void>>();

/** Current value of a setting (its default if unset or invalid). */
export function setting<K extends SettingKey>(k: K): SettingValue<K> {
  const def = schema[k] as Def<SettingValue<K>>;
  const v = raw("settings")[k];
  return def.valid(v) ? v : def.default;
}

export const settingKeys = Object.keys(schema) as SettingKey[];

export const settingDef = <K extends SettingKey>(k: K) => schema[k] as Def<SettingValue<K>>;

/** True when the setting has its default value. */
export const isDefault = (k: SettingKey) => setting(k) === schema[k].default;

/** Put a setting back to its default. */
export const resetSetting = <K extends SettingKey>(k: K) => setSetting(k, schema[k].default as SettingValue<K>);

/** Change a setting, save it and tell its listeners. */
export function setSetting<K extends SettingKey>(k: K, v: SettingValue<K>) {
  const def = schema[k] as Def<SettingValue<K>>;
  if (!def.valid(v) || v === setting(k)) return;
  const s = raw("settings");
  if (v === def.default) delete s[k];
  else s[k] = v;
  saveSoon("settings");
  for (const fn of listeners.get(k) ?? []) (fn as (v: SettingValue<K>) => void)(v);
}

/** Run `fn` whenever setting `k` changes. */
export function onSetting<K extends SettingKey>(k: K, fn: (v: SettingValue<K>) => void) {
  let set = listeners.get(k);
  if (!set) listeners.set(k, (set = new Set()));
  set.add(fn as (v: never) => void);
}

// ------------------------------------------------------------------ outside edits of settings.json

/** What a setting accepts, e.g. "a whole number from 8 to 32". */
export function expected(def: Def<unknown>) {
  switch (def.kind) {
    case "boolean": return "true or false";
    case "number": return `a ${def.step === 1 ? "whole " : ""}number from ${def.min} to ${def.max}`;
    case "choice": return `one of ${def.choices.map((c) => JSON.stringify(c.value)).join(", ")}`;
    case "string": return "text";
  }
}

/** Why a value in settings.json is not used, for each key that has a problem. */
function problems(obj: Record<string, unknown>): string[] {
  const defs = schema as Record<string, Def<unknown>>;
  return Object.entries(obj).flatMap(([k, v]) =>
    !(k in defs) ? [`${k}: unknown setting`] : defs[k].valid(v) ? [] : [`${k}: expected ${expected(defs[k])}`]);
}

/** Take settings edited outside the app: tell the listeners of every setting whose value changed. */
function applyExternal(obj: Record<string, unknown>) {
  const before = new Map(settingKeys.map((k) => [k, setting(k)]));
  replaceRaw("settings", obj);
  for (const k of settingKeys) {
    const v = setting(k);
    if (v !== before.get(k)) for (const fn of listeners.get(k) ?? []) (fn as (v: unknown) => void)(v);
  }
  const bad = problems(obj);
  toast(bad.length ? `settings.json reloaded; ignored:\n${bad.join("\n")}` : "settings.json reloaded", bad.length ? 8000 : 1800);
}

listen<{ value: Record<string, unknown> | null; error: string | null }>("settings-changed", ({ payload }) => {
  if (payload.value) {
    holdSaves("settings", null);
    applyExternal(payload.value);
  } else {
    // keep the current settings, and don't overwrite the file while it is being fixed
    holdSaves("settings", "settings.json has errors");
    toast(`${payload.error ?? "settings.json is invalid"}\nKeeping the current settings until it is fixed.`, 8000);
  }
});
