// @vitest-environment jsdom
/**
 * The sidebar's declared-action panel runs through the shared runner.
 *
 * The panel must not build its own `/api/method` request: it hands the row and
 * the form's surface (the open document included) to `runner.run`, which owns
 * confirmation, parameters, refresh and the result. Widget rows belong to the
 * bar and rows the runner marks unavailable are absent.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/effects", () => ({
  apiGet: vi.fn(async () => ({
    ok: true,
    status: 200,
    body: { assignments: [], attachments: [], shares: [], connections: [] },
    message: undefined,
  })),
  apiRequest: vi.fn(async () => ({ ok: true, status: 200, body: {} })),
  errorText: vi.fn(() => "failed"),
  pushToast: vi.fn(),
}));

import type {
  ActionFacts,
  ActionRunner,
  ActionSurface,
  DeclaredAction,
} from "@/lib/action-model";
import type { FormView } from "@/types/bridge";

import { FormSidebar } from "./FormSidebar";

afterEach(cleanup);

function view(overrides: Partial<FormView> = {}): FormView {
  return {
    mode: "edit",
    doctype: "Task",
    title: "Task",
    name: "TASK-1",
    docstatus: 0,
    is_new: false,
    is_single: false,
    submittable: true,
    workflow_state: null,
    workflow: null,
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
    actions: {
      can_save: true,
      can_submit: false,
      can_cancel: false,
      can_amend: false,
      can_delete: false,
      can_duplicate: false,
      can_rename: false,
    },
    ...overrides,
  };
}

function facts(): ActionFacts {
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
  };
}

function surface(): ActionSurface {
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

function action(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    label: name,
    action_type: "Server Action",
    action: `task.${name}`,
    context: "Document",
    placement: "Menu",
    hidden: false,
    ...overrides,
  };
}

function sidebar(
  docActions: ReturnType<typeof action>[],
  machine: ActionRunner,
  current: ActionSurface = surface(),
) {
  return render(() => (
    <FormSidebar
      view={view()}
      open={true}
      doc={{ status: "active", owner: "ada" }}
      meta={{ name: "Task", actions: docActions }}
      runner={machine}
      surface={current}
      titleField={null}
      tagsValue=""
      tagsReadOnly={true}
      canPrint={true}
      liked={false}
      likeCount={0}
      likePending={false}
      onToggleLike={() => undefined}
      onClose={() => undefined}
      onPrint={() => undefined}
      onSetField={() => undefined}
    />
  ));
}

describe("FormSidebar declared actions", () => {
  it("hands the action and the open document to the shared runner", async () => {
    const machine = runner();
    const current = surface();
    sidebar([action("Archive")], machine, current);

    const button = await screen.findByRole("button", { name: "Archive" });
    fireEvent.click(button);

    await waitFor(() => expect(machine.run).toHaveBeenCalledTimes(1));
    const call = vi.mocked(machine.run).mock.calls[0];
    expect((call?.[0] as DeclaredAction).name).toBe("Archive");
    expect(call?.[1]).toBe(current);
    expect((call?.[1] as ActionSurface).doc).toMatchObject({ status: "active" });
  });

  it("omits widgets and the rows the runner marks unavailable", async () => {
    const machine = runner({
      available: (candidate) => candidate.name !== "Blocked",
    });
    sidebar(
      [
        action("Archive"),
        action("Blocked"),
        action("Chart", {
          action_type: "Widget",
          action: "insights/chart",
        }),
      ],
      machine,
    );

    expect(await screen.findByRole("button", { name: "Archive" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Blocked" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chart" })).toBeNull();
  });

  it("disables only the action whose request is in flight", async () => {
    const machine = runner({ isBusy: (name) => name === "Archive" });
    sidebar([action("Archive"), action("Close")], machine);

    const archive = await screen.findByRole("button", { name: "Archive" });
    const close = screen.getByRole("button", { name: "Close" });
    await waitFor(() => expect(archive.getAttribute("aria-busy")).toBe("true"));
    expect((archive as HTMLButtonElement).disabled).toBe(true);
    expect((close as HTMLButtonElement).disabled).toBe(false);
  });
});
