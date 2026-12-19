// Zip archives in the running app: the list, and files opened from it.
import { beforeAll, beforeEach, expect, test } from "vitest";
import { boot, open, press, ROOT, settle, until } from "./helpers";
import { archives, calls, emitEvent, failing, files, git, sessions } from "../backend";

let m: Awaited<ReturnType<typeof boot>>;
const ZIP = `${ROOT}/pack.zip`;
const rows = () => [...document.querySelectorAll<HTMLElement>(".ar-row")];
const labels = () => rows().map((r) => r.querySelector(".ar-label")!.textContent);
const row = (name: string) => rows().find((r) => r.querySelector(".ar-label")!.textContent === name)!;
const names = () => m.app.tabs.map((t) => t.name + (t.preview ? "*" : ""));
const openRow = async (name: string) => {
  row(name).click();
  await until(() => m.app.active?.name === name, `${name} to open`);
  await settle();
};

beforeAll(async () => {
  m = await boot({ "pack.zip": "PK", "broken.zip": "PK", "plain.txt": "plain\n" });
});
beforeEach(async () => {
  archives.set(ZIP, {
    "pkg/main.ts": "export const a = 1;\n", "pkg/docs/readme.md": "# Hi\n\n[code](../main.ts)\n",
    "pkg/logo.png": new Uint8Array([0, 1, 2]),
  });
  m.tabs.closeAllTabs();
  m.tabs.activate(null);
  await open(m, "pack.zip");
  await until(() => rows().length, "the list");
});

test("lists what is inside, a single top folder opened", () => {
  expect(labels()).toEqual(["pkg", "docs", "logo.png", "main.ts"]);
  expect(document.querySelector(".archive .rich-info")!.textContent).toContain("3 files");
  row("docs").click();
  expect(labels()).toEqual(["pkg", "docs", "readme.md", "logo.png", "main.ts"]);
});

test("a file in it opens highlighted, next to the list, and is not treated as a file on disk", async () => {
  Object.assign(git, { branch: "main", head: "abc", files: [] });
  await m.project.refreshProject();
  await until(() => m.app.gitBranch === "main", "git");
  const before = calls.length;
  await openRow("main.ts");
  expect(names()).toEqual(["pack.zip", "main.ts*"]);
  const t = m.app.active!;
  expect([t.lang, t.path]).toEqual(["TypeScript", `${ZIP}/pkg/main.ts`]);
  expect(m.editor.view.state.doc.toString()).toBe("export const a = 1;\n");
  // no git, no reading from disk, no editor for it
  const cmds = calls.slice(before).map((c) => c.cmd);
  expect(cmds.filter((c) => /^(git_|read_)/.test(c))).toEqual([]);
  for (const id of ["file.openInEditor", "bookmarks.toggle", "view.toggleFollow", "git.toggleDiff"]) {
    expect(m.commands.available(m.commands.getCommand(id)), id).toBe(false);
  }
  // left out of the session, and Back goes to the list
  await m.session.saveSession();
  const saved = sessions.get(ROOT.toLowerCase()) as { tabs: { path: string }[] };
  expect(saved.tabs.map((x) => x.path)).toEqual([ZIP]);
  press("Alt+Left");
  await until(() => m.app.active?.name === "pack.zip", "the list again");
  expect(rows().length).toBeGreaterThan(0);
  Object.assign(git, { branch: null, head: null, files: [] });
  await m.project.refreshProject();
});

test("markdown in it is rendered, and its links lead to files in the archive", async () => {
  row("docs").click();
  await openRow("readme.md");
  await until(() => document.querySelector("#rich-view a"), "the preview");
  document.querySelector<HTMLElement>("#rich-view a")!.click();
  await until(() => m.app.active?.name === "main.ts", "the linked file");
  expect(m.app.active!.entry).toEqual({ archive: ZIP, name: "pkg/main.ts" });
});

