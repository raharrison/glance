//! Finding things in the open folder: fuzzy file names (`fuzzy_find`, over the file index) and
//! file contents (`search`, ripgrep's engine, results streamed to the UI as events).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{self, RecvTimeoutError};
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
    Ok(fuzzy(&index, &query, limit, &recent.unwrap_or_default()))
}

/// The best `limit` paths of `index` (sorted) for `query`, recently opened ones (`recent`, newest
/// first) ranked a little higher. An empty query lists the recent files, then the index in order.
fn fuzzy(index: &[String], query: &str, limit: usize, recent: &[String]) -> Vec<FuzzyHit> {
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
        return out;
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
    out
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
/// The matcher for a search's query and options.
fn build_matcher(opts: &SearchOpts) -> Result<grep_regex::RegexMatcher, String> {
    RegexMatcherBuilder::new()
        .case_insensitive(!opts.case_sensitive)
        .fixed_strings(!opts.regex)
        .word(opts.whole_word)
        .line_terminator(Some(b'\n'))
        .build(&opts.query)
        .map_err(|e| e.to_string())
}

/// Search the files of `root` (or of `opts.dir` inside it) and send every matching line, and the
/// context lines around them, to `tx`; paths are relative to `root`. Stops when `keep_going` turns
/// false or after MAX_SEARCH_LINES matching lines. Returns the number of matching lines and
/// whether the search stopped at the limit.
fn search_files(
    root: &Path,
    opts: &SearchOpts,
    matcher: &grep_regex::RegexMatcher,
    filter: Option<Override>,
    keep_going: &(dyn Fn() -> bool + Sync),
    tx: mpsc::Sender<SearchMatch>,
) -> (usize, bool) {
    let search_root = opts.dir.as_ref().map(PathBuf::from).unwrap_or_else(|| root.to_path_buf());
    let context = opts.context.min(MAX_CONTEXT_LINES);
    let total = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    let mut walk = walker(&search_root, opts.include_ignored);
    if let Some(f) = filter {
        walk.overrides(f);
    }
    walk.build_parallel().run(|| {
        let tx = tx.clone();
        let (total, truncated) = (&total, &truncated);
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .line_number(true)
            .before_context(context)
            .after_context(context)
            .build();
        Box::new(move |r| {
            if !keep_going() {
                return WalkState::Quit;
            }
            let Ok(e) = r else { return WalkState::Continue };
            if !e.file_type().is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }
            let rel = norm(e.path().strip_prefix(root).unwrap_or(e.path()));
            let mut stop = false;
            let _ = searcher.search_path(
                matcher,
                e.path(),
                LineSink(|lnum, line, is_context| {
                    if !keep_going() {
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
    (total.load(SeqCst).min(MAX_SEARCH_LINES), truncated.load(SeqCst))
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
    let matcher = build_matcher(&opts)?;
    let filter = search_filter(&root, &opts.filter)?;
    let st = state.inner().clone();

    std::thread::spawn(move || {
        let start = Instant::now();
        let (tx, rx) = mpsc::channel::<SearchMatch>();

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

        let keep_going = || st.search_gen.load(SeqCst) == id;
        let (total, truncated) = search_files(&root, &opts, &matcher, filter, &keep_going, tx);
        let files = emitter.join().unwrap_or(0);
        let ms = start.elapsed().as_millis() as u64;
        let _ = app.emit("search-done", SearchDone { id, total, files, truncated, ms });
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

    fn paths(list: &[&str]) -> Vec<String> {
        let mut v: Vec<String> = list.iter().map(|s| s.to_string()).collect();
        v.sort();
        v
    }

    #[test]
    fn fuzzy_empty_query_lists_recent_files_first() {
        let index = paths(&["a.rs", "b.rs", "c.rs", "d.rs"]);
        let recent = vec!["c.rs".to_string(), "gone.rs".to_string(), "c.rs".to_string(), "a.rs".to_string()];
        let hits = fuzzy(&index, "  ", 3, &recent);
        let got: Vec<(&str, bool)> = hits.iter().map(|h| (h.path.as_str(), h.recent)).collect();
        // files no longer in the index and repeats are left out
        assert_eq!(got, vec![("c.rs", true), ("a.rs", true), ("b.rs", false)]);
    }

    #[test]
    fn fuzzy_ranks_and_highlights() {
        let index = paths(&["src/tabs.ts", "src/tree.ts", "docs/tables.md", "src/components/Button.tsx", "tests/app/tabs.test.ts"]);
        let hits = fuzzy(&index, "tabs", 10, &[]);
        assert_eq!(hits[0].path, "src/tabs.ts");
        assert!(!hits.iter().any(|h| h.path == "src/tree.ts"));
        assert_eq!(hits[0].indices, vec![4, 5, 6, 7]);
        // a slashed query matches segment by segment
        let hits = fuzzy(&index, "co/but", 10, &[]);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/components/Button.tsx");
        // the limit
        assert_eq!(fuzzy(&index, "s", 2, &[]).len(), 2);
        assert!(fuzzy(&index, "zzz", 10, &[]).is_empty());
    }

    #[test]
    fn fuzzy_recent_files_rank_higher() {
        let index = paths(&["lib/tab.rs", "src/tab.rs"]);
        let plain = fuzzy(&index, "tab.rs", 10, &[]);
        let other = if plain[0].path == "lib/tab.rs" { "src/tab.rs" } else { "lib/tab.rs" };
        let boosted = fuzzy(&index, "tab.rs", 10, &[other.to_string()]);
        assert_eq!(boosted[0].path, other);
        assert!(boosted[0].recent);
    }

    #[test]
    fn long_lines_are_clipped_around_the_match() {
        let line = format!("{}needle{}", "x".repeat(500), "y".repeat(1000));
        let m = make_match("f", 3, &line, &[(500, 506)]);
        assert!(m.clipped);
        assert_eq!(m.text.len(), 600);
        assert_eq!(&m.text[m.ranges[0].0 as usize..m.ranges[0].1 as usize], "needle");
        assert_eq!(m.col, (500, 506));
        let short = make_match("f", 1, "a needle", &[(2, 8)]);
        assert!(!short.clipped);
        assert_eq!(short.ranges, vec![(2, 8)]);
    }

    #[test]
    fn columns_are_utf16() {
        // the emoji is 4 bytes, 2 UTF-16 units; é is 2 bytes, 1 unit
        let line = "é😀 needle";
        let at = line.find("needle").unwrap();
        let m = make_match("f", 1, line, &[(at, at + 6)]);
        assert_eq!(m.col, (4, 10));
        assert_eq!(m.ranges, vec![(4, 10)]);
        // offsets inside a character are widened to the whole character
        assert_eq!(u16span(line, 1, 2), 1);
        assert_eq!(u16span(line, 1, 3), 3);
        let c = make_context("f", 2, &"é".repeat(400));
        assert!(c.context && c.text.len() <= 300 && c.ranges.is_empty());
    }

    fn opts(query: &str) -> SearchOpts {
        SearchOpts {
            query: query.into(), regex: false, case_sensitive: false, whole_word: false,
            dir: None, filter: String::new(), include_ignored: false, context: 0,
        }
    }

    /// (path, line, context) of every line a search sends, sorted
    fn run(root: &Path, o: &SearchOpts) -> (Vec<(String, u64, bool)>, usize, bool) {
        let m = build_matcher(o).unwrap();
        let filter = search_filter(root, &o.filter).unwrap();
        let (tx, rx) = mpsc::channel();
        let (total, truncated) = search_files(root, o, &m, filter, &|| true, tx);
        let mut v: Vec<_> = rx.into_iter().map(|m| (m.path, m.line, m.context)).collect();
        v.sort();
        (v, total, truncated)
    }

    fn sample() -> crate::testutil::TempDir {
        let d = crate::testutil::TempDir::new("search");
        d.write("a.txt", "Needle one\nnothing\nneedles two\n");
        d.write("src/b.rs", "fn needle() {}\n// NEEDLE\n");
        d.write("build/out.txt", "needle in ignored\n");
        d.write(".gitignore", "build/\n");
        d.write("bin.dat", b"needle\0binary");
        d.write(".git/config", "needle in .git\n");
        d
    }

    #[test]
    fn search_finds_lines_in_text_files_not_ignored_ones() {
        let d = sample();
        let (hits, total, truncated) = run(d.path(), &opts("needle"));
        let found: Vec<(&str, u64)> = hits.iter().map(|(p, l, _)| (p.as_str(), *l)).collect();
        assert_eq!(found, vec![("a.txt", 1), ("a.txt", 3), ("src/b.rs", 1), ("src/b.rs", 2)]);
        assert_eq!((total, truncated), (4, false));
        let mut o = opts("needle");
        o.include_ignored = true;
        assert!(run(d.path(), &o).0.iter().any(|(p, _, _)| p == "build/out.txt"));
    }

    #[test]
    fn search_options() {
        let d = sample();
        let lines = |o: &SearchOpts| run(d.path(), o).0.into_iter().map(|(p, l, _)| format!("{p}:{l}")).collect::<Vec<_>>();
        let mut o = opts("Needle");
        o.case_sensitive = true;
        assert_eq!(lines(&o), vec!["a.txt:1"]);
        let mut o = opts("needle");
        o.whole_word = true;
        assert_eq!(lines(&o), vec!["a.txt:1", "src/b.rs:1", "src/b.rs:2"]);
        let mut o = opts(r"fn \w+\(");
        o.regex = true;
        assert_eq!(lines(&o), vec!["src/b.rs:1"]);
        // a regex character is plain text when regex is off
        assert!(lines(&opts(r"fn \w+\(")).is_empty());
        let mut o = opts("needle");
        o.dir = Some(d.s("src"));
        assert_eq!(lines(&o), vec!["src/b.rs:1", "src/b.rs:2"]);
        let mut o = opts("needle");
        o.filter = "*.txt".into();
        assert_eq!(lines(&o), vec!["a.txt:1", "a.txt:3"]);
        let mut o = opts("needle");
        o.filter = "!src/".into();
        assert_eq!(lines(&o), vec!["a.txt:1", "a.txt:3"]);
        let mut o = opts("(unclosed");
        o.regex = true;
        assert!(build_matcher(&o).is_err());
    }

    #[test]
    fn search_context_lines() {
        let d = crate::testutil::TempDir::new("context");
        d.write("f.txt", "1\n2\nhit\n4\n5\n6\n7\n8\nhit\n");
        let mut o = opts("hit");
        o.context = 1;
        let (hits, total, _) = run(d.path(), &o);
        let got: Vec<(u64, bool)> = hits.iter().map(|(_, l, c)| (*l, *c)).collect();
        assert_eq!(got, vec![(2, true), (3, false), (4, true), (8, true), (9, false)]);
        assert_eq!(total, 2);
        // capped at MAX_CONTEXT_LINES before and after
        d.write("f.txt", format!("{}hit\n{}", "x\n".repeat(20), "x\n".repeat(20)));
        o.context = 50;
        assert_eq!(run(d.path(), &o).0.iter().filter(|h| h.2).count(), 2 * MAX_CONTEXT_LINES);
    }

    #[test]
    fn search_stops_at_the_limit_and_when_cancelled() {
        let d = crate::testutil::TempDir::new("limit");
        d.write("many.txt", "hit\n".repeat(MAX_SEARCH_LINES + 50));
        let (hits, total, truncated) = run(d.path(), &opts("hit"));
        assert_eq!(hits.len(), MAX_SEARCH_LINES);
        assert_eq!((total, truncated), (MAX_SEARCH_LINES, true));
        let o = opts("hit");
        let (tx, rx) = mpsc::channel();
        search_files(d.path(), &o, &build_matcher(&o).unwrap(), None, &|| false, tx);
        assert_eq!(rx.into_iter().count(), 0);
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
