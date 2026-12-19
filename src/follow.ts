// Follow mode (tail -f): a followed tab reloads when its file changes and keeps its end in view.
// The file is checked every second itself, so this works for files the folder watcher leaves out
// (ignored folders such as logs/, files outside the folder).
import { invoke } from "@tauri-apps/api/core";
import { EditorView } from "@codemirror/view";
import { app, onDisk, type Tab } from "./state";
import { isShown, view } from "./editor";
import { reloadTab, showPage } from "./tabs";
import { pageCount } from "./pager";
import { renderCrumbs } from "./views";
import { toast } from "./util";

const POLL_MS = 1000;
let timer = 0;
/** A poll is running (a slow reload must not have the next tick start another) */
let polling = false;

/** Files that are usually followed: the Follow button shows for them in the bar above the editor. */
export const isLogFile = (name: string) => /\.(log|out|err)$|\.log[.-]\d[\d.-]*$/i.test(name);

export async function setFollow(t: Tab, on: boolean) {
  if (!onDisk(t) || !t.state || !!t.follow === on) return;
  t.follow = on;
  t.stamp = undefined;
  if (on) {
    // a large file: its end is on the last page
    if (t.page) await showPage(t, pageCount(t.page.index) - 1);
    if (isShown(t)) {
      const end = view.state.doc.length;
      view.dispatch({ selection: { anchor: end }, effects: EditorView.scrollIntoView(end, { y: "end" }) });
    }
    if (!timer) timer = window.setInterval(poll, POLL_MS);
    poll();
  }
  toast(on ? "Following the end of the file" : "Stopped following");
  renderCrumbs();
}

async function poll() {
  const tabs = app.tabs.filter((t) => t.follow);
  if (!tabs.length) {
    clearInterval(timer);
    timer = 0;
    return;
  }
  if (polling) return;
  polling = true;
  try {
    await pollTabs(tabs);
  } finally {
    polling = false;
  }
}

async function pollTabs(tabs: Tab[]) {
  for (const t of tabs) {
    let stamp: string;
    try {
      stamp = (await invoke<[number, number]>("file_stamp", { path: t.path })).join(":");
    } catch {
      continue; // gone for now (rotated logs come back)
    }
    const changed = t.stamp !== undefined && t.stamp !== stamp;
    t.stamp = stamp;
    if (changed) await reloadTab(t);
  }
}
