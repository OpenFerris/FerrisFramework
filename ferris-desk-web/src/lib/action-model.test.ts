import { describe, expect, it } from "vitest";

import {
  actionFactsFields,
  documentVersion,
  sessionFacts,
  type ActionFacts,
  type DeclaredAction,
} from "./action-model";
import { actionKind, actionLabel, readActions, visibleActions } from "./form-doctype";

function facts(overrides: Partial<ActionFacts> = {}): ActionFacts {
  return {
    roles: "Desk User",
    customPermissions: "approve",
    canWrite: true,
    canCreate: false,
    canDelete: false,
    canSubmit: false,
    canCancel: false,
    canAmend: false,
    isNew: false,
    isDirty: false,
    selectionCount: 2,
    page: "form",
    doc: {},
    ...overrides,
  };
}

describe("readActions", () => {
  it("maps the wire row and keeps every declared property", () => {
    const [action] = readActions({
      name: "Alerta",
      actions: [
        {
          name: "ack",
          document_type: "Alerta",
          label: "Acknowledge",
          action_type: "Server Action",
          action: "alerts.ack",
          context: "Document",
          target: "Document",
          placement: "Primary",
          group: "Lifecycle",
          order: 3,
          icon: "check",
          variant: "Danger",
          description: "Mark it as seen",
          requires: "can_write",
          visible_if: "doc.status == 'active'",
          enabled_if: "!is_new",
          show_disabled: true,
          confirm: true,
          confirm_message: "Sure?",
          success_message: "Acknowledged",
          refresh: "List",
          result_view: "Dialog",
          row_action: true,
          hidden: false,
          app: "alerts",
          managed: true,
          params: [
            {
              name: "note",
              label: "Note",
              "value-type": "text",
              options: [],
              required: true,
              read_only: false,
              hidden: false,
            },
          ],
        },
      ],
    });

    expect(action).toMatchObject({
      name: "ack",
      doctype: "Alerta",
      label: "Acknowledge",
      actionType: "Server Action",
      action: "alerts.ack",
      context: "document",
      target: "document",
      placement: "primary",
      group: "Lifecycle",
      order: 3,
      icon: "check",
      variant: "danger",
      description: "Mark it as seen",
      requires: "can_write",
      visibleIf: "doc.status == 'active'",
      enabledIf: "!is_new",
      showDisabled: true,
      confirm: true,
      confirmMessage: "Sure?",
      successMessage: "Acknowledged",
      refresh: "list",
      resultView: "dialog",
      rowAction: true,
      hidden: false,
      app: "alerts",
      managed: true,
    });
    expect(action?.params).toEqual([
      {
        name: "note",
        label: "Note",
        "value-type": "text",
        default: undefined,
        options: [],
        required: true,
        description: undefined,
        group: undefined,
        placeholder: undefined,
        depends_on: undefined,
        read_only: false,
        hidden: false,
      },
    ]);
  });

  it("fills safe defaults for a pre-rework row", () => {
    const [action] = readActions({
      actions: [
        {
          name: "old",
          label: "Legacy",
          action_type: "Server Action",
          action: "legacy.run",
          group: null,
        },
      ],
    });

    expect(action).toMatchObject({
      name: "old",
      doctype: "",
      label: "Legacy",
      actionType: "Server Action",
      action: "legacy.run",
      context: "document",
      target: "document",
      placement: "menu",
      group: "",
      order: 0,
      icon: "",
      variant: "default",
      description: "",
      requires: "",
      visibleIf: "",
      enabledIf: "",
      showDisabled: false,
      confirm: false,
      confirmMessage: "",
      params: [],
      successMessage: "Legacy",
      refresh: "auto",
      resultView: "toast",
      rowAction: false,
      hidden: false,
      app: "",
      managed: false,
    });
  });

  it("understands the combined context and rejects unknown enums", () => {
    const actions = readActions({
      actions: [
        { name: "a", action: "x", context: "Document + Collection" },
        { name: "b", action: "y", context: "Global", target: "None" },
        { name: "c", action: "z", context: "sideways", placement: "bogus" },
      ],
    });

    expect(actions.map((action) => action.context)).toEqual([
      "both",
      "global",
      "document",
    ]);
    expect(actions[1]?.target).toBe("none");
    expect(actions[2]?.placement).toBe("menu");
  });

  it("uses the metadata's DocType when a row omits document_type", () => {
    const [action] = readActions({
      name: "Alerta",
      actions: [{ name: "a", action: "x" }],
    });
    expect(action?.doctype).toBe("Alerta");
  });

  it("parses params defensively and keeps the widget spelling", () => {
    const [action] = readActions({
      actions: [
        {
          name: "a",
          action: "x",
          params: [
            { name: "note", "value-type": "text", options: ["a", 2, "b"] },
            { name: "count", value_type: "int" },
            { label: "no name" },
            "not a param",
          ],
        },
      ],
    });

    expect(action?.params.map((param) => param.name)).toEqual(["note", "count"]);
    expect(action?.params[0]?.["value-type"]).toBe("text");
    expect(action?.params[0]?.options).toEqual(["a", "b"]);
    expect(action?.params[1]?.["value-type"]).toBe("int");
  });

  it("keeps hidden rows in the raw list and filters them for the UI", () => {
    const meta = {
      actions: [
        { name: "shown", action: "a", hidden: false },
        { name: "hidden", action: "b", hidden: true },
        { name: "empty", action: "  " },
      ],
    };
    expect(readActions(meta)).toHaveLength(3);
    expect(visibleActions(meta).map((action) => action.name)).toEqual(["shown"]);
  });

  it("keeps the legacy classifier and label for unmigrated surfaces", () => {
    const actions = readActions({
      actions: [
        { name: "route", action: "/desk/Task", action_type: "Route" },
        { name: "method", action: "app.close", action_type: "Server Action" },
        { name: "widget", action: "crm/card", action_type: "Widget" },
      ],
    });
    const [route, method, widget] = actions as DeclaredAction[];

    expect(actionKind(route!)).toEqual({ kind: "route", href: "/desk/Task" });
    expect(actionKind(method!)).toEqual({ kind: "method", name: "app.close" });
    expect(actionKind(widget!)).toEqual({
      kind: "widget",
      app: "crm",
      widget: "card",
    });
    expect(actionLabel(route!)).toBe("/desk/Task");
  });
});

