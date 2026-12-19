//! Zip archives (and the formats that are zips: .jar, .vsix, .docx...): listing what is inside and
//! reading one file of it. Only that file is unpacked, in memory; nothing is written to disk.

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use serde::Serialize;
use zip::result::ZipError;
use zip::{DateTime, ZipArchive};

use crate::{decode_text, is_audio, is_font, is_image, is_video, FileContent, MAX_TEXT_BYTES};

/// Entries listed at most: the page holds them all
const MAX_ENTRIES: usize = 200_000;

/// File extensions of zip archives
pub(crate) fn is_archive(ext: &str) -> bool {
    matches!(
        ext,
        "zip" | "jar" | "war" | "ear" | "aar" | "apk" | "ipa" | "vsix" | "xpi" | "nupkg" | "whl" | "epub" | "cbz"
            | "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp"
    )
}

/// The file starts like a zip ("PK"): one that is not, whatever its name, is shown as what it is.
pub(crate) fn looks_like_zip(p: &Path) -> bool {
    let mut head = [0; 2];
    File::open(p).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == b"PK"
}

#[derive(Serialize, Debug)]
pub struct Entry {
    /// Path inside the archive, as stored; folders that are listed end in "/"
    name: String,
    size: u64,
    packed: u64,
    /// "2026-01-31 12:30" (zips store local time without a zone), None when not set
    time: Option<String>,
    encrypted: bool,
}

#[derive(Serialize, Debug)]
pub struct Listing {
    entries: Vec<Entry>,
    /// Entries in the archive: more than `entries` when there are too many to list
    total: usize,
}

fn message(e: ZipError) -> String {
    match e {
        ZipError::UnsupportedArchive(ZipError::PASSWORD_REQUIRED) => "This file is protected with a password".into(),
        ZipError::CompressionMethodNotSupported(_) => "This file is packed in a way Glance can't read".into(),
        ZipError::FileNotFound => "This file is no longer in the archive".into(),
        e => e.to_string(),
    }
}

fn open(p: &Path) -> Result<ZipArchive<BufReader<File>>, String> {
    let f = File::open(p).map_err(|e| e.to_string())?;
    ZipArchive::new(BufReader::new(f)).map_err(message)
}

fn format_time(t: DateTime) -> Option<String> {
    // (an unset time is stored as month and day 0, or as the first day a zip can hold)
    let unset = !t.is_valid() || (t.year(), t.month(), t.day(), t.hour(), t.minute()) == (1980, 1, 1, 0, 0);
    (!unset).then(|| format!("{}-{:02}-{:02} {:02}:{:02}", t.year(), t.month(), t.day(), t.hour(), t.minute()))
}

/// What is in the archive, from the directory at its end (no entry is read).
fn list_blocking(p: &Path) -> Result<Listing, String> {
    let zip = open(p)?;
    let total = zip.len();
    let mut entries = Vec::with_capacity(total.min(MAX_ENTRIES));
    for i in 0..total.min(MAX_ENTRIES) {
        let e = zip.by_index_data(i).map_err(message)?;
        entries.push(Entry {
            name: e.name().map_or_else(|_| String::from_utf8_lossy(e.name_raw()).into_owned(), |n| n.into_owned()),
            size: e.size(),
            packed: e.compressed_size(),
            time: e.last_modified().and_then(format_time),
            encrypted: e.encrypted(),
        });
    }
    Ok(Listing { entries, total })
}

/// Where the file `name` is in the archive. A link in a document has forward slashes, while some Windows
/// programs store names with backslashes: those match too, after an exact match.
fn find(zip: &ZipArchive<BufReader<File>>, name: &str) -> Option<usize> {
    let path = name.replace('\\', "/");
    zip.index_for_name(name)
        .or_else(|| zip.file_names().position(|n| n.is_ok_and(|n| n.replace('\\', "/") == path)))
}

/// The text of one file in the archive, unpacking at most `max` bytes of it: the size an archive
/// states can be false, and a few KB can unpack to many GB.
fn read_blocking(p: &Path, name: &str, force: bool, max: u64) -> Result<FileContent, String> {
    let mut zip = open(p)?;
    let i = find(&zip, name).ok_or_else(|| message(ZipError::FileNotFound))?;
    let mut f = zip.by_index(i).map_err(message)?;
    let size = f.size();
    let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    // their viewers read from disk, so these are not shown (an SVG is, as text)
    let viewer = (is_image(&ext) && ext != "svg") || ext == "pdf" || is_audio(&ext) || is_video(&ext) || is_font(&ext);
    if viewer && !force {
        return Ok(FileContent::Binary { size });
    }
    // the start tells whether it is text, before the rest of a big file is unpacked
    let mut bytes = Vec::new();
    (&mut f).take(8192).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if let c @ FileContent::Binary { .. } = decode_text(bytes.clone(), size, force) {
        return Ok(c);
    }
    let left = (max + 1).saturating_sub(bytes.len() as u64);
    f.take(left).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max {
        return Ok(FileContent::Large { size: size.max(bytes.len() as u64), binary: false });
    }
    let size = bytes.len() as u64;
    Ok(decode_text(bytes, size, force))
}

