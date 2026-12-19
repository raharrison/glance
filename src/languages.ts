// Which highlighter a file gets: CodeMirror's own list of languages, and the files it does not know.
import { LanguageDescription, LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

const stream = <S>(parser: StreamParser<S>) => new LanguageSupport(StreamLanguage.define(parser));

/** Key = value files. The mode calls keys definitions and values quotes, which the themes leave plain
 *  (a definition in code is), so they get the colours of keys and strings in other data files. */
const loadProperties = async () => {
  const { properties } = await import("@codemirror/legacy-modes/mode/properties");
  return stream({
    ...properties,
    token(s, state) {
      const token = properties.token(s, state);
      return token === "def" ? "propertyName" : token === "quote" ? "string" : token;
    },
  });
};

const loadShell = async () => stream((await import("@codemirror/legacy-modes/mode/shell")).shell);

/** More files for a language CodeMirror has: `name` is its name there. */
function more(name: string, extensions: string[], filename?: RegExp) {
  const base = languages.find((l) => l.name === name);
  if (!base) throw new Error(`no language ${name}`);
  return LanguageDescription.of({ name, extensions, filename, load: () => base.load() });
}

const extra = [
  LanguageDescription.of({
    name: "Batch", alias: ["bat", "cmd", "dosbatch"], extensions: ["bat", "cmd"],
    load: async () => stream((await import("./batch")).batch),
  }),
  LanguageDescription.of({
    name: "Properties files", alias: ["properties", "ini", "dotenv", "editorconfig"],
    extensions: [
      "properties", "ini", "cfg", "conf", "cnf", "env", "inf", "reg", "url", "desktop",
      "service", "socket", "timer", "editorconfig",
    ],
    filename: /^(\.env(\..+)?|\.gitconfig|\.gitmodules|\.npmrc|\.pylintrc|\.flake8)$/i,
    load: loadProperties,
  }),
  // no mode of its own: comments, strings, variables and the commands are close enough to a shell's
  LanguageDescription.of({
    name: "Makefile", alias: ["make"], extensions: ["mk", "mak"], filename: /^(GNU)?makefile(\..+)?$/i,
    load: loadShell,
  }),
  more("Shell", ["zsh", "bats"], /^(\.bash(rc|_profile|_login|_logout|_aliases)|\.z(shrc|shenv|profile|login|logout)|\.profile|\.envrc|PKGBUILD)$/),
  more("JSON", ["jsonc", "json5", "geojson", "webmanifest", "code-workspace", "ipynb"],
    /^(\.(prettier|babel|eslint|swc)rc|composer\.lock|Pipfile\.lock)$/),
  more("XML", [
    "csproj", "vbproj", "fsproj", "vcxproj", "props", "targets", "nuspec", "resx", "config", "manifest",
    "xaml", "axaml", "slnx", "wxs", "plist", "storyboard", "xib",
  ]),
  more("TOML", [], /^(Cargo|poetry|uv|pdm)\.lock$|^Pipfile$/),
  more("YAML", [], /^(yarn\.lock|\.clang-format|\.clang-tidy)$/),
  more("Ruby", ["rake", "gemspec", "podspec"], /^(Vagrantfile|Podfile|Brewfile|Fastfile)$/),
  more("Python", ["pyi"], /^(SConstruct|SConscript)$/),
  more("Dockerfile", ["dockerfile"], /^(Dockerfile|Containerfile)(\..+)?$/),
  more("HTML", ["svelte", "ejs", "cshtml", "razor"]),
  more("C++", ["glsl", "vert", "frag", "hlsl"]),
];

// the app's own first: some take a file from a language few use (.cfg is TTCN's in CodeMirror's list)
const all = [...extra, ...languages];

/** The language of a file by its name, or null for plain text. The list is matched as written first
 *  (R's .R), then in lower case, for names like RUN.BAT. */
export const languageOfFile = (name: string) =>
  LanguageDescription.matchFilename(all, name) ?? LanguageDescription.matchFilename(all, name.toLowerCase());

/** The language a markdown code block names ("js", "bat"), or null. */
export const languageNamed = (name: string) => LanguageDescription.matchLanguageName(all, name, true);
