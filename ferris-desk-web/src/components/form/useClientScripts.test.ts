/**
 * The Client Script API against a fake form core.
 *
 * The wasm reducer and the Solid page are not mounted here: the fake host
 * applies a write and republishes the core event the way `form_dispatch` would,
 * so these tests pin the contract a script sees — the field/row events, the
 * loop break, `refresh_field` and the view-only `set_field_property` whitelist.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/effects")>();
  return { ...actual, apiRequest: vi.fn(), pushToast: vi.fn() };
});

import { createClientScriptEventRegistry } from "@/lib/client-scripts";
import { createClientScriptApi, type ClientScriptHost } from "@/components/form/useClientScripts";
import type { FieldProperties } from "@/lib/client-scripts";
import type { FieldState, FormView } from "@/types/bridge";

function field(
  fieldname: string,
  value: string,
  fieldtype = "Data",
): FieldState {
  return {
    fieldname,
    label: fieldname,
    fieldtype,
    options: null,
    link_filters: null,
    reqd: false,
    read_only: false,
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
    value: { text: value, checked: false },
    error: null,
  };
}

function viewWith(fields: FieldState[]): FormView {
  return {
    mode: "create",
    doctype: "Task",
    title: "Task",
    name: "",
    docstatus: 0,
    is_new: true,
    is_single: false,
    submittable: true,
    workflow_state: null,
    workflow: null,
    neighbors: null,
    liked: false,
    like_count: 0,
    child_metas: {},
    fields,
    tabs: [["", "General"]],
    default_tab: "",
    sections: [],
    dirty: false,
    loading: false,
    saving: false,
    error: null,
    error_detail: null,
    notice: null,
    allow_print: false,
    actions: {
      can_save: true,
      can_submit: false,
      can_cancel: false,
      can_amend: false,
      can_delete: false,
      can_duplicate: false,
      can_rename: false,
    },
  };
}

interface FakeForm {
  host: ClientScriptHost;
  value: (fieldname: string) => string | boolean;
  current: () => FormView;
  refreshed: string[];
  reloads: number;
  properties: Array<{ field: string; properties: FieldProperties }>;
  write: (fieldname: string, text: string) => void;
  writeRow: (table: string, index: number, fieldname: string, value: string) => void;
}

function fakeForm(): FakeForm {
  const events = createClientScriptEventRegistry();
  const refreshed: string[] = [];
  const properties: Array<{ field: string; properties: FieldProperties }> = [];
  let reloads = 0;
  let view = viewWith([
    field("qty", "5"),
    field("total", ""),
    field("lines", JSON.stringify([{ idx: 1, amount: 0 }]), "Table"),
  ]);

  const valueOf = (fieldname: string): string | boolean => {
    const state = view.fields.find((candidate) => candidate.fieldname === fieldname);
    if (state === undefined) {
      return "";
    }
    return state.fieldtype === "Check" ? state.value.checked : state.value.text;
  };

  const replace = (fieldname: string, next: FieldState): void => {
    view = {
      ...view,
      fields: view.fields.map((candidate) =>
        candidate.fieldname === fieldname ? next : candidate,
      ),
    };
  };

  /** What `SetField` does: write only on a change, then publish the event. */
  const write = (fieldname: string, text: string): void => {
    const state = view.fields.find((candidate) => candidate.fieldname === fieldname);
    if (state === undefined || state.value.text === text) {
      return;
    }
    replace(fieldname, { ...state, value: { ...state.value, text } });
    void events.dispatchFormEvent(
      { kind: "field_changed", field: fieldname },
      valueOf,
    );
  };

  /** What `SetChildField` does: rewrite one cell and publish `RowChanged`. */
  const writeRow = (
    table: string,
    index: number,
    fieldname: string,
    value: string,
  ): void => {
    const state = view.fields.find((candidate) => candidate.fieldname === table);
    if (state === undefined) {
      return;
    }
    const rows = JSON.parse(state.value.text || "[]") as Array<Record<string, unknown>>;
    const row = rows[index];
    if (row === undefined || row[fieldname] === value) {
      return;
    }
    row[fieldname] = value;
    replace(table, { ...state, value: { ...state.value, text: JSON.stringify(rows) } });
    void events.dispatchFormEvent(
      { kind: "row_changed", table, index, field: fieldname },
      valueOf,
    );
  };

  const host: ClientScriptHost = {
    doctype: () => "Task",
    view: () => view,
    doc: () => ({ name: "TASK-1", qty: valueOf("qty"), total: valueOf("total") }),
    isStale: () => false,
    sendText: write,
    sendCheck: (fieldname, checked) => {
      const state = view.fields.find((candidate) => candidate.fieldname === fieldname);
      if (state === undefined || state.value.checked === checked) {
        return;
      }
      replace(fieldname, { ...state, value: { ...state.value, checked } });
      void events.dispatchFormEvent(
        { kind: "field_changed", field: fieldname },
        valueOf,
      );
    },
    setFieldProperty: (fieldname, next) => {
      properties.push({ field: fieldname, properties: next });
    },
    refreshField: (fieldname) => {
      refreshed.push(fieldname);
    },
    reload: () => {
      reloads += 1;
    },
    events,
  };

  return {
    host,
    value: valueOf,
    current: () => view,
    refreshed,
    reloads,
    properties,
    write,
    writeRow,
  };
}

