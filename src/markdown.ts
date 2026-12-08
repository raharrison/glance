// Markdown preview: GFM via marked, sanitized with DOMPurify, code blocks highlighted
// with the same Lezer grammars the editor uses.
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { convertFileSrc } from "@tauri-apps/api/core";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightCode } from "@lezer/highlight";
import { codeHighlighter, isDarkTheme } from "./theme";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { dirname, safeDecode, toast } from "./util";

const marked = new Marked({ gfm: true });

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Maths as on GitHub: $inline$ and $$ blocks $$ become placeholders that KaTeX fills in after
// sanitizing (renderMath), so KaTeX only loads for documents that have maths.
marked.use({
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src: string) => src.match(/^\$\$/m)?.index,
      tokenizer(src: string) {
        const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
        if (m) return { type: "mathBlock", raw: m[0], text: m[1].trim() };
      },
      renderer: (t) => `<div data-math="block">${escapeHtml(t.text as string)}</div>\n`,
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src: string) => { const i = src.indexOf("$"); return i < 0 ? undefined : i; },
      tokenizer(src: string) {
        // no space just inside the dollars and no digit right after the closing one ("$5 and $10")
        const m = /^\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
        if (m) return { type: "mathInline", raw: m[0], text: m[1] };
      },
      renderer: (t) => `<span data-math="inline">${escapeHtml(t.text as string)}</span>`,
    },
  ],
});

export const isMarkdown = (name: string) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(name);

/** True for "https:", "mailto:", "//host/..." etc, but not for Windows drive paths like "C:/". */
export const isExternal = (href: string) =>
  href.startsWith("//") || (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href));

/**
 * Ids and names coming from the document get this prefix (like on GitHub), so they
 * can never collide with the app's own element ids (#palette, #welcome, ...).
 */
export const ID_PREFIX = "user-content-";

// Untrusted documents: no styling of the app, no forms, no scripts (DOMPurify's defaults).
const PURIFY = {
  FORBID_TAGS: ["style", "form", "button", "textarea", "select", "dialog"],
  FORBID_ATTR: ["style"],
  SANITIZE_NAMED_PROPS: true,
};
// Our own instance: the hook below must not reach other users of DOMPurify (Mermaid sanitizes its
// diagrams with it, and they need their classes)
const purify = DOMPurify(window);
// app classes (hidden, toast, ...) must not be usable either; only marked's code languages survive
purify.addHook("uponSanitizeAttribute", (node, data) => {
  if (data.attrName === "class" && !(node.nodeName === "CODE" && /^language-[\w+#.-]+$/.test(data.attrValue))) {
    data.keepAttr = false;
  }
});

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

const slug = (s: string) =>
  s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

async function highlightBlock(code: HTMLElement, lang: string) {
  const desc = LanguageDescription.matchLanguageName(languages, lang, true);
  if (!desc) return;
  let support;
  try { support = await desc.load(); } catch { return; }
  if (!code.isConnected) return;
  const text = code.textContent ?? "";
  const tree = support.language.parser.parse(text);
  const frag = document.createDocumentFragment();
  highlightCode(
    text,
    tree,
    codeHighlighter,
    (t, cls) => {
      if (!cls) return frag.append(t);
      const s = document.createElement("span");
      s.className = cls;
      s.textContent = t;
      frag.append(s);
    },
    () => frag.append("\n"),
  );
  code.replaceChildren(frag);
}

/** Lines (1-based) each top-level block starts on are marked with empty `<span data-line>` elements,
 *  so the preview and the source can show the same place (previewTopLine / scrollPreviewToLine). */
function parseWithLines(text: string): string {
  const tokens = marked.lexer(text);
  let line = 1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== "space") {
      const mark = `<span data-line="${line}"></span>`;
      tokens.splice(i++, 0, { type: "html", block: true, pre: false, raw: "", text: mark });
    }
    for (let k = t.raw.indexOf("\n"); k >= 0; k = t.raw.indexOf("\n", k + 1)) line++;
  }
  return marked.parser(tokens);
}

