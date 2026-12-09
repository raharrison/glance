import { beforeEach, expect, test } from "vitest";
import { flushStore, getState, isWindows, loadStore, pathKey, raw, replaceRaw, setState } from "../../src/store";
import { calls, failing, stored } from "../backend";

beforeEach(() => replaceRaw("state", {}));

test("loadStore takes what the backend handed over", async () => {
  (window as unknown as Record<string, unknown>).__GLANCE_STORE__ = { settings: { "editor.fontSize": 20 }, state: { recentRoots: ["C:/x"] }, warnings: ["state.json was invalid"] };
  await loadStore();
  expect(raw("settings")).toEqual({ "editor.fontSize": 20 });
  expect(getState("recentRoots")).toEqual(["C:/x"]);
  // warnings are shown once the page is up
  await new Promise((r) => setTimeout(r, 550));
  expect(document.querySelector(".toast")?.textContent).toBe("state.json was invalid");
});

test("state values are checked when read", () => {
  replaceRaw("state", { recentRoots: ["C:/a", 5, null, "C:/b"], sidebarWidth: -3, searchContext: "yes", recentCommands: "x" });
  expect(getState("recentRoots")).toEqual(["C:/a", "C:/b"]);
  expect(getState("sidebarWidth")).toBeNull();
  expect(getState("searchContext")).toBe(false);
  expect(getState("recentCommands")).toEqual([]);
  expect(getState("searchHistory")).toEqual([]);
  replaceRaw("state", { sidebarWidth: 240, searchContext: true });
  expect(getState("sidebarWidth")).toBe(240);
  expect(getState("searchContext")).toBe(true);
});

test("flushStore writes pending changes at once", async () => {
  setState("searchHistory", ["needle"]);
  await flushStore();
  expect(stored.state).toEqual({ searchHistory: ["needle"] });
  // nothing pending: nothing written
  const n = calls.filter((c) => c.cmd === "store_save").length;
  await flushStore();
  expect(calls.filter((c) => c.cmd === "store_save").length).toBe(n);
});

test("replaceRaw drops changes not saved yet", async () => {
  setState("searchHistory", ["lost"]);
  replaceRaw("state", { searchHistory: ["from disk"] });
  await flushStore();
  expect(stored.state).not.toEqual({ searchHistory: ["lost"] });
  expect(getState("searchHistory")).toEqual(["from disk"]);
});

test("a failed save is reported", async () => {
  failing.set("store_save", "disk full");
  setState("searchHistory", ["x"]);
  await flushStore();
  failing.clear();
  expect(document.querySelector(".toast")?.textContent).toBe("disk full");
});

test("pathKey ignores case on Windows", () => {
  expect(isWindows).toBe(true);
  expect(pathKey("C:/Proj/A")).toBe("c:/proj/a");
});
