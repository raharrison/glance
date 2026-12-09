//! Reading parts of files: byte ranges (hex view), pages of text files too big to read at once
//! (cut at line breaks, with the line each page starts on), and a cheap change stamp (follow mode).

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::Response;

/// Bytes per page of a large text file (cut at the next line break after this many)
const PAGE_BYTES: u64 = 2 * 1024 * 1024;
/// Most bytes `read_bytes` / `read_page` return
const MAX_RANGE: u64 = 8 * 1024 * 1024;

/// Fills `buf` as far as the reader goes; returns how many bytes were read.
fn read_full(r: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(n)
}

/// `len` bytes (at most MAX_RANGE) of a file from `offset`; fewer at the end of the file.
fn read_range(path: &Path, offset: u64, len: u64) -> io::Result<Vec<u8>> {
    let mut f = File::open(path)?;
    f.seek(SeekFrom::Start(offset))?;
    // `take` + `read_to_end` rather than a zeroed buffer of `len`: a range asked for past the end
    // (or a small file) allocates only what is there
    let mut buf = Vec::new();
    f.take(len.min(MAX_RANGE)).read_to_end(&mut buf)?;
    Ok(buf)
}

/// A NUL byte in the first 8 KB (like git and ripgrep tell binary files).
pub(crate) fn looks_binary(path: &Path) -> io::Result<bool> {
    Ok(read_range(path, 0, 8192)?.contains(&0))
}

/// Raw bytes for the hex view (an ArrayBuffer in the page, no JSON).
#[tauri::command]
pub(crate) async fn read_bytes(path: String, offset: u64, len: u64) -> Result<Response, String> {
    blocking(move || read_range(Path::new(&path), offset, len).map(Response::new)).await
}

/// Run file reading off the async runtime's threads (a slow disk or network share must not hold them).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> io::Result<T> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PageIndex {
    size: u64,
    /// Byte offset each page starts at (the first is 0)
    starts: Vec<u64>,
    /// Line (1-based) each page starts on; a page cut inside a very long line starts on that line
    lines: Vec<u64>,
    /// Lines in the file (a line break at the very end starts an empty last line, as in the editor)
    total_lines: u64,
}

/// Pages of about `page` bytes, each starting after a line break. A line that runs on for more
/// than two pages is cut (at the first UTF-8 character boundary from there), so no page gets huge.
/// `r` is read from file offset `from`, which starts line `line` (a page start of an earlier index).
fn index(r: impl Read, page: u64, from: u64, line: u64) -> io::Result<PageIndex> {
    index_chunked(r, page, from, line, 1 << 20)
}

/// `index`, reading `chunk` bytes at a time. Where pages start does not depend on `chunk`, so an
/// index resumed from a page start agrees with the full one.
fn index_chunked(mut r: impl Read, page: u64, from: u64, line: u64, chunk: usize) -> io::Result<PageIndex> {
    let mut buf = vec![0u8; chunk];
    let (mut starts, mut lines) = (vec![from], vec![line]);
    let mut line = line;
    let mut pos = from;
    let mut last = from;
    // Cut the current line at the first character boundary at or after `last + 2 * page` while
    // `upto` (a line break, or the end of the chunk) lies beyond that. A boundary is only known
    // inside the chunk: one that would fall on the chunk's end waits for the next chunk.
    let cut = |chunk: &[u8], pos: u64, upto: u64, last: &mut u64, starts: &mut Vec<u64>, lines: &mut Vec<u64>, line: u64| {
        while upto > *last + 2 * page {
            let mut k = (*last + 2 * page).saturating_sub(pos) as usize;
            while k < chunk.len() && chunk[k] & 0xC0 == 0x80 {
                k += 1;
            }
            let at = pos + k as u64;
            if k >= chunk.len() || at >= upto {
                break;
            }
            starts.push(at);
            lines.push(line);
            *last = at;
        }
    };
    loop {
        let n = read_full(&mut r, &mut buf)?;
        if n == 0 {
            break;
        }
        let chunk = &buf[..n];
        for i in memchr::memchr_iter(b'\n', chunk) {
            cut(chunk, pos, pos + i as u64, &mut last, &mut starts, &mut lines, line);
            let next = pos + i as u64 + 1;
            line += 1;
            if next - last >= page {
                starts.push(next);
                lines.push(line);
                last = next;
            }
        }
        let end = pos + n as u64;
        cut(chunk, pos, end, &mut last, &mut starts, &mut lines, line);
        pos = end;
    }
    // a page that would start at the very end has nothing in it
    if starts.len() > 1 && starts.last() == Some(&pos) {
        starts.pop();
        lines.pop();
    }
    Ok(PageIndex { size: pos, starts, lines, total_lines: line })
}

