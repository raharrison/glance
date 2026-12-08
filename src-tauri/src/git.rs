//! Git integration by shelling out to the git CLI (no window flashes on Windows).
use std::path::Path;

use serde::Serialize;

use crate::external::command;

fn run_git(cwd: &Path, args: &[&str]) -> Option<String> {
    let out = command("git")
        .arg("--no-optional-locks") // never touch .git/index, so our own watcher stays quiet
        .args(["-c", "core.quotepath=off"])
        .args(args)
        .current_dir(cwd)
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

#[derive(Serialize, Default)]
pub struct GitStatus {
    branch: Option<String>,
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
    let mut st = GitStatus::default();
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
    tauri::async_runtime::spawn_blocking(move || status_blocking(&root)).await.unwrap_or_default()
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
    tauri::async_runtime::spawn_blocking(move || diff_blocking(&path)).await.unwrap_or_default()
}

