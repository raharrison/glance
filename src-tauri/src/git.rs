//! Git integration by shelling out to the git CLI (no window flashes on Windows).
use std::path::Path;

use serde::Serialize;

use crate::external::command;
use crate::{decode_text, FileContent, MAX_TEXT_BYTES};

fn run_git_bytes(cwd: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let out = command("git")
        .arg("--no-optional-locks") // never touch .git/index, so our own watcher stays quiet
        .args(["-c", "core.quotepath=off"])
        // a folder being viewed may come from anywhere: its .git/config must not get to run a
        // program (an fsmonitor hook runs on every status / diff)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .current_dir(cwd)
        .output()
        .ok()?;
    out.status.success().then_some(out.stdout)
}

fn run_git(cwd: &Path, args: &[&str]) -> Option<String> {
    run_git_bytes(cwd, args).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Folder and file name of an absolute path (git runs in the folder).
fn split_path(path: &str) -> Option<(&Path, String)> {
    let p = Path::new(path);
    Some((p.parent()?, p.file_name()?.to_string_lossy().into_owned()))
}

/// Path of the file relative to the top of its repository, e.g. "src/main.rs".
fn repo_path(dir: &Path, name: &str) -> Option<String> {
    let prefix = run_git(dir, &["rev-parse", "--show-prefix"])?;
    Some(format!("{}{name}", prefix.trim_end_matches(['\r', '\n'])))
}

/// A revision from the page must not be taken for an option of the git command it is passed to.
fn valid_rev(rev: &str) -> bool {
    !rev.is_empty() && !rev.starts_with('-')
}

/// Run blocking git work off the async runtime (None if it panicked).
async fn spawn<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(f).await.ok()
}

#[derive(Serialize, Default)]
pub struct GitStatus {
    branch: Option<String>,
    /// Commit HEAD points at (None before the first commit)
    head: Option<String>,
    /// (absolute path, status letter): M modified, A added, U untracked, D deleted, R renamed, C conflict
    files: Vec<(String, char)>,
}

fn status_blocking(root: &str) -> GitStatus {
    let rootp = Path::new(root);
    // where the folder sits inside the repository ("" at the top, "sub/dir/" below it);
    // status paths are relative to the top, so strip this to get folder-relative paths.
    // Comparing relative paths avoids any trouble with drive letter case, junctions or subst drives.
    let Some(prefix) = run_git(rootp, &["rev-parse", "--show-prefix"]) else {
        return GitStatus::default();
    };
    let prefix = prefix.trim_end_matches(['\r', '\n']);
    let Some(out) = run_git(rootp, &["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]) else {
        return GitStatus::default();
    };

    let root_trim = root.trim_end_matches('/');
    let mut st = GitStatus {
        head: run_git(rootp, &["rev-parse", "-q", "--verify", "HEAD"]).map(|h| h.trim().to_string()),
        ..GitStatus::default()
    };
    let mut recs = out.split('\0');
    while let Some(r) = recs.next() {
        if let Some(b) = r.strip_prefix("## ") {
            let b = b.strip_prefix("No commits yet on ").unwrap_or(b);
            st.branch = Some(b.split("...").next().unwrap_or(b).trim().to_string());
            continue;
        }
        let (Some(xy), Some(rel)) = (r.get(..2), r.get(3..)) else { continue };
        if rel.is_empty() {
            continue;
        }
        let mut xy = xy.chars();
        let (x, y) = (xy.next().unwrap_or(' '), xy.next().unwrap_or(' '));
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            recs.next(); // the original path of a rename/copy
        }
        let code = match (x, y) {
            ('!', '!') => continue,
            ('?', '?') => 'U',
            _ if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') => 'C',
            _ if x == 'D' || y == 'D' => 'D',
            _ if x == 'A' => 'A',
            _ if x == 'R' => 'R',
            _ => 'M',
        };
        if let Some(sub) = rel.strip_prefix(prefix) {
            st.files.push((format!("{root_trim}/{sub}"), code));
        }
    }
    st
}

#[tauri::command]
pub async fn git_status(root: String) -> GitStatus {
    spawn(move || status_blocking(&root)).await.unwrap_or_default()
}

