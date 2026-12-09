import { expect, test } from "vitest";
import { fontNames } from "../../src/fontview";

type Name = { platform: number; lang: number; id: number; text: string };

/** A minimal TTF: the offset table, `maxp` with the glyph count and `name` with `names`. */
function ttf(names: Name[], glyphs = 42, sig = 0x00010000): ArrayBuffer {
  const enc = (n: Name) => n.platform === 3
    ? [...n.text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255])
    : [...n.text].map((c) => c.charCodeAt(0));
  const strings = names.map(enc);
  const nameLen = 6 + names.length * 12 + strings.reduce((a, s) => a + s.length, 0);
  const maxpAt = 12 + 2 * 16;
  const nameAt = maxpAt + 6;
  const buf = new ArrayBuffer(nameAt + nameLen);
  const d = new DataView(buf);
  d.setUint32(0, sig);
  d.setUint16(4, 2);
  const table = (i: number, tag: string, off: number, len: number) => {
    for (let k = 0; k < 4; k++) d.setUint8(12 + i * 16 + k, tag.charCodeAt(k));
    d.setUint32(12 + i * 16 + 8, off);
    d.setUint32(12 + i * 16 + 12, len);
  };
  table(0, "maxp", maxpAt, 6);
  table(1, "name", nameAt, nameLen);
  d.setUint32(maxpAt, 0x00005000);
  d.setUint16(maxpAt + 4, glyphs);
  d.setUint16(nameAt + 2, names.length);
  d.setUint16(nameAt + 4, 6 + names.length * 12);
  let off = 0;
  names.forEach((n, i) => {
    const r = nameAt + 6 + i * 12;
    [n.platform, n.platform === 3 ? 1 : 0, n.lang, n.id, strings[i].length, off].forEach((v, k) => d.setUint16(r + k * 2, v));
    strings[i].forEach((b, k) => d.setUint8(nameAt + 6 + names.length * 12 + off + k, b));
    off += strings[i].length;
  });
  return buf;
}

test("names and glyph count of a TTF", () => {
  const f = fontNames(ttf([
    { platform: 3, lang: 0x409, id: 1, text: "Family" },
    { platform: 3, lang: 0x409, id: 2, text: "Bold" },
    { platform: 3, lang: 0x409, id: 4, text: "Family Bold" },
    { platform: 3, lang: 0x409, id: 5, text: "Version 1.0" },
    { platform: 3, lang: 0x409, id: 9, text: "Ada" },
  ]));
  expect(f).toEqual({ family: "Family", style: "Bold", full: "Family Bold", version: "Version 1.0", designer: "Ada", glyphs: 42 });
});

test("typographic names win; Windows English beats other languages and Mac names", () => {
  const f = fontNames(ttf([
    { platform: 1, lang: 0, id: 1, text: "MacName" },
    { platform: 3, lang: 0x407, id: 1, text: "German" },
    { platform: 3, lang: 0x409, id: 1, text: "English" },
    { platform: 3, lang: 0x409, id: 16, text: "Typographic" },
    { platform: 1, lang: 0, id: 2, text: "Regular" },
  ]));
  expect(f.family).toBe("Typographic");
  expect(f.style).toBe("Regular");
  expect(fontNames(ttf([{ platform: 3, lang: 0x407, id: 1, text: "German" }, { platform: 1, lang: 0, id: 1, text: "Mac" }])).family).toBe("German");
});

test("OpenType CFF fonts are read too; WOFF and junk give nothing", () => {
  const otto = ttf([{ platform: 3, lang: 0x409, id: 1, text: "Otto" }], 7, 0x4f54544f);
  expect(fontNames(otto)).toMatchObject({ family: "Otto", glyphs: 7 });
  expect(fontNames(ttf([], 1, 0x774f4646))).toEqual({}); // "wOFF"
  expect(fontNames(new ArrayBuffer(3))).toEqual({});
  // a table directory pointing past the end: what was read before the error is kept
  const cut = ttf([{ platform: 3, lang: 0x409, id: 1, text: "Cut" }]).slice(0, 60);
  expect(() => fontNames(cut)).not.toThrow();
});
