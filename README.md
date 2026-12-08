# Glance

A fast, read-only viewer for folders: code, markdown (with Mermaid diagrams and KaTeX maths), JSON / YAML, CSV,
images, PDFs, binary files (hex), files of any size, search and git. Tauri 2 (Rust) + CodeMirror 6.

## Run

    npm install
    npm run tauri dev                 # dev mode, hot-reloads the frontend
    npm run tauri build               # release exe: src-tauri/target/release/glance.exe

Open a folder directly:

    glance.exe C:\path\to\project

Or use the Open button (Ctrl+O), or drop a folder onto the window. The last folder is reopened on start,
with its open tabs, cursor and scroll positions and expanded folders. Recent folders are listed on the
welcome screen and when you click the folder name at the top of the tree.

## Settings and saved state

Stored as JSON files (written by `src-tauri/src/store.rs`):

- `%APPDATA%\local.glance.viewer\settings.json`: preferences, only the ones changed from their default,
  e.g. `{ "tabs.preview": false }`. Every setting is declared in `src/settings.ts`.
- `%LOCALAPPDATA%\local.glance.viewer\state.json`: recent folders, sidebar width, recently used commands.
- `%LOCALAPPDATA%\local.glance.viewer\sessions\<folder>-<hash>.json`: per folder: open tabs, cursor and
  scroll positions, expanded folders, recently opened files.

Set `GLANCE_DATA_DIR` to keep all of them in another folder (for test runs).
A file that is not valid JSON is moved aside to `*.json.bad` and reported (at startup).

settings.json can be edited while the app runs (Ctrl+Shift+P, "Open Settings File"): changes apply when the
file is saved, and values that are not valid are listed. While the file is not valid JSON the app keeps its
current settings and does not write to it.

## Keys

| Key | Action |
|---|---|
| Ctrl+P | Go to file (fuzzy, recently opened files first). `name:42` jumps to line 42; `src/ta` matches folder and file name parts in order |
| Ctrl+, | Settings (or "Open Settings File (JSON)" in the command palette to edit settings.json) |
| Ctrl+Shift+P / F1 | Command palette: every command with its key, recently used first (or type `>` in Ctrl+P) |
| Alt+Left / Alt+Right | Go back / forward (also mouse buttons 4 / 5) |
| Ctrl+Shift+T | Reopen closed tab |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / reset |
| Ctrl+Shift+F | Search in files (ripgrep engine). Uses the selection if any. The second box filters files (`*.rs, src/**, !tests/`; `!` leaves out); the eye searches ignored files too |
| Alt+Up / Alt+Down | In the search box: older / newer searches (also the history button) |
| Ctrl+Shift+E | File tree |
| Ctrl+F / Ctrl+G | Find in file / go to line |
| Ctrl+mouse wheel | Scroll faster (5x, setting `editor.fastScrollSensitivity`), anywhere |
| Alt+PageUp / Alt+PageDown | Previous / next page of a large file |
| Ctrl+W, Ctrl+Tab | Close tab, cycle tabs |
| Ctrl+B | Toggle sidebar |
| F4 / Shift+F4 | Next / previous search result |
| Ctrl+Shift+V | Rendered view / source (markdown, JSON / YAML tree, CSV table) |
| Alt+L | Reveal active file in tree |
| Ctrl+Shift+O | Go to symbol in file (or type `@` in Ctrl+P) |
| F12 / Ctrl+click | Go to definition: finds lines that define the name across the folder (no language server) |
| Ctrl+E | Open current file at the cursor line in your editor |
| Shift+Alt+C | Copy path of the current file |
| Alt+Z | Toggle word wrap |
| Ctrl+Shift+G | Git view: changed files and the history of the active file |
| Alt+F5 / Shift+Alt+F5 | Next / previous change (against HEAD) |

Single-click opens a file in a preview tab (italic) that gets replaced by the next one.
Double-click a file or tab to keep it open, or middle-click a file in the tree to open it in a tab of its own.
Drag tabs to reorder them (Escape cancels); middle-click a tab to close it. Turn preview tabs off from the right-click menu of a tab or the tab bar.

The tree supports arrow keys, Enter, Space, Home/End and type-to-jump.
Markdown files open in a rendered preview (local images, relative links, highlighted code blocks); toggle to source in the top-right.
JSON, JSONC and YAML files can show as a collapsible tree (arrow keys, Enter or double-click shows the node in the source,
the bar copies a node's path); they open as source unless the "Open JSON and YAML files in" setting says Tree.
CSV and TSV files open as a table: click a header to sort, double-click a row to see it in the source.
Switching a markdown file between preview and source keeps the same place; the outline follows the preview.

Images: mouse wheel zooms around the pointer, drag to pan, double-click switches between fit and 1:1.
PDFs open in the webview's own viewer. Binary files open as hex (offset, bytes, text; "Go to offset",
arrow keys); files over 50 MB are shown a page (about 2 MB) at a time, numbered as in the whole file.
Follow (tail -f, in the command palette or the button on .log files) keeps the end of a growing file in view;
a file whose end is in view stays at its end when it changes anyway.

The editor pins the first lines of the functions, classes and sections you are scrolled into at the top
(sticky scroll) and shows a minimap; both can be turned off in Settings.

Git: the Git view lists changed files (click one to see its changes against HEAD inline) and the commits of
the active file (click one to open the file as it was then, with what that commit changed). The diff button
in the breadcrumb bar shows or hides a working file's changes. Inline blame shows who last changed the
cursor line; click it to open that commit's version. Turn blame off with the `git.blame` setting.

File icons: [material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## Layout

- `src-tauri/src/lib.rs`: backend. Tree listing, file index, file reading. `search.rs`: fuzzy find (nucleo) and
  content search (grep crates, file filters, context lines), with unit tests (`cargo test`).
  `watch.rs` (live reload), `git.rs` (status, diff hunks, file versions, log, blame), `external.rs` (editors, terminal),
  `store.rs` (settings, state and session files; saving before the window closes).
- `src/app.ts`: live reload events, drag and drop, boot. `src/commands.ts` (command registry, key dispatch),
  `src/actions.ts` (every command and its keys).
- `src/state.ts`: shared state (`app`) and the `Tab` type. `src/editor.ts`: the CodeMirror view.
- `src/tabs.ts` (open / load / reload / close), `src/views.ts` (content area, breadcrumbs, status bar).
- `src/sidebar.ts` + `src/tree.ts` (file tree), `src/search.ts`, `src/outlineview.ts`, `src/palette.ts`.
- `src/main.ts` loads settings and state (`src/store.ts`), then starts the app (`src/app.ts`).
- `src/settings.ts` (preferences schema and access), `src/settingsview.ts` (settings panel), `src/titlebar.ts` (custom title bar), `src/theme.ts` (colour themes: CSS variables in style.css, code token classes), `src/session.ts` (back/forward, closed tabs, recent files
  and folders, saved sessions), `src/zoom.ts`.
- `src/project.ts` (open folder), `src/editors.ts`, `src/contextmenus.ts`.
- Git: `src/gitstatus.ts` (status, inline diff, blame fetching, change navigation), `src/gitview.ts` (side view),
  `src/gitblame.ts` (blame decoration), `src/gitgutter.ts`, `src/git.ts` (commit type, helpers).
- `src/markdown.ts`, `src/find.ts`, `src/outline.ts`, `src/gitgutter.ts`, `src/indentguides.ts`, `src/menu.ts`, `src/icons.ts`, `src/style.css`.