/// The pages of a file, or with `from` (a page start and the line it starts on) only the pages from
/// there on: a growing file is not read again from the start.
#[tauri::command]
pub(crate) async fn page_index(path: String, from: Option<(u64, u64)>) -> Result<PageIndex, String> {
    blocking(move || {
        let (offset, line) = from.unwrap_or((0, 1));
        let mut f = File::open(&path)?;
        f.seek(SeekFrom::Start(offset))?;
        index(f, PAGE_BYTES, offset, line)
    })
    .await
}

/// Text of the bytes `start..end`, invalid UTF-8 replaced (a byte order mark at the start dropped).
#[tauri::command]
pub(crate) async fn read_page(path: String, start: u64, end: u64) -> Result<String, String> {
    blocking(move || {
        let mut bytes = read_range(Path::new(&path), start, end.saturating_sub(start))?;
        if start == 0 && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            bytes.drain(..3);
        }
        // valid UTF-8 (the usual case) becomes the String without a copy
        Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
    })
    .await
}

/// Size and modification time (ms) of a file, to tell cheaply whether it changed.
#[tauri::command]
pub(crate) async fn file_stamp(path: String) -> Result<(u64, u64), String> {
    let m = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    let ms = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    Ok((m.len(), ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idx(text: &str, page: u64) -> PageIndex {
        index(text.as_bytes(), page, 0, 1).unwrap()
    }

    #[test]
    fn pages_start_after_line_breaks() {
        // lines of 4 bytes ("aaa\n"); pages of at least 8 bytes
        let p = idx("aaa\nbbb\nccc\nddd\neee", 8);
        assert_eq!(p.starts, vec![0, 8, 16]);
        assert_eq!(p.lines, vec![1, 3, 5]);
        assert_eq!(p.total_lines, 5);
        assert_eq!(p.size, 19);
    }

    #[test]
    fn no_empty_last_page() {
        let p = idx("aaa\nbbb\n", 8);
        assert_eq!(p.starts, vec![0]);
        assert_eq!(p.total_lines, 3);
    }

    #[test]
    fn long_lines_are_cut() {
        let p = idx(&"x".repeat(50), 8);
        assert!(p.starts.windows(2).all(|w| w[1] - w[0] <= 16), "{:?}", p.starts);
        assert!(p.lines.iter().all(|&l| l == 1));
        // a cut never splits a UTF-8 character
        let text = "é".repeat(40);
        let p = idx(&text, 7);
        assert!(p.starts.iter().all(|&s| text.is_char_boundary(s as usize)), "{:?}", p.starts);
    }

    #[test]
    fn long_line_cuts_do_not_depend_on_chunk_size() {
        // a long line of 2-byte characters with a few line breaks, read in chunks of every size:
        // cuts land on character boundaries and the pages are the same as reading it at once
        let text = format!("ab\n{}\ncd\n{}", "é".repeat(30), "ü".repeat(17));
        let whole = index_chunked(text.as_bytes(), 7, 0, 1, 1 << 16).unwrap();
        assert!(whole.starts.iter().all(|&s| text.is_char_boundary(s as usize)), "{:?}", whole.starts);
        assert!(whole.starts.windows(2).all(|w| w[1] - w[0] <= 2 * 7 + 1), "{:?}", whole.starts);
        for chunk in 1..20 {
            let p = index_chunked(text.as_bytes(), 7, 0, 1, chunk).unwrap();
            assert_eq!(p, whole, "chunk {chunk}");
        }
        // resumed from any page start
        for (k, (&from, &line)) in whole.starts.iter().zip(&whole.lines).enumerate() {
            let tail = index_chunked(&text.as_bytes()[from as usize..], 7, from, line, 3).unwrap();
            assert_eq!(tail.starts, whole.starts[k..]);
            assert_eq!(tail.lines, whole.lines[k..]);
        }
    }

    #[test]
    fn read_range_stops_at_the_end() {
        let dir = std::env::temp_dir().join(format!("glance-pages-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("r.txt");
        std::fs::write(&f, b"hello world").unwrap();
        assert_eq!(read_range(&f, 6, 100).unwrap(), b"world");
        assert_eq!(read_range(&f, 50, 100).unwrap(), b"");
        assert_eq!(read_range(&f, 0, 5).unwrap(), b"hello");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resumed_index_matches_full_index() {
        let text = "aaa
bbb
ccc
ddd
eee
fff
";
        let full = idx(text, 8);
        // from the second page start on
        let (k, from, line) = (1, full.starts[1], full.lines[1]);
        let tail = index(&text.as_bytes()[from as usize..], 8, from, line).unwrap();
        assert_eq!(tail.starts, full.starts[k..]);
        assert_eq!(tail.lines, full.lines[k..]);
        assert_eq!((tail.size, tail.total_lines), (full.size, full.total_lines));
    }

    #[test]
    fn small_files_are_one_page() {
        let p = idx("hello", PAGE_BYTES);
        assert_eq!((p.starts, p.lines, p.total_lines), (vec![0], vec![1], 1));
        let p = idx("", PAGE_BYTES);
        assert_eq!((p.starts, p.total_lines), (vec![0], 1));
    }
}
