/**
 * The Client Script property overrides, projected without a DOM.
 *
 * These are view-only: a label the projection merges, a `hidden` decision and
 * a `read_only` decision. The persisted `DocType` is never touched, and the
 * server remains the authority for the write.
 */

import { describe, expect, it } from "vitest";

import {
  applyFieldLabels,
  isFieldHidden,
  labelOverride,
  readOnlyOverride,
} from "@/lib/field-properties";
import type { FieldProperties } from "@/lib/client-scripts";
import type { FieldState } from "@/types/bridge";

function field(fieldname: string, label: string, readOnly = false): FieldState {
  return {
    fieldname,
    label,
    fieldtype: "Data",
    options: null,
    link_filters: null,
    reqd: false,
    read_only: readOnly,
    defaulted: false,
    placeholder: null,
    description: null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    value: { text: "x", checked: false },
    error: null,
  };
}

describe("applyFieldLabels", () => {
  it("merges the label override without touching the core field", () => {
    const fields = [field("amount", "Amount"), field("total", "Total")];
    const overrides: Record<string, FieldProperties> = {
      total: { label: "Total (2x)" },
    };

    const projected = applyFieldLabels(fields, overrides);

    expect(projected[1]?.label).toBe("Total (2x)");
    expect(projected[0]).toBe(fields[0]);
    expect(fields[1]?.label).toBe("Total");
    expect(projected[1]?.read_only).toBe(false);
    expect(projected[1]?.reqd).toBe(false);
  });

  it("leaves every field untouched without overrides", () => {
    const fields = [field("amount", "Amount")];
    expect(applyFieldLabels(fields, {})).toEqual(fields);
  });
});

describe("isFieldHidden", () => {
  it("hides only on an explicit true", () => {
    expect(isFieldHidden({ total: { hidden: true } }, "total")).toBe(true);
    expect(isFieldHidden({ total: { hidden: false } }, "total")).toBe(false);
    expect(isFieldHidden({}, "total")).toBe(false);
  });
});

describe("readOnlyOverride", () => {
  it("keeps false as an override, unlike an absent value", () => {
    expect(readOnlyOverride({ total: { read_only: false } }, "total")).toBe(false);
    expect(readOnlyOverride({ total: { read_only: true } }, "total")).toBe(true);
    expect(readOnlyOverride({}, "total")).toBeUndefined();
  });
});

describe("labelOverride", () => {
  it("answers the declared label or undefined", () => {
    expect(labelOverride({ total: { label: "Total" } }, "total")).toBe("Total");
    expect(labelOverride({ total: { read_only: true } }, "total")).toBeUndefined();
  });
});
