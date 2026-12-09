import { describe, expect, test, vi } from "vitest";
import { available, command, fullTitle, getCommand, handleKey, keyParts, noteUsed, recentCommands, runCommand, shortcut } from "../../src/commands";

const key = (k: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean; composing?: boolean } = {}) =>
  new KeyboardEvent("keydown", { key: k, ctrlKey: mods.ctrl, shiftKey: mods.shift, altKey: mods.alt, metaKey: mods.meta, isComposing: mods.composing, cancelable: true });

test("keyParts", () => {
  expect(keyParts("Ctrl+Shift+T")).toEqual(["Ctrl", "Shift", "T"]);
  expect(keyParts("Ctrl++")).toEqual(["Ctrl", "+"]);
  expect(keyParts("Ctrl+Shift++")).toEqual(["Ctrl", "Shift", "+"]);
  expect(keyParts("F4")).toEqual(["F4"]);
});

describe("registry", () => {
  test("titles and shortcuts", () => {
    command({ id: "t.a", category: "Test", title: "Alpha", keys: ["Ctrl+Alt+Q", "F9"], run: () => {} });
    command({ id: "t.b", title: "Beta", run: () => {} });
    expect(fullTitle(getCommand("t.a"))).toBe("Test: Alpha");
    expect(fullTitle(getCommand("t.b"))).toBe("Beta");
    expect(shortcut("t.a")).toBe("Ctrl+Alt+Q");
    expect(shortcut("t.b")).toBe("");
    expect(() => getCommand("t.none")).toThrow(/no command/);
  });

  test("an id or a key registered twice throws, whatever order the modifiers are written in", () => {
    expect(() => command({ id: "t.a", title: "Again", run: () => {} })).toThrow(/registered twice/);
    expect(() => command({ id: "t.c", title: "Clash", keys: ["alt+ctrl+q"], run: () => {} })).toThrow(/bound to both "t.a" and "t.c"/);
    expect(() => command({ id: "t.d", title: "Bad", keys: ["Hyper+X"], run: () => {} })).toThrow(/unknown modifier/);
  });

  test("runCommand respects `when`", () => {
    let on = false;
    const run = vi.fn();
    command({ id: "t.when", title: "When", when: () => on, run });
    expect(available(getCommand("t.when"))).toBe(false);
    runCommand("t.when");
    expect(run).not.toHaveBeenCalled();
    on = true;
    runCommand("t.when");
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("handleKey", () => {
  test("runs the bound command and swallows the key", () => {
    const run = vi.fn();
    command({ id: "k.run", title: "Run", keys: ["Shift+Alt+K"], run });
    const e = key("K", { shift: true, alt: true });
    expect(handleKey(e)).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  test("key names: letters any case, arrows, Space, Escape, Meta as Ctrl", () => {
    const hits: string[] = [];
    command({ id: "k.left", title: "L", keys: ["Alt+Left"], run: () => hits.push("left") });
    command({ id: "k.space", title: "S", keys: ["Ctrl+Space"], run: () => hits.push("space") });
    command({ id: "k.esc", title: "E", keys: ["Shift+Esc"], run: () => hits.push("esc") });
    command({ id: "k.meta", title: "M", keys: ["Ctrl+J"], run: () => hits.push("meta") });
    command({ id: "k.plus", title: "P", keys: ["Ctrl++"], run: () => hits.push("plus") });
    handleKey(key("ArrowLeft", { alt: true }));
    handleKey(key(" ", { ctrl: true }));
    handleKey(key("Escape", { shift: true }));
    handleKey(key("j", { meta: true }));
    handleKey(key("+", { ctrl: true }));
    expect(hits).toEqual(["left", "space", "esc", "meta", "plus"]);
  });

  test("unbound keys, extra modifiers and input method composition pass through", () => {
    const run = vi.fn();
    command({ id: "k.exact", title: "X", keys: ["Ctrl+Y"], run });
    expect(handleKey(key("y", { ctrl: true, shift: true }))).toBe(false);
    expect(handleKey(key("y"))).toBe(false);
    expect(handleKey(key("y", { ctrl: true, composing: true }))).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  test("an unavailable command still swallows its key; a command returning false does not", () => {
    command({ id: "k.off", title: "Off", keys: ["Ctrl+U"], when: () => false, run: () => {} });
    const e = key("u", { ctrl: true });
    expect(handleKey(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    command({ id: "k.pass", title: "Pass", keys: ["Ctrl+I"], run: () => false });
    const p = key("i", { ctrl: true });
    expect(handleKey(p)).toBe(false);
    expect(p.defaultPrevented).toBe(false);
  });
});

test("recently used commands: newest first, no repeats, at most 20", () => {
  for (let i = 0; i < 25; i++) noteUsed(`c${i}`);
  noteUsed("c10");
  const r = recentCommands();
  expect(r[0]).toBe("c10");
  expect(r).toHaveLength(20);
  expect(new Set(r).size).toBe(20);
  expect(r[1]).toBe("c24");
});
