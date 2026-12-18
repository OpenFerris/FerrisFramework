/**
 * The shared collection bar's rules.
 *
 * Pins the mirror of `use_collection_actions`
 * (`ferris-web/src/views/views_components/collection.rs`) over the shared
 * action model: one reload, "New" only when the DocType grants creation, a
 * switcher only when there is more than one mode — and the declared rows
 * filtered by context, placement and target, grouped in the server's order.
 */

import { describe, expect, it, vi } from "vitest";

import type {
  ActionFacts,
  ActionRunner,
  ActionSurface,
} from "@/lib/action-model";
import type { DeclaredAction } from "@/lib/form-doctype";
import type { RulesArtifact } from "@/lib/wasm";

import {
  collectionActionBar,
  collectionActionGroups,
  collectionBarState,
  resolveCollectionTarget,
  selectionActionLabel,
} from "./collection-actions";
import {
  collectionEvaluator,
  collectionFacts,
  collectionSurface,
  rowActionSurface,
  type CollectionFactsInput,
} from "./collection-surface";
import { readListMeta } from "./list-meta";

function target(name = "Task", module = "Projects") {
  return resolveCollectionTarget(readListMeta({ name, module }), "", "");
}

/** A full declaration; tests override only the field under test. */
function action(overrides: Partial<DeclaredAction> = {}): DeclaredAction {
  return {
    name: "close-task",
    doctype: "Task",
    label: "Close task",
    actionType: "Server Action",
    action: "myapp.tasks.close",
    context: "collection",
    target: "query",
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
    successMessage: "Close task",
    refresh: "auto",
    resultView: "toast",
    rowAction: false,
    hidden: false,
    app: "",
    managed: false,
    ...overrides,
  };
}

/** A runner whose rule gate is always open unless a test closes it. */
function runner(overrides: Partial<ActionRunner> = {}): ActionRunner {
  return {
    run: vi.fn(),
    submit: vi.fn(),
    isBusy: () => false,
    dialog: () => null,
    closeDialog: () => undefined,
    available: () => true,
    ...overrides,
  };
}

function facts(overrides: Partial<CollectionFactsInput> = {}): ActionFacts {
  return collectionFacts({
    roles: ["Task User"],
    canWrite: true,
    canCreate: true,
    canDelete: false,
    selectionCount: 0,
    ...overrides,
  });
}

function surface(
  overrides: Partial<CollectionFactsInput> = {},
  selection: string[] = [],
) {
  return collectionSurface({
    doctype: "Task",
    facts: facts({ selectionCount: selection.length, ...overrides }),
    artifact: null,
    selection,
    filters: [],
    navigate: () => undefined,
    onRefreshList: () => undefined,
  });
}

describe("resolveCollectionTarget", () => {
  it("reads the module and DocType from the metadata first", () => {
    const resolved = resolveCollectionTarget(
      readListMeta({ name: "Task", module: "Projects" }),
      "route-module",
      "route-doctype",
    );
    expect(resolved).toEqual({
      module: "Projects",
      doctype: "Task",
      workspace: null,
      newHref: "/desk/Projects/Task/new",
    });
  });

  it("falls back to the route for a legacy URL with no module", () => {
    const resolved = resolveCollectionTarget(readListMeta({ name: "Task" }), "", "Task");
    expect(resolved.module).toBe("Task");
    expect(resolved.doctype).toBe("Task");
  });

  it("path-encodes both segments of the create URL", () => {
    expect(target("Sales Invoice", "Selling").newHref).toBe(
      "/desk/Selling/Sales%20Invoice/new",
    );
  });
});

describe("collectionFacts", () => {
  it("projects the collection facts with no document lifecycle", () => {
    const projected = facts({ selectionCount: 2 });
    expect(projected.roles).toBe("Task User");
    expect(projected.customPermissions).toBe("");
    expect(projected.canWrite).toBe(true);
    expect(projected.canDelete).toBe(false);
    expect(projected.isNew).toBe(false);
    expect(projected.isDirty).toBe(false);
    expect(projected.canSubmit).toBe(false);
    expect(projected.canCancel).toBe(false);
    expect(projected.canAmend).toBe(false);
    expect(projected.selectionCount).toBe(2);
    expect(projected.page).toBe("list");
    expect(projected.doc).toEqual({});
  });
});

