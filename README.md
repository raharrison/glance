# Glance

**A fast, read-only viewer for code folders.** Open a folder and browse, search and read it, with nothing to
set up and nothing to break. Made for Windows; it also builds and runs on Linux.

![Glance showing a Rust file with the file tree, git change markers, inline blame, sticky scroll and the minimap](docs/screenshots/code.png)

## Why

A lot of the time you don't need an editor, you need to *look*: review a branch someone pushed, find where a
setting is read, check what a config file says, follow a log, see who changed a line and why, or poke around a
repository you just cloned.

Opening a full IDE for that means language servers starting up, extensions loading, indexers spinning, a
project to "trust", and often gigabytes of memory, plus the chance of an accidental keystroke saving into a
file you only meant to read. Glance is the other way round:

- **Read-only.** It never writes to the files it shows. When you do want to change something, Ctrl+E opens the
  file at the same line in your editor.
- **Nothing running behind it.** No language servers, plugins, build tools or project files. It opens any
  folder straight away, and search and go to definition work on the text itself, in any language.
- **Small.** A 6.5 MB installer, one 17 MB program, no administrator rights needed.
- **Reads everything in the folder,** not just code: markdown rendered with diagrams and maths, JSON / YAML as
  trees, CSV as tables, images, PDFs, audio, video, fonts, binary files as hex, and logs of any size.
- **Knows git.** Changed lines in the margin, inline blame, a file's history with renames, and changes against
  HEAD inline.
- **Remembers where you were** in every folder: tabs, cursor positions, expanded folders, bookmarks.
- **Keeps to itself.** No telemetry, no update checks, no accounts. Markdown previews don't load images from
  the internet unless you turn that on, and images, PDFs and media are only read from inside the open folder.

## Screenshots

| | |
|---|---|
| ![Markdown preview with a Mermaid diagram, a table and maths](docs/screenshots/markdown.png) | ![Search in files with results grouped by file](docs/screenshots/search.png) |
| **Markdown**, rendered: diagrams, tables, maths, highlighted code | **Search in files**: fast, grouped by file, F4 steps through results |
| ![Uncommitted changes shown inline, with the Git panel](docs/screenshots/git.png) | ![Go to file with fuzzy matching](docs/screenshots/palette.png) |
| **Git**: changes against HEAD inline, changed files and file history | **Go to file** (Ctrl+P): fuzzy, recent files first, `@` for symbols |
| ![A JSON file as a collapsible tree](docs/screenshots/json.png) | ![A CSV file as a sortable table](docs/screenshots/csv.png) |
| **JSON and YAML** as collapsible trees | **CSV** as a sortable table, any number of rows |

## Install

Windows 10 or 11 (64-bit). Download `Glance_<version>_x64-setup.exe` from the [Releases](../../releases)
page and run it. It installs for your user account only (no administrator rights), adds Glance to the Start
menu, installs Microsoft's WebView2 runtime if it is missing, and adds **Open with Glance** to File Explorer's
right-click menu on folders, inside folders and on drives (on Windows 11 it is under "Show more options").

The installer isn't code-signed yet, so Windows SmartScreen may say it "protected your PC": choose **More
info**, then **Run anyway**. Uninstall from Settings > Apps like any other app; your settings are kept
unless you tick the box to remove them.

Linux (64-bit, Ubuntu 24.04 or as recent). Download `glance-<version>-linux-x86_64.tar.gz` from the same page,
unpack it and run `./glance`. It needs WebKitGTK 4.1 (`sudo apt install libwebkit2gtk-4.1-0`).

## Getting started

Open a folder any of these ways:

- right-click it in File Explorer and choose **Open with Glance**,
- **Open Folder** (Ctrl+O) in Glance, or drop a folder onto the window,
- from a terminal: `"%LOCALAPPDATA%\Glance\glance.exe" C:\path\to\project`.

Started on its own, Glance reopens the last folder as you left it. Then:

- **Ctrl+P** finds a file by name, **Ctrl+Shift+F** searches inside files, **Ctrl+Shift+P** lists every command.
- **F12** (or Ctrl+click) goes to where a name is defined; **Alt+Left** comes back.
- **Ctrl+E** opens the file in your editor at the cursor line (VS Code, Cursor, Windsurf, Zed, Sublime Text or
  Notepad++, whichever is installed).

# Features

## Browsing

