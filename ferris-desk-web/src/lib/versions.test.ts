/**
 * The version-history contract and the pure diff helpers.
 *
 * The endpoint's body is pinned here so a server rename cannot silently empty
 * the timeline, and the diff rules are pinned because the Desk and the server
 * must agree on what counts as a field change (in particular: never the
 * engine's own `modified`/`modified_by` stamps).
 */

import { describe, expect, it } from "vitest";

import {
  SYSTEM_FIELDS,
  diffSnapshots,
  formatDiff,
  formatDiffValue,
  formatFieldDiff,
  parseRestoreResult,
  parseVersionHistory,
  sameJson,
} from "./versions";

const HISTORY_BODY = {
  doctype: "Probe",
  name: "P-1",
  can_write: true,
  versions: [
    {
      version: 2,
      changed_by: "ada@local",
      changed_at: "2026-11-28T10:00:00+00:00",
      change_type: "Update",
      comment: null,
      changed_fields: ["title"],
      changes: [{ field: "title", old: "first", new: "second" }],
    },
    {
      version: 1,
      changed_by: "ada@local",
      changed_at: "2026-11-27T09:00:00+00:00",
      change_type: "Create",
      comment: "imported",
      changed_fields: ["title"],
      changes: [{ field: "title", old: null, new: "first" }],
    },
  ],
};

describe("parseVersionHistory", () => {
  it("reads the envelope and every entry", () => {
    const history = parseVersionHistory(HISTORY_BODY);
    expect(history).not.toBeNull();
    expect(history?.doctype).toBe("Probe");
    expect(history?.canWrite).toBe(true);
    expect(history?.writeBlocked).toBeNull();
    expect(history?.versions).toHaveLength(2);
    expect(history?.versions[0]).toMatchObject({
      version: 2,
      changedBy: "ada@local",
      changeType: "Update",
      changedFields: ["title"],
      changes: [{ field: "title", old: "first", new: "second" }],
    });
    expect(history?.versions[1]?.comment).toBe("imported");
    expect(history?.versions[1]?.changeType).toBe("Create");
  });

  it("carries the write-blocked reason for a read-only caller", () => {
    const history = parseVersionHistory({
      ...HISTORY_BODY,
      can_write: false,
      write_blocked: "permission_denied",
    });
    expect(history?.canWrite).toBe(false);
    expect(history?.writeBlocked).toBe("permission_denied");
  });

  it("drops malformed entries instead of failing the whole timeline", () => {
    const history = parseVersionHistory({
      versions: [
        { version: 3, change_type: "Update" },
        { version: 0 },
        { version: "two" },
        null,
      ],
    });
    expect(history?.versions).toHaveLength(1);
    expect(history?.versions[0]?.version).toBe(3);
    // An unknown change type degrades to the ordinary edit, not to a blank row.
    expect(history?.versions[0]?.changeType).toBe("Update");
  });

  it("refuses an envelope that is not a history", () => {
    expect(parseVersionHistory(null)).toBeNull();
    expect(parseVersionHistory({ versions: "nope" })).toBeNull();
    expect(parseVersionHistory([])).toBeNull();
  });
});

describe("parseRestoreResult", () => {
  it("reads both version numbers", () => {
    expect(parseRestoreResult({ restored_version: 1, version: 4 })).toEqual({
      restoredVersion: 1,
      version: 4,
    });
  });

  it("rejects a body without the numbers", () => {
    expect(parseRestoreResult(null)).toBeNull();
    expect(parseRestoreResult({ restored_version: 1 })).toBeNull();
  });
});

describe("SYSTEM_FIELDS", () => {
  it("is the engine's own set, so a save cannot look like a user edit", () => {
    for (const field of [
      "name",
      "owner",
      "docstatus",
      "creation",
      "modified",
      "modified_by",
      "amended_from",
      "workflow_state",
      "idx",
      "parent",
      "parenttype",
      "parentfield",
    ]) {
      expect(SYSTEM_FIELDS.has(field)).toBe(true);
    }
    expect(SYSTEM_FIELDS.has("title")).toBe(false);
  });
});

describe("diffSnapshots", () => {
  it("reports changed and removed fields, sorted, and ignores system fields", () => {
    const changes = diffSnapshots(
      {
        name: "P-1",
        title: "first",
        qty: 1,
        status: "Open",
        modified: "2026-11-27T09:00:00Z",
        modified_by: "ada@local",
      },
      {
        name: "P-1",
        title: "second",
        qty: 1,
        modified: "2026-11-28T10:00:00Z",
        modified_by: "ada@local",
      },
    );
    expect(changes.map((change) => change.field)).toEqual(["status", "title"]);
    expect(changes[1]).toEqual({ field: "title", old: "first", new: "second" });
    // A field that disappeared reads as removed, not as "unchanged".
    expect(changes[0]).toEqual({ field: "status", old: "Open", new: null });
  });

  it("treats every field of a Create as new", () => {
    const changes = diffSnapshots(null, { title: "first", qty: 2 });
    expect(changes).toEqual([
      { field: "qty", old: null, new: 2 },
      { field: "title", old: null, new: "first" },
    ]);
  });

  it("does not call an object changed when only its key order changed", () => {
    expect(
      diffSnapshots(
        { payload: JSON.parse('{"a":1,"b":2}') as Record<string, unknown> },
        { payload: JSON.parse('{"b":2,"a":1}') as Record<string, unknown> },
      ),
    ).toEqual([]);
  });

  it("diffs nested arrays structurally", () => {
    const changes = diffSnapshots(
      { items: [{ item: "A", qty: 1 }] },
      { items: [{ item: "A", qty: 2 }] },
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.field).toBe("items");
    expect(changes[0]?.new).toEqual([{ item: "A", qty: 2 }]);
  });
});

describe("sameJson", () => {
  it("compares deeply and treats a missing value as null", () => {
    expect(sameJson({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(sameJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameJson(null, null)).toBe(true);
    expect(sameJson(1, "1")).toBe(false);
  });
});

describe("formatDiffValue", () => {
  it("renders empty values for null and keeps strings verbatim", () => {
    expect(formatDiffValue(null)).toBe("");
    expect(formatDiffValue("hello")).toBe("hello");
    expect(formatDiffValue(false)).toBe("false");
    expect(formatDiffValue(12.5)).toBe("12.5");
  });

  it("renders structured values as compact JSON", () => {
    expect(formatDiffValue({ a: 1, b: [true] })).toBe('{"a":1,"b":[true]}');
  });

  it("truncates long values on a stable boundary", () => {
    const value = "x".repeat(200);
    const rendered = formatDiffValue(value, 10);
    expect(rendered).toBe(`${"x".repeat(10)}…`);
    expect(rendered.length).toBe(11);
  });
});

describe("formatDiff", () => {
  it("makes one old → new line per field", () => {
    const lines = formatDiff([
      { field: "title", old: "first", new: "second" },
      { field: "qty", old: 4, new: null },
    ]);
    expect(lines).toEqual(["title: first → second", "qty: 4 → "]);
    expect(formatFieldDiff({ field: "status", old: null, new: "Open" })).toBe(
      "status:  → Open",
    );
  });
});
