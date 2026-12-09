//! Persistent storage as JSON files:
//! - `settings.json` (user preferences) in the roaming config folder,
//! - `state.json` (recent folders, layout) and `sessions/*.json` (one per folder: open tabs,
//!   expanded folders, ...) in the local data folder.
//!
//! The frontend owns the shape of the data; this module only reads and writes files, safely:
//! a write goes to a temp file that is then renamed over the old one, so a crash never leaves
//! half a file behind.
//!
//! `settings.json` is also watched: when it is edited outside the app, the new contents are
//! sent to the frontend (`settings-changed`), or an error while it is not valid JSON.

use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct Store {
    config_dir: PathBuf,
    data_dir: PathBuf,
    /// Serialises writes (they share temp file names)
    write: Mutex<()>,
    /// settings.json as the app last read or wrote it: a change to anything else came from outside
    settings_text: Mutex<Option<String>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum StoreFile {
    Settings,
    State,
}

#[derive(Serialize)]
pub struct Loaded {
    settings: Value,
    state: Value,
    /// Problems worth telling the user about (unreadable or corrupt files)
    warnings: Vec<String>,
}

impl Store {
    pub fn new(app: &AppHandle) -> Self {
        // keeps test and development runs away from the real settings
        if let Some(dir) = std::env::var_os("GLANCE_DATA_DIR") {
            let dir = PathBuf::from(dir);
            return Store::with_dirs(dir.clone(), dir);
        }
        let p = app.path();
        let fallback = std::env::temp_dir().join("glance");
        Store::with_dirs(p.app_config_dir().unwrap_or_else(|_| fallback.clone()), p.app_local_data_dir().unwrap_or(fallback))
    }

    fn with_dirs(config_dir: PathBuf, data_dir: PathBuf) -> Self {
        Store { config_dir, data_dir, write: Mutex::new(()), settings_text: Mutex::new(None), watcher: Mutex::new(None) }
    }

    fn note_settings_text(&self, text: Option<String>) {
        *self.settings_text.lock().unwrap_or_else(|e| e.into_inner()) = text;
    }

    fn file(&self, f: StoreFile) -> PathBuf {
        match f {
            StoreFile::Settings => self.config_dir.join("settings.json"),
            StoreFile::State => self.data_dir.join("state.json"),
        }
    }

    /// `sessions/<folder name>-<hash of the path>.json`. On Windows the path is compared
    /// without case, so `C:\Proj` and `c:\proj` share a session.
    fn session_file(&self, root: &str) -> PathBuf {
        let key = if cfg!(windows) { root.to_lowercase() } else { root.to_string() };
        let name: String = Path::new(root)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "root".into())
            .chars()
            .filter(|c| c.is_alphanumeric() || "-_.".contains(*c))
            .take(40)
            .collect();
        self.data_dir.join("sessions").join(format!("{name}-{:016x}.json", fnv1a(key.as_bytes())))
    }

    /// Writes `v` and returns the text written.
    fn write_json(&self, path: &Path, v: &Value) -> Result<String, String> {
        let _g = self.write.lock().unwrap_or_else(|e| e.into_inner());
        let err = |e: std::io::Error| format!("Could not save {}: {e}", path.display());
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(err)?;
        }
        let tmp = path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
        let mut f = fs::File::create(&tmp).map_err(err)?;
        f.write_all(text.as_bytes()).map_err(err)?;
        f.sync_all().map_err(err)?;
        drop(f);
        rename_retrying(&tmp, path).map_err(err)?;
        Ok(text)
    }
}

/// `fs::rename`, tried a few times: on Windows replacing a file fails while another program (a virus
/// scanner, an editor or the settings watcher reading it) has it open for a moment.
fn rename_retrying(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Err(e) if e.kind() == ErrorKind::PermissionDenied && attempt < 4 => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            r => return r,
        }
    }
}

/// FNV-1a: a hash that stays the same across Rust versions (file names depend on it).
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3))
}

/// Read a JSON object. A missing file is an empty object; a corrupt one is moved aside
/// (so the next save doesn't destroy what the user may want to recover) and reported.
fn read_object(path: &Path, warnings: &mut Vec<String>) -> (Value, Option<String>) {
    let empty = Value::Object(Map::new());
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == ErrorKind::NotFound => return (empty, None),
        Err(e) => {
            warnings.push(format!("Could not read {}: {e}", path.display()));
            return (empty, None);
        }
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(v @ Value::Object(_)) => (v, Some(text)),
        _ => {
            let bad = path.with_extension("json.bad");
            let _ = fs::rename(path, &bad);
            warnings.push(format!("{} was not valid JSON; it was moved to {}", path.display(), bad.display()));
            (empty, None)
        }
    }
}

impl Store {
    fn load(&self) -> Loaded {
        let mut warnings = Vec::new();
        let (settings, text) = read_object(&self.file(StoreFile::Settings), &mut warnings);
        self.note_settings_text(text);
        let (state, _) = read_object(&self.file(StoreFile::State), &mut warnings);
        Loaded { settings, state, warnings }
    }

