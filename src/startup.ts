// Startup timing: marks for the page's steps, merged with the backend's (src-tauri/src/startup.rs) on one
// clock: milliseconds since the process started. "Developer: Startup Timings" in the palette shows them.
import { invoke } from "@tauri-apps/api/core";

const marks: [string, number][] = [];
const once = new Set<string>();

/** Record a step of the startup (later calls with the same name are ignored). */
export function mark(name: string) {
  if (once.has(name)) return;
  once.add(name);
  marks.push([name, performance.now()]);
}

export type Timing = { name: string; ms: number };

/** Every mark, backend and page, in order, in ms since the process started. */
export async function startupTimings(): Promise<Timing[]> {
  const r = await invoke<{ uptime: number; marks: [string, number][] }>("startup_marks");
  // where performance.now() = 0 falls on the process clock
  const offset = r.uptime - performance.now();
  const page: [string, number][] = [...marks];
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (nav) page.push(["html parsed", nav.domInteractive]);
  for (const p of performance.getEntriesByType("paint")) page.push([p.name, p.startTime]);
  return [
    ...r.marks.map(([name, ms]) => ({ name, ms })),
    ...page.map(([name, t]) => ({ name, ms: t + offset })),
  ].sort((a, b) => a.ms - b.ms);
}

// for measuring from outside (DevTools protocol)
(window as unknown as { __startupTimings: typeof startupTimings }).__startupTimings = startupTimings;
