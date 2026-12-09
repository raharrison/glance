//! Finding things in the open folder: fuzzy file names (`fuzzy_find`, over the file index) and
//! file contents (`search`, ripgrep's engine, results streamed to the UI as events).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use grep_matcher::Matcher as _;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkContext, SinkMatch};
use ignore::overrides::{Override, OverrideBuilder};
use ignore::WalkState;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::{norm, read, walker, St};

/// Most matching lines a search reports
const MAX_SEARCH_LINES: usize = 10_000;
/// Most context lines shown before and after each search match
const MAX_CONTEXT_LINES: usize = 5;

// ---------------------------------------------------------------- fuzzy find

#[derive(Serialize)]
pub(crate) struct FuzzyHit {
    path: String,
    indices: Vec<u32>,
    /// One of the `recent` files passed in
    recent: bool,
}

/// Fuzzy matching of a query with slashes, segment by segment: "co/but" matches the parts in order
/// against path segments, like `components/Button.tsx`. The last part prefers the file name.
struct SegmentQuery {
    parts: Vec<Pattern>,
}

impl SegmentQuery {
    /// Only for queries like `a/b` (no spaces, at least one slash and two non-empty parts).
    fn parse(q: &str) -> Option<SegmentQuery> {
        if !q.contains('/') || q.contains(char::is_whitespace) {
            return None;
        }
        let parts: Vec<Pattern> = q
            .split('/')
            .filter(|p| !p.is_empty())
            .map(|p| Pattern::parse(p, CaseMatching::Smart, Normalization::Smart))
            .collect();
        (parts.len() >= 2).then_some(SegmentQuery { parts })
    }

    /// Score of `path`, and which path segment each part matched.
    fn score(&self, path: &str, matcher: &mut Matcher, buf: &mut Vec<char>) -> Option<(u32, Vec<usize>)> {
        let segs: Vec<&str> = path.split('/').collect();
        let last_seg = segs.len() - 1;
        let mut next = 0;
        let mut total = 0;
        let mut picked = Vec::with_capacity(self.parts.len());
        for (k, part) in self.parts.iter().enumerate() {
            let score_at = |i: usize, matcher: &mut Matcher, buf: &mut Vec<char>| part.score(Utf32Str::new(segs[i], buf), matcher);
            // the last part tries the file name first, with a bonus
            if k == self.parts.len() - 1 && next <= last_seg {
                if let Some(sc) = score_at(last_seg, matcher, buf) {
                    total += sc + sc / 2;
                    picked.push(last_seg);
                    return Some((total, picked));
                }
            }
            let (i, sc) = (next..segs.len()).find_map(|i| score_at(i, matcher, buf).map(|sc| (i, sc)))?;
            total += sc;
            picked.push(i);
            next = i + 1;
        }
        Some((total, picked))
    }

    /// Highlight positions (char offsets in `path`) for segments picked by `score`.
    fn indices(&self, path: &str, picked: &[usize], matcher: &mut Matcher, buf: &mut Vec<char>) -> Vec<u32> {
        let segs: Vec<&str> = path.split('/').collect();
        let mut starts = Vec::with_capacity(segs.len());
        let mut off = 0u32;
        for seg in &segs {
            starts.push(off);
            off += seg.chars().count() as u32 + 1;
        }
        let mut out = Vec::new();
        let mut idx = Vec::new();
        for (part, &i) in self.parts.iter().zip(picked) {
            idx.clear();
            part.indices(Utf32Str::new(segs[i], buf), matcher, &mut idx);
            out.extend(idx.iter().map(|c| c + starts[i]));
        }
        out
    }
}

