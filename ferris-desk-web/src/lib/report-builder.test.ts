import { describe, expect, it } from "vitest";

import type { ListFilter } from "@bindings/ListFilter";

import {
  DEFAULT_REPORT_LIMIT,
  defaultAggregateAlias,
  isGroupedReport,
  isNumericReportField,
  isReportAggregateFunc,
  isExecutableReport,
  isListReport,
  isQueryReport,
  isScriptReport,
  parseReportAggregateResult,
  parseReportDefinition,
  parseSavedReport,
  reportAggregateRequest,
  reportListRequest,
  reportOrderBy,
  reportPageLength,
  reportResultJson,
  serializeReportDefinition,
  type ReportDefinition,
} from "./report-builder";
import {
  reportDefinitionColumns,
  reportDefinitionFields,
  reportDefinitionGroupFields,
} from "./report-columns";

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
  groupBy: [],
  aggregates: [],
};

const grouped: ReportDefinition = {
  version: 1,
  columns: ["status"],
  filters: [filter],
  sort: null,
  limit: 100,
  groupBy: ["status", "region"],
  aggregates: [
    { func: "count", field: null, alias: "count" },
    { func: "sum", field: "amount", alias: "total" },
  ],
};

const meta = {
  name: "Task",
  fields: [
    { fieldname: "subject", fieldtype: "Data", label: "Subject" },
    { fieldname: "status", fieldtype: "Select", options: "Open\nClosed" },
    { fieldname: "region", fieldtype: "Data", label: "Region" },
    { fieldname: "amount", fieldtype: "Currency", label: "Amount" },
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
      '{"version":1,"columns":["name","status"],"filters":[{"field":"status","op":"equals","value":"Open","or":false}],"sort":{"field":"modified","direction":"desc"},"limit":200,"group_by":[],"aggregates":[]}',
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
      definition: {
        version: 1,
        columns: ["name"],
        filters: [],
        sort: null,
        limit: null,
        groupBy: [],
        aggregates: [],
      },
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

describe("grouping and aggregates", () => {
  it("round trips group_by and aggregate specs", () => {
    const parsed = parseReportDefinition(serializeReportDefinition(grouped));
    expect(parsed).toEqual({ ok: true, definition: grouped });
    expect(isGroupedReport(grouped)).toBe(true);
    expect(isGroupedReport(definition)).toBe(false);
  });

  it("uses the server's default aliases when a spec omits them", () => {
    const parsed = parseReportDefinition(
      JSON.stringify({
        version: 1,
        columns: ["status"],
        group_by: ["status"],
        aggregates: [{ func: "count" }, { func: "max", field: "amount" }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.definition.aggregates).toEqual([
        { func: "count", field: null, alias: "count" },
        { func: "max", field: "amount", alias: "max_amount" },
      ]);
    }
  });

  it("deduplicates group keys and keeps only the first occurrence", () => {
    const parsed = parseReportDefinition(
      JSON.stringify({
        version: 1,
        columns: ["status"],
        group_by: ["status", "status", "region"],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.definition.groupBy).toEqual(["status", "region"]);
    }
  });

  it("rejects a malformed grouping instead of guessing", () => {
    expect(
      parseReportDefinition(
        JSON.stringify({ version: 1, columns: ["status"], group_by: ["bad field"] }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "group_by_invalid", field: "bad field" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({ version: 1, columns: ["status"], group_by: "status" }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "group_by_invalid", field: "status" },
    });
  });

  it("rejects unknown functions, missing numeric fields and duplicate aliases", () => {
    const base = { version: 1, columns: ["status"], group_by: ["status"] };
    expect(
      parseReportDefinition(
        JSON.stringify({ ...base, aggregates: [{ func: "median", field: "amount" }] }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "aggregate_function", index: 0, func: "median" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({ ...base, aggregates: [{ func: "sum" }] }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "aggregate_field", index: 0, field: "" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({
          ...base,
          aggregates: [
            { func: "sum", field: "amount", alias: "total" },
            { func: "avg", field: "amount", alias: "total" },
          ],
        }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "aggregate_alias", index: 1, alias: "total" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({
          ...base,
          aggregates: [{ func: "sum", field: "amount", alias: "bad alias" }],
        }),
      ),
    ).toEqual({
      ok: false,
      error: { code: "aggregate_alias", index: 0, alias: "bad alias" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({ ...base, aggregates: "nope" }),
      ),
    ).toEqual({ ok: false, error: { code: "aggregates_invalid" } });
  });

  it("allows a count with no field and rejects a malformed record", () => {
    const parsed = parseReportDefinition(
      JSON.stringify({
        version: 1,
        columns: ["status"],
        group_by: ["status"],
        aggregates: [{ func: "COUNT" }],
      }),
    );
    // Functions are exact lower-case tokens, like the server's own parser.
    expect(parsed).toEqual({
      ok: false,
      error: { code: "aggregate_function", index: 0, func: "COUNT" },
    });
    expect(
      parseReportDefinition(
        JSON.stringify({
          version: 1,
          columns: ["status"],
          group_by: ["status"],
          aggregates: [null],
        }),
      ),
    ).toEqual({ ok: false, error: { code: "aggregate_invalid", index: 0 } });
  });
});

describe("grouped request mapping", () => {
  it("posts group_by, aggregates, filters and the group cap", () => {
    expect(reportAggregateRequest(grouped)).toEqual({
      groupBy: ["status", "region"],
      aggregates: [
        { func: "count", field: null, alias: "count" },
        { func: "sum", field: "amount", alias: "total" },
      ],
      filters: '[["status","equals","Open",false]]',
      limit: 100,
    });
  });

  it("builds stable aliases without a trailing field for count", () => {
    expect(defaultAggregateAlias("count", null)).toBe("count");
    expect(defaultAggregateAlias("sum", "amount")).toBe("sum_amount");
    expect(defaultAggregateAlias("avg", null)).toBe("avg");
    expect(isReportAggregateFunc("avg")).toBe(true);
    expect(isReportAggregateFunc("median")).toBe(false);
  });

  it("recognises only numeric fields as numeric aggregates", () => {
    const fields = reportDefinitionFields(meta);
    const names = fields.filter(isNumericReportField).map((field) => field.fieldname);
    expect(names).toEqual(["amount"]);
  });
});

describe("stale grouped definitions", () => {
  it("accepts a grouping whose fields still exist", () => {
    expect(reportDefinitionGroupFields(meta, grouped)).toEqual({ ok: true });
    expect(reportDefinitionGroupFields(meta, definition)).toEqual({ ok: true });
  });

  it("reports a missing group key or aggregate field", () => {
    const result = reportDefinitionGroupFields(meta, {
      ...grouped,
      groupBy: ["removed_group"],
      aggregates: [
        { func: "sum", field: "removed_amount", alias: "total" },
      ],
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "unknown_group_fields",
        fields: ["removed_group", "removed_amount"],
      },
    });
  });
});

describe("grouped result parser", () => {
  const body = {
    operation: "group",
    total: 4,
    scanned: 4,
    groups: 2,
    truncated: false,
    columns: [
      { fieldname: "status", label: "Status", fieldtype: "Select", kind: "group" },
      { fieldname: "count", label: "Count", fieldtype: "Int", kind: "aggregate" },
      {
        fieldname: "sum_amount",
        label: "Sum of Amount",
        fieldtype: "Currency",
        kind: "aggregate",
      },
    ],
    rows: [
      { status: "open", count: 3, sum_amount: 30 },
      { status: "closed", count: 1, sum_amount: 5 },
    ],
    totals: { count: 4, sum_amount: 35 },
  };

  it("parses columns, rows and totals into the table's shape", () => {
    const result = parseReportAggregateResult(body);
    expect(result).not.toBeNull();
    expect(result?.columns).toHaveLength(3);
    expect(result?.columns[0]).toMatchObject({ fieldname: "status", kind: "group" });
    expect(result?.rows).toEqual(body.rows);
    expect(result?.totals).toEqual({ count: 4, sum_amount: 35 });
    expect(result?.groups).toBe(2);
    expect(result?.scanned).toBe(4);
    expect(result?.total).toBe(4);
    expect(result?.truncated).toBe(false);
  });

  it("rejects a malformed answer instead of painting an empty table", () => {
    expect(parseReportAggregateResult(null)).toBeNull();
    expect(parseReportAggregateResult({ columns: [], rows: [] })).toBeNull();
    expect(
      parseReportAggregateResult({
        columns: body.columns,
        rows: [{ status: "open" }, "nope"],
      }),
    ).toBeNull();
    expect(
      parseReportAggregateResult({
        columns: body.columns,
        rows: [],
        totals: [],
      }),
    ).toBeNull();
  });

  it("defaults the counters when the server omits them", () => {
    const result = parseReportAggregateResult({
      columns: body.columns,
      rows: [{ status: "open", count: 1 }],
    });
    expect(result?.groups).toBe(1);
    expect(result?.scanned).toBe(1);
    expect(result?.total).toBe(1);
    expect(result?.truncated).toBe(false);
    expect(result?.totals).toBeNull();
  });

  it("exports JSON with the same columns, rows and totals", () => {
    const parsed = parseReportAggregateResult(body);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      return;
    }
    const json = JSON.parse(
      reportResultJson(parsed.columns, parsed.rows, parsed.totals),
    ) as {
      columns: Array<{ fieldname: string; kind: string }>;
      rows: unknown[];
      totals: Record<string, unknown>;
    };
    expect(json.columns.map((column) => column.fieldname)).toEqual([
      "status",
      "count",
      "sum_amount",
    ]);
    expect(json.columns[0]?.kind).toBe("group");
    expect(json.rows).toHaveLength(2);
    expect(json.totals).toEqual({ count: 4, sum_amount: 35 });
  });
});
