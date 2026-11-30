/**
 * The two pure halves of Settings that a wrong answer would silently break:
 * which tab a bookmark opens, and whether the DocType builder thinks the form
 * changed. Both mirror Rust (`settings_view.rs`, `settings_doctype_builder/
 * draft.rs`), so the cases here are copied from `draft.rs`'s own tests plus the
 * URL edge cases (`/settings/`, an unknown section, a nested path).
 */

import { describe, expect, it } from "vitest";

import {
  PERMISSION_RIGHTS,
  assembleDocPermState,
  blankDocPermRow,
  docPermChanges,
  docPermKey,
  isDocPermDirty,
  isRowRemoved,
  parseDocPermRows,
  removeDocPermRow,
  restoreDocPermDraft,
  restoreDocPermRow,
  rowHasRights,
  savedRowsAtLevel,
  setDocPermRow,
  setRight,
  storedPermlevels,
} from "../components/settings/permissions-model";
import {
  resolveSettingsTab,
  settingsSection,
  settingsTabForPath,
} from "../components/settings/tabs";
import {
  appendField,
  blankDoctypeDraft,
  doctypePayload,
  draftDiff,
  fieldToWire,
  fieldFromWire,
  moveField,
  needsOptions,
  newFieldDraft,
  parseDoctypeDraft,
  removeField,
  replaceField,
  validateDoctypeDraft,
  type DoctypeDraft,
} from "./settings";

describe("settings tab resolution", () => {
  it("maps every section of settings_view.rs", () => {
    expect(resolveSettingsTab("")).toBe("general");
    expect(resolveSettingsTab(null)).toBe("general");
    expect(resolveSettingsTab("general")).toBe("general");
    expect(resolveSettingsTab("permissions")).toBe("permissions");
    expect(resolveSettingsTab("doctypes")).toBe("doctypes");
    expect(resolveSettingsTab("security")).toBe("security");
    expect(resolveSettingsTab("about")).toBe("about");
  });

  it("sends an unknown section (an old bookmark) to General", () => {
    expect(resolveSettingsTab("profile")).toBe("general");
    expect(resolveSettingsTab("doctypes/extra")).toBe("general");
    expect(resolveSettingsTab("Permissions")).toBe("general");
  });

  it("reads the section from the URL, trailing slash included", () => {
    expect(settingsSection("/settings")).toBe("");
    expect(settingsSection("/settings/")).toBe("");
    expect(settingsSection("/settings/permissions")).toBe("permissions");
    expect(settingsSection("/settings/permissions/")).toBe("permissions");
    expect(settingsSection("/desk/Users/User")).toBe("");
    expect(settingsTabForPath("/settings/security/")).toBe("security");
  });
});

function draftWith(fields: Array<[string, string]>): DoctypeDraft {
  let draft: DoctypeDraft = { ...blankDoctypeDraft(), name: "Invoice" };
  for (const [fieldname, fieldtype] of fields) {
    const appended = appendField(draft);
    draft = replaceField(appended.draft, {
      ...newFieldDraft(),
      id: appended.id,
      fieldname,
      fieldtype,
      options: needsOptions(fieldtype) ? "Draft,Open" : "",
    });
  }
  return draft;
}

