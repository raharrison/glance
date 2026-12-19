// Shared application state and the types that describe it.
import type { EditorState } from "@codemirror/state";
import type { SearchQuery } from "@codemirror/search";
import type { Hunk } from "./gitgutter";
import type { Commit } from "./git";
import type { RichMemo } from "./rich";
import type { Paging } from "./pager";
import { isWindows } from "./util";

/** Kinds of rendered views: markdown preview, JSON / YAML tree, CSV / TSV table */
export type RichKind = "markdown" | "tree" | "table";

export type FileContent =
  | { kind: "text"; content: string; size: number; lossy: boolean; encoding: string }
  | { kind: "binary"; size: number }
  | { kind: "image"; size: number } // shown from disk via the asset protocol
  | { kind: "pdf"; size: number } // the webview's PDF viewer, from disk via the asset protocol
  /** Audio or video, played by the webview, streamed from disk via the asset protocol (mediaview.ts) */
  | { kind: "media"; size: number; video: boolean }
  /** A font, shown with sample text (fontview.ts) */
  | { kind: "font"; size: number }
  /** A zip archive: a list of what is in it (archiveview.ts) */
  | { kind: "archive"; size: number }
  /** Too big to read at once: text is shown a page at a time (pager.ts), binary as hex */
  | { kind: "large"; size: number; binary: boolean };

/** A place in a file: for back/forward, reopening closed tabs and restoring sessions. */
export type Loc = {
  path: string;
  /** Cursor line (1-based) and column (0-based); absent for files without text */
  line?: number;
  col?: number;
  /** First visible line */
  top?: number;
  /** Rendered view or source, and the rendered view's scroll position, of a file that has one
   *  (`md` from when only markdown had one: saved sessions use these names) */
  md?: "preview" | "source";
  mdScroll?: number;
};

export type Tab = {
  path: string;
  name: string;
  preview: boolean;
  /** Pinned: kept at the left of the tab bar, left open by "Close Others / All / to the Right" */
  pinned?: boolean;
  content?: FileContent;
  error?: string;
  /** Editor state of a text file. While the tab is `app.shownTab`, `view.state` is the live one. */
  state?: EditorState;
  topPos?: number;
  lang?: string;
  /** Files with a rendered view (markdown, JSON / YAML tree, CSV table): which one shows */
  rich?: { kind: RichKind; mode: "preview" | "source"; scroll: number; memo?: RichMemo };
  /** Plain text: shown with the levels and colours of a log, or as it is (logview.ts) */
  log?: {
    /** It is a log: times and levels are marked */
    levels: boolean;
    /** It has terminal colour codes */
    codes: boolean;
    mode: "preview" | "source";
  };
  hunks?: Hunk[];
  /** The first load, while it is in flight */
  loading?: Promise<void>;
  /** Bumped on every read, so a slow older read never overwrites a newer one */
  loadSeq: number;
  /** The user chose "open anyway" (large / binary file, SVG source); kept across reloads */
  force?: boolean;
  /** Bumped on every reload (cache buster for images) */
  version: number;
  /** Where to put cursor and scroll once the first load finishes (restored or reopened tabs) */
  restore?: Loc;
  /** The file as it was in a commit (read-only, never live reloaded or saved in the session) */
  rev?: Commit;
  /** A file inside a zip archive (read-only, not saved in the session). `path` is then the archive's
   *  path followed by the path inside it; `name` is the entry's name as the archive has it. */
  entry?: { archive: string; name: string };
  /** Working file: show the changes against HEAD inline */
  diff?: boolean;
  /** A large text file shown a page at a time (pager.ts): its pages and the one shown */
  page?: Paging;
  /** The page to read next (set before reading another page) */
  pageWant?: number;
  /** Follow the end of the file as it grows (tail -f), see follow.ts */
  follow?: boolean;
  /** Size and time of the file when follow mode last looked */
  stamp?: string;
  /** Version + HEAD the blame was fetched for, so it is fetched once per version */
  blameKey?: string;
};

/** The tab shows a file on disk: not a version from git, nor a file inside an archive. */
export const onDisk = (t: Tab) => !t.rev && !t.entry;

/** The file on disk a tab belongs to: for a file inside an archive, the archive. */
export const diskPath = (t: Tab) => t.entry?.archive ?? t.path;

export const app = {
  /** Open folder: absolute, forward slashes, no trailing slash except for drive roots ("C:/") */
  root: null as string | null,
  tabs: [] as Tab[],
  active: null as Tab | null,
  /** Tab whose state is loaded in the EditorView. Only set while the editor is visible. */
  shownTab: null as Tab | null,
  /** Tab rendered in the rich view (markdown preview, data tree, table) */
  shownRich: null as Tab | null,
  indexReady: false,
  indexInfo: "",
  /** Absolute path -> git status letter. An untracked folder is one entry ("C:/r/dir/"); read
   *  with `gitCode`, which counts what is inside it as untracked too. */
  gitFiles: new Map<string, string>(),
  gitBranch: null as string | null,
  /** Commit HEAD points at; null outside a repository or before the first commit */
  gitHead: null as string | null,
  /** Sidebar search term, highlighted in files opened from the results */
  resultQuery: null as SearchQuery | null,
};

/** Git status letter of a file or folder in `files` (app.gitFiles): its own, or "U" inside a folder
 *  git lists as untracked (git status names an untracked folder, not each file in it). */
export function gitCode(files: Map<string, string>, path: string): string | undefined {
  const own = files.get(path);
  if (own) return own;
  for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
    if (files.get(path.slice(0, i + 1)) === "U") return "U";
  }
  return undefined;
}

const rootPrefix = () => (app.root!.endsWith("/") ? app.root! : app.root + "/");

export const joinRoot = (rel: string) => rootPrefix() + rel;

/** True if `p` is inside the open folder (on Windows letter case does not matter). */
export const inRoot = (p: string) => {
  if (!app.root) return false;
  const pre = rootPrefix();
  return isWindows ? p.toLowerCase().startsWith(pre.toLowerCase()) : p.startsWith(pre);
};

export const relPath = (p: string) => {
  if (!app.root) return p;
  const pre = rootPrefix();
  return p.startsWith(pre) ? p.slice(pre.length) : p;
};
