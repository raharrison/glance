// Which view each kind of file gets, and switching between a rendered view and the source.
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { boot, open, press, settle, until } from "./helpers";
import { addFiles } from "../backend";

let m: Awaited<ReturnType<typeof boot>>;
const shown = () => (["#editor", "#rich-view", "#alt-view", "#welcome"] as const).filter((s) => !document.querySelector(s)!.classList.contains("hidden"));
const alt = () => document.querySelector("#alt-view")!;
const rich = () => document.querySelector("#rich-view")!;

beforeAll(async () => {
  m = await boot({
    "code.ts": "export const x = 1;\n",
    "doc.md": "# Title\n\nSome *text*.\n\n![logo](img/logo.png)\n",
    "data.json": '{"name": "glance", "list": [1, 2, 3]}',
    "bad.json": '{"name": }',
    "conf.yaml": "a: 1\nb: [x, y]\n",
    "table.csv": "name,count\nb,10\na,2\n",
    "img/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]),
    "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
    "blob.bin": new Uint8Array([0, 1, 2, 3, 0x41, 0x42, 0xff]),
    "manual.pdf": "%PDF-1.4",
    "song.mp3": new Uint8Array([1, 2, 3]),
    "clip.mp4": new Uint8Array([1, 2, 3]),
  });
  addFiles({ "C:/elsewhere/pic.png": new Uint8Array([0x89, 0x50]) });
});
beforeEach(() => {
  m.tabs.closeAllTabs();
  m.tabs.activate(null);
  m.settings.resetSetting("markdown.defaultView");
  m.settings.resetSetting("tree.defaultView");
  m.settings.resetSetting("table.defaultView");
});

test("no tab: the welcome screen", () => {
  expect(shown()).toEqual(["#welcome"]);
});

test("code opens in the editor, highlighted with its language", async () => {
  const t = await open(m, "code.ts");
  expect(shown()).toEqual(["#editor"]);
  expect(t.lang).toBe("TypeScript");
  expect(document.querySelector("#status-right")!.textContent).toContain("TypeScript");
});

describe("markdown", () => {
  test("opens as a preview; Ctrl+Shift+V switches to the source and is remembered", async () => {
    const t = await open(m, "doc.md");
    await until(() => rich().querySelector("article h1"), "the preview");
    expect(shown()).toEqual(["#rich-view"]);
    expect(rich().querySelector("h1")!.textContent).toBe("Title");
    const img = rich().querySelector("img")!;
    expect(decodeURIComponent(img.src)).toContain("C:/proj/img/logo.png");
    press("Ctrl+Shift+V");
    await settle();
    expect(t.rich!.mode).toBe("source");
    expect(shown()).toEqual(["#editor"]);
    expect(m.settings.setting("markdown.defaultView")).toBe("source");
    press("Ctrl+Shift+V");
    await until(() => !rich().classList.contains("hidden"), "the preview again");
    expect(m.settings.setting("markdown.defaultView")).toBe("preview");
  });

  test("the default view setting decides how it opens", async () => {
    m.settings.setSetting("markdown.defaultView", "source");
    await open(m, "doc.md");
    expect(shown()).toEqual(["#editor"]);
  });

  test("turning remote images on draws the preview again", async () => {
    addFiles({ "C:/proj/remote.md": "![b](https://x.org/b.png)\n" });
    await open(m, "remote.md");
    await until(() => rich().querySelector("img"), "the preview");
    expect(rich().querySelector("img")!.getAttribute("src")).toBeNull();
    m.settings.setSetting("markdown.remoteContent", true);
    await until(() => rich().querySelector("img")?.getAttribute("src") === "https://x.org/b.png", "the image to be loaded");
    m.settings.setSetting("markdown.remoteContent", false);
  });
});

describe("data files", () => {
  test("JSON opens as source by default, as a tree when set so", async () => {
    await open(m, "data.json");
    expect(shown()).toEqual(["#editor"]);
    m.tabs.closeAllTabs();
    m.settings.setSetting("tree.defaultView", "preview");
    await open(m, "data.json");
    await until(() => rich().querySelector(".dtree"), "the tree");
    const keys = [...rich().querySelectorAll(".dt-key")].map((k) => k.textContent);
    expect(keys).toContain("name");
    expect(keys).toContain("list");
  });

  test("invalid JSON shows the error with a way to the source", async () => {
    m.settings.setSetting("tree.defaultView", "preview");
    await open(m, "bad.json");
    await until(() => rich().querySelector(".rich-error"), "the error");
    const box = rich().querySelector(".rich-error")!;
    expect(box.textContent).toMatch(/Unexpected character/);
    box.querySelector<HTMLButtonElement>("button")!.click();
    await settle();
    expect(shown()).toEqual(["#editor"]);
  });

  test("YAML opens as a tree too", async () => {
    m.settings.setSetting("tree.defaultView", "preview");
    await open(m, "conf.yaml");
    await until(() => rich().querySelector(".dtree"), "the tree");
    expect([...rich().querySelectorAll(".dt-key")].map((k) => k.textContent)).toEqual(expect.arrayContaining(["a", "b"]));
  });

  test("CSV opens as a table", async () => {
    await open(m, "table.csv");
    await until(() => rich().querySelector(".tbl"), "the table");
    expect([...rich().querySelectorAll(".tb-head .tb-cell")].map((c) => c.textContent)).toEqual(["#", "name", "count"]);
    expect(rich().querySelector(".rich-info")!.textContent).toMatch(/2 rows/);
  });
});

describe("files without text", () => {
  test("images inside the folder are shown; SVG can show its source", async () => {
    await open(m, "img/logo.png");
    expect(shown()).toEqual(["#alt-view"]);
    expect(decodeURIComponent(alt().querySelector("img")!.src)).toContain("C:/proj/img/logo.png");
    await open(m, "icon.svg");
    const btn = [...alt().querySelectorAll("button")].find((b) => b.textContent === "View source")!;
    btn.click();
    await until(() => !document.querySelector("#editor")!.classList.contains("hidden"), "the SVG source");
    expect(m.editor.view.state.doc.toString()).toContain("<svg");
  });

  test("files outside the folder are not served: a note instead", async () => {
    await m.tabs.openFile("C:/elsewhere/pic.png");
    await settle();
    expect(alt().textContent).toContain("Outside the open folder");
    expect(alt().querySelector("img")).toBeNull();
  });

  test("PDF, audio and video", async () => {
    await open(m, "manual.pdf");
    expect(decodeURIComponent(alt().querySelector("iframe")!.src)).toContain("C:/proj/manual.pdf");
    await open(m, "song.mp3");
    expect(alt().querySelector("audio")).not.toBeNull();
    await open(m, "clip.mp4");
    expect(alt().querySelector("video")).not.toBeNull();
  });

  test("binary files open as hex, and can be opened as text", async () => {
    const t = await open(m, "blob.bin");
    expect(alt().querySelector(".rich-info")!.textContent).toMatch(/Binary/);
    const btn = [...alt().querySelectorAll("button")].find((b) => b.textContent === "Open as text")!;
    btn.click();
    await until(() => t.content?.kind === "text", "the file as text");
    expect(t.force).toBe(true);
  });
});
