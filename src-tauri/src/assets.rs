//! The `asset:` protocol (`convertFileSrc` in the frontend): images, PDFs, audio and video straight
//! from disk. Our own handler instead of Tauri's, so it serves files of the open folder only: Tauri's
//! scope can add folders but never take one away, so a folder opened earlier would stay readable.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::AppState;

/// Most bytes sent for one range request; the player asks for the next part as it goes.
const MAX_RANGE: u64 = 1000 * 1024;

/// The handler, registered for the `asset` scheme in `run`.
pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let st = ctx.app_handle().state::<Arc<AppState>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::read(&st.asset_root).clone();
        responder.respond(respond(&req, root.as_deref()));
    });
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut r = Response::new(Vec::new());
    *r.status_mut() = code;
    r
}

/// The response to `req`, serving files inside `root` (canonical) only.
fn respond(req: &Request<Vec<u8>>, root: Option<&Path>) -> Response<Vec<u8>> {
    let raw = req.uri().path();
    let path = PathBuf::from(percent_decode(raw.strip_prefix('/').unwrap_or(raw)));
    let Some(path) = root.and_then(|root| allowed_path(&path, root)) else {
        return status(StatusCode::FORBIDDEN);
    };
    match serve(req, &path) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => status(StatusCode::NOT_FOUND),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => status(StatusCode::FORBIDDEN),
        Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

fn serve(req: &Request<Vec<u8>>, path: &Path) -> std::io::Result<Response<Vec<u8>>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut head = Vec::new();
    (&mut file).take(8192).read_to_end(&mut head)?;
    let mime = tauri::utils::mime_type::MimeType::parse(&head, &path.to_string_lossy());

    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes");
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let built = match range.map(|r| parse_range(r, len)) {
        Some(None) => Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new()),
        Some(Some((start, end))) => {
            let end = end.min(start + MAX_RANGE - 1);
            let mut buf = Vec::with_capacity((end + 1 - start) as usize);
            file.seek(SeekFrom::Start(start))?;
            file.take(end + 1 - start).read_to_end(&mut buf)?;
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{}/{len}", start + buf.len() as u64 - 1))
                .header(header::CONTENT_LENGTH, buf.len())
                .body(buf)
        }
        None if req.method() == tauri::http::Method::HEAD => {
            builder.header(header::CONTENT_LENGTH, len).body(Vec::new())
        }
        None => {
            let mut buf = head;
            if buf.len() as u64 == 8192 {
                file.read_to_end(&mut buf)?;
            }
            builder.header(header::CONTENT_LENGTH, buf.len()).body(buf)
        }
    };
    built.map_err(std::io::Error::other)
}

/// The file `path` names, if it is inside `root` (canonical). Both the path as written and the file it
/// resolves to (through links) must be inside, so neither `..` nor a link can lead out of the folder.
fn allowed_path(path: &Path, root: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return None;
    }
    let real = std::fs::canonicalize(path).ok()?;
    real.starts_with(root).then_some(real)
}

