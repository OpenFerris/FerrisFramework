import { describe, expect, it } from "vitest";

import type { ListFilter } from "@bindings/ListFilter";

import {
  DEFAULT_REPORT_LIMIT,
  isExecutableReport,
  isListReport,
  isQueryReport,
  isScriptReport,
  parseReportDefinition,
  parseSavedReport,
  reportDefinitionColumns,
  reportDefinitionFields,
  reportListRequest,
  reportOrderBy,
  reportPageLength,
  serializeReportDefinition,
  type ReportDefinition,
} from "./report-builder";

const filter: ListFilter = {
  field: "status",
  op: "equals",
  value: "Open",
  or: false,
};

const definition: ReportDefinition = {
  version: 1,
  columns: ["name", "status"],
  filters: [filter],
  sort: { field: "modified", direction: "desc" },
  limit: 200,
};

const meta = {
  name: "Task",
  fields: [
    { fieldname: "subject", fieldtype: "Data", label: "Subject" },
    { fieldname: "status", fieldtype: "Select", options: "Open\nClosed" },
    { fieldname: "section", fieldtype: "Section Break" },
  ],
  indexes: [],
};

describe("report definition round trip", () => {
  it("serializes and parses the version-1 schema", () => {
    const parsed = parseReportDefinition(serializeReportDefinition(definition));
    expect(parsed).toEqual({ ok: true, definition });
  });

  it("pins the canonical stored JSON", () => {
    expect(serializeReportDefinition(definition)).toBe(
      '{"version":1,"columns":["name","status"],"filters":[{"field":"status","op":"equals","value":"Open","or":false}],"sort":{"field":"modified","direction":"desc"},"limit":200}',
    );
  });

  it("keeps a duplicated column once instead of painting it twice", () => {
    const text = JSON.stringify({ ...definition, columns: ["name", "name", "status"] });
    const parsed = parseReportDefinition(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.definition.columns).toEqual(["name", "status"]);
    }
  });

  it("allows an absent sort and an absent limit", () => {
    const parsed = parseReportDefinition(
      JSON.stringify({ version: 1, columns: ["name"] }),
    );
    expect(parsed).toEqual({
      ok: true,
      definition: { version: 1, columns: ["name"], filters: [], sort: null, limit: null },
    });
  });
});

describe("defensive definition parsing", () => {
  it("rejects an empty query and invalid JSON", () => {
    expect(parseReportDefinition("   ")).toEqual({ ok: false, error: { code: "empty" } });
    expect(parseReportDefinition("{")).toEqual({
      ok: false,
      error: { code: "invalid_json" },
    });
  });

  it("rejects a non-object and an unsupported version", () => {
    expect(parseReportDefinition("[]")).toEqual({
      ok: false,
      error: { code: "not_object" },
    });
    expect(parseReportDefinition('{"version":2,"columns":["name"]}')).toEqual({
      ok: false,
      error: { code: "unsupported_version", version: "2" },
    });
  });

  it("rejects an absent, empty or invalid column list", () => {
    expect(parseReportDefinition('{"version":1}')).toEqual({
      ok: false,
      error: { code: "columns_missing" },
    });
    expect(parseReportDefinition('{"version":1,"columns":[]}')).toEqual({
      ok: false,
      error: { code: "columns_missing" },
    });
    expect(parseReportDefinition('{"version":1,"columns":["bad field"]}')).toEqual({
      ok: false,
      error: { code: "column_invalid", field: "bad field" },
    });
  });

  it("rejects an incomplete filter and an unknown operator", () => {
    expect(
      parseReportDefinition(
        '{"version":1,"columns":["name"],"filters":[{"field":"status","op":"equals"}]}',
      ),
    ).toEqual({ ok: false, error: { code: "filter_invalid", index: 0 } });
    expect(
      parseReportDefinition(
        '{"version":1,"columns":["name"],"filters":[{"field":"status","op":"near","value":"x"}]}',
      ),
    ).toEqual({ ok: false, error: { code: "filter_operator", index: 0, op: "near" } });
    expect(
      parseReportDefinition('{"version":1,"columns":["name"],"filters":{}}'),
    ).toEqual({ ok: false, error: { code: "filters_invalid" } });
  });

  it("rejects a malformed sort and a limit the server would clamp", () => {
    expect(
      parseReportDefinition(
        '{"version":1,"columns":["name"],"sort":{"field":"modified","direction":"sideways"}}',
      ),
    ).toEqual({ ok: false, error: { code: "sort_invalid", field: "modified" } });
    for (const limit of [0, 1001, 1.5, "10"]) {
      const parsed = parseReportDefinition(
        JSON.stringify({ version: 1, columns: ["name"], limit }),
      );
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.code).toBe("limit_invalid");
      }
    }
  });
});