#[tauri::command]
pub(crate) async fn fuzzy_find(
    state: St<'_>,
    query: String,
    limit: usize,
    recent: Option<Vec<String>>,
) -> Result<Vec<FuzzyHit>, String> {
    let index = read(&state.index).clone();
    let recent = recent.unwrap_or_default();
    let q = query.trim();
    if q.is_empty() {
        // recently opened files that still exist, newest first, then the rest of the index
        let mut seen = HashSet::new();
        let mut out: Vec<FuzzyHit> = recent
            .iter()
            .filter(|p| index.binary_search(p).is_ok() && seen.insert(p.as_str()))
            .take(limit)
            .map(|p| FuzzyHit { path: p.clone(), indices: vec![], recent: true })
            .collect();
        let rest = limit.saturating_sub(out.len());
        out.extend(
            index
                .iter()
                .filter(|p| !seen.contains(p.as_str()))
                .take(rest)
                .map(|p| FuzzyHit { path: p.clone(), indices: vec![], recent: false }),
        );
        return Ok(out);
    }

    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(q, CaseMatching::Smart, Normalization::Smart);
    let segments = SegmentQuery::parse(q);
    // recently opened files (most recent first) get up to +25% on their score
    let recent: HashMap<&str, u32> = recent
        .iter()
        .take(20)
        .enumerate()
        .map(|(r, p)| (p.as_str(), 20 - r as u32))
        .collect();
    let mut buf = Vec::new();
    // (score, index, segments picked by a segment query)
    let mut scored: Vec<(u32, usize, Option<Vec<usize>>)> = Vec::new();
    for (i, p) in index.iter().enumerate() {
        let hit = match &segments {
            Some(sq) => sq.score(p, &mut matcher, &mut buf).map(|(s, picked)| (s, Some(picked))),
            None => pattern.score(Utf32Str::new(p, &mut buf), &mut matcher).map(|s| (s, None)),
        };
        if let Some((s, picked)) = hit {
            let boost = recent.get(p.as_str()).map_or(0, |w| s * w / 80);
            scored.push((s + boost, i, picked));
        }
    }
    scored.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0).then_with(|| index[a.1].len().cmp(&index[b.1].len()))
    });
    scored.truncate(limit);

    let mut out = Vec::with_capacity(scored.len());
    for (_, i, picked) in scored {
        let mut idx = match (&segments, picked) {
            (Some(sq), Some(picked)) => sq.indices(&index[i], &picked, &mut matcher, &mut buf),
            _ => {
                let mut idx = Vec::new();
                pattern.indices(Utf32Str::new(&index[i], &mut buf), &mut matcher, &mut idx);
                idx
            }
        };
        idx.sort_unstable();
        idx.dedup();
        let recent = recent.contains_key(index[i].as_str());
        out.push(FuzzyHit { path: index[i].clone(), indices: idx, recent });
    }
    Ok(out)
}

// ---------------------------------------------------------------- content search

#[derive(Serialize, Clone)]
struct SearchMatch {
    path: String,
    line: u64,
    /// Snippet of the line (possibly clipped around the first match)
    text: String,
    clipped: bool,
    /// Match ranges within `text`, UTF-16 offsets
    ranges: Vec<(u32, u32)>,
    /// First match within the full line, UTF-16 offsets (for jumping)
    col: (u32, u32),
    /// A line around a match (shown for context), not a match itself
    context: bool,
}

#[derive(Serialize, Clone)]
struct SearchBatch {
    id: u64,
    matches: Vec<SearchMatch>,
}

#[derive(Serialize, Clone)]
struct SearchDone {
    id: u64,
    total: usize,
    files: usize,
    truncated: bool,
    ms: u64,
}

fn u16len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// UTF-16 length of `line[a..b]`, tolerating offsets that are not on char boundaries.
pub(crate) fn u16span(line: &str, a: usize, b: usize) -> u32 {
    let mut a = a.min(line.len());
    while !line.is_char_boundary(a) {
        a -= 1;
    }
    let mut b = b.clamp(a, line.len());
    while !line.is_char_boundary(b) {
        b += 1;
    }
    u16len(&line[a..b])
}

fn make_match(path: &str, lnum: u64, line: &str, byte_ranges: &[(usize, usize)]) -> SearchMatch {
    let (f0, f1) = byte_ranges[0];
    let mut ws = if f0 > 120 { f0 - 100 } else { 0 };
    while !line.is_char_boundary(ws) {
        ws -= 1;
    }
    let mut we = (ws + 600).min(line.len());
    while !line.is_char_boundary(we) {
        we -= 1;
    }
    let ranges = byte_ranges
        .iter()
        .filter(|(a, _)| *a >= ws && *a < we.max(ws + 1))
        .map(|&(a, b)| {
            let a = a.min(we);
            let b = b.min(we);
            (u16span(line, ws, a), u16span(line, ws, b))
        })
        .collect();
    SearchMatch {
        path: path.to_owned(),
        line: lnum,
        text: line[ws..we].to_owned(),
        clipped: ws > 0,
        ranges,
        col: (u16span(line, 0, f0), u16span(line, 0, f1)),
        context: false,
    }
}