#[tauri::command]
pub async fn archive_list(path: String) -> Result<Listing, String> {
    tauri::async_runtime::spawn_blocking(move || list_blocking(Path::new(&path))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn archive_read(path: String, name: String, force: bool) -> Result<FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || read_blocking(Path::new(&path), &name, force, MAX_TEXT_BYTES))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;
    use std::io::Write;
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn make(d: &TempDir, files: &[(&str, &[u8])]) -> PathBuf {
        let p = d.join("a.zip");
        let mut w = ZipWriter::new(File::create(&p).unwrap());
        let time = DateTime::from_date_and_time(2026, 1, 31, 12, 30, 0).unwrap();
        let o = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).last_modified_time(time);
        for (name, bytes) in files {
            if name.ends_with('/') {
                w.add_directory(*name, o).unwrap();
            } else {
                w.start_file(*name, o).unwrap();
                w.write_all(bytes).unwrap();
            }
        }
        w.finish().unwrap();
        p
    }

    fn text(c: FileContent) -> String {
        match c {
            FileContent::Text { content, .. } => content,
            c => format!("{c:?}"),
        }
    }

    #[test]
    fn lists_files_and_folders() {
        let d = TempDir::new("zip-list");
        let long = "x".repeat(5000);
        let p = make(&d, &[("empty/", b""), ("src/main.rs", long.as_bytes()), ("caf\u{e9}.txt", b"hi")]);
        assert!(looks_like_zip(&p));
        let l = list_blocking(&p).unwrap();
        assert_eq!(l.total, 3);
        assert_eq!(l.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["empty/", "src/main.rs", "caf\u{e9}.txt"]);
        let main = &l.entries[1];
        assert_eq!((main.size, main.time.as_deref(), main.encrypted), (5000, Some("2026-01-31 12:30"), false));
        assert!(main.packed < 100);
    }

    #[test]
    fn reads_one_file() {
        let d = TempDir::new("zip-read");
        let p = make(&d, &[
            ("a/b.txt", b"hello"), ("caf\u{e9}.txt", b"hi"), ("blob.bin", b"\x00\x01"), ("pic.png", b"not really"),
            ("icon.svg", b"<svg/>"), ("../up.txt", b"up"),
        ]);
        let read = |name: &str, force| read_blocking(&p, name, force, 1000).map(text);
        assert_eq!(read("a/b.txt", false).unwrap(), "hello");
        assert_eq!(read("caf\u{e9}.txt", false).unwrap(), "hi");
        assert_eq!(read("icon.svg", false).unwrap(), "<svg/>");
        // only ever read into memory, so a name that points outside is harmless
        assert_eq!(read("../up.txt", false).unwrap(), "up");
        assert_eq!(read("blob.bin", false).unwrap(), "Binary { size: 2 }");
        assert_eq!(read("blob.bin", true).unwrap(), "\0\u{1}");
        assert_eq!(read("pic.png", false).unwrap(), "Binary { size: 10 }");
        assert_eq!(read("gone.txt", false).unwrap_err(), "This file is no longer in the archive");
    }

    #[test]
    fn finds_names_stored_with_backslashes() {
        let d = TempDir::new("zip-backslash");
        let p = make(&d, &[("docs\\guide.md", b"guide"), ("x\\y.txt", b"back"), ("x/y.txt", b"forward")]);
        let read = |name: &str| read_blocking(&p, name, false, 1000).map(text);
        assert_eq!(read("docs/guide.md").unwrap(), "guide");
        assert_eq!(read("docs\\guide.md").unwrap(), "guide");
        // an exact match comes first
        assert_eq!(read("x/y.txt").unwrap(), "forward");
        assert_eq!(read("x\\y.txt").unwrap(), "back");
    }

    #[test]
    fn a_huge_file_is_not_unpacked_whole() {
        let d = TempDir::new("zip-bomb");
        let p = make(&d, &[("big.txt", "a".repeat(50_000).as_bytes()), ("fits.txt", "a".repeat(20_000).as_bytes())]);
        assert_eq!(text(read_blocking(&p, "big.txt", false, 20_000).unwrap()), "Large { size: 50000, binary: false }");
        assert_eq!(text(read_blocking(&p, "fits.txt", false, 20_000).unwrap()).len(), 20_000);
    }

    #[test]
    fn broken_archives_are_errors() {
        let d = TempDir::new("zip-broken");
        let p = d.write("bad.zip", b"PK\x03\x04 and then nothing");
        assert!(looks_like_zip(&p));
        assert!(list_blocking(&p).is_err());
        assert!(!looks_like_zip(&d.write("text.zip", b"version https://git-lfs")));
        assert!(!looks_like_zip(&d.write("empty.zip", b"")));
    }
}