test("a link finds a file stored with backslashes, in the tab it already has", async () => {
  archives.set(ZIP, { "docs\\readme.md": "[guide](guide.md)\n", "docs\\guide.md": "the guide\n" });
  files.set(ZIP, "PK3");
  await emitEvent("fs-changed", { paths: [ZIP], structure: false, git: false, rescan: false });
  await until(() => labels().includes("docs") && !labels().includes("pkg"), "the new list");
  if (!labels().includes("readme.md")) row("docs").click();
  await openRow("readme.md");
  m.tabs.keepOpen(m.app.active!);
  for (let i = 0; i < 2; i++) {
    await until(() => document.querySelector("#rich-view a"), "the preview");
    document.querySelector<HTMLElement>("#rich-view a")!.click();
    await until(() => m.app.active?.name === "guide.md", "the linked file");
    expect(m.app.active!.error).toBeUndefined();
    expect(m.app.tabs.filter((t) => t.name === "guide.md").length).toBe(1);
    m.tabs.activate(m.app.tabs.find((t) => t.name === "readme.md")!);
  }
});

test("going to a symbol leaves no place in the history that is not on disk", async () => {
  await openRow("main.ts");
  press("Ctrl+Shift+O");
  const input = document.querySelector<HTMLInputElement>("#palette input")!;
  await until(() => document.querySelector("#palette")!.textContent!.includes("a"), "the symbols");
  await settle();
  press("Enter", input);
  await settle();
  press("Alt+Left");
  await until(() => m.app.active?.name === "pack.zip", "the list");
  expect(m.app.tabs.some((t) => t.error)).toBe(false);
});

test("a file keeps its place while the archive can't be read", async () => {
  const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}\n`).join("");
  archives.set(ZIP, { "pkg/main.ts": text });
  await openRow("main.ts");
  m.editor.jumpTo(30);
  const change = () => emitEvent("fs-changed", { paths: [ZIP], structure: false, git: false, rescan: false });
  failing.set("archive_read", "invalid Zip archive");
  for (let i = 0; i < 2; i++) { // (more than one change may come while it is written)
    await change();
    await until(() => m.app.active!.error, "the error");
    await settle();
  }
  failing.delete("archive_read");
  await change();
  await until(() => !m.app.active!.error, "the text");
  await settle();
  expect(m.editor.cursorPos().line).toBe(30);
  expect(m.app.active!.restore).toBeUndefined();
});

test("binary files say so", async () => {
  await openRow("logo.png");
  expect(document.querySelector("#alt-view")!.textContent).toContain("Not a text file");
});

test("a changed archive is listed again, and its open files read again", async () => {
  await openRow("main.ts");
  archives.set(ZIP, { "pkg/main.ts": "changed\n", "pkg/new.ts": "" });
  files.set(ZIP, "PK2");
  await emitEvent("fs-changed", { paths: [ZIP], structure: false, git: false, rescan: false });
  await until(() => m.editor.view.state.doc.toString() === "changed\n", "the new text");
  m.tabs.activate(m.app.tabs[0]);
  await until(() => labels().includes("new.ts"), "the new list");
});

test("an archive that can't be read says why and can show its bytes", async () => {
  archives.set(`${ROOT}/broken.zip`, {});
  failing.set("archive_list", "invalid Zip archive");
  await open(m, "broken.zip");
  failing.delete("archive_list");
  const alt = document.querySelector("#alt-view")!;
  await until(() => alt.textContent!.includes("invalid Zip archive"), "the error");
  alt.querySelector("button")!.click();
  expect(alt.textContent).not.toContain("invalid Zip archive");
});

test("keyboard: arrows and Enter", async () => {
  const body = document.querySelector<HTMLElement>(".ar-body")!;
  body.focus();
  press("ArrowDown", body); // pkg
  press("ArrowLeft", body); // closes it
  expect(labels()).toEqual(["pkg"]);
  press("ArrowRight", body);
  press("End", body);
  press("Enter", body);
  await until(() => m.app.active?.name === "main.ts", "the file");
});