#[derive(Serialize)]
pub struct Hunk {
    kind: &'static str,
    start: u32,
    count: u32,
}

fn diff_blocking(path: &str) -> Vec<Hunk> {
    let p = Path::new(path);
    let (Some(dir), Some(name)) = (p.parent(), p.file_name()) else { return vec![] };
    let name = name.to_string_lossy();
    let args = ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "HEAD", "--", &name];
    let Some(out) = run_git(dir, &args) else {
        return vec![];
    };
    let parse = |s: &str| -> (u32, u32) {
        let mut it = s.splitn(2, ',');
        let a = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
        let b = it.next().map_or(1, |v| v.parse().unwrap_or(1));
        (a, b)
    };
    out.lines()
        .filter_map(|l| l.strip_prefix("@@ -"))
        .filter_map(|l| {
            let mut parts = l.split(' ');
            let (_, old_n) = parse(parts.next()?);
            let (new_s, new_n) = parse(parts.next()?.strip_prefix('+')?);
            Some(match (old_n, new_n) {
                (0, n) => Hunk { kind: "add", start: new_s, count: n },
                (_, 0) => Hunk { kind: "del", start: new_s, count: 0 },
                (_, n) => Hunk { kind: "mod", start: new_s, count: n },
            })
        })
        .collect()
}

#[tauri::command]
pub async fn git_diff(path: String) -> Vec<Hunk> {
    spawn(move || diff_blocking(&path)).await.unwrap_or_default()
}


// ---------------------------------------------------------------- file versions

/// The file at `rev`. `repo_path` (relative to the top of the repository) names the file as it was
/// called then; without it, the file's current name is used.
fn show_blocking(path: &str, rev: &str, repo_path: Option<&str>) -> Result<FileContent, String> {
    if !valid_rev(rev) {
        return Err(format!("bad revision: {rev}"));
    }
    let (dir, name) = split_path(path).ok_or("bad path")?;
    let spec = match repo_path {
        Some(rp) => format!("{rev}:{rp}"),
        None => format!("{rev}:./{name}"),
    };
    let size: u64 = run_git(dir, &["cat-file", "-s", &spec])
        .and_then(|s| s.trim().parse().ok())
        .ok_or_else(|| format!("{name} is not in {rev}"))?;
    if size > MAX_TEXT_BYTES {
        // not on disk to read a page at a time: shown as "too large"
        return Ok(FileContent::Large { size, binary: false });
    }
    let bytes = run_git_bytes(dir, &["cat-file", "blob", &spec]).ok_or_else(|| format!("could not read {spec}"))?;
    Ok(decode_text(bytes, size, false))
}

#[tauri::command]
pub async fn git_show(path: String, rev: String, repo_path: Option<String>) -> Result<FileContent, String> {
    spawn(move || show_blocking(&path, &rev, repo_path.as_deref())).await.unwrap_or_else(|| Err("git failed".into()))
}

// ---------------------------------------------------------------- history

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Commit {
    sha: String,
    author: String,
    /// Unix seconds
    time: i64,
    summary: String,
    /// The file's path in this commit, relative to the top of the repository
    path: String,
    /// The commit to compare with to see what this one changed in the file, and the file's path
    /// there (None for the first commit of the file)
    parent: Option<(String, String)>,
}

const LOG_MAX: &str = "500";
const LOG_FORMAT: &str = "--format=%x1e%H%x1f%an%x1f%at%x1f%P%x1f%s";

fn log_blocking(path: &str) -> Vec<Commit> {
    let Some((dir, name)) = split_path(path) else { return vec![] };
    let Some(current) = repo_path(dir, &name) else { return vec![] };
    let args = ["--literal-pathspecs", "log", "--follow", "-n", LOG_MAX, "--no-color", "--no-textconv", LOG_FORMAT, "--name-status", "--", &name];
    run_git(dir, &args).map_or_else(Vec::new, |out| parse_log(&out, &current))
}

