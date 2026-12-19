// Markdown preview: GFM via marked, sanitized with DOMPurify, code blocks highlighted
// with the same Lezer grammars the editor uses.
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Text } from "@codemirror/state";
import { languageNamed } from "./languages";
import { highlightCode } from "@lezer/highlight";
import { codeHighlighter, isDarkTheme } from "./theme";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ID_PREFIX, isExternal, resolvePath } from "./mdlinks";
import { toast } from "./util";
import { setting } from "./settings";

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
  if (!allowRemote && loadsRemote(node.nodeName, data.attrName, data.attrValue)) {
    data.keepAttr = false;
    if (node.nodeName === "IMG" && data.attrName === "src") node.setAttribute("data-remote-src", data.attrValue);
  }
});

/** Whether remote images and media load (the `markdown.remoteContent` setting, read per render) */
let allowRemote = false;

/** Attributes that make the webview fetch a URL as the page shows (links only load when clicked) */
const FETCH_ATTRS = new Set(["src", "srcset", "poster", "background", "href", "xlink:href", "data"]);

/** True if attribute `attr` of element `tag` would fetch something from another server. */
export function loadsRemote(tag: string, attr: string, value: string): boolean {
  const a = attr.toLowerCase();
  if (!FETCH_ATTRS.has(a)) return false;
  if ((a === "href" || a === "xlink:href") && /^a(rea)?$/i.test(tag)) return false;
  // srcset: comma-separated "url size" candidates
  const urls = a === "srcset" ? value.split(",").map((c) => c.trim().split(/\s+/)[0]) : [value.trim()];
  return urls.some((u) => isExternal(u) && !/^data:/i.test(u));
}

/** Drop what would load from other servers in `root` (an inert template's content: nothing has loaded). */
function stripRemote(root: DocumentFragment) {
  for (const node of root.querySelectorAll("*")) {
    for (const { name, value } of [...node.attributes]) {
      if (loadsRemote(node.nodeName, name, value)) node.removeAttribute(name);
    }
  }
}

const slug = (s: string) =>
  s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

async function highlightBlock(code: HTMLElement, lang: string) {
  const desc = languageNamed(lang);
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

/** Sanitized HTML of each document shown (parsing and sanitizing is most of the work), with remote
 *  content allowed (`true`) and not (`false`) */
const htmlCache = { true: new WeakMap<Text, string>(), false: new WeakMap<Text, string>() };

/** Render markdown document `doc` of file `filePath` into `container`. For a file `inArchive` the images and
 *  media next to it are left out: they are not on disk, and their paths could name an unrelated file that is. */
export function renderMarkdown(container: HTMLElement, doc: Text, filePath: string, root: string | null, inArchive = false) {
  allowRemote = setting("markdown.remoteContent");
  const cache = htmlCache[`${allowRemote}`];
  let html = cache.get(doc);
  if (html === undefined) cache.set(doc, (html = purify.sanitize(parseWithLines(doc.toString()), PURIFY)));
  const article = document.createElement("article");
  article.className = "markdown-body";
  article.innerHTML = html;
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

  // local files through the asset protocol (which serves the open folder only)
  article.querySelectorAll<HTMLImageElement | HTMLMediaElement | HTMLSourceElement>("img, video, audio, source").forEach((m) => {
    const src = m.getAttribute("src");
    if (!src || isExternal(src)) return;
    if (inArchive) {
      m.removeAttribute("src");
      m.removeAttribute("srcset");
      if (m instanceof HTMLImageElement) {
        m.classList.add("image-blocked");
        m.title = `Images inside an archive are not shown: ${src}`;
        if (!m.alt) m.alt = "image in archive";
      }
      return;
    }
    m.src = convertFileSrc(resolvePath(filePath, src.split(/[?#]/)[0], root));
  });
  article.querySelectorAll<HTMLImageElement>("img[data-remote-src]").forEach((img) => {
    img.classList.add("image-blocked");
    img.title = `Remote image not loaded: ${img.dataset.remoteSrc}\nTurn on "Load remote images in markdown" in Settings to show it.`;
    if (!img.alt) img.alt = "remote image";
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
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: isDarkTheme() ? "dark" : "default",
    // Mermaid 12's themes give every node a light grey drop shadow and a gradient border, which look
    // like a bevel on a dark page: flat shapes instead
    themeVariables: { dropShadow: "none", useGradient: false },
  });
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
      // parsed in a template, whose content loads nothing, so remote images in labels can be dropped first
      const tpl = document.createElement("template");
      tpl.innerHTML = svg;
      if (!setting("markdown.remoteContent")) stripRemote(tpl.content);
      box.append(tpl.content);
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
