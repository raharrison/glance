import { describe, expect, test } from "vitest";
import { basename, dirname, fmtSize, isWindows, nativePath, safeDecode, serial } from "../../src/util";

describe("paths", () => {
  test("basename and dirname", () => {
    expect(basename("C:/a/b/c.txt")).toBe("c.txt");
    expect(basename("c.txt")).toBe("c.txt");
    expect(basename("C:/a/")).toBe("");
    expect(dirname("C:/a/b/c.txt")).toBe("C:/a/b");
    expect(dirname("c.txt")).toBe("");
    expect(dirname("/c.txt")).toBe("");
  });

  test("nativePath: backslashes on Windows only", () => {
    // the tests run as Windows (tests/setup.ts sets the user agent)
    expect(isWindows).toBe(true);
    expect(nativePath("C:/a/b")).toBe("C:\\a\\b");
    expect(nativePath("//server/share/x")).toBe("\\\\server\\share\\x");
  });
});

test("fmtSize picks the unit", () => {
  expect(fmtSize(0)).toBe("0 B");
  expect(fmtSize(1023)).toBe("1023 B");
  expect(fmtSize(1024)).toBe("1.0 KB");
  expect(fmtSize(1536)).toBe("1.5 KB");
  expect(fmtSize(1048576)).toBe("1.0 MB");
  expect(fmtSize(5.25 * 1048576)).toBe("5.3 MB");
});

test("safeDecode leaves malformed input alone", () => {
  expect(safeDecode("a%20b")).toBe("a b");
  expect(safeDecode("100%")).toBe("100%");
  expect(safeDecode("%E2%82%AC")).toBe("€");
  expect(safeDecode("%E2%82")).toBe("%E2%82");
});

describe("serial", () => {
  test("jobs run one after another, in order", async () => {
    const q = serial();
    const log: string[] = [];
    const job = (name: string, ms: number) => () =>
      new Promise<string>((r) => setTimeout(() => { log.push(name); r(name); }, ms));
    const results = await Promise.all([q(job("slow", 30)), q(job("fast", 1)), q(job("last", 5))]);
    expect(log).toEqual(["slow", "fast", "last"]);
    expect(results).toEqual(["slow", "fast", "last"]);
  });

  test("a failed job does not stop the next", async () => {
    const q = serial();
    const a = q(() => Promise.reject(new Error("boom")));
    const b = q(async () => "ok");
    await expect(a).rejects.toThrow("boom");
    await expect(b).resolves.toBe("ok");
  });

  test("a job starts only once the one before has finished", async () => {
    const q = serial();
    let running = 0;
    let most = 0;
    const job = () => async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 2));
      running--;
    };
    await Promise.all([q(job()), q(job()), q(job()), q(job())]);
    expect(most).toBe(1);
  });
});