/// Parse `git log --follow --name-status` in LOG_FORMAT, newest first. `current` is the file's
/// path now (relative to the top of the repository).
fn parse_log(out: &str, current: &str) -> Vec<Commit> {
    let mut list: Vec<Commit> = Vec::new();
    for rec in out.split('\x1e').filter(|r| !r.trim().is_empty()) {
        let mut lines = rec.lines();
        let Some(head) = lines.next() else { continue };
        let f: Vec<&str> = head.splitn(5, '\x1f').collect();
        let [sha, author, time, parents, summary] = f[..] else { continue };
        // the file's name just before the newer commit (or now): where a commit lists no file (a merge)
        let later = || list.last().map_or(current.to_string(), |c: &Commit| c.parent.as_ref().map_or(c.path.clone(), |p| p.1.clone()));
        // "M\tpath", "A\tpath" or "R087\told\tnew"
        let status: Option<Vec<&str>> = lines.rfind(|l| !l.is_empty()).map(|l| l.split('\t').collect());
        let (path, old) = match status.as_deref() {
            Some([st, old, new]) if st.starts_with(['R', 'C']) => (new.to_string(), Some(old.to_string())),
            Some([st, p]) if st.starts_with('A') => (p.to_string(), None),
            Some([_, p, ..]) => (p.to_string(), Some(p.to_string())),
            _ => (later(), Some(later())),
        };
        let first_parent = parents.split(' ').next().filter(|p| !p.is_empty());
        list.push(Commit {
            sha: sha.to_string(),
            author: author.to_string(),
            time: time.parse().unwrap_or(0),
            summary: summary.to_string(),
            path,
            parent: first_parent.zip(old).map(|(p, o)| (p.to_string(), o)),
        });
    }
    list
}

#[tauri::command]
pub async fn git_log(path: String) -> Vec<Commit> {
    spawn(move || log_blocking(&path)).await.unwrap_or_default()
}

// ---------------------------------------------------------------- blame

#[derive(Serialize, Default, Debug)]
pub struct Blame {
    commits: Vec<Commit>,
    /// Index into `commits` for each line of the file
    lines: Vec<u32>,
}

/// Who last changed each line: of the file on disk, or of the file at `rev` (named `repo_path` there).
fn blame_blocking(path: &str, rev: Option<&str>, repo_path: Option<&str>) -> Option<Blame> {
    if rev.is_some_and(|r| !valid_rev(r)) {
        return None;
    }
    let (dir, name) = split_path(path)?;
    let target = match repo_path {
        // blame takes a path relative to the folder git runs in
        Some(rp) => format!("{}{rp}", run_git(dir, &["rev-parse", "--show-cdup"])?.trim_end_matches(['\r', '\n'])),
        None => name,
    };
    // textconv filters are programs named by the repository's config: not run for a viewer
    let mut args = vec!["blame", "--porcelain", "--no-textconv"];
    args.extend(rev);
    args.extend(["--", &target]);
    run_git(dir, &args).map(|out| parse_blame(&out))
}

/// Parse `git blame --porcelain`: a header line per group of lines ("<sha> <orig> <final> [<count>]"),
/// the commit's details the first time it appears, then each line's text after a tab.
fn parse_blame(out: &str) -> Blame {
    let mut b = Blame::default();
    let mut index = std::collections::HashMap::<&str, u32>::new();
    let mut cur: Option<usize> = None;
    for l in out.lines().filter(|l| !l.starts_with('\t')) {
        let (key, rest) = l.split_once(' ').unwrap_or((l, ""));
        if key.len() == 40 && key.bytes().all(|c| c.is_ascii_hexdigit()) {
            let i = *index.entry(key).or_insert_with(|| {
                b.commits.push(Commit { sha: key.to_string(), ..Commit::default() });
                (b.commits.len() - 1) as u32
            });
            cur = Some(i as usize);
            let line: usize = rest.split(' ').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
            if line > 0 {
                if b.lines.len() < line {
                    b.lines.resize(line, 0);
                }
                b.lines[line - 1] = i;
            }
            continue;
        }
        let Some(c) = cur.map(|i| &mut b.commits[i]) else { continue };
        match key {
            "author" => c.author = rest.to_string(),
            "author-time" => c.time = rest.parse().unwrap_or(0),
            "summary" => c.summary = rest.to_string(),
            "filename" => c.path = rest.to_string(),
            "previous" => c.parent = rest.split_once(' ').map(|(sha, p)| (sha.to_string(), p.to_string())),
            _ => {}
        }
    }
    b
}

