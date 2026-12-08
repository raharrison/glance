use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};

use grep_matcher::Matcher as _;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};
use ignore::{WalkBuilder, WalkState};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

mod external;
mod git;
mod store;
mod watch;

const MAX_TEXT_BYTES: u64 = 50 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;
const MAX_SEARCH_LINES: usize = 10_000;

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
    /// Also serialises `open_root` calls.
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

type St<'a> = State<'a, Arc<AppState>>;

// Lock helpers that shrug off poisoning: none of the guarded data can be left half-updated.
fn read<T>(l: &RwLock<T>) -> RwLockReadGuard<'_, T> {
    l.read().unwrap_or_else(PoisonError::into_inner)
}
fn write<T>(l: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    l.write().unwrap_or_else(PoisonError::into_inner)
}
fn lock<T>(l: &Mutex<T>) -> MutexGuard<'_, T> {
    l.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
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
    std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .find(|a| !a.starts_with('-'))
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
    let st = state.inner().clone();
    // one open at a time, so root, index and watcher always belong to the same folder
    let mut watcher = lock(&st.watcher);
    // drop the old watcher first so its thread exits
    *watcher = None;
    let gen = {
        let mut r = write(&st.root);
        *r = Some(root.clone());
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

#[tauri::command]
async fn list_dir(path: String, show_ignored: bool) -> Result<Vec<Entry>, String> {
    let dir = PathBuf::from(&path);
    let mut out = Vec::new();
    for r in walker(&dir, show_ignored).max_depth(Some(1)).build() {
        let Ok(e) = r else { continue };
        if e.depth() == 0 {
            continue;
        }
        let is_dir = e.file_type().is_some_and(|t| t.is_dir());
        out.push(Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            path: norm(e.path()),
            is_dir,
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

// ---------------------------------------------------------------- file reading

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum FileContent {
    Text { content: String, size: u64, lossy: bool, encoding: &'static str },
    Binary { size: u64 },
    /// Displayed straight from disk through the asset protocol
    Image { size: u64 },
    Large { size: u64 },
}

fn is_image(ext: &str) -> bool {
    matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif" | "svg")
}

fn decode_utf16(bytes: &[u8], le: bool) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&c| if le { u16::from_le_bytes(c) } else { u16::from_be_bytes(c) })
        .collect();
    String::from_utf16_lossy(&units)
}

#[tauri::command]
async fn read_file(path: String, force: bool) -> Result<FileContent, String> {
    let p = PathBuf::from(&path);
    let size = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    // SVG can be force-opened as text ("view source")
    if is_image(&ext) && !(ext == "svg" && force) && size <= MAX_IMAGE_BYTES {
        return Ok(FileContent::Image { size });
    }

    if size > MAX_TEXT_BYTES && !force {
        return Ok(FileContent::Large { size });
    }
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;

    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Ok(FileContent::Text { content: decode_utf16(&bytes[2..], true), size, lossy: false, encoding: "UTF-16 LE" });
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Ok(FileContent::Text { content: decode_utf16(&bytes[2..], false), size, lossy: false, encoding: "UTF-16 BE" });
    }

    let head = &bytes[..bytes.len().min(8192)];
    if head.contains(&0) && !force {
        return Ok(FileContent::Binary { size });
    }

    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let (content, lossy) = match std::str::from_utf8(body) {
        Ok(s) => (s.to_owned(), false),
        Err(_) => (String::from_utf8_lossy(body).into_owned(), true),
    };
    Ok(FileContent::Text { content, size, lossy, encoding: "UTF-8" })
}

// ---------------------------------------------------------------- fuzzy find

#[derive(Serialize)]
struct FuzzyHit {
    path: String,
    indices: Vec<u32>,
    /// One of the `recent` files passed in
    recent: bool,
}

#[tauri::command]
async fn fuzzy_find(
    state: St<'_>,
    query: String,
    limit: usize,
    recent: Option<Vec<String>>,
) -> Result<Vec<FuzzyHit>, String> {
    let index = read(&state.index).clone();
    let recent = recent.unwrap_or_default();
    let q = query.trim();
    if q.is_empty() {
        // recently opened files that still exist, newest first, then the rest of the index
        let mut seen = HashSet::new();
        let mut out: Vec<FuzzyHit> = recent
            .iter()
            .filter(|p| index.binary_search(p).is_ok() && seen.insert(p.as_str()))
            .take(limit)
            .map(|p| FuzzyHit { path: p.clone(), indices: vec![], recent: true })
            .collect();
        let rest = limit.saturating_sub(out.len());
        out.extend(
            index
                .iter()
                .filter(|p| !seen.contains(p.as_str()))
                .take(rest)
                .map(|p| FuzzyHit { path: p.clone(), indices: vec![], recent: false }),
        );
        return Ok(out);
    }

    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(q, CaseMatching::Smart, Normalization::Smart);
    // recently opened files (most recent first) get up to +25% on their score
    let recent: HashMap<&str, u32> = recent
        .iter()
        .take(20)
        .enumerate()
        .map(|(r, p)| (p.as_str(), 20 - r as u32))
        .collect();
    let mut buf = Vec::new();
    let mut scored: Vec<(u32, usize)> = Vec::new();
    for (i, p) in index.iter().enumerate() {
        if let Some(s) = pattern.score(Utf32Str::new(p, &mut buf), &mut matcher) {
            let boost = recent.get(p.as_str()).map_or(0, |w| s * w / 80);
            scored.push((s + boost, i));
        }
    }
    scored.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0).then_with(|| index[a.1].len().cmp(&index[b.1].len()))
    });
    scored.truncate(limit);

    let mut out = Vec::with_capacity(scored.len());
    let mut idx = Vec::new();
    for (_, i) in scored {
        idx.clear();
        pattern.indices(Utf32Str::new(&index[i], &mut buf), &mut matcher, &mut idx);
        idx.sort_unstable();
        idx.dedup();
        let recent = recent.contains_key(index[i].as_str());
        out.push(FuzzyHit { path: index[i].clone(), indices: idx.clone(), recent });
    }
    Ok(out)
}

