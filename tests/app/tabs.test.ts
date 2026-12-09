// Opening, previewing, pinning, closing and cycling tabs in the running app.
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { boot, open, press, ROOT, settle, until } from "./helpers";

let m: Awaited<ReturnType<typeof boot>>;
const names = () => m.app.tabs.map((t) => t.name + (t.preview ? "*" : "") + (t.pinned ? "^" : ""));
const tabBar = () => [...document.querySelectorAll("#tabbar .tab")].map((d) => d.querySelector(".tab-name")!.textContent);

beforeAll(async () => {
  m = await boot({
    "a.txt": "alpha\n", "b.txt": "beta\n", "c.txt": "gamma\n", "d.txt": "delta\n",
    "src/a.txt": "another a\n", "notes.md": "# Notes\n",
  });
});
beforeEach(() => {
  m.tabs.closeAllTabs();
  m.tabs.activate(null);
  m.settings.setSetting("tabs.preview", true);
});

describe("preview tabs", () => {
  test("a single open is a preview tab, replaced by the next one", async () => {
    await open(m, "a.txt");
    expect(names()).toEqual(["a.txt*"]);
    await open(m, "b.txt");
    expect(names()).toEqual(["b.txt*"]);
    expect(m.editor.view.state.doc.toString()).toBe("beta\n");
  });

  test("opening with pin keeps the tab, and the next preview goes after it", async () => {
    await open(m, "a.txt", { pin: true });
    await open(m, "b.txt");
    await open(m, "c.txt");
    expect(names()).toEqual(["a.txt", "c.txt*"]);
    // opening the preview tab's file again with pin keeps it
    await open(m, "c.txt", { pin: true });
    expect(names()).toEqual(["a.txt", "c.txt"]);
  });

  test("with preview tabs off every open is a kept tab, and turning them off keeps the preview tab", async () => {
    await open(m, "a.txt");
    m.settings.setSetting("tabs.preview", false);
    expect(names()).toEqual(["a.txt"]);
    await open(m, "b.txt");
    expect(names()).toEqual(["a.txt", "b.txt"]);
  });

  test("double-clicking a tab keeps it", async () => {
    await open(m, "a.txt");
    const tab = document.querySelector<HTMLElement>("#tabbar .tab")!;
    tab.click();
    document.querySelector<HTMLElement>("#tabbar .tab")!.click();
    expect(names()).toEqual(["a.txt"]);
  });
});

describe("opening", () => {
  test("the same file opens once; tabs with the same name show their folder", async () => {
    await open(m, "a.txt", { pin: true });
    await open(m, "src/a.txt", { pin: true });
    await open(m, "a.txt");
    expect(names()).toEqual(["a.txt", "a.txt"]);
    expect(m.app.active!.path).toBe(`${ROOT}/a.txt`);
    expect([...document.querySelectorAll("#tabbar .tab-hint")].map((h) => h.textContent)).toEqual(["proj", "src"]);
  });

  test("a new tab goes right after the active one", async () => {
    await open(m, "a.txt", { pin: true });
    await open(m, "b.txt", { pin: true });
    m.tabs.activate(m.app.tabs[0]);
    await open(m, "c.txt", { pin: true });
    expect(names()).toEqual(["a.txt", "c.txt", "b.txt"]);
  });

  test("opening at a line puts the cursor there", async () => {
    const t = await open(m, "notes.md", { pin: true });
    await m.tabs.openFile(t.path, { line: 1, c0: 2, c1: 7 });
    await settle();
    // jumping to a line shows a rendered file's source
    expect(t.rich!.mode).toBe("source");
    expect(m.editor.view.state.selection.main.from).toBe(2);
    expect(m.editor.view.state.selection.main.to).toBe(7);
  });

  test("a missing file opens as an error tab", async () => {
    await m.tabs.openFile(`${ROOT}/missing.txt`, { pin: true });
    const t = m.app.active!;
    await settle();
    expect(t.error).toMatch(/cannot find/);
    expect(document.querySelector("#alt-view")?.textContent ?? document.body.textContent).toContain("Could not open file");
  });
});

