import { beforeAll, expect, test } from "vitest";
import { setSetting } from "../../src/settings";

// a prefers-color-scheme query the test can flip, in place before theme.ts reads it at load
let dark = false;
const changeListeners: (() => void)[] = [];
window.matchMedia = ((q: string) => ({
  get matches() { return dark; }, media: q, onchange: null,
  addListener() {}, removeListener() {}, dispatchEvent: () => false,
  addEventListener: (_: string, fn: () => void) => changeListeners.push(fn), removeEventListener() {},
})) as unknown as typeof window.matchMedia;
const setSystemDark = (d: boolean) => { dark = d; changeListeners.forEach((fn) => fn()); };

let theme: typeof import("../../src/theme");
beforeAll(async () => { theme = await import("../../src/theme"); });

const shown = () => document.documentElement.dataset.theme;

test("a chosen theme ignores the system", () => {
  setSetting("ui.theme", "midnight");
  setSystemDark(false);
  expect(shown()).toBe("midnight");
  expect(theme.isDarkTheme()).toBe(true);
});

test("system follows light / dark mode and tells listeners when it switches", () => {
  let changes = 0;
  theme.onThemeChange(() => changes++);
  setSetting("ui.theme", "system");
  expect(shown()).toBe("one-light");
  expect(theme.isDarkTheme()).toBe(false);
  expect(changes).toBe(1);
  setSystemDark(true);
  expect(shown()).toBe("one-dark");
  expect(theme.isDarkTheme()).toBe(true);
  expect(changes).toBe(2);
  setSystemDark(true);
  expect(changes).toBe(2);
});
