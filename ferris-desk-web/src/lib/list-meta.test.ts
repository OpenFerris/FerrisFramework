/**
 * The list's metadata mirrors and its timestamp helpers.
 *
 * `readListMeta` / `listColumns` / `standardFilterFields` mirror
 * `ferris-web-shared/src/meta/columns.rs`, and the core only sends the
 * *visible* columns in `ListView`. A drift here would hide a column from the
 * picker or offer a field the core never had; these cases pin the rules that
 * are easy to break by accident (the implicit `name`, the stamped `creation`,
 * the indexed extras and the standard-filter seed).
 */

import { describe, expect, it } from "vitest";

import {
  canCreate,
  canDelete,
  canWrite,
  filterFields,
  labelOf,
  listColumns,
  prettify,
  readListMeta,
  standardFilterFields,
} from "./list-meta";
import { docStatus, stampAge } from "./list-format";

const metaPayload = {
  name: "Task",
  title_field: "subject",
  fields: [
    { fieldname: "subject", fieldtype: "Data", in_list_view: true },
    { fieldname: "status", fieldtype: "Select", options: "Open\nClosed", in_standard_filter: true },
    { fieldname: "done", fieldtype: "Check" },
    { fieldname: "notes", fieldtype: "Text" },
    { fieldname: "section", fieldtype: "Section Break" },
  ],
  indexes: [{ fields: ["status", "custom_ref"] }],
  is_single: false,
  is_submittable: true,
  allow_print: true,
  permissions: [{ role: "Task User", create: true }],
};

describe("metadata mirrors", () => {
  it("prettifies a fieldname the way the Desk does", () => {
    expect(prettify("total_amount")).toBe("Total Amount");
    expect(prettify("URLValue")).toBe("URL Value");
    expect(prettify("title")).toBe("Title");
    expect(prettify("a_b_c")).toBe("A B C");
  });

  it("reads the title field and the print flag", () => {
    const meta = readListMeta(metaPayload);
    expect(meta.name).toBe("Task");
    expect(meta.titleField).toBe("subject");
    // No `show_title_field_in_link` in the payload means the historical
    // behaviour (Core's serde default is true).
    expect(meta.linkLabelField).toBe("subject");
    expect(meta.allowPrint).toBe(true);
    expect(labelOf(meta.fields[1]!)).toBe("Status");
  });

  it("shows `name` in a Link when show_title_field_in_link is false", () => {
    const hidden = readListMeta({
      ...metaPayload,
      show_title_field_in_link: false,
    });
    expect(hidden.titleField).toBe("subject");
    expect(hidden.linkLabelField).toBe("name");
    // No title field declared is also `name`, whatever the toggle says.
    expect(
      readListMeta({ ...metaPayload, title_field: "", show_title_field_in_link: true })
        .linkLabelField,
    ).toBe("name");
  });

  it("derives the column universe: in_list_view, creation, indexed extras and name", () => {
    const names = listColumns(readListMeta(metaPayload)).map((column) => column.fieldname);
    expect(names).toEqual(["name", "subject", "status", "creation", "custom_ref"]);
  });

  it("uses a visible field-naming column as the only identifier column", () => {
    const names = listColumns(
      readListMeta({ ...metaPayload, naming_type: "field", naming_field: "subject" }),
    ).map((column) => column.fieldname);
    expect(names).toEqual(["subject", "status", "creation", "custom_ref"]);

    // A naming field that is not visible leaves `name` as the only identifier.
    const hidden = listColumns(
      readListMeta({ ...metaPayload, naming_type: "field", naming_field: "notes" }),
    ).map((column) => column.fieldname);
    expect(hidden).toEqual(["name", "subject", "status", "creation", "custom_ref"]);
  });

  it("seeds the quick rows with Select/Check and declared standard filters", () => {
    const names = standardFilterFields(readListMeta(metaPayload)).map((field) => field.fieldname);
    expect(names).toEqual(["status", "done"]);
  });

  it("offers the filter builder every value field plus the engine-stamped ones", () => {
    const names = filterFields(readListMeta(metaPayload)).map((field) => field.fieldname);
    // The Section Break carries no value and is the only declared field left out.
    expect(names).not.toContain("section");
    expect(names).toEqual(["name", "subject", "status", "done", "notes", "owner", "docstatus", "creation", "modified"]);
  });

  it("offers the status filter only for a submittable DocType", () => {
    const plain = readListMeta({ ...metaPayload, is_submittable: false });
    expect(plain.isSubmittable).toBe(false);
    const names = filterFields(plain).map((field) => field.fieldname);
    expect(names).not.toContain("docstatus");
    // The other engine-stamped fields still seed the builder.
    expect(names).toEqual(["name", "subject", "status", "done", "notes", "owner", "creation", "modified"]);
  });

  it("offers create only to a role that may create, and never for a Single", () => {
    const meta = readListMeta(metaPayload);
    expect(canCreate(meta, ["Task User"])).toBe(true);
    expect(canCreate(meta, ["Guest"])).toBe(false);
    expect(canCreate(meta, ["Administrator"])).toBe(true);
    expect(canCreate(readListMeta({ ...metaPayload, is_single: true }), ["Administrator"])).toBe(false);
    expect(canCreate(readListMeta({ ...metaPayload, read_only: true }), ["Administrator"])).toBe(false);
    expect(canCreate(null, ["Administrator"])).toBe(false);
  });

  it("offers delete only to a role the metadata grants it", () => {
    const owned = readListMeta({
      ...metaPayload,
      permissions: [{ role: "Task User", delete: true }],
    });
    expect(canDelete(owned, ["Task User"])).toBe(true);
    expect(canDelete(owned, ["Guest"])).toBe(false);
    expect(canDelete(owned, ["Administrator"])).toBe(true);
    expect(canDelete(readListMeta({ ...metaPayload, is_single: true }), ["Administrator"])).toBe(false);
    expect(canDelete(null, ["Administrator"])).toBe(false);
  });

  it("offers a write only to a role the metadata grants it", () => {
    const writer = readListMeta({
      ...metaPayload,
      permissions: [{ role: "Task User", write: true }],
    });
    expect(canWrite(writer, ["Task User"])).toBe(true);
    expect(canWrite(writer, ["Guest"])).toBe(false);
    expect(canWrite(writer, ["Administrator"])).toBe(true);
    expect(canWrite(readListMeta(metaPayload), ["Task User"])).toBe(false);
    expect(canWrite(readListMeta({ ...metaPayload, read_only: true }), ["Administrator"])).toBe(false);
    expect(canWrite(null, ["Administrator"])).toBe(false);
  });

  it("degrades a malformed payload to empty values instead of throwing", () => {
    const meta = readListMeta(null);
    expect(meta.fields).toEqual([]);
    expect(meta.titleField).toBe("name");
    expect(meta.linkLabelField).toBe("name");
    // `listColumns` still answers the two stamped columns, exactly as the Rust
    // helper does for a doctype that declares no field; the page passes `null`
    // until metadata exists and gets nothing.
    expect(listColumns(meta).map((column) => column.fieldname)).toEqual(["name", "creation"]);
    expect(listColumns(null)).toEqual([]);
  });
});

