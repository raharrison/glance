//! Launching other programs: editors, terminals, Explorer.
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// A Command that never flashes a console window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn exists(p: &Path) -> bool {
    // symlink_metadata so Windows "app execution aliases" (wt.exe etc.) count
    p.symlink_metadata().is_ok()
}

fn which(name: &str) -> Option<PathBuf> {
    which_in(&std::env::var_os("PATH")?, name)
}

/// `name` (.exe, .cmd, .bat or .com) in the folders of `path` (a PATH value).
fn which_in(path: &OsStr, name: &str) -> Option<PathBuf> {
    // only absolute entries: a relative one ("." or "") would find a program in the current
    // folder, which may be the (untrusted) folder being viewed
    for dir in std::env::split_paths(path).filter(|d| d.is_absolute()) {
        for ext in [".exe", ".cmd", ".bat", ".com"] {
            let c = dir.join(format!("{name}{ext}"));
            if exists(&c) {
                return Some(c);
            }
        }
    }
    None
}

fn expand(s: &str) -> String {
    let mut out = s.to_string();
    for var in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "USERPROFILE"] {
        if let Ok(v) = std::env::var(var) {
            out = out.replace(&format!("%{var}%"), &v);
        }
    }
    out
}

#[derive(Clone, Copy)]
enum Style {
    Goto,      // code --goto file:line:col
    Colon,     // zed file:line:col
    NotepadPP, // notepad++ -nLINE -cCOL file
}

struct Preset {
    id: &'static str,
    name: &'static str,
    bins: &'static [&'static str],
    paths: &'static [&'static str],
    style: Style,
}

const PRESETS: &[Preset] = &[
    Preset { id: "code", name: "VS Code", bins: &["code"], paths: &[r"%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd", r"%ProgramFiles%\Microsoft VS Code\bin\code.cmd"], style: Style::Goto },
    Preset { id: "cursor", name: "Cursor", bins: &["cursor"], paths: &[r"%LOCALAPPDATA%\Programs\cursor\resources\app\bin\cursor.cmd"], style: Style::Goto },
    Preset { id: "windsurf", name: "Windsurf", bins: &["windsurf"], paths: &[], style: Style::Goto },
    Preset { id: "zed", name: "Zed", bins: &["zed"], paths: &[r"%LOCALAPPDATA%\Programs\Zed\bin\zed.exe"], style: Style::Colon },
    Preset { id: "subl", name: "Sublime Text", bins: &["subl"], paths: &[r"%ProgramFiles%\Sublime Text\subl.exe", r"%ProgramFiles%\Sublime Text 3\subl.exe"], style: Style::Colon },
    Preset { id: "notepad++", name: "Notepad++", bins: &["notepad++"], paths: &[r"%ProgramFiles%\Notepad++\notepad++.exe", r"%ProgramFiles(x86)%\Notepad++\notepad++.exe"], style: Style::NotepadPP },
];

fn locate(p: &Preset) -> Option<PathBuf> {
    p.bins
        .iter()
        .find_map(|b| which(b))
        .or_else(|| p.paths.iter().map(|s| PathBuf::from(expand(s))).find(|p| exists(p)))
}

#[derive(Serialize)]
pub struct EditorInfo {
    id: &'static str,
    name: &'static str,
}

#[tauri::command]
pub async fn detect_editors() -> Vec<EditorInfo> {
    let mut v: Vec<EditorInfo> = PRESETS
        .iter()
        .filter(|p| locate(p).is_some())
        .map(|p| EditorInfo { id: p.id, name: p.name })
        .collect();
    v.push(EditorInfo { id: "default", name: "Default app" });
    v
}

fn win_path(p: &str) -> String {
    p.replace('/', "\\")
}

/// Files the default app would run rather than show (Windows Script Host runs `.js` and `.vbs`).
fn runs_when_opened(path: &str) -> bool {
    const EXTS: &[&str] = &[
        "exe", "com", "scr", "pif", "bat", "cmd", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "msi", "msp",
        "lnk", "url", "cpl", "jar", "reg", "application", "appref-ms", "ps1", "msc", "scf", "inf",
    ];
    Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|e| EXTS.contains(&e.as_str()))
}

