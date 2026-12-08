// Settings panel (Ctrl+,): one row per setting in the schema (settings.ts), grouped by section,
// with a filter box, reset to default and a button to open settings.json in an editor.
import { invoke } from "@tauri-apps/api/core";
import {
  isDefault, onSetting, resetSetting, setSetting, setting, settingDef, settingKeys,
  type SettingKey, type SettingValue,
} from "./settings";
import { editors, openInEditor } from "./editors";
import { isShown, view } from "./editor";
import { app } from "./state";
import { el, toast } from "./util";

type Row = { key: SettingKey; row: HTMLElement; text: string; update: () => void };

let overlay: HTMLElement | null = null;
let filter: HTMLInputElement;
let rows: Row[] = [];

export const settingsOpen = () => !!overlay;

/** Choices that depend on the machine rather than the schema. */
function dynamicChoices(k: SettingKey): { value: string; label: string }[] | null {
  if (k !== "external.editor") return null;
  const first = editors[0]?.name;
  const list = [{ value: "", label: first ? `Automatic (${first})` : "Automatic" }, ...editors.map((e) => ({ value: e.id, label: e.name }))];
  const cur = setting(k);
  if (cur && !editors.some((e) => e.id === cur)) list.push({ value: cur, label: `${cur} (not found)` });
  return list;
}

function control(k: SettingKey): { node: HTMLElement; update: () => void } {
  const def = settingDef(k);
  const set = (v: unknown) => setSetting(k, v as SettingValue<typeof k>);
  const choices = def.kind === "choice" ? def.choices : dynamicChoices(k);

  if (def.kind === "boolean") {
    const box = el("input", "set-check") as HTMLInputElement;
    box.type = "checkbox";
    box.onchange = () => set(box.checked);
    return { node: box, update: () => { box.checked = setting(k) as boolean; } };
  }
  if (choices) {
    const sel = el("select", "set-select") as HTMLSelectElement;
    const fill = () => {
      sel.replaceChildren(...(dynamicChoices(k) ?? choices).map((c) => {
        const o = el("option", undefined, c.label) as HTMLOptionElement;
        o.value = String(c.value);
        return o;
      }));
      sel.value = String(setting(k));
    };
    sel.onchange = () => set(sel.value);
    return { node: sel, update: fill };
  }
  const input = el("input", "set-input") as HTMLInputElement;
  input.spellcheck = false;
  if (def.default === "") input.placeholder = "Default";
  if (def.kind === "number") {
    input.type = "number";
    input.min = String(def.min);
    input.max = String(def.max);
    input.step = String(def.step);
  }
  const commit = () => {
    const v = def.kind === "number" ? Number(input.value) : input.value;
    const ok = def.valid(v) && input.value !== "";
    input.classList.toggle("invalid", !ok && def.kind === "number");
    if (ok) set(v);
    else if (def.kind === "number") toast(`${def.title}: a number from ${(def as { min: number }).min} to ${(def as { max: number }).max}`);
  };
  input.onchange = commit;
  input.onkeydown = (e) => { if (e.key === "Enter") commit(); };
  return { node: input, update: () => { input.value = String(setting(k)); input.classList.remove("invalid"); } };
}

function buildRow(k: SettingKey): Row {
  const def = settingDef(k);
  const row = el("div", "set-row");
  const info = el("div", "set-info");
  const title = el("div", "set-title");
  title.append(el("span", "set-mod"), el("span", undefined, def.title), el("span", "set-key", k));
  info.append(title, el("div", "set-desc", def.description));
  const { node, update: updateControl } = control(k);
  const reset = el("button", "set-reset", "Reset");
  reset.title = `Back to the default (${JSON.stringify(def.default)})`;
  reset.onclick = () => resetSetting(k);
  const side = el("div", "set-control");
  side.append(node, reset);
  row.append(info, side);
  const update = () => {
    updateControl();
    const mod = !isDefault(k);
    row.classList.toggle("modified", mod);
    reset.classList.toggle("hidden", !mod);
  };
  update();
  return { key: k, row, update, text: `${def.section} ${def.title} ${def.description} ${k}`.toLowerCase() };
}

function applyFilter() {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const r of rows) r.row.classList.toggle("hidden", !words.every((w) => r.text.includes(w)));
  for (const sec of overlay!.querySelectorAll<HTMLElement>(".set-section")) {
    sec.classList.toggle("hidden", !sec.querySelector(".set-row:not(.hidden)"));
  }
  overlay!.querySelector(".set-none")!.classList.toggle("hidden", rows.some((r) => !r.row.classList.contains("hidden")));
}

/** Open settings.json in the external editor (created if missing). */
export async function openSettingsFile() {
  try {
    const path = await invoke<string>("store_file_path", { file: "settings" });
    await openInEditor(path.replace(/\\/g, "/"), 1, 1);
  } catch (e) {
    toast(String(e));
  }
}

export function openSettings(query = "") {
  if (overlay) {
    filter.value = query;
    applyFilter();
    filter.focus();
    return;
  }
  overlay = el("div");
  overlay.id = "settings";
  const box = el("div", "settings-box");
  const head = el("div", "settings-head");
  filter = el("input", "settings-filter") as HTMLInputElement;
  filter.placeholder = "Search settings";
  filter.spellcheck = false;
  filter.value = query;
  filter.oninput = applyFilter;
  const json = el("button", "btn", "Open settings.json");
  json.title = "Edit the file in your editor";
  json.onclick = openSettingsFile;
  const close = el("button", "icon-btn settings-close", "✕");
  close.title = "Close (Esc)";
  close.onclick = closeSettings;
  head.append(el("div", "settings-title", "Settings"), filter, json, close);

  const body = el("div", "settings-body");
  rows = settingKeys.map(buildRow);
  const sections = new Map<string, HTMLElement>();
  for (const r of rows) {
    const name = settingDef(r.key).section;
    let sec = sections.get(name);
    if (!sec) {
      sec = el("div", "set-section");
      sec.append(el("h3", undefined, name));
      sections.set(name, sec);
      body.append(sec);
    }
    sec.append(r.row);
  }
  body.append(el("div", "set-none hidden", "No matching settings"));
  box.append(head, body);
  overlay.append(box);
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) { e.preventDefault(); closeSettings(); } });
  overlay.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    // Escape in a non-empty filter clears it first
    if (document.activeElement === filter && filter.value) { filter.value = ""; applyFilter(); }
    else closeSettings();
  });
  document.body.append(overlay);
  applyFilter();
  filter.focus();
}

export function closeSettings() {
  overlay?.remove();
  overlay = null;
  rows = [];
  if (isShown(app.active)) view.focus();
}

// changes made elsewhere (Alt+Z, zoom keys, menus) show up in an open panel
for (const k of settingKeys) onSetting(k, () => rows.find((r) => r.key === k)?.update());
