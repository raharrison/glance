# codeview

A fast, read-only source viewer. Tauri 2 (Rust) + CodeMirror 6.

## Run

    npm install
    npm run tauri dev                 # dev mode, hot-reloads the frontend
    npm run tauri build               # release exe: src-tauri/target/release/codeview.exe

Open a folder directly:

    codeview.exe C:\path\to\project

Or use the Open button (Ctrl+O), or drop a folder onto the window. The last folder is reopened on start.

## Keys

| Key | Action |
|---|---|
| Ctrl+P | Go to file (fuzzy). `name:42` jumps to line 42 |
| Ctrl+Shift+F | Search in files (ripgrep engine). Uses the selection if any |
| Ctrl+Shift+E | File tree |
| Ctrl+F / Ctrl+G | Find in file / go to line |
| Ctrl+W, Ctrl+Tab | Close tab, cycle tabs |
| Ctrl+B | Toggle sidebar |
| F4 / Shift+F4 | Next / previous search result |
| Ctrl+Shift+V | Markdown preview / source |
| Alt+L | Reveal active file in tree |
| Ctrl+Shift+O | Go to symbol in file (or type `@` in Ctrl+P) |
| Ctrl+E | Open current file at the cursor line in your editor |
| Shift+Alt+C | Copy path of the current file |
| Alt+Z | Toggle word wrap |

Single-click opens a file in a preview tab (italic) that gets replaced by the next one.
Double-click a file or tab to keep it open.

The tree supports arrow keys, Enter, Space, Home/End and type-to-jump.
Markdown files open in a rendered preview (local images, relative links, highlighted code blocks); toggle to source in the top-right.

File icons: [material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## Layout

- `src-tauri/src/lib.rs`: backend. Tree listing, file index, fuzzy find (nucleo), search (grep crates), file reading.
  `watch.rs` (live reload), `git.rs` (status + diff hunks), `external.rs` (editors, terminal).
- `src/main.ts`: entry point. Global keys, live reload events, drag and drop, boot.
- `src/state.ts`: shared state (`app`) and the `Tab` type. `src/editor.ts`: the CodeMirror view.
- `src/tabs.ts` (open / load / reload / close), `src/views.ts` (content area, breadcrumbs, status bar).
- `src/sidebar.ts` + `src/tree.ts` (file tree), `src/search.ts`, `src/outlineview.ts`, `src/palette.ts`.
- `src/project.ts` (open folder), `src/gitstatus.ts`, `src/editors.ts`, `src/contextmenus.ts`.
- `src/markdown.ts`, `src/find.ts`, `src/outline.ts`, `src/gitgutter.ts`, `src/menu.ts`, `src/icons.ts`, `src/style.css`.
