# Glance: notes for working on it

Glance is a read-only folder viewer, made for Windows and also built and tested on Linux (CI runs on Linux; the
installer and File Explorer menu are Windows-only, everything else must keep working on Linux): Tauri 2 (Rust
backend in `src-tauri/src`) and a TypeScript frontend (`src`) built with Vite, using CodeMirror 6. No
framework: modules build DOM with `el()` / `$()` from `util.ts`. README.md describes every feature and lists
what each file does.

## Commands

    npx tsc --noEmit                 # type-check (run after every frontend change)
    npm run build                    # tsc + vite build
    cd src-tauri && cargo check      # after backend changes
    npm test                         # frontend tests (Vitest + jsdom)
    cd src-tauri && cargo test       # backend tests (git ones need git installed)
    npm run tauri dev                # run the app (Vite on port 1420)

Frontend tests: `tests/unit` tests modules on their own; `tests/app` boots the whole frontend in jsdom against
`tests/backend.ts`, a fake backend serving an in-memory folder (add a command there when the frontend starts
invoking a new one). jsdom has no layout, so anything measured (scroll positions, sizes) still needs checking
in the running app (see "Trying changes in the app"), as do visual changes.

## How the frontend fits together

- `state.ts` holds the shared state (`app`: root, tabs, active tab, git status) and the `Tab` type.
  `FileContent.kind` (from `read_file` in `lib.rs`) decides which viewer a tab gets; `views.ts` `renderAlt`
  routes the non-text kinds to their viewers.
- There is one `EditorView` (`editor.ts`). Each text tab owns an `EditorState`, swapped in when shown. While a
  tab is `app.shownTab`, `view.state` is its live state, not `tab.state`: use `liveState(t)` to read and
  `dispatchTab(t, effects)` to change a tab's state wherever it lives.
- Lines passed around the app are whole-file lines. A page of a large file (`pager.ts`) starts part way in:
  convert with `lineOffsetOf(t)` (document line + offset = whole-file line).
- Every user action is a command: register it once in `actions.ts` (id, title, category, keys, `when`).
  Menus (`contextmenus.ts`, via `cmd()`), the palette and keys all use the registry. Registering a key twice
  throws at startup, so check `actions.ts` before picking a key.
- Settings are declared in the schema in `settings.ts` (the settings panel is built from it). Read with
  `setting(k)`, react with `onSetting(k, fn)`.
- Per-folder memory goes in the session (`session.ts`): add the field to `Saved`, write it in `saveSession`,
  and validate it field by field when restoring (session files can be old or edited by hand), as
  `savedTab` / `savedBookmark` do. Call `scheduleSave()` after changing anything that is saved.
  App-wide memory goes in `state.json` (`store.ts`, with a validator per key).
- Modules import each other in cycles (tabs, session, views, bookmarks...). That is fine as long as a module
  does not call into another at load time. Modules that `editor.ts` imports at load (gutters, extensions)
  must not import app modules; `bookmarkgutter.ts` hands clicks back through a callback for this reason.
- Sidebar panels re-render with a `render...()` function that returns early while hidden; `activate()` in
  `tabs.ts` calls them when the active tab changes. Per-cursor updates are batched with requestAnimationFrame
  (`scheduleOutlineSync`, `scheduleBookmarkSync`).
- Colours are CSS variables of the theme (`style.css`, one block per theme); don't hard-code colours in
  new UI, except in content such as diff fills.
- Files are reached through the asset protocol (`convertFileSrc`) for images, PDFs and media, or read with
  `read_bytes` (hex view, fonts). The CSP is in `src-tauri/tauri.conf.json` (`csp` and `devCsp`); change both.

## Backend

- `lib.rs` registers the commands; `read_file` picks the file kind by extension and size.
- Keep parsing logic in pure functions with unit tests next to it (see `git.rs`, `search.rs`, `defs.rs`).
  Tests that need files use `testutil::TempDir`; git tests build a repository in one.
- Slow work runs in `spawn_blocking` or async commands, never on the main thread.
- Platform differences go behind `cfg(windows)` / `cfg!(windows)` (backend) or `isWindows` / `nativePath`
  (`util.ts`): paths ignore case and use backslashes only on Windows, and a backslash is part of a file name
  elsewhere.

## Trying changes in the app

Run the app with WebView2's remote debugging, and with its saved files in a scratch folder so the user's own
settings, sessions and recent folders are not touched:

    GLANCE_DATA_DIR=C:/tmp/glance-data WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 \
      npm run tauri dev -- -- -- "C:/path/to/test/folder"

`cdp-tools/cdp.mjs` (untracked) drives it: `node cdp.mjs eval "<js>"`, `shot out.png`, `key F2 ctrl`,
`click x y`. In dev mode `eval` can `await import('/src/tabs.ts')` to get the app's own module instances.
`cdp-tools/sample` is a small test folder.

Stopping the dev run's shell does not always stop its children. Afterwards make sure no `glance.exe` or
Vite `node.exe` for this project is left running (a leftover Vite blocks the next `tauri dev` on port 1420).

## Releasing

- The version is in three places: `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
  Leave the identifier `local.glance.viewer` alone: the data folders are named after it.
- Pushing a tag `v<version>` makes the GitHub release (`.github/workflows/release.yml`), with the Linux program
  built with the version of the tag. The Windows installer is not built there yet: add it to the release by hand.
- `npm run tauri build` makes the per-user NSIS installer in `src-tauri/target/release/bundle/nsis`. Its
  File Explorer menu entries come from `src-tauri/windows/hooks.nsh` (added on install, removed on uninstall).
- App icons: `src-tauri/icons` is generated with `npx tauri icon <1024px png>` (keep only the files already
  there); the title bar and welcome screen draw the same mark as inline SVG (`index.html`, `views.ts`).
- README screenshots (`docs/screenshots`) are taken of a made-up demo project whose git history has made-up
  authors, never a real repository (blame and history would put real names in public images), at a fixed
  1440x900 viewport through the DevTools protocol.

## Writing

- Comments explain why or what something is for, in plain sentences; doc comments on exported functions.
- British spelling in UI text and comments (colour, centre, normalise).
- No em dashes anywhere (code, comments, docs, commit messages).
- When a feature lands: update README.md (feature description, Keys table, Settings table, Layout).
- Commit messages: a short title, then a body describing what changed for the user, grouped by area.