describe("collectionActionGroups", () => {
  it("hides a selection action while nothing is checked", () => {
    const groups = collectionActionGroups({
      actions: [action({ target: "selection", label: "Reconocer" })],
      surface: surface(),
      runner: runner(),
    });
    expect(groups).toEqual([]);
  });

  it("offers a selection action with the checked rows and the count in the label", () => {
    const run = vi.fn();
    const groups = collectionActionGroups({
      actions: [action({ target: "selection", label: "Reconocer" })],
      surface: surface({}, ["A", "B", "C"]),
      runner: runner({ run }),
    });
    const item = groups[0]?.items[0];
    expect(item?.label).toBe("Reconocer (3)");
    item?.run?.();
    expect(run).toHaveBeenCalledTimes(1);
    const [, sentSurface] = run.mock.calls[0] as [DeclaredAction, ActionSurface];
    expect(sentSurface.kind).toBe("collection");
    expect(sentSurface.selection).toEqual(["A", "B", "C"]);
  });

  it("interpolates an author-written count token instead of appending one", () => {
    expect(
      selectionActionLabel(
        action({ target: "selection", label: "Reconocer {count} alertas" }),
        3,
      ),
    ).toBe("Reconocer 3 alertas");
  });

  it("paints a showDisabled row as disabled when enabled_if is false", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ target: "query", showDisabled: true, enabledIf: "doc.status == 'open'" }),
      ],
      surface: { ...surface(), evaluate: () => false },
      runner: runner(),
    });
    const item = groups[0]?.items[0];
    expect(item?.disabled).toBe(true);
  });

  it("always offers a query action, with or without a selection", () => {
    for (const checked of [[], ["A"]]) {
      const groups = collectionActionGroups({
        actions: [action({ target: "query" })],
        surface: surface({}, checked),
        runner: runner(),
      });
      expect(groups).toHaveLength(1);
      expect(groups[0]?.items[0]?.label).toBe("Close task");
    }
  });

  it("never offers a document action in the collection bar", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ context: "both", target: "document", label: "Open" }),
        action({ context: "document", target: "document", label: "Document only" }),
      ],
      surface: surface({}, ["A"]),
      runner: runner(),
    });
    expect(groups).toEqual([]);
  });

  it("drops global actions and Button-field placements", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ context: "global", target: "none", label: "Global" }),
        action({ placement: "button", label: "Button field" }),
      ],
      surface: surface(),
      runner: runner(),
    });
    expect(groups).toEqual([]);
  });

  it("keeps menu, toolbar and primary placements in the one menu", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ name: "m", label: "Menu", placement: "menu" }),
        action({ name: "t", label: "Toolbar", placement: "toolbar" }),
        action({ name: "p", label: "Primary", placement: "primary" }),
      ],
      surface: surface(),
      runner: runner(),
    });
    expect(groups[0]?.items.map((item) => item.label)).toEqual([
      "Menu",
      "Primary",
      "Toolbar",
    ]);
  });

  it("honours the runner's rule gate and the static hidden flag", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ name: "allowed", label: "Allowed" }),
        action({ name: "hidden", label: "Hidden", hidden: true }),
        action({ name: "refused", label: "Refused" }),
      ],
      surface: surface(),
      runner: runner({
        available: (candidate) => candidate.name !== "refused",
      }),
    });
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["Allowed"]);
  });

  it("orders by group (empty first), then order, then label", () => {
    const groups = collectionActionGroups({
      actions: [
        action({ name: "b", label: "B", group: "tools", order: 0 }),
        action({ name: "a", label: "A", group: "", order: 5 }),
        action({ name: "c", label: "C", group: "tools", order: 2 }),
        action({ name: "d", label: "D", group: "tools", order: 0 }),
      ],
      surface: surface(),
      runner: runner(),
    });
    expect(groups).toHaveLength(2);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["A"]);
    expect(groups[1]?.items.map((item) => item.label)).toEqual(["B", "D", "C"]);
  });

  it("carries the icon, description and per-action busy state", () => {
    const groups = collectionActionGroups({
      actions: [
        action({
          name: "known",
          label: "Known",
          icon: "trash",
          description: "Removes the records",
        }),
        action({ name: "unknown", label: "Unknown", icon: "not-a-lucide-name" }),
      ],
      surface: surface(),
      runner: runner({ isBusy: (name) => name === "known" }),
    });
    const items = groups[0]?.items ?? [];
    expect(items[0]?.icon).toBe("trash");
    expect(items[0]?.description).toBe("Removes the records");
    expect(items[0]?.busy).toBe(true);
    // An unknown Lucide name means no icon, never a placeholder glyph.
    expect(items[1]?.icon).toBeUndefined();
    expect(items[1]?.busy).toBe(false);
  });
});

