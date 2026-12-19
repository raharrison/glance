import { beforeEach, describe, expect, test } from "vitest";
import { Text } from "@codemirror/state";
import { loadsRemote, renderMarkdown } from "../../src/markdown";
import { setSetting } from "../../src/settings";
import { scrollToAnchor } from "../../src/mdlinks";

const FILE = "C:/proj/docs/readme.md";

function render(md: string) {
  const host = document.createElement("div");
  document.body.append(host);
  renderMarkdown(host, Text.of(md.split("\n")), FILE, "C:/proj");
  return host.querySelector("article")!;
}

beforeEach(() => setSetting("markdown.remoteContent", false));

describe("sanitising", () => {
  test("no scripts, handlers, styles, forms or frames", () => {
    const a = render(`
<script>alert(1)</script>
<img src="x.png" onerror="alert(1)">
<a href="javascript:alert(1)">js</a>
<div style="position:fixed">styled</div>
<style>body{display:none}</style>
<form action="https://x"><button>go</button><textarea></textarea><select></select></form>
<iframe src="https://x"></iframe><object data="x"></object><embed src="x">
<svg><script>alert(1)</script><a xlink:href="javascript:alert(1)">s</a></svg>
<dialog open>d</dialog>
`);
    const html = a.innerHTML;
    expect(a.querySelector("script, style, form, button, textarea, select, iframe, object, embed, dialog")).toBeNull();
    expect(html).not.toMatch(/onerror|javascript:|style=/i);
  });

  test("the app's classes and ids cannot be used; code languages survive", () => {
    const a = render('<div class="hidden toast" id="palette">x</div>\n\n```js\nlet a\n```\n');
    expect(a.querySelector(".hidden, .toast, #palette")).toBeNull();
    expect(a.querySelector("[id='user-content-palette']")).not.toBeNull();
    expect(a.querySelector("code")!.className).toBe("language-js");
  });

  test("inputs: task list boxes stay, disabled; other inputs go", () => {
    const a = render('- [x] done\n- [ ] todo\n\n<input type="text" value="x"><input type="password">');
    const inputs = [...a.querySelectorAll("input")];
    expect(inputs).toHaveLength(2);
    expect(inputs.every((i) => i.type === "checkbox" && i.disabled)).toBe(true);
    expect(inputs.map((i) => i.checked)).toEqual([true, false]);
  });
});

