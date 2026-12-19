// Highlighting for Windows batch files (.bat, .cmd), which CodeMirror has no mode for.
import type { StreamParser, StringStream } from "@codemirror/language";

const words = (s: string) => new Set(s.split(" "));
const KEYWORDS = words("if else for do goto call exit setlocal endlocal shift");
/** Keywords only in the condition of an `if` or the head of a `for` (elsewhere they are plain text) */
const IF_WORDS = words("not exist defined errorlevel cmdextversion equ neq lss leq gtr geq");
const COMMANDS = words(
  "assoc break cd chcp chdir choice cls cmd color copy date del dir echo erase find findstr ftype md mkdir mklink "
  + "more move path pause popd powershell prompt pushd rd ren rename rmdir robocopy set sort start taskkill tasklist "
  + "time timeout title type ver verify vol where xcopy",
);

type State = {
  /** A command can start here: the start of a line, after `&`, `(`, `do`... */
  start: boolean;
  /** Inside a quoted string (it ends with the line at the latest) */
  string: boolean;
  /** The last line ended in `^`, so this one goes on with its command */
  continued: boolean;
  /** The statement on this line is an `if` or a `for` */
  head: "" | "if" | "for";
  /** What the next word is: a label to go to, or the variable `set` gives a value */
  next: "" | "label" | "variable";
};

/** `%%i`, `%%~nxi`, `%1`, `%~dp0`, `%*`, `%NAME%`, `%NAME:a=b%`, `!NAME!` */
const VARIABLE = /^(?:%%(?:~[a-z]*)?\w|%(?:~[a-z]*)?[\d*]|%[^%\s=:][^%:]*(?::[^%]*)?%|![^!\s:]+(?::[^!]*)?!)/i;

function token(stream: StringStream, state: State): string | null {
  if (stream.sol()) {
    if (!state.continued) Object.assign(state, { start: true, head: "", next: "" });
    state.string = state.continued = false;
  }
  if (stream.match(VARIABLE)) {
    state.start = false;
    return "variableName.special";
  }
  if (state.string) {
    // (right after a variable: `"%A%"`)
    if (stream.eat('"')) {
      state.string = false;
      return "string";
    }
    stream.next();
    stream.eatWhile(/[^"%!]/);
    if (stream.eat('"')) state.string = false;
    return "string";
  }
  if (stream.eatSpace()) return null;
  if (state.start) {
    if (stream.match(/^@+/)) return "operator";
    if (stream.match(/^(?:::|rem(?![^\s,;=])).*/i)) return "comment";
    if (stream.match(/^:[^\s:&|<>]+/)) {
      state.start = false;
      return "labelName";
    }
  }
  if (stream.eat('"')) {
    state.start = false;
    state.string = true;
    stream.eatWhile(/[^"%!]/);
    if (stream.eat('"')) state.string = false;
    return "string";
  }
  if (stream.eat("^")) {
    if (stream.eol()) state.continued = true;
    else stream.next();
    return "escape";
  }
  if (stream.match(/^(?:&&?|\|\|?|[()])/)) {
    Object.assign(state, { start: true, next: "" });
    return "operator";
  }
  if (stream.match(/^(?:>>?|<|==?)/)) return "operator";
  if (!stream.match(/^[^\s"%!&|<>()^=,;]+/)) {
    stream.next();
    return null;
  }
  return word(stream, state);
}

/** The token for the word just read: which it is depends on where in the statement it stands. */
function word(stream: StringStream, state: State): string | null {
  const text = stream.current().toLowerCase();
  const { start, next } = state;
  state.start = false;
  if (next && !text.startsWith("/")) {
    state.next = "";
    if (next === "variable") return stream.match(/^\s*=/, false) ? "variableName" : null;
    return "labelName";
  }
  if (state.head === "if" && IF_WORDS.has(text)) return "keyword";
  if (state.head === "for" && text === "in") return "keyword";
  if (start || state.head) {
    // `echo.` and `cd..` are the command and its argument
    const name = /^[a-z]+(?![\w-])/.exec(text)?.[0] ?? "";
    if (KEYWORDS.has(name) && name === text) {
      if (name === "if" || name === "for") state.head = name;
      if (name === "do" || name === "else") Object.assign(state, { start: true, head: "" });
      if (name === "goto") state.next = "label";
      if (name === "call") {
        // `call :label`, or `call other.bat`
        if (stream.match(/^\s*:/, false)) state.next = "label";
        else state.start = true;
      }
      return "keyword";
    }
    if (COMMANDS.has(name)) {
      stream.backUp(text.length - name.length);
      if (name === "set") state.next = "variable";
      // the rest of the line is its arguments, where `do` or `exist` are only words
      state.head = "";
      return "variableName.standard";
    }
  }
  return /^\d+$/.test(text) ? "number" : null;
}

export const batch: StreamParser<State> = {
  name: "batch",
  startState: () => ({ start: true, string: false, continued: false, head: "", next: "" }),
  token,
  languageData: { commentTokens: { line: "rem" } },
};
