// Custom title bar (setting window.customTitleBar): drawn in the theme's colours, taller than the
// Windows one, with the folder name and our own minimise / maximise / close buttons. Turning the
// setting off brings the standard Windows title bar back (window decorations), live.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSetting, setting } from "./settings";
import { $ } from "./util";

const win = getCurrentWindow();
const bar = $("#titlebar");
const titleEl = $("#titlebar-title");
const maxBtn = $("#tb-max");

const ICONS = {
  min: `<svg viewBox="0 0 10 10"><path d="M0 5h10"/></svg>`,
  max: `<svg viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9"/></svg>`,
  restore: `<svg viewBox="0 0 10 10"><rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5V0.5h7v7h-2"/></svg>`,
  close: `<svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10"/></svg>`,
};

/** Window title for the open folder: "name - Glance" on the taskbar, just the name in the title bar
 *  (its logo already says which app this is). */
export function setWindowTitle(folder: string) {
  titleEl.textContent = folder;
  win.setTitle(`${folder} - Glance`).catch(() => {});
}

/** The window starts hidden (no half-drawn or wrongly themed first frames); shown once the page is ready. */
export function showWindow() {
  win.show().catch(() => {});
}

async function syncMaximized() {
  const max = await win.isMaximized().catch(() => false);
  maxBtn.innerHTML = max ? ICONS.restore : ICONS.max;
  maxBtn.title = max ? "Restore Down" : "Maximize";
  document.body.classList.toggle("maximized", max);
}

function apply() {
  const custom = setting("window.customTitleBar");
  bar.classList.toggle("hidden", !custom);
  win.setDecorations(!custom).catch(() => {});
}

$("#tb-min").innerHTML = ICONS.min;
$("#tb-close").innerHTML = ICONS.close;
$("#tb-min").onclick = () => win.minimize();
maxBtn.onclick = () => win.toggleMaximize();
// goes through the normal close path, so the session is saved first
$("#tb-close").onclick = () => win.close();
win.onResized(() => syncMaximized()).catch(() => {});
syncMaximized();
apply();
onSetting("window.customTitleBar", apply);
