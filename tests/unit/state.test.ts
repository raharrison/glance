import { beforeEach, expect, test } from "vitest";
import { app, gitCode, inRoot, joinRoot, relPath } from "../../src/state";

beforeEach(() => { app.root = "C:/proj"; });

test("relPath strips the folder, leaves other paths whole", () => {
  expect(relPath("C:/proj/src/a.ts")).toBe("src/a.ts");
  expect(relPath("C:/other/a.ts")).toBe("C:/other/a.ts");
  // a sibling whose name starts the same is not inside
  expect(relPath("C:/project/a.ts")).toBe("C:/project/a.ts");
  app.root = null;
  expect(relPath("C:/proj/a.ts")).toBe("C:/proj/a.ts");
});

test("joinRoot", () => {
  expect(joinRoot("src/a.ts")).toBe("C:/proj/src/a.ts");
  app.root = "C:/";
  expect(joinRoot("a.ts")).toBe("C:/a.ts");
});

test("inRoot ignores letter case and needs a folder", () => {
  expect(inRoot("C:/proj/a.png")).toBe(true);
  expect(inRoot("c:/PROJ/sub/a.png")).toBe(true);
  expect(inRoot("C:/proj")).toBe(false);
  expect(inRoot("C:/project/a.png")).toBe(false);
  expect(inRoot("D:/proj/a.png")).toBe(false);
  app.root = "C:/";
  expect(inRoot("C:/anything/a.png")).toBe(true);
  app.root = null;
  expect(inRoot("C:/proj/a.png")).toBe(false);
});

test("gitCode: own status, else untracked when inside an untracked folder", () => {
  const files = new Map([["C:/proj/a.ts", "M"], ["C:/proj/new/", "U"], ["C:/proj/del.ts", "D"]]);
  expect(gitCode(files, "C:/proj/a.ts")).toBe("M");
  expect(gitCode(files, "C:/proj/new/deep/x.ts")).toBe("U");
  expect(gitCode(files, "C:/proj/new/")).toBe("U");
  expect(gitCode(files, "C:/proj/b.ts")).toBeUndefined();
  expect(gitCode(files, "C:/proj/newer/x.ts")).toBeUndefined();
});
