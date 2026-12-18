import { describe, expect, it } from "vitest";

import { parseTableColumns, tableRequestedFields } from "./table-columns";

describe("host.table columns", () => {
  it("parses field names and {field, label} objects preserving order", () => {
    const parsed = parseTableColumns(
      JSON.stringify([
        "name",
        { field: "total_hours", label: "Horas" },
        { field: "docstatus" },
        "name",
      ]),
    );
    expect(parsed).toEqual({
      ok: true,
      columns: [
        { field: "name" },
        { field: "total_hours", label: "Horas" },
        { field: "docstatus" },
      ],
    });
    expect(tableRequestedFields(parsed.ok ? parsed.columns : [])).toEqual([
      "name",
      "total_hours",
      "docstatus",
    ]);
  });

  it("treats blank, null and [] as the default columns projection", () => {
    for (const raw of ["", "   ", "null", "[]"]) {
      const parsed = parseTableColumns(raw);
      expect(parsed).toEqual({ ok: true, columns: [] });
      expect(tableRequestedFields(parsed.ok ? parsed.columns : [])).toEqual([
        "name",
        "creation",
        "docstatus",
      ]);
    }
  });

  it("maps the computed status column to docstatus and keeps name for identity", () => {
    const parsed = parseTableColumns('["status"]');
    expect(parsed).toEqual({ ok: true, columns: [{ field: "status" }] });
    expect(tableRequestedFields(parsed.ok ? parsed.columns : [])).toEqual([
      "name",
      "docstatus",
    ]);
  });

  it("rejects malformed JSON, non-arrays and entries without a field", () => {
    expect(parseTableColumns("not json")).toEqual({ ok: false });
    expect(parseTableColumns('{"name":"Name"}')).toEqual({ ok: false });
    expect(parseTableColumns('[{"label":"Name"}]')).toEqual({ ok: false });
    expect(parseTableColumns("[42]")).toEqual({ ok: false });
  });
});
