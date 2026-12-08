//! Persistent storage as JSON files:
//! - `settings.json` (user preferences) in the roaming config folder,
//! - `state.json` (recent folders, layout) and `sessions/*.json` (one per folder: open tabs,
//!   expanded folders, ...) in the local data folder.
//!
//! The frontend owns the shape of the data; this module only reads and writes files, safely:
//! a write goes to a temp file that is then renamed over the old one, so a crash never leaves
//! half a file behind.

use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};

pub struct Store {
    config_dir: PathBuf,
    data_dir: PathBuf,
    /// Serialises writes (they share temp file names)
    write: Mutex<()>,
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
        if let Some(dir) = std::env::var_os("CODEVIEW_DATA_DIR") {
            let dir = PathBuf::from(dir);
            return Store { config_dir: dir.clone(), data_dir: dir, write: Mutex::new(()) };
        }
        let p = app.path();
        let fallback = std::env::temp_dir().join("codeview");
        Store {
            config_dir: p.app_config_dir().unwrap_or_else(|_| fallback.clone()),
            data_dir: p.app_local_data_dir().unwrap_or(fallback),
            write: Mutex::new(()),
        }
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

    fn write_json(&self, path: &Path, v: &Value) -> Result<(), String> {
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
        fs::rename(&tmp, path).map_err(err)
    }
}

/// FNV-1a: a hash that stays the same across Rust versions (file names depend on it).
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3))
}

/// Read a JSON object. A missing file is an empty object; a corrupt one is moved aside
/// (so the next save doesn't destroy what the user may want to recover) and reported.
fn read_object(path: &Path, warnings: &mut Vec<String>) -> Value {
    let empty = Value::Object(Map::new());
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == ErrorKind::NotFound => return empty,
        Err(e) => {
            warnings.push(format!("Could not read {}: {e}", path.display()));
            return empty;
        }
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(v @ Value::Object(_)) => v,
        _ => {
            let bad = path.with_extension("json.bad");
            let _ = fs::rename(path, &bad);
            warnings.push(format!("{} was not valid JSON; it was moved to {}", path.display(), bad.display()));
            empty
        }
    }
}

#[tauri::command]
pub fn store_load(store: State<'_, Store>) -> Loaded {
    let mut warnings = Vec::new();
    let settings = read_object(&store.file(StoreFile::Settings), &mut warnings);
    let state = read_object(&store.file(StoreFile::State), &mut warnings);
    Loaded { settings, state, warnings }
}

/// Path of a store file, for opening it in an editor. A missing file is created as `{}` first.
#[tauri::command]
pub async fn store_file_path(store: State<'_, Store>, file: StoreFile) -> Result<String, String> {
    let path = store.file(file);
    if !path.exists() {
        store.write_json(&path, &Value::Object(Map::new()))?;
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn store_save(store: State<'_, Store>, file: StoreFile, value: Value) -> Result<(), String> {
    store.write_json(&store.file(file), &value)
}

#[tauri::command]
pub async fn session_load(store: State<'_, Store>, root: String) -> Result<Option<Value>, String> {
    let mut warnings = Vec::new();
    let path = store.session_file(&root);
    if !path.exists() {
        return Ok(None);
    }
    let v = read_object(&path, &mut warnings);
    match warnings.pop() {
        Some(w) => Err(w),
        None => Ok(Some(v)),
    }
}

#[tauri::command]
pub async fn session_save(store: State<'_, Store>, root: String, value: Value) -> Result<(), String> {
    store.write_json(&store.session_file(&root), &value)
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