describe("DocType draft validation", () => {
  it("needs a name, a module and one field", () => {
    expect(validateDoctypeDraft(blankDoctypeDraft())).toBe("Give the DocType a name.");
    const noModule = { ...draftWith([["title", "Data"]]), module: "" };
    expect(validateDoctypeDraft(noModule)).toBe("Give the DocType a module.");
    expect(validateDoctypeDraft({ ...draftWith([]), fields: [] })).toBe(
      "A DocType needs at least one field.",
    );
    expect(validateDoctypeDraft(draftWith([["title", "Data"]]))).toBeNull();
  });

  it("rejects names the server would reject", () => {
    for (const name of ["", "   ", "Invoice; DROP TABLE users", "Invoice-2", "Factura-ñ"]) {
      expect(validateDoctypeDraft({ ...draftWith([["title", "Data"]]), name })).not.toBeNull();
    }
    expect(
      validateDoctypeDraft({ ...draftWith([["title", "Data"]]), name: "Sales Invoice" }),
    ).toBeNull();
  });

  it("rejects duplicate and reserved fieldnames", () => {
    expect(validateDoctypeDraft(draftWith([["title", "Data"], ["title", "Data"]]))).toContain(
      "declared twice",
    );
    const withBlob = draftWith([["title", "Data"]]);
    withBlob.fields[0] = { ...newFieldDraft(), id: withBlob.fields[0]?.id ?? 1, fieldname: "data", fieldtype: "Data" };
    expect(validateDoctypeDraft(withBlob)).toContain("document blob");
  });

  it("rejects the reserved child-table link columns", () => {
    const child = { ...draftWith([["parent", "Data"]]), is_child_table: true };
    expect(validateDoctypeDraft(child)).toContain("link column");
  });

  it("requires options for Select, Link, Table and Image", () => {
    for (const fieldtype of ["Select", "Link", "Table", "Image"]) {
      const draft = draftWith([["target", fieldtype]]);
      const field = draft.fields[0];
      expect(field).toBeDefined();
      if (field === undefined) {
        continue;
      }
      draft.fields[0] = { ...field, options: "" };
      expect(validateDoctypeDraft(draft)).toContain("options");
      draft.fields[0] = { ...field, options: "Task" };
      expect(validateDoctypeDraft(draft)).toBeNull();
    }
    for (const fieldtype of ["Data", "Text", "JSON"]) {
      expect(validateDoctypeDraft(draftWith([["value", fieldtype]]))).toBeNull();
    }
  });
});

describe("DocType draft diff", () => {
  const meta = {
    name: "Invoice",
    module: "Custom",
    is_submittable: true,
    fields: [
      {
        fieldname: "title",
        fieldtype: "Data",
        label: "Title",
        read_only: true,
        description: "kept",
      },
      { fieldname: "status", fieldtype: "Select", options: "Draft,Open" },
    ],
    permissions: [{ role: "System Manager", read: true }],
  };

  it("starts clean after a load and keeps what the builder does not show", () => {
    const loaded = parseDoctypeDraft(meta);
    expect(draftDiff(loaded, loaded).dirty).toBe(false);
    const payload = doctypePayload(loaded);
    expect(payload.is_submittable).toBe(true);
    expect(payload.permissions).toEqual(meta.permissions);
  });

  it("reports an edited label as a changed field", () => {
    const saved = parseDoctypeDraft(meta);
    const title = saved.fields[0];
    expect(title).toBeDefined();
    if (title === undefined) {
      return;
    }
    const draft = replaceField(saved, { ...title, label: "Subject" });
    const diff = draftDiff(saved, draft);
    expect(diff.dirty).toBe(true);
    expect(diff.changed).toEqual(["title"]);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
  });

  it("reports added, removed and reordered fields", () => {
    const saved = parseDoctypeDraft(meta);
    const appended = appendField(saved);
    const added = replaceField(appended.draft, {
      ...newFieldDraft(),
      id: appended.id,
      fieldname: "note",
      fieldtype: "Text",
    });
    expect(draftDiff(saved, added).added).toEqual(["note"]);

    const status = saved.fields[1];
    expect(status).toBeDefined();
    if (status !== undefined) {
      expect(draftDiff(saved, removeField(saved, status.id)).removed).toEqual(["status"]);
      const reordered = moveField(saved, status.id, -1);
      const diff = draftDiff(saved, reordered);
      expect(diff.reordered).toBe(true);
      expect(diff.dirty).toBe(true);
      expect(diff.changed).toEqual([]);
    }
  });

  it("treats a new form as dirty only once it says something", () => {
    expect(draftDiff(null, blankDoctypeDraft()).dirty).toBe(false);
    expect(draftDiff(null, { ...blankDoctypeDraft(), name: "Invoice" }).dirty).toBe(true);
    expect(draftDiff(null, { ...blankDoctypeDraft(), fields: [newFieldDraft()] }).dirty).toBe(
      true,
    );
  });
});

