import { describe, expect, it } from "vitest";

import type { ListMetaField } from "./list-meta";
import {
  defaultValueText,
  missingQueryFilters,
  parseQueryReportDefinition,
  parseQueryReportResult,
  queryReportDefaults,
  queryReportFields,
  queryReportPayload,
} from "./query-report";

const definition = {
  name: "rpt-1",
  report_name: "Open Items",
  ref_doctype: "Task",
  report_type: "Query Report",
  filters: [
    {
      fieldname: "status",
      label: "status",
      fieldtype: "Data",
      default: "Open",
      options: null,
      reqd: false,
    },
    {
      fieldname: "from_date",
      label: "from_date",
      fieldtype: "Data",
      default: null,
      options: null,
      reqd: false,
    },
  ],
};

const metaFields: ListMetaField[] = [
  {
    fieldname: "status",
    label: "Status",
    fieldtype: "Select",
    options: "Open\nClosed",
    inListView: true,
    inStandardFilter: true,
  },
  {
    fieldname: "amount",
    label: "Amount",
    fieldtype: "Currency",
    options: null,
    inListView: false,
    inStandardFilter: false,
  },
];

describe("query report definition", () => {
  it("reads the published definition and its filters", () => {
    const parsed = parseQueryReportDefinition(definition);
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe("rpt-1");
    expect(parsed?.reportName).toBe("Open Items");
    expect(parsed?.refDoctype).toBe("Task");
    expect(parsed?.filters.map((filter) => filter.fieldname)).toEqual([
      "status",
      "from_date",
    ]);
    expect(parsed?.filters[0]?.defaultValue).toBe("Open");
  });

  it("refuses a definition without a name instead of guessing one", () => {
    expect(parseQueryReportDefinition({ report_name: "x" })).toBeNull();
    expect(parseQueryReportDefinition(null)).toBeNull();
    expect(parseQueryReportDefinition("nope")).toBeNull();
  });
});

describe("query report filters", () => {
  it("prefers the DocType's field type and options over `Data`", () => {
    const parsed = parseQueryReportDefinition(definition);
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    const fields = queryReportFields(parsed, metaFields);
    expect(fields[0]).toMatchObject({
      fieldname: "status",
      label: "Status",
      fieldtype: "Select",
      options: "Open\nClosed",
    });
    // A placeholder the DocType does not declare keeps the server's type.
    expect(fields[1]).toMatchObject({ fieldname: "from_date", fieldtype: "Data" });
  });

  it("seeds the controls with the declared defaults", () => {
    const parsed = parseQueryReportDefinition(definition);
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    const fields = queryReportFields(parsed, metaFields);
    expect(queryReportDefaults(fields)).toEqual({ status: "Open", from_date: "" });
    expect(defaultValueText(null)).toBe("");
    expect(defaultValueText(true)).toBe("true");
    expect(defaultValueText(12)).toBe("12");
  });

  it("coerces a value to the field's type and omits blanks", () => {
    const fields = queryReportFields(
      {
        name: "rpt-1",
        reportName: "Open Items",
        refDoctype: "Task",
        reportType: "Query Report",
        filters: [
          {
            fieldname: "status",
            label: "status",
            fieldtype: "Data",
            options: null,
            required: false,
            defaultValue: null,
          },
          {
            fieldname: "amount",
            label: "amount",
            fieldtype: "Data",
            options: null,
            required: false,
            defaultValue: null,
          },
          {
            fieldname: "paid",
            label: "paid",
            fieldtype: "Data",
            options: null,
            required: false,
            defaultValue: null,
          },
        ],
      },
      [
        ...metaFields,
        {
          fieldname: "paid",
          label: "Paid",
          fieldtype: "Check",
          options: null,
          inListView: false,
          inStandardFilter: false,
        },
      ],
    );
    expect(
      queryReportPayload(fields, { status: "Open", amount: "12.5", paid: "true" }),
    ).toEqual({ status: "Open", amount: 12.5, paid: true });
    expect(queryReportPayload(fields, { status: " ", amount: "", paid: "false" })).toEqual({
      paid: false,
    });
  });

  it("names the declared filters still blank", () => {
    const parsed = parseQueryReportDefinition(definition);
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    const fields = queryReportFields(parsed, metaFields);
    expect(missingQueryFilters(fields, { status: "Open", from_date: "" })).toHaveLength(1);
    expect(missingQueryFilters(fields, { status: "Open", from_date: "2026-01-01" })).toEqual(
      [],
    );
  });
});

describe("query report result", () => {
  it("zips positional rows with the returned columns", () => {
    const result = parseQueryReportResult({
      columns: [
        { fieldname: "name", label: "Name", fieldtype: "Data", width: null },
        { fieldname: "status", label: "Status", fieldtype: "Data", width: null },
      ],
      rows: [
        ["a", "open"],
        ["b"],
      ],
    });
    expect(result).not.toBeNull();
    expect(result?.rows).toEqual([
      { name: "a", status: "open" },
      { name: "b", status: null },
    ]);
  });

  it("refuses a body without columns", () => {
    expect(parseQueryReportResult({ rows: [] })).toBeNull();
    expect(parseQueryReportResult({ columns: [], rows: [] })).toBeNull();
    expect(parseQueryReportResult(null)).toBeNull();
  });
});
