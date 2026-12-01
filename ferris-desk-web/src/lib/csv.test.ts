import { describe, expect, it } from "vitest";

import { CsvError, csvRecords, parseCsv } from "./csv";

describe("parseCsv", () => {
  it("parses headers, commas, quotes and CRLF", () => {
    const table = parseCsv('title,notes\r\nA,"one, two"\r\nB,"say ""hi"""\r\n');
    expect(table.headers).toEqual(["title", "notes"]);
    expect(table.rows).toEqual([
      ["A", "one, two"],
      ["B", 'say "hi"'],
    ]);
    expect(csvRecords(table)).toEqual([
      { title: "A", notes: "one, two" },
      { title: "B", notes: 'say "hi"' },
    ]);
  });

  it("drops a BOM and trailing blank rows", () => {
    const table = parseCsv("\uFEFFtitle\nA\n\n");
    expect(table.headers).toEqual(["title"]);
    expect(table.rows).toEqual([["A"]]);
  });

  it("rejects an unclosed quote", () => {
    expect(() => parseCsv('title\n"A')).toThrow(CsvError);
  });

  it("rejects an empty file", () => {
    expect(() => parseCsv("")).toThrow(CsvError);
  });
});
