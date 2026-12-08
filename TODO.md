# codeview TODO

## Next batch: settings and commands

Builds on the settings schema and store from the last commit.

- [x] Command registry: every action (menus, keybindings, context menus) registered once with id, title and shortcut
- [x] Command palette (`Ctrl+Shift+P`, or `>` in `Ctrl+P`) listing every command with its shortcut, recently used first
- [x] Settings panel built from the schema in `src/settings.ts` (sections, search box, reset to default, "Open settings.json")
- [x] New settings: UI font, editor font, size, line height and tab size, indent guides, visible whitespace, line numbers (UI size: use zoom)
- [x] Themes: light, plus a couple of alternative dark themes, as a `theme` setting (CSS variables + CodeMirror highlight style)
- [ ] Reload settings.json when it is edited outside the app (watch the data dir, re-validate, report bad values)

## Tabs and windows

- [ ] Drag to reorder tabs
- [ ] Pin tabs
- [ ] Multiple projects: project switcher / tabs for several roots, or one window per folder
- [ ] Split view: two files side by side (and diff two files)

## Navigation

- [ ] "Open with codeview" in the Explorer right-click menu (registry entry / small installer script)
- [ ] Go to definition by text: `Ctrl+click` an identifier to search for its definition across the project
- [ ] Bookmarks (toggle with `Ctrl+F2`, list in sidebar)
- [ ] Sticky scroll: pin the current function/class header while scrolling

## Viewing

- [ ] Mermaid diagrams and KaTeX maths in markdown
- [ ] Markdown: scroll sync between preview and source, table of contents panel
- [ ] CSV/TSV table view
- [ ] JSON / YAML collapsible tree view
- [ ] Hex view for binary files
- [ ] Image viewer: zoom, pan, fit / actual size
- [ ] PDF viewer (WebView2 can render PDFs natively)
- [ ] Minimap
- [ ] Log file mode: tail -f style follow for growing files
- [ ] Better large-file handling: stream / page files bigger than 50 MB instead of refusing

## Search

- [ ] Include / exclude glob filters (`*.rs`, `!tests/`)
- [ ] Search history in the search box
- [ ] Show context lines around results, collapse/expand all
- [ ] Search inside ignored files toggle
- [ ] Fuzzy file finder: match on path segments

## Git

- [ ] Inline blame for the current line
- [ ] Diff view of the current file against HEAD
- [ ] File history (log for the current file)
- [ ] Changed files list in the sidebar

## Settings and polish

- [ ] Single-instance: opening a second folder reuses / adds to the running app
- [ ] Startup time profiling; lazy-load the icon set and language grammars
- [ ] Installer (MSI / NSIS via `tauri build` bundling) and auto-update

## Done

- [x] Settings and state in JSON files (settings.json, state.json, per-folder sessions) instead of localStorage, with a typed settings schema
- [x] Setting to turn off preview tabs (`tabs.preview`, toggle in the tab / tab bar menu)
- [x] Back / forward history (`Alt+Left` / `Alt+Right`, mouse buttons 4/5), symbol picks included; Escape in `@` mode restores the cursor
- [x] Reopen closed tab (`Ctrl+Shift+T`) at its cursor position
- [x] Restore open tabs, cursor/scroll positions and expanded folders per project on restart (tabs load lazily)
- [x] Recent files at the top of `Ctrl+P` when the query is empty, and boosted in fuzzy results
- [x] Recent folders on the welcome screen and in a menu on the folder name
- [x] Zoom (`Ctrl+=` / `Ctrl+-` / `Ctrl+0`), remembered
- [x] Remember window size and position (tauri-plugin-window-state)

- [x] Live reload: folder watcher refreshes tree, index, git status and open files (keeps cursor/scroll)
- [x] Git: status colours + badges in tree and tabs, branch in status bar, added/modified/deleted gutter markers
- [x] Outline panel + `Ctrl+Shift+O` symbol picker from the syntax tree (markdown headings too)
- [x] Open in editor (`Ctrl+E`), auto-detects VS Code / Cursor / Windsurf / Zed / Sublime / Notepad++
- [x] Context menus for tree, tabs and editor; copy path / relative path, reveal in Explorer, open in terminal
- [x] Search scoped to a folder ("Find in Folder" from the tree)

- [x] File tree with gitignore support, icons, indent guides, keyboard navigation, auto-reveal
- [x] Tabs with preview mode
- [x] Fuzzy file open (`Ctrl+P`, `file:line`)
- [x] Project search with streaming results, case/word/regex, keyboard navigation, in-file highlights
- [x] Find widget (`Ctrl+F`), go to line (`Ctrl+G`)
- [x] Markdown preview with local images, relative links, highlighted code blocks
- [x] Images, binary detection, UTF-16 decoding
- [x] Breadcrumbs, word wrap, resizable sidebar, drag-and-drop folders