- **File tree**: respects .gitignore (the eye button shows ignored files), file-type icons, git status colours
  and badges, arrow keys / Enter / Space / Home / End and type-to-jump. Follows the active file (Alt+L reveals
  it). Right-click for Find in Folder, Open in Terminal, Reveal in File Explorer and copy path / name.
- **Tabs**: a single click opens a file in a preview tab (italic) that the next one replaces; double-click a
  file or tab to keep it. Middle-click a file in the tree to open it in its own tab. Drag tabs to reorder
  them (Escape cancels); middle-click a tab to close it. Preview tabs can be turned off (`tabs.preview`, or the
  tab bar's right-click menu).
- **Pinned tabs**: pin a tab from its right-click menu or the command palette. Pinned tabs stay at the left,
  show a pin instead of the close button (click it to unpin), and are left open by middle-click and by
  Close Others / Close to the Right / Close All.
- **Sessions**: each folder remembers its open and pinned tabs, cursor and scroll positions, expanded
  folders, recently opened files and bookmarks. Restored tabs read their files only when first shown, and
  tabs not shown for a while (beyond the 10 most recent) let go of their text and read it again when shown.
- **Back / forward** (Alt+Left / Alt+Right, mouse buttons 4 / 5) across files, line jumps and symbol picks.
  Ctrl+Shift+T reopens closed tabs where they were.
- **Recent folders** on the welcome screen and in a menu on the folder name above the tree.
- **Live reload**: files changed on disk reload in place (cursor, scroll and the find widget stay); a file that
  only grew at the end (a log) has just the new part read. The tree, file index and git status follow.

## Finding things

- **Go to file** (Ctrl+P): fuzzy, recently opened files first. `name:42` jumps to line 42; `src/ta` matches
  folder and file name parts in order. Type `@` for symbols in the file, `>` for commands.
- **Command palette** (Ctrl+Shift+P / F1): every command with its key, recently used first.
- **Search in files** (Ctrl+Shift+F): the ripgrep engine, streaming results, match case / whole word / regex.
  The second box filters files (`*.rs, src/**, !tests/`; `!` leaves out). The eye searches ignored files
  too, the context button shows lines around each result, Alt+Up / Alt+Down or the history button bring back
  earlier searches. F4 / Shift+F4 step through results in the order they are listed. The first 50 files with results show open, each with
  its first 100 results ("more results" shows the rest). Uses the selection if there is one. Right-click a
  folder in the tree to search only inside it.
- **Find in file** (Ctrl+F) and **go to line** (Ctrl+G).
- **Outline**: the symbols of the active file in the sidebar (headings for markdown, keys for JSON and YAML
  outside arrays), following the cursor. Ctrl+Shift+O picks one. Big files are parsed in the background
  ("Parsing…").
- **Go to definition** (F12, Ctrl+click, or the editor's right-click menu): finds lines that define the name
  across the folder by text, with no language server. The file's own definition wins unless it imports
  the name; several matches open a picker. Holding Ctrl underlines names under the pointer.
- **Bookmarks**: Ctrl+F2 (or a click left of the line numbers, or the editor's right-click menu) marks a
  line. F2 / Shift+F2 go to the next / previous bookmark across files. Bookmarks are listed under the file
  tree, grouped by file with each line's text; right-click or the x on a row removes them.

## Viewers

| File | How it shows |
|---|---|
| Code and text | CodeMirror with highlighting for every language it knows, plus batch files, makefiles, .env and other config files, folding, bracket matching, indent guides, sticky scroll (the enclosing functions and sections stay pinned at the top), minimap, optional whitespace and word wrap. UTF-8 and UTF-16 (with a byte order mark); lossy decoding is shown in the status bar |
| Markdown | Rendered preview with local images (remote images only with `markdown.remoteContent`), relative links, highlighted code blocks, Mermaid diagrams and KaTeX maths (both loaded only when a document uses them). Preview and source keep the same place when you switch (Ctrl+Shift+V); the outline follows the preview |
| Zip archives (also .jar, .apk, .vsix, .nupkg, .whl, .epub, .docx, .xlsx, .pptx and other formats that are zips) | What is inside as a tree, with sizes and dates (arrow keys, Enter). Click a text file to open it read-only, highlighted and rendered like any other; only that file is unpacked, in memory. Images and other binary files inside are listed but not shown |
| JSON, JSONC, YAML | Source, or a collapsible tree (arrow keys; Enter or double-click shows a node in the source; the bar copies a node's path) |
| CSV, TSV | A table: click a header to sort, double-click a row to see it in the source; only the rows in view are drawn |
| Images (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, SVG) | Mouse wheel zooms around the pointer, drag pans, double-click switches between fit and 1:1; keys 0 / 1 / + / -. SVG files can show their source |
| PDF | The webview's own PDF viewer |
| Audio (MP3, WAV, OGG, Opus, FLAC, M4A, AAC) and video (MP4, M4V, WebM, OGV, MOV) | The webview's player, streamed from disk (any size), with loop and speed controls and the length and size of the file. Switching tabs and back resumes where it was |
| Fonts (TTF, OTF, WOFF, WOFF2) | Sample text at sizes from 12 to 96 px (type your own), a grid of letters, digits, punctuation and accented characters, and for TTF / OTF the family, style, version, designer and glyph count |
| Binary files | Hex view of any size (offset, bytes, text), read a chunk at a time as you scroll; Go to offset; "Open as text" |
| Text over 10 MB (50 MB for markdown, JSON, YAML and CSV, whose rendered views need the whole file) | Shown in pages of about 2 MB cut at line breaks, numbered as in the whole file. Alt+PageUp / Alt+PageDown change page; go to line, search results, bookmarks, back / forward and sessions move between pages |

Images, PDFs, audio and video are read straight from disk, and only from inside the open folder: a file
outside it (opened from a link, say) shows a note instead, and a markdown preview leaves such images out.

**Logs** (.log, .out, .err, rotated ones such as app.log.1, and text files that read like one): times are
dimmed, levels coloured, and lines with an error or a warning tinted. Terminal colour codes in any plain text
show as their colours instead of as codes; copying leaves the codes out. Ctrl+Shift+V (or Source in the bar above
the editor) shows the file as it is.

**Follow mode** (tail -f): keeps the end of a growing file in view, checking it every second, so it also
works in ignored folders. Turn it on from the command palette or the Follow button on .log files. Any file
whose end is in view stays at its end when it grows.

## Git

- File tree and tabs show each file's status; the status bar shows the branch. A new folder git does not
  track yet is listed as one entry, and everything in it shows as untracked.
- The gutter marks added, modified and deleted lines against HEAD. Alt+F5 / Shift+Alt+F5 go to the next /
  previous change.
- The diff button in the breadcrumb bar (or the editor menu) shows a working file's changes against HEAD
  inline: deleted lines in place, changed text highlighted.
- **Git view** (Ctrl+Shift+G): the changed files of the folder (click one to see its changes; a deleted file
  opens as it was in HEAD) and the commits of the active file, renames included (click one to open the file
  as it was in that commit, showing what the commit changed). Versions from git open as read-only tabs with
  the short hash on the tab. It follows changes by itself; the refresh button asks git again if one was
  missed (on a network drive, for example).
- **Inline blame**: who last changed the cursor line, when, and the commit message, at the end of the line.
  Click it to open that commit's version. Setting `git.blame`.

A folder may come from anywhere, so git runs without the repository's fsmonitor hook, textconv filters or
option-like revisions. Git itself (2.35.2 and later) refuses a repository owned by another user, and then
the folder simply shows no git information (`safe.directory` in your own git config can allow one).

## Keys

| Key | Action |
|---|---|
| Ctrl+P | Go to file (`:line`, `@` symbols, `>` commands) |
| Ctrl+Shift+P / F1 | Command palette |
| Ctrl+O | Open folder |
| Ctrl+, | Settings |
| Alt+Left / Alt+Right | Back / forward (also mouse buttons 4 / 5) |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+W | Close tab |
| Ctrl+Shift+T | Reopen closed tab |
| Ctrl+Shift+F | Search in files |
| F4 / Shift+F4 | Next / previous search result |
| Alt+Up / Alt+Down | In the search box: older / newer searches |
| Ctrl+F / Ctrl+G | Find in file / go to line |
| Ctrl+Shift+O | Go to symbol in file |
| F12 / Ctrl+click | Go to definition |
| Ctrl+F2 | Toggle bookmark |
| F2 / Shift+F2 | Next / previous bookmark |
| Alt+F5 / Shift+Alt+F5 | Next / previous change against HEAD |
| Alt+PageUp / Alt+PageDown | Previous / next page of a large file |
| Ctrl+Shift+V | Rendered view / source (markdown, JSON / YAML tree, CSV table, log colours) |
| Ctrl+Shift+E | File tree |
| Ctrl+Shift+G | Git view |
| Ctrl+B | Toggle sidebar |
| Alt+L | Reveal active file in the tree |
| Alt+Z | Toggle word wrap |
| Ctrl+E | Open the file at the cursor line in your editor |
| Shift+Alt+C | Copy path of the current file |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / reset |
| Ctrl+mouse wheel | Scroll faster, anywhere (`editor.fastScrollSensitivity`) |

Commands without a key (pin / unpin tab, remove bookmarks, toggle line numbers, colour theme, startup
timings and more) are in the command palette.

## Settings

Ctrl+, opens a settings panel built from the schema (sections, filter, reset). "Open Settings File (JSON)"
in the command palette opens settings.json in your editor; edits apply when the file is saved, values that
are not valid are listed, and while the file is not valid JSON the app keeps its current settings and does
not write to it.

| Setting | Default | |
|---|---|---|
| `ui.theme` | `one-dark` | Colour theme: System (One Light or One Dark, following Windows' light / dark mode), One Dark, One Light, Dimmed, Midnight |
| `ui.fontFamily` | Segoe UI | Font outside the editor |
| `window.customTitleBar` | on | Title bar in the theme's colours; off for the Windows one |
| `window.zoom` | 1 | Zoom of the whole window |
| `editor.fontFamily` | Cascadia Code, JetBrains Mono or Consolas | Editor font |
| `editor.fontSize` / `editor.lineHeight` / `editor.tabSize` | 13 / 1.6 / 4 | |
| `editor.wordWrap` / `editor.lineNumbers` / `editor.indentGuides` / `editor.renderWhitespace` | off / on / on / off | |
| `editor.stickyScroll` / `editor.stickyScrollMaxLines` | on / 5 | |
| `editor.minimap` | on | |
| `editor.cursor` | hidden | Text cursor: hidden, steady or blinking (it still moves with the arrow keys when hidden) |
| `editor.fastScrollSensitivity` | 5 | Ctrl+wheel speed |
| `tabs.preview` | on | Preview tabs |
| `markdown.defaultView` / `tree.defaultView` / `table.defaultView` / `log.defaultView` | preview / source / preview / preview | How markdown, JSON / YAML, CSV files and logs open |
| `markdown.remoteContent` | off | Load images, audio and video that markdown previews link from the internet |
| `search.contextLines` | 2 | Lines around each search result |
| `git.blame` | on | Inline blame |
| `external.editor` | first found | Editor for Ctrl+E: VS Code, Cursor, Windsurf, Zed, Sublime Text or Notepad++ |

## Where Glance keeps things

Each file is written whole (never half-saved):

- `%APPDATA%\local.glance.viewer\settings.json`: preferences, only the ones changed from their default.
- `%LOCALAPPDATA%\local.glance.viewer\state.json`: recent folders, sidebar width, recently used commands,
  search history.
- `%LOCALAPPDATA%\local.glance.viewer\sessions\<folder>-<hash>.json`: per folder: tabs (pinned and preview
  flags, cursor and scroll), expanded folders, recently opened files, bookmarks. A folder that drops off the
  recent list (10) forgets its session.

A file that is not valid JSON is moved aside to `*.json.bad` and reported at startup. Set `GLANCE_DATA_DIR` to
keep all of them in another folder, e.g. for test runs.

# Development

## Building from source

Needs Node.js, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) (on Linux,
WebKitGTK: see the packages in `.github/workflows/build.yml`). The installer and the File Explorer menu are
Windows-only; everything else works on Linux too.

    npm install
    npm run tauri dev          # run in development; the frontend reloads as you edit
    npm run tauri build        # release build: the exe and the installer
    npx tsc --noEmit           # type-check the frontend (and its tests)
    npm test                   # frontend tests (Vitest, jsdom)
    cd src-tauri && cargo test # backend tests (git tests need git installed)

Every push to `main` and every pull request runs the same checks on GitHub Actions
(`.github/workflows/build.yml`), on Linux: frontend type-check and build, frontend tests, clippy with warnings
as errors, and the backend tests. Pushing a tag such as `v0.2.0` runs them too, then makes the GitHub release of
that version with the Linux program attached (`.github/workflows/release.yml`).

The build leaves the installer in `src-tauri/target/release/bundle/nsis` and the bare exe in
`src-tauri/target/release`. The installer's Explorer menu entries are added and removed by
`src-tauri/windows/hooks.nsh`.

Frontend tests are in `tests`: `tests/unit` for the parsers and helpers (JSON / YAML, CSV, outline, markdown
sanitising, settings, keys...), `tests/app` for the whole frontend booted in jsdom against a fake backend
(`tests/backend.ts`, an in-memory folder answering the app's commands): tabs, sessions, viewers, live reload,
paging, search, bookmarks and the palette. Backend tests sit next to the code they test; the ones that need
files or a git repository make them in a temporary folder (`testutil.rs`).

## Layout

Backend (`src-tauri/src`):

- `lib.rs`: commands, folder listing, file index, file reading (which viewer a file gets), app setup.
- `assets.rs`: the `asset:` protocol (images, PDFs, media from disk, with byte ranges), for the open folder only.
- `search.rs`: fuzzy file find (nucleo) and content search (grep crates, file filters, context lines).
- `archive.rs`: zip archives, listing and reading one file. `defs.rs`: go to definition by text. `pages.rs`: page index and byte ranges of large files, hex reads.
- `git.rs`: status, diff hunks, file versions, log and blame. `watch.rs`: file watcher (live reload).
- `store.rs`: settings, state and session files; live settings.json; saving before the window closes.
- `external.rs`: finding editors, opening them, the terminal and File Explorer. `startup.rs`: startup timings.

Frontend (`src`):

- Start: `main.ts` loads settings and state (`store.ts`), then `app.ts` (global keys, live reload, drag and
  drop, boot).
- State and commands: `state.ts` (`app` and the `Tab` type), `commands.ts` (registry and key dispatch),
  `actions.ts` (every command and its keys), `settings.ts` (schema and access), `session.ts` (back / forward,
  closed tabs, recent files and folders, saved sessions).
- Tabs and content: `tabs.ts` (open, load, reload, close, pin, drag), `views.ts` (content area, breadcrumbs,
  status bar, welcome screen), `editor.ts` (the single CodeMirror view; each text tab owns an EditorState).
- Sidebar: `sidebar.ts`, `tree.ts` (virtualised file tree), `search.ts`, `outline.ts` + `outlineview.ts`,
  `gitview.ts`, `bookmarks.ts`.
- Viewers: `markdown.ts` (loaded with the first preview), `mdlinks.ts` (markdown links and positions),
  `archiveview.ts` (zip archives), `rich.ts` (rendered view kinds), `datatree.ts` (JSON / YAML), `table.ts` (CSV), `imageview.ts`,
  `mediaview.ts`, `fontview.ts`, `hexview.ts`, `pager.ts` (large files), `follow.ts`.
- Languages: `languages.ts` (which highlighter a file gets), `batch.ts` (the one for batch files).
- Logs: `logview.ts` (levels and colours in the editor), `ansi.ts` (terminal colour codes).
- Editor extensions: `find.ts` (find widget, jump and result highlights), `indentguides.ts`, `sticky.ts`,
  `gitgutter.ts`, `bookmarkgutter.ts`, `gitblame.ts`, `deflink.ts` (Ctrl+hover links), `lineoffset.ts`
  (line numbers of a page), `fastscroll.ts`.
- Git: `gitstatus.ts` (status, inline diff, blame fetching, change navigation), `git.ts` (commit helpers).
- Other: `palette.ts`, `definition.ts`, `contextmenus.ts`, `menu.ts`, `settingsview.ts`, `theme.ts`,
  `titlebar.ts`, `project.ts`, `editors.ts`, `icons.ts`, `zoom.ts`, `startup.ts`, `util.ts`, `style.css`.

Tests: `tests/setup.ts` (page markup, browser stand-ins, fake backend wiring), `tests/backend.ts`,
`tests/unit/*.test.ts`, `tests/app/*.test.ts` (with `helpers.ts`); `vitest.config.ts`.

## Built with

[Tauri 2](https://tauri.app) (Rust) and [CodeMirror 6](https://codemirror.net), with ripgrep's search
engine, [marked](https://marked.js.org), [DOMPurify](https://github.com/cure53/DOMPurify),
[Mermaid](https://mermaid.js.org) and [KaTeX](https://katex.org). File icons from
[material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).