describe("actionFactsFields", () => {
  it("projects every synthetic fact into a FieldState row", () => {
    const fields = actionFactsFields(
      facts({ canWrite: true, canSubmit: true, selectionCount: 4, page: "list", user: "ada" }),
    );
    const byName = new Map(fields.map((field) => [field.fieldname, field]));

    expect(fields.map((field) => field.fieldname)).toEqual([
      "roles",
      "custom_permissions",
      "can_read",
      "can_write",
      "can_create",
      "can_delete",
      "can_submit",
      "can_cancel",
      "can_amend",
      "is_new",
      "is_dirty",
      "selection_count",
      "page",
      "user",
    ]);
    expect(byName.get("roles")).toMatchObject({
      fieldtype: "Data",
      value: { text: "Desk User", checked: false },
    });
    expect(byName.get("custom_permissions")).toMatchObject({
      fieldtype: "Data",
      value: { text: "approve" },
    });
    expect(byName.get("can_write")).toMatchObject({
      fieldtype: "Check",
      value: { checked: true },
    });
    expect(byName.get("can_create")).toMatchObject({
      fieldtype: "Check",
      value: { checked: false },
    });
    expect(byName.get("can_read")).toMatchObject({
      fieldtype: "Check",
      value: { checked: true },
    });
    expect(byName.get("selection_count")).toMatchObject({
      fieldtype: "Int",
      value: { text: "4" },
    });
    expect(byName.get("page")).toMatchObject({ fieldtype: "Data", value: { text: "list" } });
    expect(byName.get("user")).toMatchObject({ fieldtype: "Data", value: { text: "ada" } });
  });

  it("leaves an unknown user empty instead of inventing one", () => {
    const user = actionFactsFields(facts()).find((field) => field.fieldname === "user");
    expect(user?.value.text).toBe("");
  });
});

describe("sessionFacts", () => {
  it("fills the identity a surface omitted", () => {
    const merged = sessionFacts(facts({ roles: "", user: undefined }), {
      id: "ada",
      roles: ["Approver", "Desk User"],
    });
    expect(merged.roles).toBe("Approver,Desk User");
    expect(merged.user).toBe("ada");
  });

  it("keeps what the surface already resolved", () => {
    const merged = sessionFacts(facts({ roles: "Custom", user: "grace" }), {
      id: "ada",
      roles: ["Desk User"],
    });
    expect(merged.roles).toBe("Custom");
    expect(merged.user).toBe("grace");
  });
});

describe("documentVersion", () => {
  it("reads the modified token when the document carries one", () => {
    expect(documentVersion({ modified: 7 })).toBe(7);
    expect(documentVersion({ modified: "2026-12-04" })).toBe("2026-12-04");
    expect(documentVersion({})).toBeUndefined();
    expect(documentVersion(null)).toBeUndefined();
  });
});
