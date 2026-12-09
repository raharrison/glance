//! Recursive file watcher: debounces filesystem events and tells the UI what changed.
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use notify::event::ModifyKind;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::{norm, spawn_index, AppState};

#[derive(Serialize, Clone)]
struct FsChanged {
    /// Absolute paths (forward slashes) of changed, non-ignored files/dirs
    paths: Vec<String>,
    /// Something was created, removed or renamed (tree + index need refreshing)
    structure: bool,
    /// Git status may have changed
    git: bool,
    /// Events were lost (watcher buffer overflow): anything may have changed
    rescan: bool,
}

/// `.gitignore` rules of every folder from the root down, loaded lazily, so
/// changes in ignored folders (build output, node_modules, ...) stay quiet.
struct Ignores {
    root: PathBuf,
    cache: HashMap<PathBuf, Gitignore>,
}

impl Ignores {
    fn rules(&mut self, dir: &Path) -> &Gitignore {
        self.cache.entry(dir.to_path_buf()).or_insert_with(|| {
            let mut b = GitignoreBuilder::new(dir);
            let _ = b.add(dir.join(".gitignore"));
            if dir == self.root {
                let _ = b.add(dir.join(".git/info/exclude"));
            }
            b.build().unwrap_or_else(|_| Gitignore::empty())
        })
    }

    /// Checks the rules of each folder from the root down. Stops at the first
    /// ignore match: like git, nothing inside an ignored folder can be re-included.
    fn is_ignored(&mut self, path: &Path, is_dir: bool) -> bool {
        let Ok(rel) = path.strip_prefix(&self.root) else { return false };
        let mut dir = self.root.clone();
        let mut comps = rel.components().peekable();
        while let Some(c) = comps.next() {
            // relative paths only: the matcher panics on paths outside its folder
            let Ok(sub) = path.strip_prefix(&dir) else { return false };
            if self.rules(&dir).matched_path_or_any_parents(sub, is_dir).is_ignore() {
                return true;
            }
            if comps.peek().is_none() {
                break;
            }
            dir.push(c);
        }
        false
    }

    /// Forget cached rules when a .gitignore changes.
    fn invalidate(&mut self, path: &Path) {
        if path.file_name().is_some_and(|n| n == ".gitignore") {
            if let Some(dir) = path.parent() {
                self.cache.remove(dir);
            }
        }
    }
}

/// Shortest time between two rebuilds of the file index after changes
const INDEX_GAP: Duration = Duration::from_secs(3);

pub fn start(app: AppHandle, st: Arc<AppState>, root: PathBuf, gen: u64) -> Option<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut w = notify::recommended_watcher(tx).ok()?;
    w.watch(&root, RecursiveMode::Recursive).ok()?;

    std::thread::spawn(move || {
        let mut ignores = Ignores { root: root.clone(), cache: HashMap::new() };
        // The file index (a walk of the whole folder) is rebuilt at most once per INDEX_GAP: during a
        // long burst of changes (a build, a checkout) a change is held back and done after the gap.
        let mut last_index: Option<Instant> = None;
        let mut index_held = false;
        let index = |last: &mut Option<Instant>| {
            if st.root_gen.load(SeqCst) == gen {
                spawn_index(app.clone(), st.clone(), root.clone(), gen);
            }
            *last = Some(Instant::now());
        };
        loop {
            let first = if index_held {
                let due = last_index.map_or(Duration::ZERO, |t| INDEX_GAP.saturating_sub(t.elapsed()));
                match rx.recv_timeout(due) {
                    Ok(e) => e,
                    Err(RecvTimeoutError::Timeout) => {
                        index_held = false;
                        index(&mut last_index);
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            } else {
                match rx.recv() {
                    Ok(e) => e,
                    Err(_) => return,
                }
            };
            // collect a burst of events until things go quiet for 150 ms (max 1 s)
            let mut batch = vec![first];
            let start = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(150)) {
                    Ok(e) => {
                        batch.push(e);
                        if start.elapsed() > Duration::from_secs(1) {
                            break;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            if st.root_gen.load(SeqCst) != gen {
                return;
            }

            let mut paths = BTreeSet::new();
            let mut structure = false;
            let mut git = false;
            let mut rescan = false;
            for ev in batch.into_iter().flatten() {
                if ev.need_rescan() {
                    rescan = true;
                    structure = true;
                    git = true;
                }
                if matches!(ev.kind, EventKind::Access(_)) {
                    continue;
                }
                let structural = matches!(
                    ev.kind,
                    EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) | EventKind::Any
                );
                for p in &ev.paths {
                    let Ok(rel) = p.strip_prefix(&root) else { continue };
                    let rel_s = norm(rel);
                    if rel_s == ".git" || rel_s.starts_with(".git/") {
                        if rel_s == ".git/index" || rel_s == ".git/HEAD" || rel_s.starts_with(".git/refs/") {
                            git = true;
                        }
                        continue;
                    }
                    if rel.components().any(|c| c.as_os_str() == ".git") {
                        continue; // nested repositories
                    }
                    ignores.invalidate(p);
                    if ignores.is_ignored(p, p.is_dir()) {
                        continue;
                    }
                    paths.insert(norm(p));
                    git = true;
                    if structural {
                        structure = true;
                    }
                }
            }
            if paths.is_empty() && !git {
                continue;
            }
            if structure {
                if last_index.is_some_and(|t| t.elapsed() < INDEX_GAP) {
                    index_held = true;
                } else {
                    index_held = false;
                    index(&mut last_index);
                }
            }
            let _ = app.emit("fs-changed", FsChanged { paths: paths.into_iter().collect(), structure, git, rescan });
        }
    });
    Some(w)
}
