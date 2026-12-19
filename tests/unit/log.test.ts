// Terminal colour codes (ansi.ts) and the times and levels of log lines (logview.ts).
import { describe, expect, test } from "vitest";
import { applySgr, parseAnsi, stripAnsi, styleCss } from "../../src/ansi";
import { lineInfo, looksLikeLog } from "../../src/logview";

const E = "\x1b";
const spans = (text: string) => parseAnsi(text).spans.map((s) => [text.slice(s.from, s.to), s.css]);

describe("colour codes", () => {
  test("set, combined and reset", () => {
    expect(spans(`a${E}[31mred${E}[1mbold${E}[0mplain${E}[mx`)).toEqual([
      ["red", "color: var(--ansi-1)"], ["bold", "color: var(--ansi-1); font-weight: bold"]]);
    expect(spans(`${E}[1;92;44mx${E}[22;39;49my`)).toEqual([["x", "color: var(--ansi-10); background-color: var(--ansi-4); font-weight: bold"]]);
  });

  test("256 colours and true colour, with semicolons or colons", () => {
    const fg = (p: string) => applySgr({}, p).fg;
    expect(fg("38;5;9")).toBe("var(--ansi-9)");
    expect(fg("38;5;196")).toBe("rgb(255, 0, 0)");
    expect(fg("38;5;244")).toBe("rgb(128, 128, 128)");
    expect(fg("38;2;1;2;3")).toBe("rgb(1, 2, 3)");
    expect(fg("38:2::1:2:3")).toBe("rgb(1, 2, 3)");
    expect(fg("38:5:196")).toBe("rgb(255, 0, 0)");
    expect(fg("38;5;999")).toBeUndefined();
    expect(applySgr({}, "38;2;1;2;3;4")).toEqual({ fg: "rgb(1, 2, 3)", underline: true });
  });

  test("inverse swaps the colours", () => {
    expect(styleCss({ inverse: true })).toBe("color: var(--bg); background-color: var(--fg)");
    expect(styleCss({ inverse: true, fg: "red" })).toBe("color: var(--bg); background-color: red");
  });

  test("neutral text on a coloured background is made readable, a chosen colour is kept", () => {
    const css = (p: string) => styleCss(applySgr({}, p));
    expect(css("41")).toBe("color: var(--bg); background-color: var(--ansi-1)");
    expect(css("97;41")).toBe("color: var(--bg); background-color: var(--ansi-1)");
    expect(css("48;5;226")).toBe("color: #000; background-color: rgb(255, 255, 0)");
    expect(css("48;2;0;0;90")).toBe("color: #fff; background-color: rgb(0, 0, 90)");
    expect(css("33;44")).toBe("color: var(--ansi-3); background-color: var(--ansi-4)");
  });

  test("other sequences are hidden too, a cut off one is left", () => {
    expect(stripAnsi(`${E}[2K${E}[?25lx${E}]0;title\x07y${E}]8;;http://a${E}\\link${E}]8;;${E}\\`)).toBe("xylink");
    expect(spans(`${E}[?25mx`)).toEqual([]);
    // `tput sgr0`, save / restore cursor, keypad mode, reset
    expect(stripAnsi(`${E}[31mred${E}(B${E}[m ok${E}7${E}8${E}=${E}>${E}c.`)).toBe("red ok.");
    expect(stripAnsi(`a${E}(`)).toBe(`a${E}(`);
    expect(stripAnsi(`a${E}[3`)).toBe(`a${E}[3`);
    expect(stripAnsi(`a${E}]0;open`)).toBe(`a${E}]0;open`);
  });
});

describe("log lines", () => {
  test.each([
    ["2026-12-15 10:00:00,123 ERROR [main] boom", "error", "ERROR", "2026-12-15 10:00:00,123"],
    ["2026-12-15T10:00:00.123Z warn slow", "warn", "warn", "2026-12-15T10:00:00.123Z"],
    ["[2026-12-15 10:00:00] [error] no", "error", "error", "[2026-12-15 10:00:00]"],
    ["10:00:00 [main] INFO  com.app.Main - up", "info", "INFO", "10:00:00"],
    ["error: could not compile", "error", "error", ""],
    ["[WARN] old", "warn", "WARN", ""],
    ["time=2026 level=debug msg=\"an ERROR\"", "debug", "debug", ""],
    ["{\"level\":\"error\",\"msg\":\"x\"}", "error", "error", ""],
    ["{\"level\":50,\"msg\":\"x\"}", "error", "50", ""],
    ["{\"level\":30,\"msg\":\"ERROR\"}", "info", "30", ""],
    ["E1215 10:00:00.123 1 a.go:1] x", "error", "E", ""],
    ["npm ERR! code 1", "error", "ERR", ""],
    ["finished with 0 errors", undefined, "", ""],
    ["there was an error here", undefined, "", ""],
    ["    at Object.run (a.js:1:2)", undefined, "", ""],
    ["2026-12-15 10:00:00 information desk", "info", "information", "2026-12-15 10:00:00"],
    ["", undefined, "", ""],
  ])("%s", (line, level, word, time) => {
    const i = lineInfo(line);
    expect([i.level, line.slice(i.from, i.to), line.slice(0, i.time)]).toEqual([level, word, time]);
  });

  test("text files that read like a log", () => {
    expect(looksLikeLog("2026-12-15 10:00:00 a\n2026-12-15 10:00:01 b\n  trace\n10:00:02 c\n")).toBe(true);
    expect(looksLikeLog(`${E}[32mINFO${E}[0m a\n${E}[31mERROR${E}[0m b\n${E}[32mINFO${E}[0m c`)).toBe(true);
    expect(looksLikeLog("Shopping\n\nmilk\neggs\nan error in the list\n")).toBe(false);
    expect(looksLikeLog("2026-12-15 went out\n2026-12-16 stayed in\n2026-12-17 rain\n")).toBe(false);
    expect(looksLikeLog("")).toBe(false);
  });
});
