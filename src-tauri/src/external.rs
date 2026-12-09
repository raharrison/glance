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

/// Endings a program's file name can have: on Windows .exe, .cmd, .bat or .com, elsewhere none
const PROGRAM_EXTS: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat", ".com"] } else { &[""] };

/// Program `name` in the folders of `path` (a PATH value).
fn which_in(path: &OsStr, name: &str) -> Option<PathBuf> {
    // only absolute entries: a relative one ("." or "") would find a program in the current
    // folder, which may be the (untrusted) folder being viewed
    for dir in std::env::split_paths(path).filter(|d| d.is_absolute()) {
        for ext in PROGRAM_EXTS {
            let c = dir.join(format!("{name}{ext}"));
            if exists(&c) && !c.is_dir() {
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

/// A path from the page (forward slashes) as the system writes it: backslashes on Windows.
fn native_path(p: &str) -> String {
    if cfg!(windows) { p.replace('/', "\\") } else { p.to_string() }
}

/// Files the default app would run rather than show (Windows Script Host runs `.js` and `.vbs`; on Linux
/// and macOS, desktop entries, AppImages and scripts can be run by the file manager).
fn runs_when_opened(path: &str) -> bool {
    const EXTS: &[&str] = &[
        "exe", "com", "scr", "pif", "bat", "cmd", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "msi", "msp",
        "lnk", "url", "cpl", "jar", "reg", "application", "appref-ms", "ps1", "msc", "scf", "inf",
        "sh", "desktop", "appimage", "run", "command", "app",
    ];
    Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|e| EXTS.contains(&e.as_str()))
}

#[tauri::command]
pub async fn open_in_editor(editor: String, path: String, line: u32, col: u32) -> Result<(), String> {
    let file = native_path(&path);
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
    terminal(&native_path(&dir)).map(|_| ()).map_err(|e| e.to_string())
}

/// Windows Terminal, else Git Bash, else a console window
#[cfg(windows)]
fn terminal(dir: &str) -> std::io::Result<std::process::Child> {
    if let Some(wt) = which("wt") {
        // wt treats a bare ';' anywhere in its arguments as a command separator
        return Command::new(wt).arg("-d").arg(dir.replace(';', r"\;")).spawn();
    }
    let git_bash = PathBuf::from(expand(r"%ProgramFiles%\Git\git-bash.exe"));
    if exists(&git_bash) {
        return Command::new(git_bash).arg(format!("--cd={dir}")).spawn();
    }
    use std::os::windows::process::CommandExt;
    let mut c = Command::new("cmd.exe");
    c.current_dir(dir).creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE
    c.spawn()
}

/// Terminal.app, opened at the folder
#[cfg(target_os = "macos")]
fn terminal(dir: &str) -> std::io::Result<std::process::Child> {
    Command::new("open").args(["-a", "Terminal", dir]).spawn()
}

/// The desktop's terminal, started in the folder: the Debian / Ubuntu default, else the first of the
/// common ones that is installed
#[cfg(all(unix, not(target_os = "macos")))]
fn terminal(dir: &str) -> std::io::Result<std::process::Child> {
    const TERMINALS: &[&str] = &[
        "x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "kgx", "alacritty", "kitty",
        "wezterm", "foot", "xterm",
    ];
    let exe = TERMINALS
        .iter()
        .find_map(|t| which(t))
        .ok_or_else(|| std::io::Error::other("No terminal found (tried x-terminal-emulator, gnome-terminal, konsole, xterm and others)"))?;
    Command::new(exe).current_dir(dir).spawn()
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
        for p in ["C:/a/x.HTA", "C:/a/x.msi", "C:/a/x.reg", "C:/a/x.jar", "C:/a/x.url", "C:/a/x.scr", "C:/a/x.appref-ms", "/a/x.sh", "/a/x.desktop", "/a/x.AppImage"] {
            assert!(runs_when_opened(p), "{p}");
        }
        // only the last extension counts; no extension is not a program
        assert!(!runs_when_opened("C:/a/x.exe.txt"));
        assert!(runs_when_opened("C:/a/x.txt.exe"));
        assert!(!runs_when_opened("C:/a/exe"));
    }

    #[test]
    fn paths_and_variables() {
        let want = if cfg!(windows) { r"C:\a\b c\d.txt" } else { "C:/a/b c/d.txt" };
        assert_eq!(native_path("C:/a/b c/d.txt"), want);
        if let Ok(v) = std::env::var("USERPROFILE") {
            assert_eq!(expand(r"%USERPROFILE%\x"), format!(r"{v}\x"));
        }
        assert_eq!(expand("%NOT_A_KNOWN_VAR%"), "%NOT_A_KNOWN_VAR%");
    }

    #[test]
    fn which_ignores_relative_path_entries() {
        // a program in a folder named relatively (maybe the folder being viewed) is never picked up.
        // The folder is under the working folder (target/), so it can be named relatively: a temp
        // folder may be on another drive (as on CI runners).
        let rel = PathBuf::from(format!("target/glance-which-test-{}", std::process::id()));
        std::fs::create_dir_all(&rel).unwrap();
        let file = format!("glance-fake-tool{}", if cfg!(windows) { ".cmd" } else { "" });
        std::fs::write(rel.join(&file), "").unwrap();
        let abs = std::fs::canonicalize(&rel).unwrap();
        let abs = PathBuf::from(abs.to_string_lossy().trim_start_matches(r"\\?\"));
        let found = (
            which_in(rel.as_os_str(), "glance-fake-tool"),
            which_in(OsStr::new(""), "glance-fake-tool"),
            which_in(&std::env::join_paths([rel.clone(), abs.clone()]).unwrap(), "glance-fake-tool"),
            which_in(abs.as_os_str(), "missing-tool"),
        );
        let _ = std::fs::remove_dir_all(&rel);
        assert_eq!(found, (None, None, Some(abs.join(&file)), None));
    }}
