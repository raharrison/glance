use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};

use ignore::{WalkBuilder, WalkState};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

mod archive;
mod assets;
mod external;
mod startup;
mod git;
mod defs;
mod pages;
mod search;
mod store;
mod watch;
#[cfg(test)]
mod testutil;

/// Text files read whole at most; bigger ones are paged (pages.rs). Files with a rendered view (JSON
/// tree, CSV table, markdown) need all of their text for it, so they have the larger limit.
pub(crate) const MAX_TEXT_BYTES: u64 = 50 * 1024 * 1024;
/// Other text files are paged from this size: a whole 20 MB file costs ~115 MB of memory while its
/// tab is open, and reading, highlighting and live reloads get slow.
const PAGED_TEXT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;

#[derive(Default)]
pub struct AppState {
    root: RwLock<Option<PathBuf>>,
    /// Root-relative file paths, forward slashes, sorted.
    index: RwLock<Arc<Vec<String>>>,
    index_gen: AtomicU64,
    /// Bumped (under the `root` write lock) every time a folder is opened.
    root_gen: AtomicU64,
    /// Id of the newest search; older searches stop when they see a different value.
    search_gen: AtomicU64,
    /// Id of the newest go-to-definition walk; older walks stop when they see a different value.
    defs_gen: AtomicU64,
    /// The open folder as the file system names it (links resolved): the only one `assets.rs` serves.
    asset_root: RwLock<Option<PathBuf>>,
    /// Also serialises `open_root` calls.
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

type St<'a> = State<'a, Arc<AppState>>;

// Lock helpers that shrug off poisoning: none of the guarded data can be left half-updated.
pub(crate) fn read<T>(l: &RwLock<T>) -> RwLockReadGuard<'_, T> {
    l.read().unwrap_or_else(PoisonError::into_inner)
}
fn write<T>(l: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    l.write().unwrap_or_else(PoisonError::into_inner)
}
fn lock<T>(l: &Mutex<T>) -> MutexGuard<'_, T> {
    l.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A path as the page names paths: forward slashes (on Linux and macOS a backslash is part of a name).
pub fn norm(p: &Path) -> String {
    let s = p.to_string_lossy();
    if cfg!(windows) { s.replace('\\', "/") } else { s.into_owned() }
}

/// Absolute, forward-slash form of a folder path without a trailing slash
/// (except for drive roots like `C:/`), so every path the UI sees has the same prefix.
fn norm_root(p: &Path) -> String {
    let abs = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let s = norm(&abs);
    let t = s.trim_end_matches('/');
    if t.len() <= 2 && t.ends_with(':') || t.is_empty() {
        format!("{t}/")
    } else {
        t.to_string()
    }
}

fn walker(root: &Path, show_ignored: bool) -> WalkBuilder {
    let respect = !show_ignored;
    let mut b = WalkBuilder::new(root);
    b.hidden(false)
        .require_git(false)
        .git_ignore(respect)
        .git_global(respect)
        .git_exclude(respect)
        .ignore(respect)
        .parents(respect)
        .filter_entry(|e| e.file_name() != ".git");
    b
}

// ---------------------------------------------------------------- root + index

#[tauri::command]
fn initial_root() -> Option<String> {
    // args_os: `args()` panics on arguments that are not valid Unicode
    root_arg(std::env::args_os().skip(1))
}

/// The folder among the command line arguments (the first that is not an option).
fn root_arg(args: impl Iterator<Item = std::ffi::OsString>) -> Option<String> {
    args.map(|a| a.to_string_lossy().into_owned())
        .find(|a| !a.starts_with('-') && !a.is_empty())
        // Explorer's "Open with Glance" on a drive passes "C:\" in quotes, and the backslash before
        // the closing quote escapes it: the argument arrives as `C:"`
        .map(|a| a.trim_end_matches('"').to_string())
        // a bare "C:" would mean the current folder of drive C, not its root
        .map(|a| if a.len() == 2 && a.ends_with(':') { format!("{a}/") } else { a })
        .map(|a| norm(Path::new(&a)))
}

#[derive(Serialize, Clone)]
struct IndexReady {
    count: usize,
    ms: u64,
}

