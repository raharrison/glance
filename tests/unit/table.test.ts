import { describe, expect, test } from "vitest";
import { cellNumber, parseCsv, sniffDelimiter } from "../../src/table";

describe("parseCsv", () => {
  test("plain rows", () => {
    expect(parseCsv("a,b,c\n1,2,3\n", ",")).toEqual({ rows: [["a", "b", "c"], ["1", "2", "3"]], lines: [1, 2] });
  });

  test("quoted fields hold delimiters, quotes and line breaks", () => {
    const { rows, lines } = parseCsv('id,text\n1,"a, b"\n2,"say ""hi"""\n3,"two\nlines"\n4,end\n', ",");
    expect(rows).toEqual([["id", "text"], ["1", "a, b"], ["2", 'say "hi"'], ["3", "two\nlines"], ["4", "end"]]);
    // the row after the two-line field starts two lines later
    expect(lines).toEqual([1, 2, 3, 4, 6]);
  });

  test("CRLF, blank lines, no final line break, BOM", () => {
    const { rows, lines } = parseCsv("﻿a;b\r\n\r\n1;2\r\n3;4", ";");
    expect(rows).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
    expect(lines).toEqual([1, 3, 4]);
  });

  test("empty fields and ragged rows are kept", () => {
    expect(parseCsv(",\na,,b\nx\n", ",").rows).toEqual([["", ""], ["a", "", "b"], ["x"]]);
  });

  test("stray text after a closing quote stays in the field; an unclosed quote runs to the end", () => {
    expect(parseCsv('"a"b,c\n', ",").rows).toEqual([["ab", "c"]]);
    expect(parseCsv('x,"open\nstill', ",").rows).toEqual([["x", "open\nstill"]]);
  });

  test("other delimiters", () => {
    expect(parseCsv("a\tb\n1\t2", "\t").rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a|b", "|").rows).toEqual([["a", "b"]]);
  });

  test("empty text", () => {
    expect(parseCsv("", ",")).toEqual({ rows: [], lines: [] });
    expect(parseCsv("\n\n", ",")).toEqual({ rows: [], lines: [] });
  });
});

describe("sniffDelimiter", () => {
  test("extension decides for TSV and PSV", () => {
    expect(sniffDelimiter("a,b", "x.tsv")).toBe("\t");
    expect(sniffDelimiter("a,b", "x.TAB")).toBe("\t");
    expect(sniffDelimiter("a,b", "x.psv")).toBe("|");
  });
  test("else the delimiter that splits lines most evenly", () => {
    expect(sniffDelimiter("a;b;c\n1;2;3\n4;5;6", "x.csv")).toBe(";");
    expect(sniffDelimiter("a,b\n1,2", "x.csv")).toBe(",");
    expect(sniffDelimiter("a\tb\tc\n1\t2\t3", "x.csv")).toBe("\t");
    // commas inside text, semicolons as columns
    expect(sniffDelimiter("name;note\nx;a, b, c\ny;d\nz;e, f", "x.csv")).toBe(";");
    expect(sniffDelimiter("single column\nvalues", "x.csv")).toBe(",");
  });
});

test("cellNumber", () => {
  expect(cellNumber("42")).toBe(42);
  expect(cellNumber(" -3.5 ")).toBe(-3.5);
  expect(cellNumber("1,234.5")).toBe(1234.5);
  expect(cellNumber("1,234,567")).toBe(1234567);
  expect(cellNumber("1e3")).toBe(1000);
  expect(cellNumber("")).toBeNaN();
  expect(cellNumber("abc")).toBeNaN();
  // not a thousands pattern
  expect(cellNumber("1,23")).toBeNaN();
});