#[tauri::command]
pub async fn git_blame(path: String, rev: Option<String>, repo_path: Option<String>) -> Option<Blame> {
    spawn(move || blame_blocking(&path, rev.as_deref(), repo_path.as_deref())).await.flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const C: &str = "cccccccccccccccccccccccccccccccccccccccc";

    fn rec(sha: &str, parents: &str, summary: &str, status: &str) -> String {
        format!("\x1e{sha}\x1fAda\x1f1700000000\x1f{parents}\x1f{summary}\n\n{status}\n")
    }

    #[test]
    fn log_follows_renames() {
        let out = [
            rec(C, B, "edit", "M\tsrc/new.rs"),
            rec(B, A, "rename", "R090\tsrc/old.rs\tsrc/new.rs"),
            rec(A, "", "add", "A\tsrc/old.rs"),
        ]
        .concat();
        let log = parse_log(&out, "src/new.rs");
        assert_eq!(log.len(), 3);
        assert_eq!((log[0].path.as_str(), log[0].parent.clone()), ("src/new.rs", Some((B.into(), "src/new.rs".into()))));
        assert_eq!((log[1].path.as_str(), log[1].parent.clone()), ("src/new.rs", Some((A.into(), "src/old.rs".into()))));
        assert_eq!((log[2].path.as_str(), log[2].parent.clone()), ("src/old.rs", None));
        assert_eq!((log[2].author.as_str(), log[2].time, log[2].summary.as_str()), ("Ada", 1700000000, "add"));
    }

    #[test]
    fn log_merge_takes_the_name_before_the_newer_commit() {
        // a merge lists no file: its path comes from the commit after it
        let out = [rec(C, B, "rename", "R100\told.rs\tnew.rs"), rec(B, &format!("{A} {C}"), "merge", "")].concat();
        let log = parse_log(&out, "new.rs");
        assert_eq!(log[1].path, "old.rs");
        assert_eq!(log[1].parent, Some((A.into(), "old.rs".into())), "first parent");
    }

    #[test]
    fn log_summary_keeps_separators_of_its_own() {
        let log = parse_log(&rec(A, "", "fix: a\x1fb", "A\tf"), "f");
        assert_eq!(log[0].summary, "fix: a\x1fb");
    }

    #[test]
    fn blame_maps_lines_to_commits() {
        let out = format!(
            "{A} 1 1 2\nauthor Ada\nauthor-time 1700000000\nsummary first\nfilename f.rs\n\tline one\n\
             {A} 2 2\n\tline two\n\
             {B} 3 3 1\nauthor Bob Smith\nauthor-time 1700000100\nsummary second one\n\
             previous {A} dir/f with space.rs\nfilename f.rs\n\tline three\n"
        );
        let b = parse_blame(&out);
        assert_eq!(b.lines, vec![0, 0, 1]);
        assert_eq!(b.commits.len(), 2);
        let (a, bb) = (&b.commits[0], &b.commits[1]);
        assert_eq!((a.author.as_str(), a.summary.as_str(), a.path.as_str(), &a.parent), ("Ada", "first", "f.rs", &None));
        assert_eq!((bb.author.as_str(), bb.time), ("Bob Smith", 1700000100));
        assert_eq!(bb.parent, Some((A.into(), "dir/f with space.rs".into())));
    }

    #[test]
    fn revisions_are_not_options() {
        assert!(valid_rev("HEAD"));
        assert!(valid_rev(A));
        assert!(valid_rev("HEAD~1"));
        assert!(!valid_rev(""));
        assert!(!valid_rev("--output=x"));
        assert!(!valid_rev("-p"));
    }

    #[test]
    fn blame_ignores_line_text_that_looks_like_a_header() {
        let out = format!("{A} 1 1 1\nauthor Ada\nsummary s\nfilename f\n\t{B} 9 9 9\n");
        let b = parse_blame(&out);
        assert_eq!(b.commits.len(), 1);
        assert_eq!(b.lines, vec![0]);
    }
}
