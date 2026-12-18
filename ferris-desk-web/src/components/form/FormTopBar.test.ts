/**
 * The form bar publishes only what the document can run.
 *
 * A grey row is not an affordance: a submitted document must not offer Rename,
 * a draft must not offer Cancel, a new form must not offer Print, and a custom
 * `form.view` must not offer the field tools that have no target. Only `busy`
 * turns a published action inert.
 */

import { describe, expect, it, vi } from "vitest";

import type { FormActions, FormView } from "@/types/bridge";
import type {
  ActionFacts,
  ActionRunner,
  ActionSurface,
  DeclaredAction,
} from "@/lib/action-model";
import type { FormTour } from "@/lib/form-tours";

import {
  formBarState,
  type FormTopBarProps,
} from "./FormTopBar";

function view(
  overrides: Partial<Omit<FormView, "actions">> & {
    actions?: Partial<FormActions>;
  } = {},
): FormView {
  const { actions, ...rest } = overrides;
  return {
    mode: "edit",
    doctype: "Task",
    title: "Task",
    name: "TASK-1",
    docstatus: 0,
    is_new: false,
    is_single: false,
    submittable: true,
    neighbors: null,
    liked: false,
    like_count: 0,
    child_metas: {},
    fields: [],
    tabs: [],
    default_tab: "",
    sections: [],
    dirty: false,
    loading: false,
    saving: false,
    error: null,
    error_detail: null,
    notice: null,
    allow_print: true,
    workflow_state: null,
    workflow: null,
    ...rest,
    actions: {
      can_save: true,
      can_submit: false,
      can_cancel: false,
      can_amend: false,
      can_delete: false,
      can_duplicate: false,
      can_rename: false,
      ...actions,
    },
  };
}

function facts(overrides: Partial<ActionFacts> = {}): ActionFacts {
  return {
    roles: "Desk User",
    customPermissions: "",
    canWrite: true,
    canCreate: true,
    canDelete: false,
    canSubmit: false,
    canCancel: false,
    canAmend: false,
    isNew: false,
    isDirty: false,
    selectionCount: 0,
    page: "form",
    user: "ada",
    doc: { status: "active" },
    ...overrides,
  };
}

function surface(overrides: Partial<ActionSurface> = {}): ActionSurface {
  return {
    kind: "form",
    doctype: "Task",
    name: "TASK-1",
    doc: { status: "active" },
    selection: [],
    facts: facts(),
    evaluate: () => true,
    onRefreshDocument: vi.fn(),
    navigate: vi.fn(),
    ...overrides,
  };
}

function runner(overrides: Partial<ActionRunner> = {}): ActionRunner {
  return {
    run: vi.fn(async () => undefined),
    submit: vi.fn(async () => undefined),
    isBusy: () => false,
    dialog: () => null,
    closeDialog: () => undefined,
    available: () => true,
    ...overrides,
  };
}

function tour(title: string, isStandard = false): FormTour {
  return {
    name: title.toLowerCase().replace(/\s+/g, "-"),
    title,
    referenceDoctype: "Task",
    enabled: true,
    route: "",
    referenceName: "",
    isStandard,
    saveOnCompletion: false,
    showFirstDocumentTour: false,
    includeNameField: false,
    steps: [],
  };
}

function action(overrides: Partial<DeclaredAction> = {}): DeclaredAction {
  return {
    name: "archive",
    doctype: "Task",
    label: "Archive",
    actionType: "Server Action",
    action: "task.archive",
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
    successMessage: "Archived",
    refresh: "auto",
    resultView: "toast",
    rowAction: false,
    hidden: false,
    app: "",
    managed: false,
    ...overrides,
  };
}

function props(overrides: Partial<FormTopBarProps> = {}): FormTopBarProps {
  return {
    view: view(),
    module: "Projects",
    titleField: null,
    sidebarOpen: true,
    restoreToken: null,
    canPrint: true,
    customView: false,
    neighbors: null,
    docActions: [],
    runner: runner(),
    surface: surface(),
    tours: [],
    onCommand: () => undefined,
    onPrev: () => undefined,
    onNext: () => undefined,
    onRename: () => undefined,
    onDelete: () => undefined,
    onRestore: () => undefined,
    onPrint: () => undefined,
    onEmail: () => undefined,
    onExport: () => undefined,
    onCopyJson: () => undefined,
    onReload: () => undefined,
    onToggleSidebar: () => undefined,
    onShortcuts: () => undefined,
    onLayout: () => undefined,
    onJump: () => undefined,
    onLinks: () => undefined,
    onStartTour: () => undefined,
    onDeclaredAction: () => undefined,
    ...overrides,
  };
}

