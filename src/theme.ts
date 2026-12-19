// Colour themes. A theme is a block of CSS variables in style.css (`:root[data-theme="..."]`);
// code is highlighted with classes (`hl-*`, coloured by `--syn-*` variables), so the editor and markdown
// code blocks follow the theme without rebuilding anything.
import { tagHighlighter, tags as t } from "@lezer/highlight";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSetting, setting, THEMES } from "./settings";

/** Token classes, grouped like the One Dark highlight style. */
export const codeHighlighter = tagHighlighter([
  { tag: t.keyword, class: "hl-keyword" },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], class: "hl-name" },
  { tag: [t.function(t.variableName), t.labelName], class: "hl-function" },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], class: "hl-constant" },
  { tag: [t.definition(t.name), t.separator], class: "hl-plain" },
  { tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace], class: "hl-type" },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.special(t.string)], class: "hl-operator" },
  { tag: [t.meta, t.comment], class: "hl-comment" },
  { tag: t.strong, class: "hl-strong" },
  { tag: t.emphasis, class: "hl-emphasis" },
  { tag: t.strikethrough, class: "hl-strike" },
  { tag: t.link, class: "hl-link" },
  { tag: t.heading, class: "hl-heading" },
  { tag: [t.atom, t.bool, t.special(t.variableName)], class: "hl-atom" },
  { tag: [t.processingInstruction, t.string, t.inserted], class: "hl-string" },
  { tag: t.invalid, class: "hl-invalid" },
]);

// whether the system is in dark mode (while the window theme is left to the system, see applyTheme)
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

/** The theme on screen: the chosen one, or for "system" One Light or One Dark following the system. */
export function shownTheme() {
  const t = setting("ui.theme");
  return t === "system" ? (systemDark.matches ? "one-dark" : "one-light") : t;
}

export const isDarkTheme = () => THEMES.find((x) => x.value === shownTheme())?.dark ?? true;

const listeners = new Set<() => void>();
/** Calls `fn` whenever the theme on screen changes, by the setting or by the system's light / dark mode. */
export function onThemeChange(fn: () => void) { listeners.add(fn); }

let shown = "";
function applyTheme() {
  // The native title bar follows light / dark. Setting it also sets the webview's prefers-color-scheme,
  // so for "system" it is left to the system (null), or systemDark would report the forced theme.
  const system = setting("ui.theme") === "system";
  getCurrentWindow().setTheme(system ? null : isDarkTheme() ? "dark" : "light").catch(() => {});
  const th = shownTheme();
  document.documentElement.dataset.theme = th;
  if (th === shown) return;
  const first = !shown;
  shown = th;
  if (!first) for (const fn of listeners) fn();
}
applyTheme();
onSetting("ui.theme", applyTheme);
// on leaving a forced theme, and whenever the system switches mode
systemDark.addEventListener("change", applyTheme);