/// (Re)build the file index in the background; emits "index-ready" when done.
/// Does nothing if another folder has been opened since `root_gen`.
pub fn spawn_index(app: AppHandle, st: Arc<AppState>, root: PathBuf, root_gen: u64) {
    let gen = {
        // holding the root lock orders this against `open_root`
        let _r = read(&st.root);
        if st.root_gen.load(SeqCst) != root_gen {
            return;
        }
        st.index_gen.fetch_add(1, SeqCst) + 1
    };
    std::thread::spawn(move || {
        let start = Instant::now();
        let (tx, rx) = mpsc::channel::<String>();
        walker(&root, false).build_parallel().run(|| {
            let tx = tx.clone();
            let st = st.clone();
            let root = root.clone();
            Box::new(move |r| {
                if st.index_gen.load(SeqCst) != gen {
                    return WalkState::Quit;
                }
                if let Ok(e) = r {
                    if e.file_type().is_some_and(|t| t.is_file()) {
                        if let Ok(rel) = e.path().strip_prefix(&root) {
                            let _ = tx.send(norm(rel));
                        }
                    }
                }
                WalkState::Continue
            })
        });
        drop(tx);
        let mut paths: Vec<String> = rx.into_iter().collect();
        paths.sort_unstable();
        let count = paths.len();
        {
            let mut idx = write(&st.index);
            if st.index_gen.load(SeqCst) != gen {
                return;
            }
            *idx = Arc::new(paths);
        }
        let _ = app.emit("index-ready", IndexReady { count, ms: start.elapsed().as_millis() as u64 });
    });
}

#[tauri::command]
async fn open_root(app: AppHandle, state: St<'_>, path: String) -> Result<String, String> {
    if !Path::new(&path).is_dir() {
        return Err(format!("Not a directory: {path}"));
    }
    let root_s = norm_root(Path::new(&path));
    let root = PathBuf::from(&root_s);
    let real = std::fs::canonicalize(&root).ok();
    let st = state.inner().clone();
    // one open at a time, so root, index and watcher always belong to the same folder
    let mut watcher = lock(&st.watcher);
    // drop the old watcher first so its thread exits
    *watcher = None;
    let gen = {
        let mut r = write(&st.root);
        *r = Some(root.clone());
        *write(&st.asset_root) = real;
        st.root_gen.fetch_add(1, SeqCst) + 1
    };
    // don't serve the previous folder's files from Ctrl+P while re-indexing
    *write(&st.index) = Arc::new(Vec::new());
    spawn_index(app.clone(), st.clone(), root.clone(), gen);
    *watcher = watch::start(app, st.clone(), root, gen);
    Ok(root_s)
}

// ---------------------------------------------------------------- tree

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

fn list_dir_blocking(dir: &Path, show_ignored: bool) -> Vec<Entry> {
    let mut out = Vec::new();
    for r in walker(dir, show_ignored).max_depth(Some(1)).build() {
        let Ok(e) = r else { continue };
        if e.depth() == 0 {
            continue;
        }
        // a symlink or junction to a folder (common on Windows: pnpm's node_modules, profile
        // folders) opens as a folder; the tree only lists it when expanded, so loops are harmless
        let is_dir = e
            .file_type()
            .is_some_and(|t| t.is_dir() || (t.is_symlink() && e.path().is_dir()));
        out.push(Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            path: norm(e.path()),
            is_dir,
        });
    }
    // cached key: one lowercase copy per entry rather than two per comparison
    out.sort_by_cached_key(|e| (!e.is_dir, e.name.to_lowercase()));
    out
}