describe("remote content", () => {
  test("left out by default, alt text and address kept for the reader", () => {
    const a = render('![badge](https://img.shields.io/x.svg)\n\n<img src="//cdn.x/y.png">\n\n<video src="https://x/v.mp4" poster="https://x/p.png"></video>\n\n<img srcset="https://x/a.png 1x, b.png 2x">');
    const imgs = [...a.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([null, null, null]);
    expect(imgs[2].hasAttribute("srcset")).toBe(false);
    expect(imgs[0].classList.contains("image-blocked")).toBe(true);
    expect(imgs[0].alt).toBe("badge");
    expect(imgs[0].title).toContain("https://img.shields.io/x.svg");
    expect(imgs[1].alt).toBe("remote image");
    const v = a.querySelector("video")!;
    expect(v.hasAttribute("poster")).toBe(false);
    expect(v.getAttribute("src")).toBeNull();
  });

  test("shown when the setting is on", () => {
    setSetting("markdown.remoteContent", true);
    const a = render("![badge](https://img.shields.io/x.svg)");
    expect(a.querySelector("img")!.getAttribute("src")).toBe("https://img.shields.io/x.svg");
    expect(a.querySelector(".image-blocked")).toBeNull();
  });

  test("links and data URIs are not remote content", () => {
    const a = render('[site](https://example.com)\n\n![dot](data:image/png;base64,iVBORw0KGgo=)');
    expect(a.querySelector("a")!.getAttribute("href")).toBe("https://example.com");
    expect(a.querySelector("img")!.getAttribute("src")).toMatch(/^data:image\/png/);
  });

  test("loadsRemote", () => {
    expect(loadsRemote("IMG", "src", "https://x/a.png")).toBe(true);
    expect(loadsRemote("IMG", "src", "a.png")).toBe(false);
    expect(loadsRemote("IMG", "src", " data:image/png;base64,AA")).toBe(false);
    expect(loadsRemote("IMG", "srcset", "a.png 1x, https://x/b.png 2x")).toBe(true);
    expect(loadsRemote("IMG", "srcset", "a.png 1x, b.png 2x")).toBe(false);
    expect(loadsRemote("A", "href", "https://x")).toBe(false);
    expect(loadsRemote("AREA", "href", "https://x")).toBe(false);
    expect(loadsRemote("image", "href", "https://x/a.png")).toBe(true);
    expect(loadsRemote("use", "xlink:href", "https://x/s.svg#a")).toBe(true);
    expect(loadsRemote("TD", "background", "https://x/bg.png")).toBe(true);
    expect(loadsRemote("VIDEO", "poster", "//x/p.png")).toBe(true);
    expect(loadsRemote("OBJECT", "data", "https://x")).toBe(true);
    expect(loadsRemote("IMG", "alt", "https://x")).toBe(false);
  });
});

describe("rendering", () => {
  test("local images and media go through the asset protocol, resolved from the file", () => {
    const a = render('![a](img/a%20b.png?raw=1)\n\n![r](/logo.png)\n\n<video src="../v.mp4"></video>');
    const [img, logo] = [...a.querySelectorAll("img")].map((i) => decodeURIComponent(i.getAttribute("src")!));
    expect(img).toMatch(/C:\/proj\/docs\/img\/a b\.png$/);
    expect(logo).toMatch(/C:\/proj\/logo\.png$/);
    expect(decodeURIComponent(a.querySelector("video")!.getAttribute("src")!)).toMatch(/C:\/proj\/v\.mp4$/);
  });

  test("headings get unique prefixed ids", () => {
    const a = render("# Intro\n\n## Intro\n\n## Ünïcode & stuff!\n");
    expect([...a.querySelectorAll("h1, h2")].map((h) => h.id)).toEqual(["user-content-intro", "user-content-intro-1", "user-content-ünïcode--stuff"]);
  });

  test("each block is marked with its source line", () => {
    const a = render("# A\n\npara\n\n- x\n- y\n\n```\ncode\n```\n");
    expect([...a.querySelectorAll("[data-line]")].map((m) => (m as HTMLElement).dataset.line)).toEqual(["1", "3", "5", "8"]);
  });

  test("tables are wrapped to scroll; code blocks get a copy button and their language", () => {
    const a = render("| a | b |\n|---|---|\n| 1 | 2 |\n\n```rust\nfn x() {}\n```\n\n```\nplain\n```\n");
    expect(a.querySelector(".table-wrap > table")).not.toBeNull();
    const pres = [...a.querySelectorAll("pre")];
    expect(pres.map((p) => p.dataset.lang)).toEqual(["rust", undefined]);
    expect(pres.every((p) => p.querySelector(".copy-btn"))).toBe(true);
  });

  test("maths placeholders: inline, block and ```math, not prices", () => {
    const a = render("Cost $5 and $10.\n\nInline $x^2$ here.\n\n$$\na+b\n$$\n\n```math\nc\n```\n");
    const m = [...a.querySelectorAll<HTMLElement>("[data-math]")].map((e) => e.dataset.math);
    expect(m).toEqual(["inline", "block", "block"]);
    expect(a.textContent).toContain("Cost $5 and $10.");
  });

  test("a file in an archive: no local images, remote ones as set", () => {
    const host = document.createElement("div");
    const doc = Text.of(["![logo](/logo.png) ![](img/a.png) ![r](https://x/a.png)", "", '<video src="v.mp4"></video>']);
    setSetting("markdown.remoteContent", true);
    renderMarkdown(host, doc, "C:/proj/a.zip/readme.md", "C:/proj", true);
    const imgs = [...host.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([null, null, "https://x/a.png"]);
    expect(imgs.map((i) => i.alt)).toEqual(["logo", "image in archive", "r"]);
    expect(imgs.map((i) => i.classList.contains("image-blocked"))).toEqual([true, true, false]);
    expect(host.querySelector("video")!.hasAttribute("src")).toBe(false);
  });

  test("the same document renders from cache identically, per setting", () => {
    const doc = Text.of(["![a](https://x/a.png)", "", "# T"]);
    const host = document.createElement("div");
    renderMarkdown(host, doc, FILE, null);
    const first = host.innerHTML;
    renderMarkdown(host, doc, FILE, null);
    expect(host.innerHTML).toBe(first);
    setSetting("markdown.remoteContent", true);
    renderMarkdown(host, doc, FILE, null);
    expect(host.querySelector("img")!.getAttribute("src")).toBe("https://x/a.png");
  });

  test("scrollToAnchor finds headings and raw ids, any case", () => {
    const a = render('# Getting Started\n\n<a name="Raw"></a>\n');
    const host = a.parentElement!;
    let hit: Element | null = null;
    Element.prototype.scrollIntoView = function () { hit = this; };
    scrollToAnchor(host, "getting-started");
    expect(hit).toBe(a.querySelector("h1"));
    scrollToAnchor(host, "Raw");
    expect(hit).toBe(a.querySelector("a[name]"));
    hit = null;
    scrollToAnchor(host, "missing");
    expect(hit).toBeNull();
  });
});
