// UI zoom (Ctrl+= / Ctrl+- / Ctrl+0): scales the whole webview. The level is the "window.zoom" setting.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { view } from "./editor";
import { onSetting, setSetting, setting } from "./settings";
import { toast } from "./util";

const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];

async function apply(level: number, show: boolean) {
  try {
    await getCurrentWebview().setZoom(level);
  } catch (e) {
    if (show) toast(`Zoom failed: ${e}`);
    return;
  }
  view.requestMeasure();
  if (show) toast(`Zoom ${Math.round(level * 100)}%`);
}

/** Step the zoom in (1) or out (-1), or reset it (0). */
export function zoom(dir: -1 | 0 | 1) {
  const cur = setting("window.zoom");
  const next = dir === 0 ? 1
    : dir > 0 ? (STEPS.find((s) => s > cur + 0.001) ?? cur)
    : ([...STEPS].reverse().find((s) => s < cur - 0.001) ?? cur);
  setSetting("window.zoom", next);
}

onSetting("window.zoom", (level) => apply(level, true));

/** Apply the saved zoom at startup. */
export function initZoom() {
  const level = setting("window.zoom");
  if (level !== 1) apply(level, false);
}