/// A context line: no matches, the start of the line only.
fn make_context(path: &str, lnum: u64, line: &str) -> SearchMatch {
    let mut end = line.len().min(300);
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    SearchMatch {
        path: path.to_owned(),
        line: lnum,
        text: line[..end].to_owned(),
        clipped: false,
        ranges: Vec::new(),
        col: (0, 0),
        context: true,
    }
}

/// Hands every matched and context line (lossily decoded, without its line ending) to `f`;
/// `f` returns false to stop searching the file.
struct LineSink<F: FnMut(u64, &str, bool) -> bool>(F);

impl<F: FnMut(u64, &str, bool) -> bool> Sink for LineSink<F> {
    type Error = std::io::Error;

    fn matched(&mut self, _: &Searcher, m: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        let text = String::from_utf8_lossy(m.bytes());
        Ok((self.0)(m.line_number().unwrap_or(0), text.trim_end_matches(['\r', '\n']), false))
    }

    fn context(&mut self, _: &Searcher, c: &SinkContext<'_>) -> Result<bool, Self::Error> {
        let text = String::from_utf8_lossy(c.bytes());
        Ok((self.0)(c.line_number().unwrap_or(0), text.trim_end_matches(['\r', '\n']), true))
    }
}

/// Glob filters, comma separated: `*.rs, src/**` keep only matching files, `!tests/` leaves files
/// out. Same syntax as ripgrep's `--glob` (a glob without a slash matches at any depth).
fn search_filter(root: &Path, spec: &str) -> Result<Option<Override>, String> {
    let globs: Vec<&str> = spec.split(',').map(str::trim).filter(|g| !g.is_empty()).collect();
    if globs.is_empty() {
        return Ok(None);
    }
    let mut b = OverrideBuilder::new(root);
    b.case_insensitive(cfg!(windows)).map_err(|e| e.to_string())?;
    for g in globs {
        b.add(g).map_err(|e| format!("Filter \"{g}\": {e}"))?;
    }
    b.build().map(Some).map_err(|e| e.to_string())
}