describe("DocType wire round trip", () => {
  it("sends the wider field subset and preserves unedited extras", () => {
    const field = fieldFromWire(7, {
      fieldname: "status",
      fieldtype: "Select",
      options: "Draft,Open",
      read_only: true,
      depends_on: "doc.type == 'x'",
      mandatory_depends_on: "doc.type == 'x'",
      read_only_depends_on: "doc.locked == 1",
      in_standard_filter: true,
      default: "Draft",
      width: "12rem",
    });
    expect(field.id).toBe(7);
    expect(field.read_only).toBe(true);
    expect(field.extra).toEqual({ width: "12rem" });
    const wire = fieldToWire(field);
    expect(wire.fieldname).toBe("status");
    expect(wire.options).toBe("Draft,Open");
    expect(wire.depends_on).toBe("doc.type == 'x'");
    expect(wire.mandatory_depends_on).toBe("doc.type == 'x'");
    expect(wire.read_only_depends_on).toBe("doc.locked == 1");
    expect(wire.in_standard_filter).toBe(true);
    expect(wire.default).toBe("Draft");
    expect(wire.width).toBe("12rem");
  });

  it("drops blank optional strings instead of sending empty ones", () => {
    const wire = fieldToWire({ ...newFieldDraft(), fieldname: "note", label: "  " });
    expect(wire.label).toBeUndefined();
    expect(wire.options).toBeUndefined();
    expect(wire.depends_on).toBeUndefined();
  });
});

describe("DocType advanced field properties", () => {
  const meta = {
    name: "Invoice",
    module: "Custom",
    fields: [
      {
        fieldname: "total",
        fieldtype: "Currency",
        hidden: true,
        precision: 2,
        max_length: 32,
        min_value: "0",
        max_value: "9999.99",
        fetch_from: "customer.credit_limit",
        columns: 6,
        permlevel: 1,
        width: "12rem",
      },
    ],
    permissions: [],
  };

  it("round-trips every property the field inspector edits", () => {
    const draft = parseDoctypeDraft(meta);
    const field = draft.fields[0];
    expect(field).toBeDefined();
    if (field === undefined) {
      return;
    }
    expect(field.hidden).toBe(true);
    expect(field.precision).toBe("2");
    expect(field.max_length).toBe("32");
    expect(field.min_value).toBe("0");
    expect(field.max_value).toBe("9999.99");
    expect(field.fetch_from).toBe("customer.credit_limit");
    expect(field.columns).toBe("6");
    expect(field.permlevel).toBe("1");

    const wire = fieldToWire(field);
    expect(wire.hidden).toBe(true);
    expect(wire.precision).toBe(2);
    expect(wire.max_length).toBe(32);
    expect(wire.min_value).toBe("0");
    expect(wire.max_value).toBe("9999.99");
    expect(wire.fetch_from).toBe("customer.credit_limit");
    expect(wire.columns).toBe(6);
    expect(wire.permlevel).toBe(1);
    // Unlisted metadata still travels untouched.
    expect(wire.width).toBe("12rem");
  });

  it("omits unset numbers and sends an explicit zero", () => {
    const blank = fieldToWire(newFieldDraft());
    for (const key of ["precision", "max_length", "columns", "permlevel"]) {
      expect(blank[key]).toBeUndefined();
    }
    const zero = fieldToWire({
      ...newFieldDraft(),
      fieldname: "level",
      permlevel: "0",
      columns: "0",
    });
    expect(zero.permlevel).toBe(0);
    expect(zero.columns).toBe(0);
  });

  it("counts an advanced-only change as a changed field", () => {
    const saved = parseDoctypeDraft(meta);
    const field = saved.fields[0];
    expect(field).toBeDefined();
    if (field === undefined) {
      return;
    }
    const hidden = replaceField(saved, { ...field, hidden: false });
    expect(draftDiff(saved, hidden)).toMatchObject({
      dirty: true,
      changed: ["total"],
      added: [],
      removed: [],
    });
    const precision = replaceField(saved, { ...field, precision: "4" });
    expect(draftDiff(saved, precision).changed).toEqual(["total"]);
  });

  it("does not call a load dirty when only unshown extras differ in key order", () => {
    const loaded = parseDoctypeDraft(meta);
    const wire = fieldToWire(loaded.fields[0] ?? newFieldDraft());
    const reparsed = parseDoctypeDraft({ ...meta, fields: [wire] });
    expect(draftDiff(loaded, reparsed).dirty).toBe(false);
  });
});