describe("pinning and closing", () => {
  async function four() {
    for (const f of ["a.txt", "b.txt", "c.txt", "d.txt"]) await open(m, f, { pin: true });
  }

  test("pinned tabs move to the left and stay there", async () => {
    await four();
    m.tabs.setPinned(m.app.tabs[2], true);
    m.tabs.setPinned(m.app.tabs[3], true);
    expect(names()).toEqual(["c.txt^", "d.txt^", "a.txt", "b.txt"]);
    m.tabs.setPinned(m.app.tabs[0], false);
    expect(names()).toEqual(["d.txt^", "c.txt", "a.txt", "b.txt"]);
    // a new tab never lands among the pinned ones
    m.tabs.activate(m.app.tabs[0]);
    await open(m, "notes.md", { pin: true });
    expect(names()[1]).toBe("notes.md");
  });

  test("closing the active tab shows its right neighbour, else its left", async () => {
    await four();
    m.tabs.activate(m.app.tabs[1]);
    m.tabs.closeTab(m.app.active!);
    expect(m.app.active!.name).toBe("c.txt");
    m.tabs.activate(m.app.tabs[2]);
    m.tabs.closeTab(m.app.active!);
    expect(m.app.active!.name).toBe("c.txt");
    expect(names()).toEqual(["a.txt", "c.txt"]);
    m.tabs.closeTabs([...m.app.tabs]);
    expect(m.app.active).toBeNull();
    expect(m.editor.view.state.doc.length).toBe(0);
  });

  test("Close Others and Close All leave pinned tabs open", async () => {
    await four();
    m.tabs.setPinned(m.app.tabs[0], true);
    m.tabs.activate(m.app.tabs[2]);
    m.commands.runCommand("tabs.closeOthers");
    expect(names()).toEqual(["a.txt^", "c.txt"]);
    m.commands.runCommand("tabs.closeAll");
    expect(names()).toEqual(["a.txt^"]);
  });

  test("middle-click closes, but not a pinned tab", async () => {
    await four();
    m.tabs.setPinned(m.app.tabs[0], true);
    const tabs = () => [...document.querySelectorAll<HTMLElement>("#tabbar .tab")];
    tabs()[0].dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    tabs()[1].dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    expect(names()).toEqual(["a.txt^", "c.txt", "d.txt"]);
  });

  test("Ctrl+W closes, Ctrl+Shift+T reopens where it was, not as a preview", async () => {
    await four();
    m.tabs.activate(m.app.tabs[1]);
    press("Ctrl+W");
    expect(names()).toEqual(["a.txt", "c.txt", "d.txt"]);
    press("Ctrl+Shift+T");
    await until(() => m.app.active?.name === "b.txt", "the closed tab to come back");
    expect(m.app.active!.preview).toBe(false);
    // nothing more to reopen: no change
    press("Ctrl+Shift+T");
    await settle();
    expect(m.app.tabs.filter((t) => t.name === "b.txt")).toHaveLength(1);
  });
});

test("Ctrl+Tab / Ctrl+Shift+Tab cycle round", async () => {
  for (const f of ["a.txt", "b.txt", "c.txt"]) await open(m, f, { pin: true });
  press("Ctrl+Tab");
  expect(m.app.active!.name).toBe("a.txt");
  press("Ctrl+Shift+Tab");
  expect(m.app.active!.name).toBe("c.txt");
  press("Ctrl+Shift+Tab");
  expect(m.app.active!.name).toBe("b.txt");
});

test("back and forward move between places", async () => {
  await open(m, "a.txt", { pin: true });
  await open(m, "b.txt", { pin: true });
  await open(m, "c.txt", { pin: true });
  await m.session.navigate(-1);
  expect(m.app.active!.name).toBe("b.txt");
  await m.session.navigate(-1);
  expect(m.app.active!.name).toBe("a.txt");
  await m.session.navigate(1);
  expect(m.app.active!.name).toBe("b.txt");
  // a closed tab is opened again to go back to it
  m.tabs.closeTab(m.app.tabs.find((t) => t.name === "a.txt")!);
  await m.session.navigate(-1);
  expect(m.app.active!.name).toBe("a.txt");
});

test("the tab bar shows the tabs in order, the active one marked", async () => {
  await open(m, "a.txt", { pin: true });
  await open(m, "b.txt");
  expect(tabBar()).toEqual(["a.txt", "b.txt"]);
  expect(document.querySelector("#tabbar .tab.active .tab-name")!.textContent).toBe("b.txt");
  expect(document.querySelector("#tabbar .tab.preview .tab-name")!.textContent).toBe("b.txt");
});
