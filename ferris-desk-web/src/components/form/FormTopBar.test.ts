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
});
