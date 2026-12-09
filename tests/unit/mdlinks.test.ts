import { describe, expect, test } from "vitest";
import { isExternal, isMarkdown, resolvePath } from "../../src/mdlinks";

test("isMarkdown by extension", () => {
  for (const n of ["a.md", "A.MD", "x.markdown", "x.mdown", "x.mkd", "x.mdx"]) expect(isMarkdown(n)).toBe(true);
  for (const n of ["a.txt", "md", "a.md.txt", "a.mdk"]) expect(isMarkdown(n)).toBe(false);
});

describe("isExternal", () => {
  test("schemes and protocol-relative links are external", () => {
    for (const h of ["https://x.org", "http://x", "mailto:a@b", "//cdn.x/y.png", "data:image/png;base64,AA", "ftp://x", "vscode:extension"]) {
      expect(isExternal(h), h).toBe(true);
    }
  });
  test("relative paths, anchors and drive paths are not", () => {
    for (const h of ["a.md", "./a.md", "../a.md", "/docs/a.md", "#title", "C:/x/y.md", "c:\\x\\y.md", "img/a b.png"]) {
      expect(isExternal(h), h).toBe(false);
    }
  });
});

describe("resolvePath", () => {
  const file = "C:/proj/docs/guide/intro.md";
  test("relative to the file's folder", () => {
    expect(resolvePath(file, "setup.md", "C:/proj")).toBe("C:/proj/docs/guide/setup.md");
    expect(resolvePath(file, "./img/a.png", "C:/proj")).toBe("C:/proj/docs/guide/img/a.png");
    expect(resolvePath(file, "../api.md", "C:/proj")).toBe("C:/proj/docs/api.md");
    expect(resolvePath(file, "../../README.md", "C:/proj")).toBe("C:/proj/README.md");
  });
  test("a leading slash is the open folder", () => {
    expect(resolvePath(file, "/README.md", "C:/proj")).toBe("C:/proj/README.md");
    expect(resolvePath(file, "/a/../b.md", "C:/proj")).toBe("C:/proj/b.md");
  });
  test("`..` never climbs above the drive", () => {
    expect(resolvePath("C:/a.md", "../../../x.md", null)).toBe("C:/x.md");
  });
  test("drive paths and backslashes", () => {
    expect(resolvePath(file, "D:/other/x.md", "C:/proj")).toBe("D:/other/x.md");
    expect(resolvePath(file, "..\\api.md", "C:/proj")).toBe("C:/proj/docs/api.md");
  });
  test("escapes are decoded", () => {
    expect(resolvePath(file, "my%20file.md", "C:/proj")).toBe("C:/proj/docs/guide/my file.md");
    expect(resolvePath(file, "100%.md", "C:/proj")).toBe("C:/proj/docs/guide/100%.md");
  });
  test("UNC paths keep their leading slashes", () => {
    expect(resolvePath("//server/share/docs/a.md", "../b.md", null)).toBe("//server/share/b.md");
  });
});