describe("collectionActionBar", () => {
  it("splits menu, toolbar and primary by placement", () => {
    const parts = collectionActionBar({
      actions: [
        action({ name: "menu", placement: "menu", label: "Menu", target: "selection" }),
        action({ name: "toolbar", placement: "toolbar", label: "Toolbar", target: "selection" }),
        action({ name: "primary", placement: "primary", label: "Primary", target: "selection" }),
      ],
      surface: surface({}, ["A"]),
      runner: runner(),
      hasPrimary: false,
    });
    expect(parts.groups.flatMap((group) => group.items.map((item) => item.label))).toEqual([
      "Menu (1)",
    ]);
    expect(parts.buttons.map((button) => button.label)).toEqual(["Toolbar (1)"]);
    expect(parts.primary?.label).toBe("Primary (1)");
  });

  it("falls a declared primary back to a button when the page owns the slot", () => {
    const parts = collectionActionBar({
      actions: [
        action({
          name: "primary",
          placement: "primary",
          label: "Primary",
          target: "selection",
        }),
        action({
          name: "toolbar",
          placement: "toolbar",
          label: "Toolbar",
          target: "selection",
        }),
      ],
      surface: surface({}, ["A"]),
      runner: runner(),
      hasPrimary: true,
    });
    expect(parts.primary).toBeNull();
    expect(parts.buttons.map((button) => button.label)).toEqual([
      "Primary (1)",
      "Toolbar (1)",
    ]);
  });

  it("never puts a Button-field placement in the collection bar", () => {
    const parts = collectionActionBar({
      actions: [action({ placement: "button" })],
      surface: surface({}, ["A"]),
      runner: runner(),
      hasPrimary: false,
    });
    expect(parts.groups).toEqual([]);
    expect(parts.buttons).toEqual([]);
    expect(parts.primary).toBeNull();
  });
});

describe("surfaces", () => {
  it("carries the selection, the applied filters and the collection kind", () => {
    const built = collectionSurface({
      doctype: "Task",
      facts: facts({ selectionCount: 2, canWrite: false }),
      artifact: null,
      selection: ["A", "B"],
      filters: [{ field: "status", op: "=", value: "open", or: false }],
      navigate: () => undefined,
      onRefreshList: () => undefined,
    });
    expect(built.kind).toBe("collection");
    expect(built.doctype).toBe("Task");
    expect(built.selection).toEqual(["A", "B"]);
    expect(built.filters).toHaveLength(1);
    expect(built.facts.canWrite).toBe(false);
    expect(built.facts.selectionCount).toBe(2);
  });

  it("builds a row surface with the row's name and document, no selection", () => {
    const built = rowActionSurface({
      doctype: "Task",
      facts: facts({ selectionCount: 4 }),
      artifact: null,
      doc: { name: "TASK-1", status: "open" },
      columns: [
        {
          fieldname: "status",
          label: "Status",
          width: null,
          sortable: false,
          fieldtype: "Data",
          options: null,
        },
      ],
      navigate: () => undefined,
      onRefreshList: () => undefined,
    });
    expect(built.kind).toBe("row");
    expect(built.name).toBe("TASK-1");
    expect(built.doc).toEqual({ name: "TASK-1", status: "open" });
    expect(built.facts.selectionCount).toBe(0);
    expect(built.facts.page).toBe("list");
    expect(built.selection).toBeUndefined();
  });
});

