//! Startup timing: milliseconds since the process started, for the backend's own steps and for the
//! frontend (which converts its `performance.now()` marks with `uptime`). See src/startup.ts.

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use serde::Serialize;

static START: OnceLock<Instant> = OnceLock::new();
static MARKS: Mutex<Vec<(&'static str, f64)>> = Mutex::new(Vec::new());

fn since_start() -> f64 {
    START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

/// Record a backend step (the first call also fixes the start time).
pub fn mark(name: &'static str) {
    let t = since_start();
    MARKS.lock().unwrap_or_else(|e| e.into_inner()).push((name, t));
}

#[derive(Serialize)]
pub struct StartupMarks {
    /// Milliseconds since the process started, now
    uptime: f64,
    marks: Vec<(&'static str, f64)>,
}

#[tauri::command]
pub fn startup_marks() -> StartupMarks {
    StartupMarks { uptime: since_start(), marks: MARKS.lock().unwrap_or_else(|e| e.into_inner()).clone() }
}
