# Glance TODO

## Tabs and windows

- [ ] Multiple projects: project switcher / tabs for several roots, or one window per folder
- [ ] Split view: two files side by side (and diff two files)

## Known limits (follow-ups)

- [ ] Large files (paged: over 10 MB, or 50 MB with a rendered view): find in file (`Ctrl+F`) only searches the shown page (project search covers
  the whole file); git markers and blame are off (git's line numbers are the whole file's)
- [ ] Markdown / CSV / JSON files over 50 MB: the rendered view only shows the current page
- [ ] Audio / video: only formats WebView2 plays (no MKV, AVI or HEVC); others show "Could not play this file"
- [ ] Bookmarks stay on their line numbers when a file changes on disk (they don't follow the text)
- [ ] A pinned tab reopened with `Ctrl+Shift+T` comes back unpinned
- [ ] KaTeX is held at 0.18 to share Mermaid's copy (one bundle instead of two); move up when Mermaid does

## Release (last)

- [ ] Auto-update (Tauri updater: needs a signing key and somewhere to publish releases)
- [ ] Code signing of the installer and exe (unsigned: SmartScreen warns on first run)
- [ ] "Open with Glance" in Windows 11's top-level menu (needs a packaged app with an IExplorerCommand;
  the classic entry is under "Show more options")

## Decided against

- Single-instance (a second launch reusing the running window): it would take over the window you already have
  open; separate launches stay separate windows

## Done

- [x] Installer: per-user NSIS setup from `tauri build` (Start menu, Installed apps, WebView2 if missing) with
  "Open with Glance" in File Explorer's menu on folders, folder backgrounds and drives, removed on uninstall
- [x] Test suites: frontend tests with Vitest (unit tests of parsers, sanitising, settings, keys; app tests
  booting the whole frontend against a fake backend: tabs, sessions, viewers, live reload, paging, search,
  bookmarks, palette); backend tests for every module, git against real repositories (hooks and filters
  from a repository never run), search, watcher, store and the asset protocol
- [x] Release decisions: remote images in markdown previews behind a setting (off by default; Mermaid labels
  too); images, PDFs and media served from the open folder only (own asset protocol instead of Tauri's
  `**` scope); repositories owned by another user left to git's own ownership check
- [x] Pre-release review and performance pass: safer git (no fsmonitor, textconv or option-like revisions) and
  editor launching; file reads off the main thread; rendered views keep what they parsed per file version
  (JSON tree about 2x quicker to parse); outline parsed in the background, virtual outline list, sticky scroll
  without full tree walks; git status lists untracked folders as folders (47k untracked files: 390 ms -> 50 ms);
  only changed folders re-listed; growing files appended to instead of re-read; text paged from 10 MB; hidden
  tabs unloaded after the 10 most recent; search, CSV table and hex view draw only what is needed;
  markdown renderer loaded on first use

- [x] Audio and video (the webview's player, streamed from disk, loop / speed, resumes where it was) and fonts
  (sample text at several sizes, character grid, names and glyph count from the font's tables)
- [x] README rewritten (every feature, keys, settings, saved files, layout); CLAUDE.md for working on the code
- [x] Pinned tabs: kept at the left, pin button unpins, left open by Close Others / All / to the Right and
  middle-click, saved in the session
- [x] Bookmarks: `Ctrl+F2` or a click in the gutter, `F2` / `Shift+F2` across files, listed under the file tree,
  saved per folder
- [x] Viewers: image zoom / pan / fit / 1:1, PDF (WebView2's viewer), hex view for binary files of any size,
  files over 50 MB paged (2 MB pages, whole-file line numbers, go to line / search results across pages)
- [x] Markdown: Mermaid diagrams and KaTeX maths (loaded only when used), preview and source keep the same
  place when switching, the outline follows the preview (the outline is the table of contents)
- [x] Follow mode (tail -f) for growing files, also for ignored folders; the end stays in view when it was in view
- [x] Sticky scroll (setting, up to N lines), minimap (setting), Ctrl+wheel fast scroll (setting for the speed)
- [x] JSON / JSONC / YAML tree view and CSV / TSV table view (sortable, only the rows in view are drawn);
  markdown preview generalised into rendered views with a per-type default (Preview / Tree / Table vs Source)
- [x] Go to definition by text (`F12`, `Ctrl+click`, editor menu): definition-shaped lines found across the folder,
  this file's own definition first unless the name is imported, a picker when there are several
- [x] Git view (`Ctrl+Shift+G`): changed files (click shows the changes) and the history of the active file
- [x] Inline diff against HEAD (diff button in the breadcrumb bar), `Alt+F5` / `Shift+Alt+F5` next / previous change
- [x] Inline blame for the cursor line (setting `git.blame`); click it to see that commit's changes
- [x] File versions from git open as read-only tabs showing what the commit changed
- [x] Renamed to Glance
- [x] Startup: timings built in (Developer: Startup Timings), icons load only when shown (bundle 2.1 MB -> 0.9 MB),
  settings handed to the page up front, window shown once fully drawn (no white or wrong-theme flash)
- [x] Custom title bar in the theme's colours (setting `window.customTitleBar`, off = the Windows one); settings gear in the sidebar
- [x] Search: file filters (`*.rs, src/**, !tests/`), search ignored files, context lines, collapse / expand all,
  history (Alt+Up / Alt+Down and a menu); `Ctrl+P` matches `a/b` queries segment by segment
- [x] Drag tabs to reorder them (Escape cancels); middle-click a file in the tree to open it in its own tab
- [x] Command registry: every action registered once (id, title, keys); keys, menus and the palette share it
- [x] Command palette (`Ctrl+Shift+P` / `F1`, or `>` in `Ctrl+P`), recently used commands first
- [x] Settings panel (`Ctrl+,`) built from the schema: sections, filter, reset, "Open settings.json"
- [x] Editor settings: font family / size, line height, tab size, line numbers, indent guides, whitespace; UI font
- [x] Colour themes: One Dark, One Light, Dimmed, Midnight
- [x] settings.json reloads when edited outside the app; bad values are reported, an invalid file is never overwritten

- [x] Settings and state in JSON files (settings.json, state.json, per-folder sessions), with a typed settings schema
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
