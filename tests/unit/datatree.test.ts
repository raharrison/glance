import { describe, expect, test } from "vitest";
import { parseJson, parseYaml, ParseError, type DNode } from "../../src/datatree";

/** The plain value of a node, to compare with JSON.parse */
function plain(n: DNode): unknown {
  if (n.kind === "object") return Object.fromEntries(n.entries!.map(([k, v]) => [k, plain(v)]));
  if (n.kind === "array") return n.entries!.map(([, v]) => plain(v));
  if (n.kind === "number") return Number(n.value);
  if (n.kind === "boolean") return n.value === "true";
  if (n.kind === "null") return null;
  return n.value;
}

const errorAt = (f: () => unknown): { message: string; pos: number } => {
  try { f(); } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    return { message: (e as ParseError).message, pos: (e as ParseError).pos };
  }
  throw new Error("expected a parse error");
};

describe("parseJson", () => {
  test("agrees with JSON.parse", () => {
    const samples = [
      '{"a": 1, "b": [true, false, null], "c": {"d": "e"}}',
      "[]", "{}", '"text"', "0", "-1.5e+3", "[1, [2, [3, [4]]]]",
      '{"esc": "a\\"b\\\\c\\n\\u00e9\\ud83d\\ude00"}',
      '{"dup": 1, "dup": 2}',
      '  \r\n\t{"ws" :\n 1 }  ',
    ];
    for (const s of samples) {
      const p = plain(parseJson(s));
      // duplicate keys: the tree keeps both entries, JSON.parse the last
      if (s.includes("dup")) expect(parseJson(s).entries!.map(([k]) => k)).toEqual(["dup", "dup"]);
      else expect(p, s).toEqual(JSON.parse(s));
    }
  });

  test("numbers keep their text", () => {
    expect(parseJson("12345678901234567890").value).toBe("12345678901234567890");
    expect(parseJson("1.50").value).toBe("1.50");
  });

  test("positions point at each value", () => {
    const text = '{"a": [10, "x"], "b": null}';
    const root = parseJson(text);
    expect(root.pos).toBe(0);
    const a = root.entries![0][1];
    expect(text.slice(a.pos, a.pos + 1)).toBe("[");
    expect(text.slice(a.entries![1][1].pos)).toMatch(/^"x"/);
    expect(text.slice(root.entries![1][1].pos)).toMatch(/^null/);
  });

  test("JSONC: comments and trailing commas", () => {
    const text = `// head
    {
      /* block */ "a": 1, // after
      "b": [1, 2, ],
    }`;
    expect(plain(parseJson(text))).toEqual({ a: 1, b: [1, 2] });
  });

  test("a byte order mark is skipped", () => {
    expect(plain(parseJson('﻿{"a": 1}'))).toEqual({ a: 1 });
  });

  test("errors say what and where", () => {
    expect(errorAt(() => parseJson('{"a" 1}'))).toEqual({ message: "Expected a colon", pos: 5 });
    expect(errorAt(() => parseJson("{a: 1}")).message).toBe("Expected a key in quotes");
    expect(errorAt(() => parseJson("[1 2]")).message).toBe("Expected a comma or ]");
    expect(errorAt(() => parseJson('"abc')).message).toBe("Unclosed string");
    expect(errorAt(() => parseJson("[1,")).message).toBe("Unexpected end of file");
    expect(errorAt(() => parseJson("{} x")).message).toBe("Unexpected text after the value");
    expect(errorAt(() => parseJson("/* open")).message).toBe("Unclosed comment");
    expect(errorAt(() => parseJson("tru")).message).toBe("Unexpected character");
    expect(errorAt(() => parseJson('"bad \\x escape"')).message).toBe("Invalid string");
    expect(errorAt(() => parseJson('"line\nbreak"')).message).toBe("Invalid string");
    expect(errorAt(() => parseJson("")).message).toBe("Unexpected end of file");
  });

  test("deep nesting fails cleanly instead of overflowing the stack", () => {
    expect(errorAt(() => parseJson("[".repeat(5000) + "]".repeat(5000))).message).toBe("Nested too deeply");
    expect(() => parseJson("[".repeat(1000) + "]".repeat(1000))).not.toThrow();
  });
});

describe("parseYaml", () => {
  test("maps, sequences and scalars", async () => {
    const n = await parseYaml("name: x\nlist:\n  - 1\n  - true\n  - ~\nnested:\n  deep: 'q'\n");
    expect(plain(n)).toEqual({ name: "x", list: [1, true, null], nested: { deep: "q" } });
  });

  test("positions point at each value", async () => {
    const text = "a: 1\nb:\n  - x\n";
    const n = await parseYaml(text);
    const b = n.entries![1][1];
    expect(text.slice(b.entries![0][1].pos)).toMatch(/^x/);
  });

  test("several documents become an array", async () => {
    const n = await parseYaml("a: 1\n---\nb: 2\n");
    expect(plain(n)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  test("empty files and aliases", async () => {
    expect((await parseYaml("")).value).toBe("(empty)");
    expect((await parseYaml("# only a comment\n")).value).toBe("(empty)");
    const n = await parseYaml("base: &b 1\nref: *b\n");
    expect(n.entries![1][1]).toMatchObject({ kind: "other", value: "*b" });
  });

  test("errors carry a position", async () => {
    await expect(parseYaml("a: [1, 2\nb: 3\n")).rejects.toBeInstanceOf(ParseError);
  });
});
