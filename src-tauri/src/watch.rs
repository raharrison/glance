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

#[derive(Serialize, Clone, Debug, PartialEq)]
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

/// What a burst of watcher events under `root` means for the UI: the files and folders that changed
/// (not ignored ones, nor anything inside `.git`), whether the tree needs listing again and whether
/// git status may have changed. None when nothing the UI shows was touched.
fn triage(batch: Vec<notify::Result<notify::Event>>, root: &Path, ignores: &mut Ignores) -> Option<FsChanged> {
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
            let Ok(rel) = p.strip_prefix(root) else { continue };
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
    (!paths.is_empty() || git).then(|| FsChanged { paths: paths.into_iter().collect(), structure, git, rescan })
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

            let Some(changed) = triage(batch, &root, &mut ignores) else { continue };
            if changed.structure {
                if last_index.is_some_and(|t| t.elapsed() < INDEX_GAP) {
                    index_held = true;
                } else {
                    index_held = false;
                    index(&mut last_index);
                }
            }
            let _ = app.emit("fs-changed", changed);
        }
    });
    Some(w)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;
    use notify::event::{CreateKind, DataChange, AccessKind, Flag};
    use notify::Event;

    fn ignores(d: &TempDir) -> Ignores {
        Ignores { root: d.path().to_path_buf(), cache: HashMap::new() }
    }

    fn ev(kind: EventKind, paths: &[PathBuf]) -> notify::Result<Event> {
        let mut e = Event::new(kind);
        for p in paths {
            e = e.add_path(p.clone());
        }
        Ok(e)
    }

    const MODIFY: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));
    const CREATE: EventKind = EventKind::Create(CreateKind::File);

    #[test]
    fn gitignore_rules_from_every_folder() {
        let d = TempDir::new("ign");
        d.write(".gitignore", "*.log\nbuild/\n!keep.log\n");
        d.write("sub/.gitignore", "local.txt\n");
        d.write(".git/info/exclude", "secret.txt\n");
        let mut ig = ignores(&d);
        assert!(ig.is_ignored(&d.join("a.log"), false));
        assert!(!ig.is_ignored(&d.join("keep.log"), false));
        assert!(ig.is_ignored(&d.join("build"), true));
        // inside an ignored folder: ignored, whatever the file
        assert!(ig.is_ignored(&d.join("build/x/y.txt"), false));
        assert!(ig.is_ignored(&d.join("sub/local.txt"), false));
        assert!(!ig.is_ignored(&d.join("local.txt"), false));
        assert!(ig.is_ignored(&d.join("secret.txt"), false));
        assert!(!ig.is_ignored(&d.join("src/main.rs"), false));
        // outside the root: never ignored (and no panic)
        assert!(!ig.is_ignored(Path::new("C:/elsewhere/a.log"), false));
    }

    #[test]
    fn edited_gitignore_rules_are_read_again() {
        let d = TempDir::new("ign2");
        d.write(".gitignore", "*.tmp\n");
        let mut ig = ignores(&d);
        assert!(ig.is_ignored(&d.join("a.tmp"), false));
        let gi = d.write(".gitignore", "*.bak\n");
        assert!(ig.is_ignored(&d.join("a.tmp"), false)); // cached
        ig.invalidate(&gi);
        assert!(!ig.is_ignored(&d.join("a.tmp"), false));
        assert!(ig.is_ignored(&d.join("a.bak"), false));
    }

    #[test]
    fn what_a_burst_of_events_means() {
        let d = TempDir::new("triage");
        d.write(".gitignore", "out/\n");
        d.write("a.txt", "");
        let mut ig = ignores(&d);
        let mut run = |batch: Vec<notify::Result<Event>>| triage(batch, d.path(), &mut ig);

        // an edit: the file, git may have changed, the tree is the same
        let c = run(vec![ev(MODIFY, &[d.join("a.txt")])]).unwrap();
        assert_eq!((c.paths, c.structure, c.git, c.rescan), (vec![d.s("a.txt")], false, true, false));
        // a new file: the tree too; repeated events give the path once
        let c = run(vec![ev(CREATE, &[d.join("new.txt")]), ev(MODIFY, &[d.join("new.txt")])]).unwrap();
        assert_eq!((c.paths, c.structure), (vec![d.s("new.txt")], true));
        // git's own files: only the ones that change status count, and they name no path
        let c = run(vec![ev(MODIFY, &[d.join(".git/index")])]).unwrap();
        assert_eq!((c.paths.len(), c.git, c.structure), (0, true, false));
        assert!(run(vec![ev(MODIFY, &[d.join(".git/objects/ab/cdef")])]).is_none());
        assert!(run(vec![ev(MODIFY, &[d.join(".git/refs/heads/main")])]).unwrap().git);
        // ignored files, nested repositories, reads and paths elsewhere: nothing to tell
        assert!(run(vec![ev(MODIFY, &[d.join("out/build.o")])]).is_none());
        assert!(run(vec![ev(MODIFY, &[d.join("vendor/lib/.git/index")])]).is_none());
        assert!(run(vec![ev(EventKind::Access(AccessKind::Any), &[d.join("a.txt")])]).is_none());
        assert!(run(vec![ev(MODIFY, &[PathBuf::from("C:/elsewhere/x")])]).is_none());
        assert!(run(vec![Err(notify::Error::generic("lost"))]).is_none());
        // lost events: anything may have changed
        let c = run(vec![Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan))]).unwrap();
        assert!(c.rescan && c.structure && c.git);
    }
}