describe("request mapping", () => {
  it("uses the definition's sort, or the Desk's newest-first default", () => {
    expect(reportOrderBy(definition)).toBe("modified desc");
    expect(reportOrderBy({ ...definition, sort: null })).toBe("creation desc");
  });

  it("keeps the 500-row default when the definition has no limit", () => {
    expect(reportPageLength(definition)).toBe(200);
    expect(reportPageLength({ ...definition, limit: null })).toBe(DEFAULT_REPORT_LIMIT);
  });

  it("posts the same filter grammar as the generic report", () => {
    expect(reportListRequest(definition)).toEqual({
      fields: ["name", "status"],
      filters: '[["status","equals","Open",false]]',
      orderBy: "modified desc",
      limit: 200,
    });
  });

  it("recognises only List Report as the JSON definition it parses", () => {
    expect(isListReport("List Report")).toBe(true);
    expect(isListReport(" Query Report ")).toBe(false);
    expect(isListReport("Script Report")).toBe(false);
    expect(isListReport("Custom Report")).toBe(false);
  });

  it("runs List, Query and Script reports, and only those", () => {
    expect(isQueryReport("Query Report")).toBe(true);
    expect(isQueryReport("List Report")).toBe(false);
    expect(isScriptReport("Script Report")).toBe(true);
    expect(isScriptReport(" Query Report ")).toBe(false);
    expect(isExecutableReport("List Report")).toBe(true);
    expect(isExecutableReport("Query Report")).toBe(true);
    expect(isExecutableReport(" Script Report ")).toBe(true);
    expect(isExecutableReport("Custom Report")).toBe(false);
    expect(isExecutableReport("")).toBe(false);
  });
});

describe("columns", () => {
  it("offers the value fields plus the engine-stamped ones, name first", () => {
    const names = reportDefinitionFields(meta).map((field) => field.fieldname);
    expect(names).toContain("name");
    expect(names).toContain("subject");
    expect(names).toContain("status");
    expect(names).toContain("creation");
    expect(names).not.toContain("section");
    expect(names[0]).toBe("name");
  });

  it("resolves saved names into labels and fieldtypes", () => {
    const resolved = reportDefinitionColumns(meta, definition);
    expect(resolved).toEqual({
      ok: true,
      columns: [
        { fieldname: "name", label: "Task", fieldtype: "Data" },
        { fieldname: "status", label: "Status", fieldtype: "Select" },
      ],
    });
  });

  it("reports a stale column instead of inventing one", () => {
    const resolved = reportDefinitionColumns(meta, {
      ...definition,
      columns: ["name", "removed_field"],
    });
    expect(resolved).toEqual({
      ok: false,
      error: { code: "unknown_columns", fields: ["removed_field"] },
    });
  });
});

describe("saved report rows", () => {
  it("reads a Report list row", () => {
    expect(
      parseSavedReport({
        name: "abc",
        report_name: "Open tasks",
        report_type: "List Report",
        ref_doctype: "Task",
        query: "{}",
        modified: "2026-11-28T10:00:00Z",
        owner: "admin@example.com",
      }),
    ).toEqual({
      name: "abc",
      reportName: "Open tasks",
      reportType: "List Report",
      refDoctype: "Task",
      query: "{}",
      modified: "2026-11-28T10:00:00Z",
      owner: "admin@example.com",
    });
  });

  it("falls back to the docname and rejects a row without one", () => {
    expect(parseSavedReport({ name: "abc" })?.reportName).toBe("abc");
    expect(parseSavedReport({ report_name: "no name" })).toBeNull();
    expect(parseSavedReport(null)).toBeNull();
  });
});
