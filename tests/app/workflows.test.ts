// Live reload, git status, bookmarks, the palette and the command list, in the running app.
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { boot, open, press, ROOT, settle, until } from "./helpers";
import { calls, emitEvent, files, git } from "../backend";
import { allCommands } from "../../src/commands";
import { bookmarks, setBookmarks } from "../../src/bookmarks";
import { schema } from "../../src/settings";

let m: Awaited<ReturnType<typeof boot>>;
const P = (rel: string) => `${ROOT}/${rel}`;
const doc = () => m.editor.view.state.doc.toString();
const cursorLine = () => m.editor.view.state.doc.lineAt(m.editor.view.state.selection.main.head).number;

beforeAll(async () => {
  m = await boot({
    "a.txt": "one\ntwo\nthree\n",
    "b.txt": "bee\n",
    "marks.txt": "bee\n",
    "app.log": "start\n",
    "src/main.ts": "export function main() {}\nclass Thing {}\n",
    "README.md": "# Readme\n",
  });
});
beforeEach(() => {
  m.tabs.closeAllTabs();
  m.tabs.activate(null);
  setBookmarks([]);
});

describe("live reload", () => {
  test("a changed file is read again, the cursor kept", async () => {
    await open(m, "a.txt");
    m.editor.view.dispatch({ selection: { anchor: m.editor.view.state.doc.line(2).from } });
    files.set(P("a.txt"), "one\nTWO\nthree\nfour\n");
    await emitEvent("fs-changed", { paths: [P("a.txt")], structure: false, git: false, rescan: false });
    await until(() => doc() === "one\nTWO\nthree\nfour\n", "the new text");
    expect(cursorLine()).toBe(2);
  });

  test("a file that only grew has just its new part read", async () => {
    await open(m, "app.log");
    const before = calls.filter((c) => c.cmd === "read_file").length;
    files.set(P("app.log"), "start\nmore\n");
    await emitEvent("fs-changed", { paths: [P("app.log")], structure: false, git: false, rescan: false });
    await until(() => doc() === "start\nmore\n", "the new line");
    expect(calls.filter((c) => c.cmd === "read_file").length).toBe(before);
    expect(calls.some((c) => c.cmd === "read_bytes" && c.args.offset === 6)).toBe(true);
    // a partly written character is held back until the rest arrives
    const euro = new TextEncoder().encode("€\n");
    files.set(P("app.log"), new Uint8Array([...new TextEncoder().encode("start\nmore\n"), euro[0], euro[1]]));
    await emitEvent("fs-changed", { paths: [P("app.log")], structure: false, git: false, rescan: false });
    await settle(50);
    expect(doc()).toBe("start\nmore\n");
    files.set(P("app.log"), new Uint8Array([...new TextEncoder().encode("start\nmore\n"), ...euro]));
    await emitEvent("fs-changed", { paths: [P("app.log")], structure: false, git: false, rescan: false });
    await until(() => doc() === "start\nmore\n€\n", "the whole character");
  });

  test("a rewritten file is read whole again", async () => {
    await open(m, "b.txt");
    files.set(P("b.txt"), "different and longer\n");
    await emitEvent("fs-changed", { paths: [P("b.txt")], structure: false, git: false, rescan: false });
    await until(() => doc() === "different and longer\n", "the new text");
  });

  test("a tab not shown yet is left alone; files outside the change are not read", async () => {
    await open(m, "a.txt", { pin: true });
    const before = calls.filter((c) => c.cmd === "read_file").length;
    await emitEvent("fs-changed", { paths: [P("nothing-open.txt")], structure: false, git: false, rescan: false });
    await settle();
    expect(calls.filter((c) => c.cmd === "read_file").length).toBe(before);
  });

  test("new files appear in the tree", async () => {
    files.set(P("new.txt"), "fresh");
    const before = calls.filter((c) => c.cmd === "list_dir").length;
    await emitEvent("fs-changed", { paths: [P("new.txt")], structure: true, git: false, rescan: false });
    await until(() => calls.filter((c) => c.cmd === "list_dir").length > before, "the folder to be listed again");
    files.delete(P("new.txt"));
  });
});

