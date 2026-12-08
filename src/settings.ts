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
  | { kind: "number"; min: number; max: number }
  | { kind: "string" }
  | { kind: "choice"; choices: readonly { value: T; label: string }[] }
);

const bool = (d: boolean, m: Meta): Def<boolean> =>
  ({ ...m, kind: "boolean", default: d, valid: (v): v is boolean => typeof v === "boolean" });

const num = (d: number, min: number, max: number, m: Meta): Def<number> =>
  ({ ...m, kind: "number", min, max, default: d, valid: (v): v is number => typeof v === "number" && v >= min && v <= max });

const str = (d: string, m: Meta): Def<string> =>
  ({ ...m, kind: "string", default: d, valid: (v): v is string => typeof v === "string" });

const choice = <T extends string>(choices: readonly { value: T; label: string }[], d: NoInfer<T>, m: Meta): Def<T> =>
  ({ ...m, kind: "choice", choices, default: d, valid: (v): v is T => choices.some((c) => c.value === v) });

export const schema = {
  "tabs.preview": bool(true, {
    section: "Tabs",
    title: "Preview tabs",
    description: "Opening a file with a single click shows it in a preview tab (italic) that the next file replaces. "
      + "Double-click a file or tab to keep it. Turn off to always open a regular tab.",
  }),
  "editor.wordWrap": bool(false, {
    section: "Editor",
    title: "Word wrap",
    description: "Wrap long lines to the width of the editor (Alt+Z).",
  }),
  "markdown.defaultView": choice([{ value: "preview", label: "Preview" }, { value: "source", label: "Source" }], "preview", {
    section: "Markdown",
    title: "Open markdown files in",
    description: "How markdown files open. Switching a file with Ctrl+Shift+V also changes this.",
  }),
  "external.editor": str("", {
    section: "Open in Editor",
    title: "Editor",
    description: "Editor used by Open in Editor (Ctrl+E). Empty: the first one found.",
  }),
  "window.zoom": num(1, 0.5, 2.5, {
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