describe("timestamp helpers", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");

  it("reads a fresh stamp as `now` and keeps the exact date", () => {
    const stamp = stampAge("2026-11-25T11:59:30Z", now);
    expect(stamp.age).toBe("now");
    expect(stamp.exact).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  });

  it("scales through minutes, hours, days and months", () => {
    expect(stampAge("2026-11-25T11:55:00Z", now).age).toBe("5m");
    expect(stampAge("2026-11-25T09:00:00Z", now).age).toBe("3h");
    expect(stampAge("2026-11-22T12:00:00Z", now).age).toBe("3d");
    expect(stampAge("2026-09-25T12:00:00Z", now).age).toBe("2mo");
  });

  it("uses an em dash for a missing or unparseable stamp", () => {
    expect(stampAge(undefined, now)).toEqual({ age: "—", exact: "" });
    expect(stampAge("not a date", now)).toEqual({ age: "—", exact: "" });
  });

  it("normalises docstatus from words and legacy numbers", () => {
    expect(docStatus("submitted")).toBe("submitted");
    expect(docStatus(2)).toBe("cancelled");
    expect(docStatus(1)).toBe("submitted");
    expect(docStatus("draft")).toBe("draft");
    expect(docStatus(undefined)).toBe("draft");
  });
});

describe("readListMeta default_view", () => {
  it("reads a declared view and ignores an unknown one", () => {
    expect(readListMeta({ name: "Task", default_view: "calendar" }).defaultView).toBe("calendar");
    expect(readListMeta({ name: "Task", default_view: "list" }).defaultView).toBe("list");
    expect(readListMeta({ name: "Task" }).defaultView).toBeNull();
    expect(readListMeta({ name: "Task", default_view: "timeline" }).defaultView).toBeNull();
  });
});