function labels(state: ReturnType<typeof formBarState>): string[] {
  return state.groups.flatMap((group) => group.items.map((item) => item.label));
}

function item(state: ReturnType<typeof formBarState>, label: string) {
  return state.groups.flatMap((group) => group.items).find((entry) => entry.label === label);
}

const navigate = vi.fn();

describe("formBarState", () => {
  it("paints a draft badge only for a submittable document", () => {
    const submittable = formBarState(props({ view: view() }), navigate, null);
    expect(submittable.status).toEqual({
      label: "components.list.status.draft",
      variant: "secondary",
    });

    const plain = formBarState(
      props({ view: view({ submittable: false }) }),
      navigate,
      null,
    );
    expect(plain.status).toBeNull();
  });

  it("still marks unsaved changes on a non-submittable document", () => {
    const state = formBarState(
      props({ view: view({ submittable: false, dirty: true }) }),
      navigate,
      null,
    );
    expect(state.status).toEqual({
      label: "components.form.status.unsaved",
      variant: "warning",
    });
  });

  it("hides lifecycle actions that cannot apply to a draft", () => {
    const state = formBarState(props({ view: view() }), navigate, null);
    const shown = labels(state);

    expect(shown).toContain("common.save");
    expect(shown).not.toContain("components.form.action.submit");
    expect(shown).not.toContain("components.form.action.cancel");
    expect(shown).not.toContain("components.form.action.amend");
    expect(shown).not.toContain("components.form.menu.duplicate");
    expect(shown).not.toContain("components.form.menu.rename");
    expect(shown).not.toContain("components.form.menu.delete");
  });

  it("hides document-only tools on a new form", () => {
    const state = formBarState(
      props({ view: view({ is_new: true, name: "" }) }),
      navigate,
      null,
    );
    const shown = labels(state);

    expect(shown).not.toContain("components.form.sidebar.print");
    expect(shown).not.toContain("components.form.menu.email");
    expect(shown).not.toContain("components.form.menu.copy_json");
    expect(shown).not.toContain("components.form.menu.layout");
  });

  it("offers Cancel on a submitted document and no Save or Rename", () => {
    const state = formBarState(
      props({
        view: view({
          docstatus: 1,
          actions: { can_cancel: true, can_rename: false },
        }),
      }),
      navigate,
      null,
    );
    const shown = labels(state);

    expect(shown).toContain("components.form.action.cancel");
    expect(shown).not.toContain("common.save");
    expect(shown).not.toContain("components.form.menu.rename");
  });

  it("offers Amend only on a cancelled document", () => {
    const state = formBarState(
      props({ view: view({ docstatus: 2, actions: { can_amend: true } }) }),
      navigate,
      null,
    );

    expect(labels(state)).toContain("components.form.action.amend");
    expect(labels(state)).not.toContain("components.form.action.cancel");
  });

  it("hides the field tools under a custom form view but keeps Save", () => {
    const state = formBarState(
      props({ view: view({ dirty: true }), customView: true }),
      navigate,
      null,
    );
    const shown = labels(state);

    expect(shown).not.toContain("components.form.menu.jump_to_field");
    expect(shown).not.toContain("components.form.menu.shortcuts");
    expect(shown).toContain("common.save");
  });

  it("keeps an available action published and disabled while busy", () => {
    // The core's flags collapse during a request; the bar retains Save so the
    // user sees the in-flight state instead of the button disappearing.
    const state = formBarState(
      props({
        view: view({
          dirty: true,
          saving: true,
          actions: { can_save: false },
        }),
      }),
      navigate,
      null,
    );
    const save = item(state, "common.save");

    expect(save).toBeDefined();
    expect(save?.disabled).toBe(true);
  });

  it("does not retain Submit while busy when the caller cannot submit", () => {
    // `available()` keeps Save alive during its own request. The lifecycle
    // actions are stricter: without the DocPerm the button must not appear,
    // even while another request is in flight.
    const state = formBarState(
      props({
        view: view({
          saving: true,
          actions: { can_save: false, can_submit: false },
        }),
      }),
      navigate,
      null,
    );

    expect(labels(state)).not.toContain("components.form.action.submit");
  });

  it("does not publish an empty group", () => {
    const state = formBarState(
      props({
        view: view({ actions: { can_save: false } }),
        docActions: [],
        tours: [],
        customView: true,
      }),
      navigate,
      null,
    );
    expect(state.groups.every((group) => group.items.length > 0)).toBe(true);
  });

  it("publishes only the declared menu rows the document can run", () => {
    const state = formBarState(
      props({
        docActions: [
          action({ name: "open", label: "Open", group: "Tools" }),
          action({ name: "blocked", label: "Blocked", group: "Tools" }),
        ],
        runner: runner({
          available: (candidate) => candidate.name !== "blocked",
        }),
      }),
      navigate,
      null,
    );

    expect(labels(state)).toContain("Open");
    expect(labels(state)).not.toContain("Blocked");
  });

  it("keeps the server's group order and the row order inside a group", () => {
    const state = formBarState(
      props({
        docActions: [
          action({ name: "first", label: "First", group: "Beta" }),
          action({ name: "second", label: "Second", group: "Alpha" }),
          action({ name: "third", label: "Third", group: "Beta" }),
        ],
      }),
      navigate,
      null,
    );
    const declared = labels(state).filter((label) =>
      ["First", "Second", "Third"].includes(label),
    );

    expect(declared).toEqual(["First", "Third", "Second"]);
  });

  it("publishes busy per declared action and disables only that row", () => {
    const state = formBarState(
      props({
        docActions: [
          action({ name: "open", label: "Open" }),
          action({ name: "slow", label: "Slow" }),
        ],
        runner: runner({ isBusy: (name) => name === "slow" }),
      }),
      navigate,
      null,
    );

    expect(item(state, "Open")?.busy).toBe(false);
    expect(item(state, "Open")?.disabled).toBe(false);
    expect(item(state, "Slow")?.busy).toBe(true);
    expect(item(state, "Slow")?.disabled).toBe(true);
  });

  it("publishes a toolbar row as a labelled bar button", () => {
    const state = formBarState(
      props({
        docActions: [
          action({
            name: "sync",
            label: "Sync",
            placement: "toolbar",
            icon: "refresh",
            description: "Pull the latest data",
          }),
        ],
        runner: runner({ isBusy: (name) => name === "sync" }),
      }),
      navigate,
      null,
    );

    expect(state.buttons).toHaveLength(1);
    expect(state.buttons?.[0]).toMatchObject({
      label: "Sync",
      icon: "refresh",
      busy: true,
      disabled: true,
      title: "Pull the latest data",
    });
  });

  it("uses a declared primary only when the form has none of its own", () => {
    const declared = action({
      name: "approve",
      label: "Approve",
      placement: "primary",
    });

    const noNative = formBarState(
      props({
        view: view({ actions: { can_save: false } }),
        docActions: [declared],
      }),
      navigate,
      null,
    );
    expect(noNative.primary?.label).toBe("Approve");

    const native = formBarState(
      props({ docActions: [declared] }),
      navigate,
      null,
    );
    expect(native.primary?.label).toBe("common.save");
    expect(native.buttons?.map((button) => button.label)).toContain("Approve");
  });

  it("keeps declared actions under a custom view but hides the field tools", () => {
    const state = formBarState(
      props({
        view: view({ dirty: true }),
        customView: true,
        docActions: [action({ name: "open", label: "Open" })],
      }),
      navigate,
      null,
    );
    const shown = labels(state);

    expect(shown).toContain("common.save");
    expect(shown).toContain("Open");
    expect(shown).not.toContain("components.form.menu.jump_to_field");
    expect(shown).not.toContain("components.form.menu.shortcuts");
  });

  it("publishes many tours under one guided tours submenu", () => {
    const state = formBarState(
      props({ tours: [tour("Standard", true), tour("Advanced")] }),
      navigate,
      null,
    );
    const row = item(state, "components.form.tour.menu");

    expect(row).toBeDefined();
    expect(row?.items?.map((child) => child.label)).toEqual([
      "Standard",
      "Advanced",
    ]);
    // The marker rides on the standard tour only; the others stay unmarked.
    expect(row?.items?.[0]?.description).toBe("components.form.tour.standard");
    expect(row?.items?.[1]?.description).toBeUndefined();
    // The tours are not also published as direct top-level rows.
    expect(labels(state)).not.toContain("Standard");
    expect(labels(state)).not.toContain("Advanced");
  });

  it("publishes a single tour as a direct row", () => {
    const single = tour("Standard", true);
    const onStartTour = vi.fn();
    const state = formBarState(
      props({ tours: [single], onStartTour }),
      navigate,
      null,
    );

    expect(labels(state)).toContain("Standard");
    expect(labels(state)).not.toContain("components.form.tour.menu");
    expect(item(state, "Standard")?.description).toBe(
      "components.form.tour.standard",
    );
    item(state, "Standard")?.run?.();
    expect(onStartTour).toHaveBeenCalledWith(single);
  });
});
