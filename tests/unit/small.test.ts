// Small helpers of the viewers: file kinds, offsets, git display.
import { afterEach, describe, expect, test, vi } from "vitest";
import { richKind, MODE_SETTING } from "../../src/rich";
import { isLogFile } from "../../src/follow";
import { parseOffset } from "../../src/hexview";
import { commitTitle, gitText, isUncommitted, relTime, shortSha, type Commit } from "../../src/git";
import { schema } from "../../src/settings";
import { fileIcon, folderIcon } from "../../src/icons";
import { mockIPC } from "@tauri-apps/api/mocks";
import { handle } from "../backend";

test("richKind by extension", () => {
  expect(richKind("README.md")).toBe("markdown");
  expect(richKind("a.json")).toBe("tree");
  expect(richKind("a.JSONC")).toBe("tree");
  expect(richKind("x.geojson")).toBe("tree");
  expect(richKind("c.yml")).toBe("tree");
  expect(richKind("c.yaml")).toBe("tree");
  expect(richKind("d.csv")).toBe("table");
  expect(richKind("d.tsv")).toBe("table");
  expect(richKind("d.psv")).toBe("table");
  expect(richKind("a.ts")).toBeNull();
  expect(richKind("json")).toBeNull();
  // every kind has a setting that says how it opens
  for (const k of Object.values(MODE_SETTING)) expect(k in schema).toBe(true);
});

test("isLogFile", () => {
  for (const n of ["app.log", "x.out", "x.err", "app.log.1", "app.log.2026-12-15", "app.log-20261215", "APP.LOG"]) expect(isLogFile(n), n).toBe(true);
  for (const n of ["log.txt", "catalog", "x.logs", "app.log.old"]) expect(isLogFile(n), n).toBe(false);
});

test("parseOffset: hex with 0x or letters, decimal otherwise", () => {
  expect(parseOffset("4096")).toBe(4096);
  expect(parseOffset("0x10")).toBe(16);
  expect(parseOffset("0X1f")).toBe(31);
  expect(parseOffset("1fA")).toBe(0x1fa);
  expect(parseOffset("  12 ")).toBe(12);
  expect(parseOffset("0")).toBe(0);
  for (const bad of ["", "  ", "-5", "12g", "0x", "1.5", "zz"]) expect(parseOffset(bad), bad).toBeNull();
});

describe("git display", () => {
  const c: Commit = { sha: "0123456789abcdef0123456789abcdef01234567", author: "Ada", time: 1_700_000_000, summary: "Fix it" } as Commit;
  afterEach(() => vi.useRealTimers());

  test("short and uncommitted ids", () => {
    expect(shortSha(c.sha)).toBe("0123456");
    expect(isUncommitted(c)).toBe(false);
    expect(isUncommitted({ ...c, sha: "0".repeat(40) })).toBe(true);
  });

  test("relTime", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    const now = 1_700_000_000;
    expect(relTime(now)).toBe("just now");
    expect(relTime(now - 30)).toBe("just now");
    expect(relTime(now - 120)).toBe("2 minutes ago");
    expect(relTime(now - 3 * 3600)).toBe("3 hours ago");
    expect(relTime(now - 86400)).toBe("yesterday");
    expect(relTime(now - 3 * 86400)).toBe("3 days ago");
    expect(relTime(now - 14 * 86400)).toBe("2 weeks ago");
    expect(relTime(now - 400 * 86400)).toBe("last year");
  });

  test("commitTitle", () => {
    expect(commitTitle(c)).toMatch(/^Fix it\n\nAda, .+\n0123456789abcdef/);
    expect(commitTitle({ ...c, author: "" })).toBe(`Fix it\n${c.sha}`);
  });

  test("gitText: text, null for binary, empty when the file is not in the commit", async () => {
    mockIPC((cmd, args) => {
      if (cmd !== "git_show") return handle(cmd, args as Record<string, unknown>);
      const path = (args as { path: string }).path;
      if (path.endsWith("a.txt")) return { kind: "text", content: "old", size: 3, lossy: false, encoding: "UTF-8" };
      if (path.endsWith("b.bin")) return { kind: "binary", size: 9 };
      throw "fatal: path does not exist";
    });
    expect(await gitText("C:/r/a.txt", "HEAD")).toBe("old");
    expect(await gitText("C:/r/b.bin", "HEAD")).toBeNull();
    expect(await gitText("C:/r/gone.txt", "HEAD")).toBe("");
    mockIPC((cmd, args) => handle(cmd, args as Record<string, unknown>), { shouldMockEvents: true });
  });
});

test("icons: names first, then the longest extension", () => {
  const base = (u: string) => u.slice(u.lastIndexOf("/") + 1).replace(/\?.*$/, "");
  expect(base(fileIcon("package.json"))).toMatch(/^nodejs/);
  expect(base(fileIcon("a.ts"))).toMatch(/^typescript/);
  expect(base(fileIcon("a.spec.ts"))).toMatch(/test/);
  expect(base(fileIcon("A.TS"))).toBe(base(fileIcon("a.ts")));
  expect(base(fileIcon("noextension"))).toBe("file.svg");
  expect(base(folderIcon("src", false))).toMatch(/^folder-src/);
  expect(base(folderIcon("src", true))).toMatch(/^folder-src-open/);
  expect(base(folderIcon("whatever", false))).toBe("folder.svg");
  expect(base(folderIcon("whatever", true))).toBe("folder-open.svg");
});