#[tauri::command]
async fn list_dir(path: String, show_ignored: bool) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_blocking(Path::new(&path), show_ignored))
        .await
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- file reading

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum FileContent {
    Text { content: String, size: u64, lossy: bool, encoding: &'static str },
    Binary { size: u64 },
    /// Displayed straight from disk through the asset protocol
    Image { size: u64 },
    /// Shown by the webview's own PDF viewer, from disk through the asset protocol
    Pdf { size: u64 },
    /// Audio or video, played by the webview, streamed from disk through the asset protocol
    Media { size: u64, video: bool },
    /// A font: the page reads its bytes (read_bytes) and shows sample text in it
    Font { size: u64 },
    /// A zip archive: the page lists what is in it (archive.rs)
    Archive { size: u64 },
    /// Too big to read at once: shown a page at a time (text) or as hex (`binary`), see pages.rs
    Large { size: u64, binary: bool },
}

fn is_image(ext: &str) -> bool {
    matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif" | "svg")
}

/// Formats the webview (Chromium) plays
fn is_audio(ext: &str) -> bool {
    matches!(ext, "mp3" | "wav" | "ogg" | "oga" | "opus" | "flac" | "m4a" | "aac" | "weba")
}

fn is_video(ext: &str) -> bool {
    matches!(ext, "mp4" | "m4v" | "webm" | "ogv" | "mov")
}

/// Formats the webview loads with the FontFace API
fn is_font(ext: &str) -> bool {
    matches!(ext, "ttf" | "otf" | "woff" | "woff2")
}

/// UTF-16 text, and whether anything had to be replaced (unpaired surrogates, an odd last byte).
fn decode_utf16(bytes: &[u8], le: bool) -> (String, bool) {
    let (units, rest) = bytes.as_chunks::<2>();
    let units = units.iter().map(|&c| if le { u16::from_le_bytes(c) } else { u16::from_be_bytes(c) });
    let mut lossy = !rest.is_empty();
    let mut out = String::with_capacity(bytes.len() / 2);
    for c in char::decode_utf16(units) {
        out.push(c.unwrap_or_else(|_| {
            lossy = true;
            char::REPLACEMENT_CHARACTER
        }));
    }
    (out, lossy)
}

#[tauri::command]
async fn read_file(path: String, force: bool, whole: Option<bool>) -> Result<FileContent, String> {
    let max = if whole == Some(true) { MAX_TEXT_BYTES } else { PAGED_TEXT_BYTES };
    tauri::async_runtime::spawn_blocking(move || read_file_blocking(Path::new(&path), force, max))
        .await
        .map_err(|e| e.to_string())?
}

/// The file as the viewer for it needs it; text over `max` bytes is left to be paged.
fn read_file_blocking(p: &Path, force: bool, max: u64) -> Result<FileContent, String> {
    let size = std::fs::metadata(p).map_err(|e| e.to_string())?.len();
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    // SVG can be force-opened as text ("view source")
    if is_image(&ext) && !(ext == "svg" && force) && size <= MAX_IMAGE_BYTES {
        return Ok(FileContent::Image { size });
    }

    if ext == "pdf" && !force {
        return Ok(FileContent::Pdf { size });
    }

    // streamed from disk, so any size
    if (is_audio(&ext) || is_video(&ext)) && !force {
        return Ok(FileContent::Media { size, video: is_video(&ext) });
    }

    if is_font(&ext) && !force && size <= MAX_IMAGE_BYTES {
        return Ok(FileContent::Font { size });
    }

    if archive::is_archive(&ext) && !force && archive::looks_like_zip(p) {
        return Ok(FileContent::Archive { size });
    }

    // Never read a huge file whole, even when forced ("Open as text" on a binary file that has
    // grown since): a forced one is paged as text instead.
    if size > max {
        let binary = !force && pages::looks_binary(p).map_err(|e| e.to_string())?;
        return Ok(FileContent::Large { size, binary });
    }
    // capped too: the file may have grown since `metadata`
    let mut bytes = Vec::with_capacity(size as usize);
    std::fs::File::open(p)
        .and_then(|f| f.take(max).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    Ok(decode_text(bytes, size, force))
}

/// File bytes as text (UTF-8, or UTF-16 with a byte order mark), or Binary when they look like it
/// (unless `force`). Also used for file versions read from git.
pub(crate) fn decode_text(mut bytes: Vec<u8>, size: u64, force: bool) -> FileContent {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (content, lossy) = decode_utf16(&bytes[2..], true);
        return FileContent::Text { content, size, lossy, encoding: "UTF-16 LE" };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (content, lossy) = decode_utf16(&bytes[2..], false);
        return FileContent::Text { content, size, lossy, encoding: "UTF-16 BE" };
    }

    let head = &bytes[..bytes.len().min(8192)];
    if head.contains(&0) && !force {
        return FileContent::Binary { size };
    }

    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        bytes.drain(..3);
    }
    // valid UTF-8 (the usual case) becomes the String without a copy
    let (content, lossy) = match String::from_utf8(bytes) {
        Ok(s) => (s, false),
        Err(e) => (String::from_utf8_lossy(e.as_bytes()).into_owned(), true),
    };
    FileContent::Text { content, size, lossy, encoding: "UTF-8" }
}

