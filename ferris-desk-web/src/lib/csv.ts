/**
 * RFC 4180 CSV for the import dialog.
 *
 * The export side already lives in `list-export`; import is the inverse, but it
 * must not trust the file: quotes, embedded commas, CRLF and a BOM all appear in
 * real spreadsheets. The parser returns the header row and the data rows as
 * strings; the dialog maps them to fieldnames and casts the known fieldtypes.
 */

export interface CsvTable {
  headers: string[];
  rows: string[][];
}

export class CsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvError";
  }
}

export function parseCsv(input: string): CsvTable {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;

  const pushField = (): void => {
    row.push(field);
    field = "";
  };
  const pushRow = (): void => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (index < text.length) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      pushField();
      index += 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      pushRow();
      if (char === "\r" && text[index + 1] === "\n") {
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }
    field += char;
    index += 1;
  }
  if (quoted) {
    throw new CsvError("unclosed quoted field");
  }
  if (field !== "" || row.length > 0) {
    pushRow();
  }
  // A trailing line break produces one empty row; it carries no data.
  while (rows.length > 0 && rows[rows.length - 1]?.every((cell) => cell.trim() === "") === true) {
    rows.pop();
  }
  const header = rows.shift();
  if (header === undefined) {
    throw new CsvError("the file has no header row");
  }
  const headers = header.map((cell) => cell.trim());
  if (headers.every((cell) => cell === "")) {
    throw new CsvError("the header row is empty");
  }
  return {
    headers,
    rows: rows.filter((cells) => cells.some((cell) => cell.trim() !== "")),
  };
}

/** The header-keyed objects an import request carries. */
export function csvRecords(table: CsvTable): Array<Record<string, string>> {
  return table.rows.map((cells) => {
    const record: Record<string, string> = {};
    table.headers.forEach((header, column) => {
      if (header === "") {
        return;
      }
      record[header] = cells[column] ?? "";
    });
    return record;
  });
}
