import { describe, expect, it } from "vitest";

import type { ListMetaField } from "./list-meta";
import {
  defaultValueText,
  missingDeclaredFilters,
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
    ).toEqual({ status: "Open", amount: "12.5", paid: true });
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

describe("script report filters", () => {
  const scriptDefinition = {
    name: "rpt-script",
    report_name: "By status",
    ref_doctype: "Task",
    report_type: "Script Report",
    filters: [
      {
        fieldname: "status",
        label: "Estado",
        fieldtype: "Select",
        options: "Open\nClosed",
        default: "Open",
        reqd: true,
      },
      {
        fieldname: "min_amount",
        label: "Minimum",
        fieldtype: "Currency",
        default: null,
        options: null,
        reqd: false,
      },
      {
        fieldname: "paid",
        label: "Paid",
        fieldtype: "Check",
        default: false,
        options: null,
        reqd: false,
      },
    ],
  };

  it("paints the declaration the server publishes", () => {
    const parsed = parseQueryReportDefinition(scriptDefinition);
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    // The declaration wins over a same-named DocType field: the server
    // validates the run against the declaration, not the DocType.
    const fields = queryReportFields(parsed, metaFields);
    expect(fields.map((field) => field.fieldname)).toEqual([
      "status",
      "min_amount",
      "paid",
    ]);
    expect(fields[0]).toMatchObject({
      label: "Estado",
      fieldtype: "Select",
      options: "Open\nClosed",
      required: true,
    });
    expect(fields[1]).toMatchObject({ fieldtype: "Currency", required: false });
    expect(fields[2]).toMatchObject({ fieldtype: "Check", defaultValue: false });
    expect(queryReportDefaults(fields)).toEqual({
      status: "Open",
      min_amount: "",
      paid: "false",
    });
  });

  it("sends the typed values and omits blank optional controls", () => {
    const parsed = parseQueryReportDefinition(scriptDefinition);
    expect(parsed).not.toBeNull();
    if (parsed === null) return;
    const fields = queryReportFields(parsed, metaFields);
    expect(
      queryReportPayload(fields, { status: "Closed", min_amount: "12.5", paid: "true" }),
    ).toEqual({ status: "Closed", min_amount: "12.5", paid: true });
    expect(queryReportPayload(fields, { status: "Open", min_amount: "", paid: "false" })).toEqual(
      { status: "Open", paid: false },
    );
    expect(
      missingDeclaredFilters("Script Report", fields, {
        status: "",
        min_amount: "",
        paid: "",
      }),
    ).toEqual([fields[0]]);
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