describe("git", () => {
  test("status shows in the tab bar and status bar; markers and changes", async () => {
    Object.assign(git, { branch: "main", head: "abc", files: [[P("a.txt"), "M"], [P("src/"), "U"]] });
    await emitEvent("fs-changed", { paths: [], structure: false, git: true, rescan: false });
    await until(() => m.app.gitBranch === "main", "the git status");
    await open(m, "a.txt", { pin: true });
    await open(m, "src/main.ts", { pin: true });
    const names = [...document.querySelectorAll("#tabbar .tab-name")].map((n) => n.className);
    expect(names).toEqual(["tab-name git-M", "tab-name git-U"]);
    expect(document.querySelector("#status-left")!.textContent).toContain("main");
    // only modified files are compared with HEAD
    expect(calls.some((c) => c.cmd === "git_diff" && c.args.path === P("a.txt"))).toBe(true);
    expect(calls.some((c) => c.cmd === "git_diff" && c.args.path === P("src/main.ts"))).toBe(false);
    Object.assign(git, { branch: null, head: null, files: [] });
  });

  test("the Git view's refresh button reads the status and history again", async () => {
    await open(m, "a.txt", { pin: true });
    m.sidebar.showSideView("git");
    Object.assign(git, { branch: "main", head: "abc", files: [[P("a.txt"), "M"]] });
    const button = document.querySelector<HTMLElement>("#btn-git-refresh")!;
    const rows = () => document.querySelectorAll("#git-changes .g-row").length;
    const logs = () => calls.filter((c) => c.cmd === "git_log" && c.args.path === P("a.txt")).length;
    button.click();
    await until(() => rows() === 1, "the changed file");
    await settle();
    // same HEAD: the history is still asked for again
    const before = logs();
    git.files.push([P("b.txt"), "M"]);
    button.click();
    await until(() => rows() === 2, "the second changed file");
    expect(logs()).toBe(before + 1);
    Object.assign(git, { branch: null, head: null, files: [] });
    button.click();
    await until(() => !m.app.gitBranch, "the status to clear");
    m.sidebar.showSideView("files");
  });
});

describe("bookmarks", () => {
  test("Ctrl+F2 marks the cursor line; F2 / Shift+F2 go round them across files", async () => {
    await open(m, "a.txt", { pin: true });
    m.editor.view.dispatch({ selection: { anchor: m.editor.view.state.doc.line(3).from } });
    press("Ctrl+F2");
    await open(m, "marks.txt", { pin: true });
    press("Ctrl+F2");
    expect(bookmarks().map((b) => [b.path, b.line, b.text])).toEqual([[P("a.txt"), 3, "three"], [P("marks.txt"), 1, "bee"]]);
    expect(document.querySelector("#bookmarks-count")!.textContent).toContain("2");
    press("F2");
    await until(() => m.app.active?.name === "a.txt", "the first bookmark");
    expect(cursorLine()).toBe(3);
    press("F2");
    await until(() => m.app.active?.name === "marks.txt", "the next bookmark");
    press("Shift+F2");
    await until(() => m.app.active?.name === "a.txt", "the previous bookmark");
    // toggling again removes it
    press("Ctrl+F2");
    expect(bookmarks()).toHaveLength(1);
  });
});

describe("palette", () => {
  const items = () => [...document.querySelectorAll("#palette-list .pal-item")].map((i) => i.textContent);
  const input = () => document.querySelector<HTMLInputElement>("#palette-input")!;
  const type = async (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input"));
    await settle();
  };

  test("Ctrl+P finds files; Enter opens the selected one", async () => {
    press("Ctrl+P");
    expect(document.querySelector("#palette")!.classList.contains("hidden")).toBe(false);
    await type("mats");
    expect(items().join()).toContain("main.ts");
    press("Enter", input());
    await until(() => m.app.active?.name === "main.ts", "the file to open");
    expect(document.querySelector("#palette")!.classList.contains("hidden")).toBe(true);
  });

  test("file:line opens at the line", async () => {
    press("Ctrl+P");
    await type("a.txt:2");
    press("Enter", input());
    await until(() => m.app.active?.name === "a.txt", "the file to open");
    await settle();
    expect(cursorLine()).toBe(2);
  });

  test("> lists commands; Escape closes", async () => {
    press("Ctrl+Shift+P");
    await type(">word wrap");
    expect(items()).toEqual([expect.stringContaining("View: Toggle Word Wrap")]);
    const wrap = m.settings.setting("editor.wordWrap");
    press("Enter", input());
    await until(() => m.settings.setting("editor.wordWrap") === !wrap, "the command to run");
    expect(document.querySelector("#palette")!.classList.contains("hidden")).toBe(true);
    press("Ctrl+Shift+P");
    press("Escape", input());
    expect(document.querySelector("#palette")!.classList.contains("hidden")).toBe(true);
  });

  test("@ lists the symbols of the file", async () => {
    await open(m, "src/main.ts");
    press("Ctrl+Shift+O");
    await until(() => items().length >= 2, "the symbols");
    expect(items().join()).toMatch(/main.*Thing/);
    press("Escape", input());
  });
});