describe("collectionEvaluator", () => {
  it("fails open while the artifact has not loaded", () => {
    const evaluate = collectionEvaluator(null, facts());
    expect(evaluate("can_write && doc.status == 'open'")).toBe(true);
  });

  it("sends the synthetic facts plus the row's own values to the rule engine", () => {
    let fieldsJson = "";
    const artifact = {
      default: () => Promise.resolve(),
      version: () => "0.4.0",
      eval_rule: (_expression: string, json: string) => {
        fieldsJson = json;
        return true;
      },
    } as RulesArtifact;
    const evaluate = collectionEvaluator(
      artifact,
      facts({ selectionCount: 2 }),
      { name: "TASK-1", status: "open", urgent: true },
      [
        {
          fieldname: "status",
          label: "Status",
          width: null,
          sortable: false,
          fieldtype: "Data",
          options: null,
        },
      ],
    );
    expect(evaluate("doc.status == 'open'")).toBe(true);
    const rows = JSON.parse(fieldsJson) as Array<Record<string, unknown>>;
    const byName = new Map(rows.map((row) => [row["fieldname"], row]));
    expect(byName.get("page")).toMatchObject({ value: { text: "list" } });
    expect(byName.get("selection_count")).toMatchObject({
      value: { text: "2" },
    });
    expect(byName.get("status")).toMatchObject({
      fieldtype: "Data",
      value: { text: "open", checked: false },
    });
    expect(byName.get("urgent")).toMatchObject({
      fieldtype: "Check",
      value: { text: "", checked: true },
    });
  });
});

describe("collectionBarState", () => {
  const meta = readListMeta({
    name: "Task",
    in_list_view: true,
    in_kanban: true,
    permissions: [{ role: "Task User", create: true }],
  });

  it("publishes reload, the switcher and New", () => {
    const reload = vi.fn();
    const create = vi.fn();
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: true,
      onReload: reload,
      onNew: create,
      actions: [],
      surface: surface(),
      runner: runner(),
    });

    expect(state.doctype).toBe("Task");
    expect(state.status).toBeNull();
    expect(state.saving).toBe(false);
    expect(state.groups).toEqual([]);
    expect(state.actions).toHaveLength(1);
    expect(state.actions?.[0]?.icon).toBe("refresh");
    expect(state.actions?.[0]?.label).toBe("Reload");
    state.actions?.[0]?.run?.();
    expect(reload).toHaveBeenCalledTimes(1);

    expect(state.primary?.label).toBe("New");
    expect(state.primary?.icon).toBe("plus");
    expect(state.primary?.disabled).toBe(false);
    state.primary?.run?.();
    expect(create).toHaveBeenCalledTimes(1);

    expect(state.switcher?.current.href).toBe("/desk/Projects/Task/kanban");
    expect(state.switcher?.options.map((option) => option.href)).toEqual([
      "/desk/Projects/Task/list",
      "/desk/Projects/Task/kanban",
    ]);
  });

  it("offers no New when the DocType does not grant creation", () => {
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      surface: surface(),
      runner: runner(),
    });
    expect(state.primary).toBeNull();
    expect(state.actions).toHaveLength(1);
  });

  it("draws no switcher when the DocType has a single reachable mode", () => {
    const hidden = readListMeta({ name: "Task", hidden: true, in_kanban: true });
    const state = collectionBarState({
      meta: hidden,
      view: "kanban",
      target: resolveCollectionTarget(hidden, "", ""),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      surface: surface(),
      runner: runner(),
    });
    expect(state.switcher).toBeNull();
  });

  it("publishes the DocType's declared actions in the one extra menu", () => {
    const run = vi.fn();
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [action({ label: "Close task" })],
      surface: surface(),
      runner: runner({ run }),
    });

    expect(state.groups).toHaveLength(1);
    const item = state.groups[0]?.items[0];
    expect(item?.label).toBe("Close task");
    item?.run?.();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("publishes no menu when the DocType declares no actions", () => {
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      surface: surface(),
      runner: runner(),
    });
    expect(state.groups).toEqual([]);
  });
});
