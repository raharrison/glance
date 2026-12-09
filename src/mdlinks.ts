// What the rest of the app needs from markdown previews without loading the renderer (marked and
// DOMPurify load with markdown.ts the first time a preview shows): file names, links, anchors and
// matching preview and source positions.
import { dirname, safeDecode } from "./util";

export const isMarkdown = (name: string) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(name);

/** True for "https:", "mailto:", "//host/..." etc, but not for Windows drive paths like "C:/". */
export const isExternal = (href: string) =>
  href.startsWith("//") || (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href));

/**
 * Ids and names coming from the document get this prefix (like on GitHub), so they
 * can never collide with the app's own element ids (#palette, #welcome, ...).
 */
export const ID_PREFIX = "user-content-";

export function resolvePath(fromFile: string, href: string, root: string | null): string {
  const rel = safeDecode(href).replace(/\\/g, "/");
  if (/^[a-z]:\//i.test(rel)) return rel;
  const base = rel.startsWith("/") && root ? root : dirname(fromFile);
  // keep the leading "//" of UNC paths (\\server\share)
  const lead = base.startsWith("//") ? "//" : base.startsWith("/") ? "/" : "";
  const out: string[] = [];
  for (const p of [...base.split("/"), ...rel.split("/")]) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      if (!(out.length === 1 && /^[a-z]:$/i.test(out[0]))) out.pop();
    } else out.push(p);
  }
  return lead + out.join("/");
}

/** Scroll the rendered document to `#anchor` (a heading slug or an id / name in raw HTML). */
export function scrollToAnchor(container: HTMLElement, anchor: string) {
  const id = safeDecode(anchor);
  for (const cand of new Set([id, id.toLowerCase()])) {
    const v = CSS.escape(ID_PREFIX + cand);
    const target = container.querySelector(`[id="${v}"], [name="${v}"]`);
    if (target) return target.scrollIntoView({ block: "start" });
  }
}

/** Markers of the source lines of the rendered blocks, top to bottom. */
const lineMarks = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-line]")];

/** The source line (fractional: part way through a block) at the top of the scrolled preview. */
export function previewTopLine(container: HTMLElement): number | null {
  const marks = lineMarks(container);
  if (!marks.length) return null;
  const top = container.scrollTop;
  let i = -1;
  while (i + 1 < marks.length && marks[i + 1].offsetTop <= top + 1) i++;
  if (i < 0) return 1;
  const a = marks[i];
  const b = marks[i + 1];
  const la = Number(a.dataset.line);
  const lb = b ? Number(b.dataset.line) : la + 1;
  const ya = a.offsetTop;
  const yb = b ? b.offsetTop : container.scrollHeight;
  return la + ((lb - la) * (top - ya)) / Math.max(1, yb - ya);
}

/** Scroll the preview so that source line `line` (fractional) is at the top. */
export function scrollPreviewToLine(container: HTMLElement, line: number) {
  const marks = lineMarks(container);
  if (!marks.length) return;
  let i = -1;
  while (i + 1 < marks.length && Number(marks[i + 1].dataset.line) <= line) i++;
  if (i < 0) { container.scrollTop = 0; return; }
  const a = marks[i];
  const b = marks[i + 1];
  const la = Number(a.dataset.line);
  const lb = b ? Number(b.dataset.line) : la + 1;
  const ya = a.offsetTop;
  const yb = b ? b.offsetTop : container.scrollHeight;
  container.scrollTop = ya + ((yb - ya) * (line - la)) / Math.max(1, lb - la);
}