describe("commands", () => {
  test("every command has a title, and the key each shows is listed in the README", async () => {
    const readme = (await import("../../README.md?raw")).default;
    for (const c of allCommands()) {
      expect(c.title, c.id).toBeTruthy();
      if (c.id === "app.blockReload") continue;
      const k = c.keys?.[0];
      if (k) expect(readme.includes(k), `${c.id} ${k} in README`).toBe(true);
    }
  });

  test("every setting is listed in the README", async () => {
    const readme = (await import("../../README.md?raw")).default;
    for (const k of Object.keys(schema)) expect(readme.includes(`\`${k}\``), k).toBe(true);
  });

  test("every command can run with nothing open, without throwing", async () => {
    // commands that open dialogs, other programs or reload are left out
    const skip = new Set(["folder.open", "file.openInEditor", "file.revealInExplorer", "folder.openTerminal", "settings.openJson", "dev.startupTimings"]);
    for (const c of allCommands()) {
      if (skip.has(c.id)) continue;
      expect(() => m.commands.runCommand(c.id), c.id).not.toThrow();
    }
    await settle(50);
    press("Escape");
  });
});

describe("logs", () => {
  const E = "\x1b";
  const content = () => document.querySelector(".cm-content")!;

  test("levels are marked and colour codes shown as colours, also in what is added to the file", async () => {
    files.set(P("col.log"), `10:00:00 INFO up\n10:00:01 ${E}[31mERROR${E}[0m boom\n`);
    const t = await open(m, "col.log");
    expect(t.lang).toBe("Log");
    expect(content().querySelector(".log-info")!.textContent).toBe("INFO");
    expect(content().querySelectorAll(".log-line-error").length).toBe(1);
    expect(content().querySelector<HTMLElement>("[style*='--ansi-1']")!.textContent).toBe("ERROR");
    expect(content().textContent).not.toContain("[31m");
    // the text itself is the file's
    expect(doc()).toContain(`${E}[31m`);
    files.set(P("col.log"), files.get(P("col.log")) + `10:00:02 ${E}[33mWARN${E}[0m hm\n`);
    await emitEvent("fs-changed", { paths: [P("col.log")], structure: false, git: false, rescan: false });
    await until(() => content().querySelector(".log-line-warn"), "the new line");
    expect(content().textContent).not.toContain("[33m");
  });

  test("Ctrl+Shift+V shows the file as it is, which is remembered and survives a reload", async () => {
    const path = P("raw.log");
    files.set(path, `10:00:01 ${E}[31mERROR${E}[0m boom\n`);
    const t = await open(m, "raw.log");
    const on = () => document.querySelector("#crumb-actions .segmented .on")?.textContent;
    expect(on()).toBe("Colours");
    // (an earlier test leaves the settings filter focused, where this key pastes)
    (document.activeElement as HTMLElement | null)?.blur();
    press("Ctrl+Shift+V");
    expect(on()).toBe("Source");
    expect(content().textContent).toContain("[31mERROR");
    expect(content().querySelector(".log-line-error")).toBeNull();
    expect(m.settings.setting("log.defaultView")).toBe("source");
    files.set(path, `${E}[31mrewritten${E}[0m\n`);
    await emitEvent("fs-changed", { paths: [path], structure: false, git: false, rescan: false });
    await until(() => doc().includes("rewritten"), "the new text");
    expect(t.log!.mode).toBe("source");
    expect(content().textContent).toContain("[31m");
    document.querySelector<HTMLElement>("#crumb-actions .segmented button")!.click();
    expect(content().textContent).not.toContain("[31m");
    expect(m.settings.setting("log.defaultView")).toBe("preview");
  });

  test("a table with times is not taken for a log", async () => {
    files.set(P("times.csv"), "2026-01-01 10:00:00,1\n2026-01-01 10:00:01,2\n2026-01-01 10:00:02,3\n");
    const t = await open(m, "times.csv");
    expect([t.lang, t.log, t.rich?.kind]).toEqual([undefined, undefined, "table"]);
  });

  test("plain text is not taken for a log", async () => {
    const t = await open(m, "b.txt");
    expect(t.lang).toBeUndefined();
    expect(content().querySelector("[class*='log-']")).toBeNull();
    expect(document.querySelector("#crumb-actions .segmented")).toBeNull();
  });
});