/// Decode `%XX` escapes (the frontend encodes the whole path with `encodeURIComponent`). Invalid
/// escapes are kept as they are; bytes that are not UTF-8 become U+FFFD.
pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// First byte range (inclusive) of a `Range: bytes=...` header for a file of `len` bytes; None when it
/// cannot be satisfied. Of several ranges only the first is served (players ask for one at a time).
pub(crate) fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    let (a, b) = (a.trim(), b.trim());
    let (start, end) = if a.is_empty() {
        // the last `b` bytes
        let n: u64 = b.parse().ok()?;
        if n == 0 {
            return None;
        }
        (len.saturating_sub(n), len.checked_sub(1)?)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() { len.checked_sub(1)? } else { b.parse::<u64>().ok()?.min(len.checked_sub(1)?) };
        (start, end)
    };
    (start < len && start <= end).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=-5000", 1000), Some((0, 999)));
        // an end past the file is cut to the file
        assert_eq!(parse_range("bytes=900-5000", 1000), Some((900, 999)));
        // only the first of several
        assert_eq!(parse_range("bytes=0-1, 5-6", 1000), Some((0, 1)));
        assert_eq!(parse_range(" bytes= 10 - 20 ", 1000), Some((10, 20)));
    }

    #[test]
    fn unsatisfiable_ranges() {
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=20-10", 1000), None);
        assert_eq!(parse_range("bytes=-0", 1000), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=a-b", 1000), None);
        assert_eq!(parse_range("bytes=5", 1000), None);
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(percent_decode("C%3A%2Fdir%2Fa%20b.png"), "C:/dir/a b.png");
        assert_eq!(percent_decode("%E2%82%AC"), "€");
        // broken escapes stay as they are
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
        assert_eq!(percent_decode("%ff"), "\u{FFFD}");
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("glance-assets-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("root/sub")).unwrap();
        std::fs::write(d.join("root/sub/a.txt"), b"0123456789").unwrap();
        std::fs::write(d.join("outside.txt"), b"secret").unwrap();
        d
    }

    #[test]
    fn only_files_inside_the_root() {
        let d = tmp("scope");
        let root = std::fs::canonicalize(d.join("root")).unwrap();
        assert!(allowed_path(&d.join("root/sub/a.txt"), &root).is_some());
        assert!(allowed_path(&d.join("outside.txt"), &root).is_none());
        // `..` is refused even when it would land back inside
        assert!(allowed_path(&d.join("root/sub/../sub/a.txt"), &root).is_none());
        assert!(allowed_path(&d.join("root/../outside.txt"), &root).is_none());
        assert!(allowed_path(Path::new("sub/a.txt"), &root).is_none());
        assert!(allowed_path(&d.join("root/missing.txt"), &root).is_none());
        // a sibling folder whose name starts like the root's
        std::fs::create_dir_all(d.join("root2")).unwrap();
        std::fs::write(d.join("root2/b.txt"), b"x").unwrap();
        assert!(allowed_path(&d.join("root2/b.txt"), &root).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    fn get(path: &Path, range: Option<&str>, root: Option<&Path>) -> Response<Vec<u8>> {
        let enc: String = path.to_string_lossy().replace('\\', "/").bytes().map(|b| format!("%{b:02X}")).collect();
        let mut b = Request::builder().uri(format!("http://asset.localhost/{enc}"));
        if let Some(r) = range {
            b = b.header(header::RANGE, r);
        }
        respond(&b.body(Vec::new()).unwrap(), root)
    }

    #[test]
    fn responses() {
        let d = tmp("respond");
        let root = std::fs::canonicalize(d.join("root")).unwrap();
        let file = d.join("root/sub/a.txt");

        let r = get(&file, None, Some(&root));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.body(), b"0123456789");
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "10");

        let r = get(&file, Some("bytes=2-4"), Some(&root));
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body(), b"234");
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 2-4/10");

        let r = get(&file, Some("bytes=20-"), Some(&root));
        assert_eq!(r.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes */10");

        assert_eq!(get(&d.join("outside.txt"), None, Some(&root)).status(), StatusCode::FORBIDDEN);
        // no folder open: nothing is served
        assert_eq!(get(&file, None, None).status(), StatusCode::FORBIDDEN);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn long_ranges_are_cut() {
        let d = tmp("long");
        let root = std::fs::canonicalize(d.join("root")).unwrap();
        let file = d.join("root/big.bin");
        std::fs::write(&file, vec![7u8; (MAX_RANGE * 2) as usize]).unwrap();
        let r = get(&file, Some("bytes=10-"), Some(&root));
        assert_eq!(r.body().len() as u64, MAX_RANGE);
        assert_eq!(r.headers()[header::CONTENT_RANGE], format!("bytes 10-{}/{}", 10 + MAX_RANGE - 1, MAX_RANGE * 2));
        let _ = std::fs::remove_dir_all(&d);
    }
}