describe("createClientScriptApi", () => {
  it("reacts to a field change: writes another field, recalculates a row and refreshes it", async () => {
    const form = fakeForm();
    const api = createClientScriptApi(form.host);
    let handled = 0;

    api.on_field_change("qty", (change) => {
      handled += 1;
      const qty = Number(change.value);
      api.set_value("total", qty * 2);
      form.writeRow("lines", 0, "amount", String(qty * 3));
      api.refresh_field("total");
    });

    await form.host.events?.dispatchFormEvent(
      { kind: "field_changed", field: "qty" },
      form.value,
    );

    expect(handled).toBe(1);
    expect(form.value("total")).toBe("10");
    const rows = JSON.parse(String(form.value("lines"))) as Array<{ amount: string }>;
    expect(rows[0]?.amount).toBe("15");
    expect(form.refreshed).toEqual(["total"]);
    expect(form.reloads).toBe(0);
  });

  it("does not re-enter a handler that writes its own field", async () => {
    const form = fakeForm();
    const api = createClientScriptApi(form.host);
    let handled = 0;

    api.on_field_change("qty", (change) => {
      handled += 1;
      // A normalizing write: it changes the value, so the core would emit a
      // second event. The handler must not run a second time in this pass.
      api.set_value("qty", Number(change.value) + 1);
    });

    await form.host.events?.dispatchFormEvent(
      { kind: "field_changed", field: "qty" },
      form.value,
    );
    await Promise.resolve();

    expect(handled).toBe(1);
    expect(form.value("qty")).toBe("6");
  });

  it("set_field_property keeps only label/read_only/hidden, in the view", () => {
    const form = fakeForm();
    const api = createClientScriptApi(form.host);

    api.set_field_property("total", {
      label: "Total",
      read_only: true,
      hidden: false,
      // Not whitelisted: metadata and validation stay server-owned.
      options: "Currency",
      reqd: true,
    } as FieldProperties);

    expect(form.properties).toEqual([
      {
        field: "total",
        properties: { label: "Total", read_only: true, hidden: false },
      },
    ]);
    expect(form.reloads).toBe(0);
    expect(form.current().fields[1]?.label).toBe("total");
  });

  it("ignores writes to unknown fields and a property with no allowed key", () => {
    const form = fakeForm();
    const api = createClientScriptApi(form.host);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    api.set_value("missing", "x");
    api.set_field_property("missing", { label: "X" });
    api.set_field_property("total", { options: "Currency" } as FieldProperties);
    api.refresh_field("missing");

    expect(form.value("missing")).toBe("");
    expect(form.properties).toEqual([]);
    expect(form.refreshed).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(4);
    warned.mockRestore();
  });

  it("refresh_field re-projects one field without reading the document", async () => {
    const form = fakeForm();
    const api = createClientScriptApi(form.host);

    form.write("total", "42");
    await api.refresh_field("total");

    expect(form.refreshed).toEqual(["total"]);
    expect(form.reloads).toBe(0);
    expect(form.current().fields).toHaveLength(3);
  });
});