/// Stops every search with an id below `id`.
#[tauri::command]
pub(crate) fn cancel_search(state: St<'_>, id: u64) {
    state.search_gen.fetch_max(id, SeqCst);
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchOpts {
    query: String,
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    /// Limit the search to this folder (absolute path inside the root)
    dir: Option<String>,
    /// Glob filters, see `search_filter`
    #[serde(default)]
    filter: String,
    /// Search files that .gitignore and friends leave out, too
    #[serde(default)]
    include_ignored: bool,
    /// Lines of context before and after each match
    #[serde(default)]
    context: usize,
}

/// Starts a search and streams "search-results" / "search-done" events tagged with `id`.
/// Ids must increase; a newer search (or `cancel_search`) stops older ones.
#[tauri::command]
pub(crate) async fn search(app: AppHandle, state: St<'_>, id: u64, opts: SearchOpts) -> Result<(), String> {
    // async commands can run out of order: never let an older search displace a newer one
    if state.search_gen.fetch_max(id, SeqCst) > id {
        return Ok(());
    }
    let root = read(&state.root).clone().ok_or("No folder open")?;
    let search_root = opts.dir.map(PathBuf::from).unwrap_or_else(|| root.clone());
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!opts.case_sensitive)
        .fixed_strings(!opts.regex)
        .word(opts.whole_word)
        .line_terminator(Some(b'\n'))
        .build(&opts.query)
        .map_err(|e| e.to_string())?;
    let filter = search_filter(&root, &opts.filter)?;
    let context = opts.context.min(MAX_CONTEXT_LINES);
    let st = state.inner().clone();

    std::thread::spawn(move || {
        let start = Instant::now();
        let (tx, rx) = mpsc::channel::<SearchMatch>();
        let total = Arc::new(AtomicUsize::new(0));
        let truncated = Arc::new(AtomicBool::new(false));

        // Batches matches into events so the UI isn't flooded
        let app_em = app.clone();
        let emitter = std::thread::spawn(move || {
            let mut files = HashSet::new();
            let mut batch = Vec::new();
            let mut last = Instant::now();
            loop {
                let disconnected = match rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(m) => {
                        files.insert(m.path.clone());
                        batch.push(m);
                        false
                    }
                    Err(RecvTimeoutError::Timeout) => false,
                    Err(RecvTimeoutError::Disconnected) => true,
                };
                if !batch.is_empty()
                    && (disconnected || batch.len() >= 500 || last.elapsed() >= Duration::from_millis(60))
                {
                    let _ = app_em.emit("search-results", SearchBatch { id, matches: std::mem::take(&mut batch) });
                    last = Instant::now();
                }
                if disconnected {
                    break;
                }
            }
            files.len()
        });

        let mut walk = walker(&search_root, opts.include_ignored);
        if let Some(f) = filter {
            walk.overrides(f);
        }
        walk.build_parallel().run(|| {
            let tx = tx.clone();
            let matcher = matcher.clone();
            let st = st.clone();
            let total = total.clone();
            let truncated = truncated.clone();
            let root = root.clone();
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(0))
                .line_number(true)
                .before_context(context)
                .after_context(context)
                .build();
            Box::new(move |r| {
                if st.search_gen.load(SeqCst) != id {
                    return WalkState::Quit;
                }
                let Ok(e) = r else { return WalkState::Continue };
                if !e.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let rel = norm(e.path().strip_prefix(&root).unwrap_or(e.path()));
                let mut stop = false;
                let _ = searcher.search_path(
                    &matcher,
                    e.path(),
                    LineSink(|lnum, line, is_context| {
                        if st.search_gen.load(SeqCst) != id {
                            stop = true;
                            return false;
                        }
                        if is_context {
                            let _ = tx.send(make_context(&rel, lnum, line));
                            return true;
                        }
                        if total.fetch_add(1, SeqCst) >= MAX_SEARCH_LINES {
                            truncated.store(true, SeqCst);
                            stop = true;
                            return false;
                        }
                        let mut ranges = Vec::new();
                        let _ = matcher.find_iter(line.as_bytes(), |m| {
                            ranges.push((m.start(), m.end()));
                            ranges.len() < 50
                        });
                        if !ranges.is_empty() {
                            let _ = tx.send(make_match(&rel, lnum, line, &ranges));
                        }
                        true
                    }),
                );
                if stop { WalkState::Quit } else { WalkState::Continue }
            })
        });
        drop(tx);
        let files = emitter.join().unwrap_or(0);
        let _ = app.emit(
            "search-done",
            SearchDone {
                id,
                total: total.load(SeqCst).min(MAX_SEARCH_LINES),
                files,
                truncated: truncated.load(SeqCst),
                ms: start.elapsed().as_millis() as u64,
            },
        );
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(q: &str, path: &str) -> Option<(u32, Vec<u32>)> {
        let sq = SegmentQuery::parse(q).expect("segment query");
        let mut m = Matcher::new(Config::DEFAULT.match_paths());
        let mut buf = Vec::new();
        let (score, picked) = sq.score(path, &mut m, &mut buf)?;
        Some((score, sq.indices(path, &picked, &mut m, &mut buf)))
    }

    #[test]
    fn segment_query_only_for_slashed_queries() {
        assert!(SegmentQuery::parse("tabs").is_none());
        assert!(SegmentQuery::parse("src/").is_none());
        assert!(SegmentQuery::parse("a b/c").is_none());
        assert!(SegmentQuery::parse("src/tab").is_some());
    }

    #[test]
    fn segments_match_in_order() {
        assert!(seg("co/but", "src/components/Button.tsx").is_some());
        assert!(seg("but/co", "src/components/Button.tsx").is_none());
        assert!(seg("src/zzz", "src/tabs.ts").is_none());
        // highlights land in the right segments: "co" in components (char 4..), "but" in Button
        let (_, idx) = seg("co/but", "src/components/Button.tsx").unwrap();
        assert_eq!(idx, vec![4, 5, 15, 16, 17]);
    }

    #[test]
    fn file_name_beats_folder() {
        let (file, _) = seg("src/tab", "src/tabs.ts").unwrap();
        let (dir, _) = seg("src/tab", "src/tabular/x.ts").unwrap();
        assert!(file > dir);
    }

    #[test]
    fn filter_globs() {
        let root = Path::new("C:/proj");
        assert!(search_filter(root, " , ").unwrap().is_none());
        let f = search_filter(root, "*.rs, !tests/").unwrap().unwrap();
        assert!(f.matched(Path::new("C:/proj/src/a.rs"), false).is_whitelist());
        assert!(f.matched(Path::new("C:/proj/src/a.ts"), false).is_ignore());
        assert!(f.matched(Path::new("C:/proj/tests"), true).is_ignore());
        assert!(search_filter(root, "a[").is_err());
    }
}
