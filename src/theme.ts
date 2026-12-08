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

export const isDarkTheme = () => THEMES.find((x) => x.value === setting("ui.theme"))?.dark ?? true;

function applyTheme() {
  document.documentElement.dataset.theme = setting("ui.theme");
  // the native title bar follows light / dark
  getCurrentWindow().setTheme(isDarkTheme() ? "dark" : "light").catch(() => {});
}
applyTheme();
onSetting("ui.theme", applyTheme);
