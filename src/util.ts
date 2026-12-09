// Small DOM and path helpers shared by the UI modules.
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirname = (p: string) => { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); };
/** Windows: paths ignore letter case and are written with backslashes. */
export const isWindows = /Windows/.test(navigator.userAgent);
/** A path as the system writes it (for copying, other programs): backslashes on Windows. */
export const nativePath = (p: string) => (isWindows ? p.replace(/\//g, "\\") : p);
export const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

/** decodeURIComponent that leaves malformed input (a stray "%") as it is. */
export const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * A queue for async jobs that must not overlap (e.g. writes of the same file): each job starts
 * when the previous one has finished, failed or not.
 */
export function serial() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const p = last.then(job, job);
    last = p.catch(() => {});
    return p;
  };
}

export function toast(msg: string, ms = 1800) {
  document.querySelectorAll(".toast").forEach((t) => t.remove());
  const t = el("div", "toast", msg);
  document.body.append(t);
  setTimeout(() => t.classList.add("out"), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export async function copyText(text: string, what: string) {
  try {
    await writeText(text);
    toast(`Copied ${what}`);
  } catch (e) {
    toast(`Copy failed: ${e}`);
  }
}
