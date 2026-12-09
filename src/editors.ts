// External tools: installed editors (launched at the cursor position), File Explorer, terminal.
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { app } from "./state";
import { cursorPos, isShown } from "./editor";
import { renderCrumbs } from "./views";
import { setSetting, setting } from "./settings";
import { toast, nativePath } from "./util";

type EditorInfo = { id: string; name: string };

export let editors: EditorInfo[] = [];
invoke<EditorInfo[]>("detect_editors").then((e) => { editors = e; renderCrumbs(); }).catch(() => {});

export function preferredEditor(): EditorInfo | undefined {
  const id = setting("external.editor");
  return editors.find((e) => e.id === id) ?? editors[0];
}

/** Name of the editor Open in Editor uses, for menu labels. */
export const editorName = () => preferredEditor()?.name ?? "Editor";

export const revealInExplorer = (path: string) => revealItemInDir(nativePath(path)).catch((e) => toast(String(e)));

export const openTerminal = (dir: string) => invoke("open_terminal", { dir }).catch((e) => toast(String(e)));

export function setPreferredEditor(id: string) {
  setSetting("external.editor", id);
}

/** Open `path` (default: the active file, at the cursor) in the preferred or given editor. */
export async function openInEditor(path?: string, line?: number, col?: number, editorId?: string) {
  const t = app.active;
  path ??= t?.path;
  if (!path) return;
  if (line == null) {
    ({ line, col } = t?.path === path && isShown(t) ? cursorPos() : { line: 1, col: 1 });
  }
  const ed = editorId ? editors.find((e) => e.id === editorId) : preferredEditor();
  if (!ed) return toast("No editor found");
  try {
    await invoke("open_in_editor", { editor: ed.id, path, line, col: col ?? 1 });
    toast(`Opened in ${ed.name}`);
  } catch (e) {
    toast(String(e));
  }
}