    /// A script that hands settings and state to the page before any of its own code runs
    /// (`window.__GLANCE_STORE__`, read by src/store.ts), so the first frame already has them.
    pub fn boot_script(&self) -> String {
        let json = serde_json::to_string(&self.load()).unwrap_or_else(|_| "null".into());
        format!("window.__GLANCE_STORE__ = {json};")
    }
}

/// Settings and state as they are on disk now (after a reload of the page: the injected copy is old).
/// Async so the file reads stay off the main thread (sync commands run there).
#[tauri::command]
pub async fn store_load(store: State<'_, Store>) -> Result<Loaded, String> {
    Ok(store.load())
}

/// Path of a store file, for opening it in an editor. A missing file is created as `{}` first.
#[tauri::command]
pub async fn store_file_path(store: State<'_, Store>, file: StoreFile) -> Result<String, String> {
    let path = store.file(file);
    if !path.exists() {
        let text = store.write_json(&path, &Value::Object(Map::new()))?;
        if matches!(file, StoreFile::Settings) {
            store.note_settings_text(Some(text));
        }
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn store_save(store: State<'_, Store>, file: StoreFile, value: Value) -> Result<(), String> {
    let text = store.write_json(&store.file(file), &value)?;
    if matches!(file, StoreFile::Settings) {
        store.note_settings_text(Some(text));
    }
    Ok(())
}

#[tauri::command]
pub async fn session_load(store: State<'_, Store>, root: String) -> Result<Option<Value>, String> {
    let mut warnings = Vec::new();
    let path = store.session_file(&root);
    if !path.exists() {
        return Ok(None);
    }
    let (v, _) = read_object(&path, &mut warnings);
    match warnings.pop() {
        Some(w) => Err(w),
        None => Ok(Some(v)),
    }
}

#[tauri::command]
pub async fn session_save(store: State<'_, Store>, root: String, value: Value) -> Result<(), String> {
    store.write_json(&store.session_file(&root), &value).map(|_| ())
}

#[tauri::command]
pub async fn session_delete(store: State<'_, Store>, root: String) -> Result<(), String> {
    match fs::remove_file(store.session_file(&root)) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// The frontend calls this once it has saved everything after a "close-requested" event.
#[tauri::command]
pub fn close_window(window: tauri::Window) {
    let _ = window.destroy();
}

// ------------------------------------------------------------------ settings.json watcher

#[derive(Serialize, Clone)]
struct SettingsChanged {
    /// The new settings (an empty object when the file was deleted)
    value: Option<Value>,
    /// Set instead of `value` while the file is not a valid JSON object
    error: Option<String>,
}

/// The text of a file: `Some(None)` if it doesn't exist, `None` if it can't be read. Some editors
/// keep the file locked for a moment while saving, so a failed read is retried a few times.
fn read_settled(path: &Path) -> Option<Option<String>> {
    for attempt in 0..5 {
        match fs::read_to_string(path) {
            Ok(t) => return Some(Some(t)),
            Err(e) if e.kind() == ErrorKind::NotFound => return Some(None),
            Err(_) if attempt < 4 => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => {}
        }
    }
    None
}

/// What to tell the page about settings.json now holding `text` (None: the file was deleted).
fn settings_message(text: Option<&str>) -> SettingsChanged {
    match text.map(serde_json::from_str::<Value>) {
        None => SettingsChanged { value: Some(Value::Object(Map::new())), error: None },
        Some(Ok(v @ Value::Object(_))) => SettingsChanged { value: Some(v), error: None },
        Some(Ok(_)) => SettingsChanged { value: None, error: Some("settings.json must contain a JSON object".into()) },
        Some(Err(e)) => SettingsChanged { value: None, error: Some(format!("settings.json is not valid JSON: {e}")) },
    }
}

/// Watch the folder of settings.json and report edits made outside the app.
pub fn watch_settings(app: &AppHandle) {
    let store = app.state::<Store>();
    let path = store.file(StoreFile::Settings);
    let _ = fs::create_dir_all(&store.config_dir);
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let Ok(mut w) = notify::recommended_watcher(tx) else { return };
    if w.watch(&store.config_dir, RecursiveMode::NonRecursive).is_err() {
        return;
    }
    *store.watcher.lock().unwrap_or_else(|e| e.into_inner()) = Some(w);
    let app = app.clone();
    std::thread::spawn(move || {
        let name = path.file_name().map(|n| n.to_os_string());
        let touches = |ev: &notify::Result<notify::Event>| {
            ev.as_ref().is_ok_and(|e| e.paths.iter().any(|p| p.file_name().map(|n| n.to_os_string()) == name))
        };
        loop {
            // wait for an event on settings.json, then let a burst of them (editors save in steps) settle
            match rx.recv() {
                Ok(ev) if touches(&ev) => {}
                Ok(_) => continue,
                Err(_) => return,
            }
            loop {
                match rx.recv_timeout(Duration::from_millis(200)) {
                    Ok(_) => continue,
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            let store = app.state::<Store>();
            let Some(text) = read_settled(&path) else { continue };
            {
                let mut last = store.settings_text.lock().unwrap_or_else(|e| e.into_inner());
                if *last == text {
                    continue; // the app's own write, or no real change
                }
                *last = text.clone();
            }
            let _ = app.emit("settings-changed", settings_message(text.as_deref()));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn store(d: &TempDir) -> Store {
        Store::with_dirs(d.join("config"), d.join("data"))
    }

    #[test]
    fn fnv1a_is_the_standard_hash() {
        assert_eq!(fnv1a(b""), 0xcbf29ce484222325);
        assert_eq!(fnv1a(b"a"), 0xaf63dc4c8601ec8c);
        assert_eq!(fnv1a(b"foobar"), 0x85944171f73967e8);
    }

    #[test]
    fn session_files_are_named_by_folder_and_hash() {
        let d = TempDir::new("store");
        let s = store(&d);
        let f = s.session_file("C:/Users/x/My Project!");
        let name = f.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("MyProject-") && name.ends_with(".json"), "{name}");
        assert_eq!(f.parent().unwrap(), d.join("data").join("sessions"));
        // the same folder in another case shares the file on Windows (whose file names ignore case);
        // another folder does not
        let lower = |p: PathBuf| p.to_string_lossy().to_lowercase();
        assert_eq!(lower(s.session_file("c:/users/x/my project!")) == lower(f.clone()), cfg!(windows));
        assert_ne!(s.session_file("C:/Users/y/My Project!"), f);
        // drive roots and long names
        let drive = if cfg!(windows) { "C:/" } else { "/" };
        assert!(s.session_file(drive).file_name().unwrap().to_string_lossy().starts_with("root-"));
        let long = s.session_file(&format!("C:/{}", "n".repeat(100)));
        assert!(long.file_name().unwrap().len() < 70);
    }

    #[test]
    fn writes_are_whole_and_read_back() {
        let d = TempDir::new("write");
        let s = store(&d);
        let path = s.file(StoreFile::State);
        let v = serde_json::json!({ "recentRoots": ["C:/a"], "n": 1 });
        let text = s.write_json(&path, &v).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), v);
        assert!(!path.with_extension("json.tmp").exists());
        let mut warnings = Vec::new();
        assert_eq!(read_object(&path, &mut warnings).0, v);
        assert!(warnings.is_empty());
    }

    #[test]
    fn missing_files_are_empty_and_corrupt_ones_moved_aside() {
        let d = TempDir::new("corrupt");
        let mut warnings = Vec::new();
        let (v, text) = read_object(&d.join("none.json"), &mut warnings);
        assert_eq!((v, text, warnings.len()), (serde_json::json!({}), None, 0));
        for (name, body) in [("bad.json", "{ not json"), ("array.json", "[1, 2]")] {
            let p = d.write(name, body);
            let (v, _) = read_object(&p, &mut warnings);
            assert_eq!(v, serde_json::json!({}));
            assert!(!p.exists());
            assert_eq!(std::fs::read_to_string(p.with_extension("json.bad")).unwrap(), body);
        }
        assert_eq!(warnings.len(), 2);
        assert!(warnings[0].contains("was not valid JSON"));
    }

    #[test]
    fn load_and_boot_script() {
        let d = TempDir::new("load");
        let s = store(&d);
        s.write_json(&s.file(StoreFile::Settings), &serde_json::json!({ "ui.theme": "midnight", "x": "</script>" })).unwrap();
        d.write("data/state.json", "{oops");
        let loaded = s.load();
        assert_eq!(loaded.settings["ui.theme"], "midnight");
        assert_eq!(loaded.state, serde_json::json!({}));
        assert_eq!(loaded.warnings.len(), 1);
        // the app's own copy of settings.json is noted, so its own writes are not taken for outside edits
        assert!(s.settings_text.lock().unwrap().as_deref().unwrap().contains("midnight"));
        let script = s.boot_script();
        let json = script.strip_prefix("window.__GLANCE_STORE__ = ").unwrap().strip_suffix(';').unwrap();
        let v: Value = serde_json::from_str(json).unwrap();
        assert_eq!(v["settings"]["x"], "</script>");
    }

    #[test]
    fn settings_edited_outside_the_app() {
        let m = settings_message(Some(r#"{"editor.fontSize": 14}"#));
        assert_eq!((m.value, m.error), (Some(serde_json::json!({"editor.fontSize": 14})), None));
        // deleted: back to defaults
        let m = settings_message(None);
        assert_eq!(m.value, Some(serde_json::json!({})));
        let m = settings_message(Some("[1]"));
        assert_eq!((m.value, m.error.as_deref()), (None, Some("settings.json must contain a JSON object")));
        let m = settings_message(Some("{,"));
        assert!(m.value.is_none() && m.error.unwrap().starts_with("settings.json is not valid JSON"));
    }
}
