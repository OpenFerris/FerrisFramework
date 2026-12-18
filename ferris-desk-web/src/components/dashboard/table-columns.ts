/**
 * Pure readers for the `columns` parameter of `host.table`.
 *
 * The parameter is a JSON array that chooses the visible columns and their
 * order: either field names (`["name", "creation", "total_hours"]`) or
 * `{ "field": "total_hours", "label": "Horas" }` objects. An empty array keeps
 * the default columns. The same reader also derives the field projection sent
 * to `POST /api/resource/{doctype}/list`, so a declared field is actually
 * fetched even though the table no longer asks for the whole document.
 */

export interface TableColumn {
  /** Fieldname on the row; `"status"` is the computed lifecycle badge. */
  field: string;
  /** Optional label override from the declaration. */
  label?: string;
}

export type ParseTableColumns =
  | { ok: true; columns: TableColumn[] }
  | { ok: false };

/**
 * Parse the `columns` JSON parameter. Blank/`null`/`[]` means "use the default
 * columns"; a malformed document or entry returns `ok: false` so the table can
 * show an explicit configuration error instead of guessing.
 */
export function parseTableColumns(raw: string | undefined | null): ParseTableColumns {
  const text = (raw ?? "").trim();
  if (text === "" || text === "null") {
    return { ok: true, columns: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (parsed === null) {
    return { ok: true, columns: [] };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false };
  }
  const columns: TableColumn[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    let field = "";
    let label: string | undefined;
    if (typeof entry === "string") {
      field = entry.trim();
    } else if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      const rawField = record.field;
      if (typeof rawField === "string") {
        field = rawField.trim();
      }
      if (typeof record.label === "string" && record.label.trim() !== "") {
        label = record.label.trim();
      }
    }
    if (field === "") {
      return { ok: false };
    }
    if (seen.has(field)) {
      continue;
    }
    seen.add(field);
    columns.push(label === undefined ? { field } : { field, label });
  }
  return { ok: true, columns };
}

/**
 * The field projection one table request asks for. `name` is always included
 * so rows keep their document identity even when the column is hidden; the
 * computed `status` column reads `docstatus`, and the default columns read
 * `creation` plus `docstatus`.
 */
export function tableRequestedFields(columns: TableColumn[]): string[] {
  const fields: string[] = ["name"];
  const add = (field: string): void => {
    if (!fields.includes(field)) {
      fields.push(field);
    }
  };
  if (columns.length === 0) {
    add("creation");
    add("docstatus");
    return fields;
  }
  for (const column of columns) {
    add(column.field === "status" ? "docstatus" : column.field);
  }
  return fields;
}
