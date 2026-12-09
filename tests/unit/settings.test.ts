import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { expected, isDefault, onSetting, resetSetting, schema, setSetting, setting, settingDef, settingKeys, THEMES } from "../../src/settings";
import { raw, replaceRaw } from "../../src/store";
import { calls, emitEvent, stored } from "../backend";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => replaceRaw("settings", {}));
afterEach(() => vi.useRealTimers());

test("every default is valid and every setting is described", () => {
  for (const k of settingKeys) {
    const d = settingDef(k);
    expect(d.valid(d.default), k).toBe(true);
    expect(d.title, k).not.toBe("");
    expect(d.description, k).not.toBe("");
    expect(d.section, k).not.toBe("");
    expect(d.description, k).not.toMatch(/\u2014/); // no em dashes in UI text
  }
  expect(THEMES.map((t) => t.value)).toContain(schema["ui.theme"].default);
});

describe("reading", () => {
  test("defaults when unset or invalid", () => {
    expect(setting("editor.fontSize")).toBe(13);
    replaceRaw("settings", { "editor.fontSize": 99, "editor.wordWrap": "yes", "ui.theme": "nope", "editor.tabSize": 4.5 });
    expect(setting("editor.fontSize")).toBe(13);
    expect(setting("editor.wordWrap")).toBe(false);
    expect(setting("ui.theme")).toBe("one-dark");
    replaceRaw("settings", { "editor.fontSize": 20, "editor.wordWrap": true, "ui.theme": "midnight", "window.zoom": 1.3 });
    expect(setting("editor.fontSize")).toBe(20);
    expect(setting("editor.wordWrap")).toBe(true);
    expect(setting("ui.theme")).toBe("midnight");
    expect(setting("window.zoom")).toBe(1.3);
  });

  test("expected() describes what a setting accepts", () => {
    expect(expected(settingDef("editor.wordWrap"))).toBe("true or false");
    expect(expected(settingDef("editor.fontSize"))).toBe("a whole number from 8 to 32");
    expect(expected(settingDef("window.zoom"))).toBe("a number from 0.5 to 2.5");
    expect(expected(settingDef("markdown.defaultView"))).toBe('one of "preview", "source"');
    expect(expected(settingDef("editor.fontFamily"))).toBe("text");
  });
});

describe("changing", () => {
  test("only changes from the default are stored; listeners hear about real changes", async () => {
    const heard: number[] = [];
    onSetting("editor.fontSize", (v) => heard.push(v));
    setSetting("editor.fontSize", 16);
    expect(raw("settings")).toEqual({ "editor.fontSize": 16 });
    setSetting("editor.fontSize", 16); // no change
    setSetting("editor.fontSize", 500 as number); // invalid
    expect(isDefault("editor.fontSize")).toBe(false);
    resetSetting("editor.fontSize");
    expect(raw("settings")).toEqual({});
    expect(isDefault("editor.fontSize")).toBe(true);
    expect(heard).toEqual([16, 13]);
  });

  test("saved once, shortly after a burst of changes", async () => {
    const before = calls.filter((c) => c.cmd === "store_save").length;
    setSetting("editor.tabSize", 2);
    setSetting("editor.tabSize", 8);
    setSetting("editor.minimap", false);
    await wait(400);
    const saves = calls.filter((c) => c.cmd === "store_save").slice(before);
    expect(saves).toHaveLength(1);
    expect(stored.settings).toEqual({ "editor.tabSize": 8, "editor.minimap": false });
  });
});

describe("settings.json edited outside the app", () => {
  test("new values are taken and listeners told; unknown and invalid keys are reported", async () => {
    const heard: boolean[] = [];
    onSetting("editor.lineNumbers", (v) => heard.push(v));
    await emitEvent("settings-changed", { value: { "editor.lineNumbers": false, "bogus.key": 1, "editor.fontSize": "big" }, error: null });
    expect(setting("editor.lineNumbers")).toBe(false);
    expect(heard).toEqual([false]);
    const toast = document.querySelector(".toast")!.textContent!;
    expect(toast).toContain("bogus.key: unknown setting");
    expect(toast).toContain("editor.fontSize: expected a whole number from 8 to 32");
  });

  test("an invalid file keeps the current settings and holds saving until it is fixed", async () => {
    setSetting("editor.fontSize", 15);
    await emitEvent("settings-changed", { value: null, error: "settings.json: expected value at line 1" });
    expect(setting("editor.fontSize")).toBe(15);
    const before = calls.filter((c) => c.cmd === "store_save").length;
    setSetting("editor.fontSize", 17);
    await wait(400);
    expect(calls.filter((c) => c.cmd === "store_save").length).toBe(before);
    expect(document.querySelector(".toast")!.textContent).toMatch(/Not saved: settings.json has errors/);
    // fixed: saving resumes with what is in the file now
    await emitEvent("settings-changed", { value: { "editor.fontSize": 18 }, error: null });
    expect(setting("editor.fontSize")).toBe(18);
    setSetting("editor.fontSize", 19);
    await wait(400);
    expect(stored.settings).toEqual({ "editor.fontSize": 19 });
  });
});