/// Which of `paths` (absolute) are existing files. Used to drop vanished files from a restored session.
#[tauri::command]
async fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| Path::new(p).is_file()).collect()
}

// ---------------------------------------------------------------- content search

#[derive(Serialize, Clone)]
struct SearchMatch {
    path: String,
    line: u64,
    /// Snippet of the line (possibly clipped around the first match)
    text: String,
    clipped: bool,
    /// Match ranges within `text`, UTF-16 offsets
    ranges: Vec<(u32, u32)>,
    /// First match within the full line, UTF-16 offsets (for jumping)
    col: (u32, u32),
}

#[derive(Serialize, Clone)]
struct SearchBatch {
    id: u64,
    matches: Vec<SearchMatch>,
}

#[derive(Serialize, Clone)]
struct SearchDone {
    id: u64,
    total: usize,
    files: usize,
    truncated: bool,
    ms: u64,
}

fn u16len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// UTF-16 length of `line[a..b]`, tolerating offsets that are not on char boundaries.
fn u16span(line: &str, a: usize, b: usize) -> u32 {
    let mut a = a.min(line.len());
    while !line.is_char_boundary(a) {
        a -= 1;
    }
    let mut b = b.clamp(a, line.len());
    while !line.is_char_boundary(b) {
        b += 1;
    }
    u16len(&line[a..b])
}

fn make_match(path: &str, lnum: u64, line: &str, byte_ranges: &[(usize, usize)]) -> SearchMatch {
    let (f0, f1) = byte_ranges[0];
    let mut ws = if f0 > 120 { f0 - 100 } else { 0 };
    while !line.is_char_boundary(ws) {
        ws -= 1;
    }
    let mut we = (ws + 600).min(line.len());
    while !line.is_char_boundary(we) {
        we -= 1;
    }
    let ranges = byte_ranges
        .iter()
        .filter(|(a, _)| *a >= ws && *a < we.max(ws + 1))
        .map(|&(a, b)| {
            let a = a.min(we);
            let b = b.min(we);
            (u16span(line, ws, a), u16span(line, ws, b))
        })
        .collect();
    SearchMatch {
        path: path.to_owned(),
        line: lnum,
        text: line[ws..we].to_owned(),
        clipped: ws > 0,
        ranges,
        col: (u16span(line, 0, f0), u16span(line, 0, f1)),
    }
}