/// Which of `paths` (absolute) are existing files. Used to drop vanished files from a restored session.
#[tauri::command]
async fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    let n = paths.len();
    // (a file on a network share that went away can take seconds to tell)
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| Path::new(p).is_file()).collect())
        .await
        .unwrap_or_else(|_| vec![true; n])
}

// ---------------------------------------------------------------- app

pub fn run() {
    startup::mark("run");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // visibility is ours (the window shows once the page is ready), decorations follow a setting
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::VISIBLE
                        - tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .manage(Arc::new(AppState::default()))
        .register_asynchronous_uri_scheme_protocol("asset", assets::handle)
        .setup(|app| {
            startup::mark("setup");
            let store = store::Store::new(app.handle());
            // the folder given on the command line comes along too, saving a round trip
            let root = serde_json::to_string(&initial_root()).unwrap_or_else(|_| "null".into());
            let boot = format!("{}
window.__GLANCE_ROOT__ = {root};", store.boot_script());
            app.manage(store);
            store::watch_settings(app.handle());
            // the window (hidden, see tauri.conf.json) is made here to give the page its settings up
            // front; the page shows it once its first frame is ready
            let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("no main window in tauri.conf.json")?;
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                .initialization_script(&boot)
                .build()?;
            // a page that fails to load must not leave an invisible window behind
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                if !window.is_visible().unwrap_or(true) {
                    let _ = window.show();
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Hold the close until the frontend has saved its session (it calls `close_window`),
            // but never for long: a broken or busy frontend must not keep the window open.
            static CLOSING: AtomicBool = AtomicBool::new(false);
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !CLOSING.swap(true, SeqCst) {
                    api.prevent_close();
                    let _ = window.emit_to(window.label(), "close-requested", ());
                    let w = window.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(1500));
                        let _ = w.destroy();
                    });
                }
            }
        })
        .on_page_load(|_, p| {
            startup::mark(match p.event() {
                tauri::webview::PageLoadEvent::Started => "page load started",
                tauri::webview::PageLoadEvent::Finished => "page load finished",
            })
        })
        .invoke_handler(tauri::generate_handler![
            startup::startup_marks,
            initial_root,
            open_root,
            list_dir,
            read_file,
            archive::archive_list,
            archive::archive_read,
            search::fuzzy_find,
            paths_exist,
            search::search,
            search::cancel_search,
            defs::find_definitions,
            pages::read_bytes,
            pages::page_index,
            pages::read_page,
            pages::file_stamp,
            git::git_status,
            git::git_diff,
            git::git_show,
            git::git_log,
            git::git_blame,
            external::detect_editors,
            external::open_in_editor,
            external::open_terminal,
            store::store_load,
            store::store_save,
            store::store_file_path,
            store::session_load,
            store::session_save,
            store::session_delete,
            store::close_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running Glance");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (content, lossy, encoding) of a Text result
    fn text(bytes: &[u8], force: bool) -> Option<(String, bool, &'static str)> {
        match decode_text(bytes.to_vec(), bytes.len() as u64, force) {
            FileContent::Text { content, lossy, encoding, .. } => Some((content, lossy, encoding)),
            _ => None,
        }
    }

    #[test]
    fn utf8_with_and_without_bom() {
        assert_eq!(text(b"caf\xc3\xa9", false), Some(("café".into(), false, "UTF-8")));
        assert_eq!(text(b"\xef\xbb\xbfhi", false), Some(("hi".into(), false, "UTF-8")));
        assert_eq!(text(b"a\xffb", false), Some(("a\u{fffd}b".into(), true, "UTF-8")));
        assert_eq!(text(b"", false), Some((String::new(), false, "UTF-8")));
    }

    #[test]
    fn utf16_by_bom() {
        assert_eq!(text(b"\xff\xfeh\0i\0", false), Some(("hi".into(), false, "UTF-16 LE")));
        assert_eq!(text(b"\xfe\xff\0h\0i", false), Some(("hi".into(), false, "UTF-16 BE")));
        // an unpaired surrogate or an odd last byte is reported as lossy
        assert_eq!(text(b"\xff\xfeh\0\x00\xd8", false), Some(("h\u{fffd}".into(), true, "UTF-16 LE")));
        assert_eq!(text(b"\xff\xfeh\0i", false), Some(("h".into(), true, "UTF-16 LE")));
    }

    #[test]
    fn nul_bytes_are_binary_unless_forced() {
        assert!(matches!(decode_text(b"a\0b".to_vec(), 3, false), FileContent::Binary { size: 3 }));
        assert_eq!(text(b"a\0b", true), Some(("a\0b".into(), false, "UTF-8")));
    }

    #[cfg(windows)]
    #[test]
    fn roots_are_normalised() {
        assert_eq!(norm_root(Path::new(r"C:\")), "C:/");
        assert_eq!(norm_root(Path::new(r"C:\Users\x\")), "C:/Users/x");
        assert_eq!(norm_root(Path::new("C:/a/b")), "C:/a/b");
        assert_eq!(norm_root(Path::new(r"\\server\share\dir")), "//server/share/dir");
    }

    #[cfg(unix)]
    #[test]
    fn roots_are_normalised() {
        assert_eq!(norm_root(Path::new("/")), "/");
        assert_eq!(norm_root(Path::new("/home/x/")), "/home/x");
        // a backslash is part of a file name here
        assert_eq!(norm(Path::new(r"/a/b\c")), r"/a/b\c");
    }

    #[cfg(windows)]
    #[test]
    fn the_folder_argument() {
        let args = |v: &[&str]| root_arg(v.iter().map(std::ffi::OsString::from));
        assert_eq!(args(&[r"C:\Users\x\proj"]), Some("C:/Users/x/proj".into()));
        assert_eq!(args(&["--flag", r"D:\work"]), Some("D:/work".into()));
        assert_eq!(args(&[]), None);
        assert_eq!(args(&["-x", ""]), None);
        // a drive root from Explorer, its closing quote escaped
        assert_eq!(args(&["C:\""]), Some("C:/".into()));
        assert_eq!(args(&["D:"]), Some("D:/".into()));
    }

    #[cfg(unix)]
    #[test]
    fn the_folder_argument() {
        let args = |v: &[&str]| root_arg(v.iter().map(std::ffi::OsString::from));
        assert_eq!(args(&["/home/x/proj"]), Some("/home/x/proj".into()));
        assert_eq!(args(&["--flag", "/srv"]), Some("/srv".into()));
        assert_eq!(args(&[]), None);
    }

    #[test]
    fn symlinked_folders_list_as_folders() {
        let dir = std::env::temp_dir().join(format!("glance-list-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("Real")).unwrap();
        std::fs::write(dir.join("b.txt"), "x").unwrap();
        std::fs::write(dir.join("A.txt"), "x").unwrap();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(dir.join("Real"), dir.join("link")).is_ok();
        #[cfg(not(windows))]
        let linked = std::os::unix::fs::symlink(dir.join("Real"), dir.join("link")).is_ok();
        let got: Vec<(String, bool)> = list_dir_blocking(&dir, true).into_iter().map(|e| (e.name, e.is_dir)).collect();
        let mut want = vec![("Real".to_string(), true), ("A.txt".into(), false), ("b.txt".into(), false)];
        // creating symlinks on Windows needs developer mode or admin rights; folders sort by name, any case
        if linked {
            want.insert(0, ("link".into(), true));
        }
        assert_eq!(got, want);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Reading files and listing folders on disk.
#[cfg(test)]
mod file_tests {
    use super::*;
    use crate::testutil::TempDir;

    fn kind(c: &FileContent) -> String {
        match c {
            FileContent::Text { encoding, .. } => format!("text {encoding}"),
            FileContent::Binary { .. } => "binary".into(),
            FileContent::Image { .. } => "image".into(),
            FileContent::Pdf { .. } => "pdf".into(),
            FileContent::Media { video, .. } => if *video { "video" } else { "audio" }.into(),
            FileContent::Font { .. } => "font".into(),
            FileContent::Archive { .. } => "archive".into(),
            FileContent::Large { binary, .. } => format!("large{}", if *binary { " binary" } else { "" }),
        }
    }

    fn read(d: &TempDir, rel: &str, force: bool, max: u64) -> String {
        kind(&read_file_blocking(&d.join(rel), force, max).unwrap())
    }

    #[test]
    fn each_kind_of_file_gets_its_viewer() {
        let d = TempDir::new("kinds");
        for (name, want) in [
            ("a.png", "image"), ("b.JPG", "image"), ("c.svg", "image"), ("d.pdf", "pdf"), ("e.mp3", "audio"),
            ("f.flac", "audio"), ("g.mp4", "video"), ("h.webm", "video"), ("i.ttf", "font"), ("j.woff2", "font"),
            ("k.txt", "text UTF-8"), ("Makefile", "text UTF-8"),
        ] {
            d.write(name, "content");
            assert_eq!(read(&d, name, false, MAX_TEXT_BYTES), want, "{name}");
        }
        d.write("bin.dat", b"\x00\x01\x02");
        assert_eq!(read(&d, "bin.dat", false, MAX_TEXT_BYTES), "binary");
        d.write("l.zip", b"PK\x05\x06");
        d.write("m.zip", "not a zip");
        assert_eq!(read(&d, "l.zip", false, MAX_TEXT_BYTES), "archive");
        assert_eq!(read(&d, "m.zip", false, MAX_TEXT_BYTES), "text UTF-8");
        // forced: SVG source, binary as text, PDFs and media too
        assert_eq!(read(&d, "c.svg", true, MAX_TEXT_BYTES), "text UTF-8");
        assert_eq!(read(&d, "bin.dat", true, MAX_TEXT_BYTES), "text UTF-8");
        assert_eq!(read(&d, "d.pdf", true, MAX_TEXT_BYTES), "text UTF-8");
        // PNG forced stays an image (only SVG has a source to show)
        assert_eq!(read(&d, "a.png", true, MAX_TEXT_BYTES), "image");
    }

    #[test]
    fn big_files_are_left_to_be_paged() {
        let d = TempDir::new("big");
        d.write("log.txt", "line\n".repeat(100));
        d.write("blob.bin", [0u8; 600]);
        assert_eq!(read(&d, "log.txt", false, 100), "large");
        assert_eq!(read(&d, "blob.bin", false, 100), "large binary");
        // forced: paged as text, never read whole
        assert_eq!(read(&d, "blob.bin", true, 100), "large");
        assert_eq!(read(&d, "log.txt", false, 1000), "text UTF-8");
        assert!(read_file_blocking(&d.join("missing.txt"), false, 100).is_err());
    }

    #[test]
    fn folders_list_folders_first_without_ignored_entries_or_git() {
        let d = TempDir::new("list");
        d.write("zeta/x.txt", "");
        d.write("Alpha/x.txt", "");
        d.write("beta.txt", "");
        d.write("Gamma.txt", "");
        d.write("out/x.txt", "");
        d.write("debug.log", "");
        d.write(".gitignore", "out/\n*.log\n");
        d.write(".git/HEAD", "ref: refs/heads/main\n");
        let names = |show: bool| -> Vec<String> {
            list_dir_blocking(d.path(), show).into_iter().map(|e| format!("{}{}", e.name, if e.is_dir { "/" } else { "" })).collect()
        };
        assert_eq!(names(false), vec!["Alpha/", "zeta/", ".gitignore", "beta.txt", "Gamma.txt"]);
        assert_eq!(names(true), vec!["Alpha/", "out/", "zeta/", ".gitignore", "beta.txt", "debug.log", "Gamma.txt"]);
        let e = &list_dir_blocking(d.path(), false)[0];
        assert_eq!(e.path, d.s("Alpha"));
    }

    #[test]
    fn norm_uses_forward_slashes() {
        if cfg!(windows) {
            assert_eq!(norm(Path::new(r"C:\a\b.txt")), "C:/a/b.txt");
        }
        assert_eq!(norm(Path::new("rel/x")), "rel/x");
    }
}
