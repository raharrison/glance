// Git data shared by the git views: commits, file versions, relative dates.
import { invoke } from "@tauri-apps/api/core";
import type { FileContent } from "./state";

export type Commit = {
  sha: string;
  author: string;
  /** Unix seconds */
  time: number;
  summary: string;
  /** Path of the file in this commit, relative to the top of the repository ("" = its current name) */
  path: string;
  /** Commit and path to compare with to see what this commit changed in the file. null: the file was
   *  added here (compare with nothing); absent: don't compare at all */
  parent?: [string, string] | null;
};

export type Blame = {
  commits: Commit[];
  /** Index into `commits`, per line */
  lines: number[];
};

/** Commit id of lines that are not committed yet (git blame). */
export const isUncommitted = (c: Commit) => /^0+$/.test(c.sha);

export const shortSha = (sha: string) => sha.slice(0, 7);

/** The file at `rev` (named `repoPath` there, else by its current name). */
export const gitShow = (path: string, rev: string, repoPath?: string) =>
  invoke<FileContent>("git_show", { path, rev, repoPath: repoPath || null });

/** Text of the file at `rev`: "" when the file is not in it, null when it is not text (binary, too large). */
export async function gitText(path: string, rev: string, repoPath?: string): Promise<string | null> {
  try {
    const c = await gitShow(path, rev, repoPath);
    return c.kind === "text" ? c.content : null;
  } catch {
    return "";
  }
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86400], ["month", 30 * 86400], ["week", 7 * 86400], ["day", 86400], ["hour", 3600], ["minute", 60],
];

/** "3 days ago", "last month", ... */
export function relTime(sec: number) {
  const d = sec - Date.now() / 1000;
  for (const [unit, n] of UNITS) if (Math.abs(d) >= n) return rtf.format(Math.round(d / n), unit);
  return "just now";
}

export const fullDate = (sec: number) =>
  new Date(sec * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Tooltip text of a commit. */
export const commitTitle = (c: Commit) =>
  c.author ? `${c.summary}\n\n${c.author}, ${fullDate(c.time)}\n${c.sha}` : `${c.summary}\n${c.sha}`;
