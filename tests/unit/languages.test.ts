// Which language a file gets, and how the app's own modes are coloured.
import { describe, expect, test } from "vitest";
import { highlightCode } from "@lezer/highlight";
import { languageNamed, languageOfFile } from "../../src/languages";
import { codeHighlighter } from "../../src/theme";

/** The coloured parts of `text` as file `name`: "class:text" (without the "hl-") */
async function colours(name: string, text: string) {
  const { language } = await languageOfFile(name)!.load();
  const out: string[] = [];
  highlightCode(text, language.parser.parse(text), codeHighlighter,
    (t, cls) => { if (cls) out.push(`${cls.replace("hl-", "")}:${t.trim()}`); }, () => {});
  return out;
}

describe("the language of a file", () => {
  test.each([
    ["run.bat", "Batch"], ["RUN.CMD", "Batch"], ["app.properties", "Properties files"], [".env", "Properties files"],
    [".env.local", "Properties files"], [".editorconfig", "Properties files"], ["setup.cfg", "Properties files"],
    ["nginx.conf", "Nginx"], ["Makefile", "Makefile"], ["CMakeLists.txt", "CMake"], [".bashrc", "Shell"],
    [".zprofile", "Shell"], ["MAIN.PY", "Python"], ["app.csproj", "XML"], ["Cargo.lock", "TOML"],
    ["tsconfig.jsonc", "JSON"], ["Dockerfile.dev", "Dockerfile"], ["main.ts", "TypeScript"], ["notes.txt", undefined],
  ])("%s", (name, lang) => expect(languageOfFile(name)?.name).toBe(lang));

  test("every language of the app's own loads", async () => {
    for (const f of ["a.bat", "a.ini", "Makefile", "a.zsh", "a.json5", "a.props", "uv.lock", "yarn.lock", "a.rake", "a.pyi", "a.dockerfile", "a.ejs", "a.glsl"]) {
      expect(await languageOfFile(f)!.load(), f).toBeTruthy();
    }
  });

  test("named by a markdown code block", () => {
    expect(languageNamed("bat")?.name).toBe("Batch");
    expect(languageNamed("ini")?.name).toBe("Properties files");
    expect(languageNamed("cmake")?.name).toBe("CMake");
    expect(languageNamed("js")?.name).toBe("JavaScript");
  });
});

test("properties: keys, values, sections and comments", async () => {
  expect(await colours("a.properties", "# note\nserver.port=8080\n[sec]\n"))
    .toEqual(["comment:# note", "name:server.port", "string:8080", "heading:[sec]"]);
});

describe("batch", () => {
  const bat = (s: string) => colours("a.bat", s);

  test("comments and labels", async () => {
    expect(await bat("@rem one\n:: two\nREM\n:build\nremove it")).toEqual(
      ["operator:@", "comment:rem one", "comment::: two", "comment:REM", "function::build"]);
  });

  test("commands, only where one can stand", async () => {
    expect(await bat("@echo off\necho.\ncd..\necho do not set this if you exit")).toEqual(
      ["operator:@", "constant:echo", "constant:echo", "constant:cd", "constant:echo"]);
  });

  test("variables, also in strings", async () => {
    expect(await bat('set NAME=%~dp0\ncopy "%SRC%\\a" !out!')).toEqual(
      ["constant:set", "name:NAME", "operator:=", "atom:%~dp0",
        "constant:copy", 'string:"', "atom:%SRC%", 'string:\\a"', "atom:!out!"]);
  });

  test("a string that ends right after a variable", async () => {
    expect(await bat('if "%A%"=="x" goto end\ncd /d "%~dp0" && echo hi')).toEqual(
      ["keyword:if", 'string:"', "atom:%A%", 'string:"', "operator:==", 'string:"x"', "keyword:goto", "function:end",
        "constant:cd", 'string:"', "atom:%~dp0", 'string:"', "operator:&&", "constant:echo"]);
  });

  test("if, for, goto and call", async () => {
    expect(await bat("if not exist out mkdir out\nfor %%i in (a b) do call :one %%i\nif errorlevel 1 goto end")).toEqual([
      "keyword:if", "keyword:not", "keyword:exist", "constant:mkdir",
      "keyword:for", "atom:%%i", "keyword:in", "operator:(", "operator:)", "keyword:do", "keyword:call", "function::one", "atom:%%i",
      "keyword:if", "keyword:errorlevel", "type:1", "keyword:goto", "function:end"]);
  });

  test("a string ends with its line; ^ goes on with the command", async () => {
    expect(await bat('echo "open\nexit\necho a ^\nexit')).toEqual(
      ["constant:echo", 'string:"open', "keyword:exit", "constant:echo", "escape:^"].map((s) => s.replace("escape", "operator")));
  });
});