/// Stops every search with an id below `id`.
#[tauri::command]
fn cancel_search(state: St<'_>, id: u64) {
    state.search_gen.fetch_max(id, SeqCst);
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchOpts {
    query: String,
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    /// Limit the search to this folder (absolute path inside the root)
    dir: Option<String>,
}

/// Starts a search and streams "search-results" / "search-done" events tagged with `id`.
/// Ids must increase; a newer search (or `cancel_search`) stops older ones.
#[tauri::command]
async fn search(app: AppHandle, state: St<'_>, id: u64, opts: SearchOpts) -> Result<(), String> {
    // async commands can run out of order: never let an older search displace a newer one
    if state.search_gen.fetch_max(id, SeqCst) > id {
        return Ok(());
    }
    let root = read(&state.root).clone().ok_or("No folder open")?;
    let search_root = opts.dir.map(PathBuf::from).unwrap_or_else(|| root.clone());
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!opts.case_sensitive)
        .fixed_strings(!opts.regex)
        .word(opts.whole_word)
        .line_terminator(Some(b'\n'))
        .build(&opts.query)
        .map_err(|e| e.to_string())?;
    let st = state.inner().clone();

    std::thread::spawn(move || {
        let start = Instant::now();
        let (tx, rx) = mpsc::channel::<SearchMatch>();
        let total = Arc::new(AtomicUsize::new(0));
        let truncated = Arc::new(AtomicBool::new(false));

        // Batches matches into events so the UI isn't flooded
        let app_em = app.clone();
        let emitter = std::thread::spawn(move || {
            let mut files = HashSet::new();
            let mut batch = Vec::new();
            let mut last = Instant::now();
            loop {
                let disconnected = match rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(m) => {
                        files.insert(m.path.clone());
                        batch.push(m);
                        false
                    }
                    Err(RecvTimeoutError::Timeout) => false,
                    Err(RecvTimeoutError::Disconnected) => true,
                };
                if !batch.is_empty()
                    && (disconnected || batch.len() >= 500 || last.elapsed() >= Duration::from_millis(60))
                {
                    let _ = app_em.emit("search-results", SearchBatch { id, matches: std::mem::take(&mut batch) });
                    last = Instant::now();
                }
                if disconnected {
                    break;
                }
            }
            files.len()
        });

        walker(&search_root, false).build_parallel().run(|| {
            let tx = tx.clone();
            let matcher = matcher.clone();
            let st = st.clone();
            let total = total.clone();
            let truncated = truncated.clone();
            let root = root.clone();
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(0))
                .line_number(true)
                .build();
            Box::new(move |r| {
                if st.search_gen.load(SeqCst) != id {
                    return WalkState::Quit;
                }
                let Ok(e) = r else { return WalkState::Continue };
                if !e.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let rel = norm(e.path().strip_prefix(&root).unwrap_or(e.path()));
                let mut stop = false;
                let _ = searcher.search_path(
                    &matcher,
                    e.path(),
                    Lossy(|lnum, line| {
                        if st.search_gen.load(SeqCst) != id {
                            stop = true;
                            return Ok(false);
                        }
                        if total.fetch_add(1, SeqCst) >= MAX_SEARCH_LINES {
                            truncated.store(true, SeqCst);
                            stop = true;
                            return Ok(false);
                        }
                        let line = line.trim_end_matches(['\r', '\n']);
                        let mut ranges = Vec::new();
                        let _ = matcher.find_iter(line.as_bytes(), |m| {
                            ranges.push((m.start(), m.end()));
                            ranges.len() < 50
                        });
                        if !ranges.is_empty() {
                            let _ = tx.send(make_match(&rel, lnum, line, &ranges));
                        }
                        Ok(true)
                    }),
                );
                if stop { WalkState::Quit } else { WalkState::Continue }
            })
        });
        drop(tx);
        let files = emitter.join().unwrap_or(0);
        let _ = app.emit(
            "search-done",
            SearchDone {
                id,
                total: total.load(SeqCst).min(MAX_SEARCH_LINES),
                files,
                truncated: truncated.load(SeqCst),
                ms: start.elapsed().as_millis() as u64,
            },
        );
    });
    Ok(())
}

// ---------------------------------------------------------------- app

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(Arc::new(AppState::default()))
        .setup(|app| {
            app.manage(store::Store::new(app.handle()));
            store::watch_settings(app.handle());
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
        .invoke_handler(tauri::generate_handler![
            initial_root,
            open_root,
            list_dir,
            read_file,
            fuzzy_find,
            paths_exist,
            search,
            cancel_search,
            git::git_status,
            git::git_diff,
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
        .expect("error while running codeview");
}
