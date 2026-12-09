//! Helpers for the unit tests: scratch folders on disk and running git in them.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

/// A folder under the system temp folder, deleted when dropped.
pub struct TempDir(PathBuf);

impl TempDir {
    /// A new empty folder; `name` only makes it easier to find while debugging.
    pub fn new(name: &str) -> TempDir {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("glance-test-{name}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // canonical (on Windows: no 8.3 short names in the temp path), so paths compare as git prints them
        TempDir(dunce(std::fs::canonicalize(&d).unwrap()))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// `rel` under the folder
    pub fn join(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }

    /// The folder (or `rel` in it) as the app names paths: forward slashes
    pub fn s(&self, rel: &str) -> String {
        let p = if rel.is_empty() { self.0.clone() } else { self.0.join(rel) };
        crate::norm(&p)
    }

    /// Write a file, creating its folders.
    pub fn write(&self, rel: &str, bytes: impl AsRef<[u8]>) -> PathBuf {
        let p = self.0.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, bytes).unwrap();
        p
    }

    /// Run git in the folder; panics if it fails.
    pub fn git(&self, args: &[&str]) -> String {
        git_in(&self.0, args)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `\\?\C:\x` as `C:\x` (canonicalize adds the prefix on Windows; git and the app never use it)
fn dunce(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

/// Run git in `dir` with a fixed identity and no user or system config; panics if it fails.
pub fn git_in(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// Whether git is installed (tests that need it are skipped without it).
pub fn have_git() -> bool {
    Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
}
