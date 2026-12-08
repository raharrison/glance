// User preferences: the schema (type, default, description of every setting) and typed access.
// Stored in settings.json as a flat object of the settings that differ from their default,
// e.g. { "tabs.preview": false }. Unknown keys are kept as they are.
import { raw, saveSoon } from "./store";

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

/** Colour themes; their colours are in style.css (`:root[data-theme="..."]`), see theme.ts. */
export const THEMES = [
  { value: "one-dark", label: "One Dark", dark: true },
  { value: "one-light", label: "One Light", dark: false },
  { value: "dimmed", label: "Dimmed", dark: true },
  { value: "midnight", label: "Midnight", dark: true },
] as const;

export const schema = {
  "ui.theme": choice(THEMES, "one-dark", {
    section: "Window",
    title: "Colour theme",
    description: "Colours of the whole window, editor and markdown preview included.",
  }),
  "tabs.preview": bool(true, {
    section: "Tabs",
    title: "Preview tabs",
    description: "Opening a file with a single click shows it in a preview tab (italic) that the next file replaces. "
      + "Double-click a file or tab to keep it. Turn off to always open a regular tab.",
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
  "markdown.defaultView": choice([{ value: "preview", label: "Preview" }, { value: "source", label: "Source" }], "preview", {
    section: "Markdown",
    title: "Open markdown files in",
    description: "How markdown files open. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "ui.fontFamily": str("", {
    section: "Window",
    title: "UI font family",
    description: "Font of everything outside the editor. Empty: Segoe UI. Use Zoom to make the whole window bigger or smaller.",
  }),
  "external.editor": str("", {
    section: "Open in Editor",
    title: "Editor",
    description: "Editor used by Open in Editor (Ctrl+E). Empty: the first one found.",
  }),
  "window.zoom": num(1, 0.5, 2.5, 0.1, {
    section: "Window",
    title: "Zoom",
    description: "Zoom factor of the whole window (Ctrl+= / Ctrl+- / Ctrl+0).",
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