describe("Role permission matrix state", () => {
  const matrix = {
    doctype: "Task",
    roles: ["Approver", "System Manager"],
    perm_types: ["approve"],
    grants: [],
    editable: true,
  };

  it("unions the role list with stored rows and groups them by level", () => {
    const stored = { ...blankDocPermRow("Task", "Legacy"), read: true };
    const hidden = { ...blankDocPermRow("Task", "Auditor", 2), read: true };
    const state = assembleDocPermState("Task", matrix, [stored, hidden]);
    expect(state.roles).toEqual(["Approver", "Auditor", "Legacy", "System Manager"]);
    expect(state.saved[docPermKey("Legacy", 0)]?.read).toBe(true);
    expect(state.saved[docPermKey("Auditor", 2)]?.read).toBe(true);
    expect(storedPermlevels(state)).toEqual([0, 2]);
    expect(savedRowsAtLevel(state, 2).map((row) => row.role)).toEqual(["Auditor"]);
    expect(savedRowsAtLevel(state, 1)).toEqual([]);
    expect(isDocPermDirty(state)).toBe(false);
  });

  it("turns a toggle into one change and a cleared saved row into a delete", () => {
    const stored = { ...blankDocPermRow("Task", "Approver"), read: true };
    const loaded = assembleDocPermState("Task", matrix, [stored]);
    const toggled = setDocPermRow(loaded, "Approver", 0, (row) =>
      setRight(row, "write", true),
    );
    const change = docPermChanges(toggled)[0];
    expect(change?.role).toBe("Approver");
    expect(change?.permlevel).toBe(0);
    expect(change?.hadSavedRow).toBe(true);
    expect(change?.delete).toBe(false);
    expect(change === undefined ? false : rowHasRights(change.row)).toBe(true);

    const cleared = setDocPermRow(toggled, "Approver", 0, (row) =>
      setRight(setRight(row, "read", false), "write", false),
    );
    const clearedChange = docPermChanges(cleared)[0];
    expect(clearedChange?.delete).toBe(true);
    expect(clearedChange === undefined ? true : rowHasRights(clearedChange.row)).toBe(false);
    expect(
      restoreDocPermDraft(cleared).draft[docPermKey("Approver", 0)]?.read,
    ).toBeUndefined();
  });

  it("editing one level never loses or rewrites another level", () => {
    const levelZero = { ...blankDocPermRow("Task", "Approver"), read: true };
    const levelTwo = { ...blankDocPermRow("Task", "Approver", 2), report: true };
    const loaded = assembleDocPermState("Task", matrix, [levelZero, levelTwo]);
    const edited = setDocPermRow(loaded, "Approver", 2, (row) =>
      setRight(row, "write", true),
    );

    const changes = docPermChanges(edited);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.permlevel).toBe(2);
    expect(changes[0]?.row.report).toBe(true);
    expect(changes[0]?.row.write).toBe(true);
    expect(edited.saved[docPermKey("Approver", 0)]).toEqual(levelZero);
    expect(edited.saved[docPermKey("Approver", 2)]).toEqual(levelTwo);
  });

  it("removes exactly the chosen level and leaves the role's other rows", () => {
    const levelZero = { ...blankDocPermRow("Task", "Approver"), read: true };
    const levelTwo = { ...blankDocPermRow("Task", "Approver", 2), report: true };
    const loaded = assembleDocPermState("Task", matrix, [levelZero, levelTwo]);
    const removed = removeDocPermRow(loaded, "Approver", 2);

    expect(isDocPermDirty(removed)).toBe(true);
    expect(isRowRemoved(removed, "Approver", 2)).toBe(true);
    expect(isRowRemoved(removed, "Approver", 0)).toBe(false);

    const changes = docPermChanges(removed);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.permlevel).toBe(2);
    expect(changes[0]?.delete).toBe(true);
    expect(changes[0]?.hadSavedRow).toBe(true);

    const kept = restoreDocPermRow(removed, "Approver", 2);
    expect(isDocPermDirty(kept)).toBe(false);
    expect(docPermChanges(kept)).toEqual([]);
  });

  it("deletes an explicitly removed row even when it stored no rights", () => {
    const empty = blankDocPermRow("Task", "Approver", 1);
    const loaded = assembleDocPermState("Task", matrix, [empty]);
    const removed = removeDocPermRow(loaded, "Approver", 1);
    const changes = docPermChanges(removed);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.delete).toBe(true);
    expect(changes[0]?.permlevel).toBe(1);
  });

  it("parses only rows with a role and every right defaults to false", () => {
    const rows = parseDocPermRows([
      { role: "Approver", read: true },
      { role: "" },
      null,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.read).toBe(true);
    expect(PERMISSION_RIGHTS.every((right) => rows[0]?.[right] === (right === "read"))).toBe(true);
  });
});
