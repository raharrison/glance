// Markdown preview: GFM via marked, sanitized with DOMPurify, code blocks highlighted
// with the same Lezer grammars the editor uses.
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { convertFileSrc } from "@tauri-apps/api/core";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightCode } from "@lezer/highlight";
import { codeHighlighter } from "./theme";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { dirname, safeDecode, toast } from "./util";

const marked = new Marked({ gfm: true });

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
// app classes (hidden, toast, ...) must not be usable either; only marked's code languages survive
DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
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

export function renderMarkdown(container: HTMLElement, text: string, filePath: string, root: string | null) {
  const raw = marked.parse(text, { async: false }) as string;
  const article = document.createElement("article");
  article.className = "markdown-body";
  article.innerHTML = DOMPurify.sanitize(raw, PURIFY);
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

  article.querySelectorAll<HTMLElement>("pre > code").forEach((code) => {
    const m = code.className.match(/language-([\w+#.-]+)/);
    const pre = code.parentElement!;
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