export function renderMarkdown(container: HTMLElement, text: string, filePath: string, root: string | null) {
  const raw = parseWithLines(text);
  const article = document.createElement("article");
  article.className = "markdown-body";
  article.innerHTML = purify.sanitize(raw, PURIFY);
  container.replaceChildren(article);

  const used = new Map<string, number>();
  article.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((h) => {
    const s = slug(h.textContent ?? "");
    const n = used.get(s) ?? 0;
    used.set(s, n + 1);
    h.id = ID_PREFIX + (n ? `${s}-${n}` : s);
  });

  // task list checkboxes are the only inputs that make sense in a document
  article.querySelectorAll("input").forEach((i) => {
    if (i.type === "checkbox") i.disabled = true;
    else i.remove();
  });

  article.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src");
    if (!src || isExternal(src)) return;
    img.src = convertFileSrc(resolvePath(filePath, src.split(/[?#]/)[0], root));
  });

  article.querySelectorAll("table").forEach((t) => {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    t.replaceWith(wrap);
    wrap.append(t);
  });

  // ```math blocks (GitHub) are maths too
  article.querySelectorAll<HTMLElement>("pre > code.language-math").forEach((code) => {
    const div = document.createElement("div");
    div.dataset.math = "block";
    div.textContent = code.textContent;
    code.parentElement!.replaceWith(div);
  });
  const maths = [...article.querySelectorAll<HTMLElement>("[data-math]")];
  // (what they replace changes height: the browser keeps the scrolled view in place, scroll anchoring)
  if (maths.length) renderMath(maths);
  const diagrams = [...article.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];
  if (diagrams.length) renderDiagrams(diagrams);

  article.querySelectorAll<HTMLElement>("pre > code").forEach((code) => {
    const m = code.className.match(/language-([\w+#.-]+)/);
    const pre = code.parentElement!;
    if (m?.[1] === "mermaid") return; // becomes a diagram
    if (m) {
      pre.dataset.lang = m[1];
      highlightBlock(code, m[1]);
    }
    const copy = document.createElement("button");
    copy.className = "copy-btn";
    copy.textContent = "Copy";
    copy.onclick = async () => {
      try { await writeText(code.textContent ?? ""); } catch (e) { return toast(`Copy failed: ${e}`); }
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    };
    pre.append(copy);
  });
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

/** Fill maths placeholders with KaTeX (loaded the first time a document has maths). */
async function renderMath(els: HTMLElement[]) {
  let katex: typeof import("katex").default;
  try {
    [{ default: katex }] = await Promise.all([import("katex"), import("katex/dist/katex.min.css")]);
  } catch (e) {
    return toast(`Could not load KaTeX: ${e}`);
  }
  for (const el of els) {
    if (!el.isConnected) return; // the document was shown again or closed
    // KaTeX's own sanitizing: no \href / \url and the like (trust: false), errors shown in place
    katex.render(el.textContent ?? "", el, { displayMode: el.dataset.math === "block", throwOnError: false });
  }
}

let diagramSeq = 0;

/** Replace ```mermaid blocks with their diagrams (Mermaid loads the first time one is shown). */
async function renderDiagrams(codes: HTMLElement[]) {
  let mermaid: typeof import("mermaid").default;
  try {
    ({ default: mermaid } = await import("mermaid"));
  } catch (e) {
    return toast(`Could not load Mermaid: ${e}`);
  }
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: isDarkTheme() ? "dark" : "default" });
  for (const code of codes) {
    const pre = code.parentElement;
    if (!pre?.isConnected) return;
    const id = `mermaid-diagram-${++diagramSeq}`;
    try {
      // strict: Mermaid sanitizes the labels and leaves out scripts and click handlers
      const { svg } = await mermaid.render(id, code.textContent ?? "");
      if (!pre.isConnected) return;
      const box = document.createElement("div");
      box.className = "mermaid-diagram";
      box.innerHTML = svg;
      pre.replaceWith(box);
    } catch (e) {
      const note = document.createElement("div");
      note.className = "mermaid-error";
      note.textContent = `Diagram error: ${e instanceof Error ? e.message : e}`;
      pre.after(note);
    } finally {
      // the scratch element Mermaid leaves in the page when a diagram fails
      document.getElementById(`d${id}`)?.remove();
    }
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