#[tauri::command]
pub async fn open_in_editor(editor: String, path: String, line: u32, col: u32) -> Result<(), String> {
    let file = win_path(&path);
    if editor == "default" {
        // a viewer must not run the files it shows: "open in editor" on a script would run it
        if runs_when_opened(&file) {
            return Err("This kind of file would be run, not opened, by its default app; choose an editor in Settings".into());
        }
        // ShellExecute; `explorer.exe <file>` would misparse paths containing commas
        return tauri_plugin_opener::open_path(&file, None::<&str>).map_err(|e| e.to_string());
    }
    let spawned = {
        let p = PRESETS.iter().find(|p| p.id == editor).ok_or("unknown editor")?;
        let exe = locate(p).ok_or_else(|| format!("{} not found", p.name))?;
        let mut c = command(&exe);
        match p.style {
            Style::Goto => c.arg("--goto").arg(format!("{file}:{line}:{col}")),
            Style::Colon => c.arg(format!("{file}:{line}:{col}")),
            Style::NotepadPP => c.arg(format!("-n{line}")).arg(format!("-c{col}")).arg(&file),
        };
        c.spawn()
    };
    spawned.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_terminal(dir: String) -> Result<(), String> {
    let dir = win_path(&dir);
    let res = if let Some(wt) = which("wt") {
        // wt treats a bare ';' anywhere in its arguments as a command separator
        Command::new(wt).arg("-d").arg(dir.replace(';', r"\;")).spawn()
    } else {
        let git_bash = PathBuf::from(expand(r"%ProgramFiles%\Git\git-bash.exe"));
        if exists(&git_bash) {
            Command::new(git_bash).arg(format!("--cd={dir}")).spawn()
        } else {
            let mut c = Command::new("cmd.exe");
            c.current_dir(&dir);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE
            }
            c.spawn()
        }
    };
    res.map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_and_scripts_are_not_opened_with_the_default_app() {
        for p in ["C:/a/setup.EXE", "C:/a/build.cmd", "C:/a/x.js", "C:/a/y.vbs", "C:/a/link.lnk", "C:/a/z.ps1"] {
            assert!(runs_when_opened(p), "{p}");
        }
        for p in ["C:/a/readme.md", "C:/a/main.ts", "C:/a/data.json", "C:/a/Makefile", "C:/a/x.jsx"] {
            assert!(!runs_when_opened(p), "{p}");
        }
    }

    #[test]
    fn more_files_that_would_run() {
        for p in ["C:/a/x.HTA", "C:/a/x.msi", "C:/a/x.reg", "C:/a/x.jar", "C:/a/x.url", "C:/a/x.scr", "C:/a/x.appref-ms"] {
            assert!(runs_when_opened(p), "{p}");
        }
        // only the last extension counts; no extension is not a program
        assert!(!runs_when_opened("C:/a/x.exe.txt"));
        assert!(runs_when_opened("C:/a/x.txt.exe"));
        assert!(!runs_when_opened("C:/a/exe"));
    }

    #[test]
    fn paths_and_variables() {
        assert_eq!(win_path("C:/a/b c/d.txt"), r"C:\a\b c\d.txt");
        if let Ok(v) = std::env::var("USERPROFILE") {
            assert_eq!(expand(r"%USERPROFILE%\x"), format!(r"{v}\x"));
        }
        assert_eq!(expand("%NOT_A_KNOWN_VAR%"), "%NOT_A_KNOWN_VAR%");
    }

    #[test]
    fn which_ignores_relative_path_entries() {
        // a program in a folder named relatively (maybe the folder being viewed) is never picked up
        let d = crate::testutil::TempDir::new("which");
        d.write("glance-fake-tool.cmd", "");
        let cwd = std::env::current_dir().unwrap();
        let rel = pathdiff(d.path(), &cwd);
        assert!(rel.join("glance-fake-tool.cmd").exists(), "test setup: reachable relatively");
        assert_eq!(which_in(rel.as_os_str(), "glance-fake-tool"), None);
        assert_eq!(which_in(OsStr::new(""), "glance-fake-tool"), None);
        let list = std::env::join_paths([rel.clone(), d.path().to_path_buf()]).unwrap();
        assert_eq!(which_in(&list, "glance-fake-tool"), Some(d.join("glance-fake-tool.cmd")));
        assert_eq!(which_in(&list, "missing-tool"), None);
    }

    /// `to` relative to `from` (both absolute, same drive): "..\..\x"
    fn pathdiff(to: &Path, from: &Path) -> PathBuf {
        let (t, f): (Vec<_>, Vec<_>) = (to.components().collect(), from.components().collect());
        let common = t.iter().zip(&f).take_while(|(a, b)| a == b).count();
        let mut out = PathBuf::new();
        for _ in common..f.len() {
            out.push("..");
        }
        for c in &t[common..] {
            out.push(c);
        }
        out
    }}
