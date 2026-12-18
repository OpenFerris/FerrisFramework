// @vitest-environment jsdom
/**
 * The action dialog is the whole parameter pipeline plus the three phases the
 * user sees. These tests render the real component with a fake runner: the
 * runner's network and refresh policy belong to `action-runner`, while the
 * contract these tests pin is what the dialog does with the state it is given.
 *
 * The rule language itself is the core's (its Rust tests cover the grammar).
 * The mock below only answers the expressions these declarations use, so the
 * assertions can check the dialog handed the engine the expression verbatim and
 * the whole parameter draft.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";
import type { WidgetParam } from "@/lib/params";
import type {
  ActionDialogState,
  ActionRunner,
  ActionSurface,
  DeclaredAction,
} from "@/lib/action-model";

import { ActionDialog } from "./ActionDialog";

const core = vi.hoisted(() => ({
  expressions: [] as string[],
  answers: new Map<string, boolean>(),
}));

vi.mock("@/lib/wasm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wasm")>();
  const rules = {
    default: async () => {},
    version: () => "test",
    eval_rule: (expression: string) => {
      core.expressions.push(expression);
      return core.answers.get(expression) ?? true;
    },
  };
  return {
    ...actual,
    loadDesk: () =>
      Promise.resolve({ ok: true, module: rules, url: "/pkg/desk_form.js", version: "test" }),
  };
});

// jsdom ships no Web Animations API; the SDK's tab presence helper asks for it.
if (typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}

const CATALOGUE: Record<string, string> = {
  "components.form.button.run": "Run action",
  "views.common.apply": "Apply",
  "views.common.confirm": "Confirm",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "components.form.validation.required": "Required",
  "components.form.action.ran": "Action ran",
};

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
  core.expressions.length = 0;
  core.answers.clear();
});

function param(
  name: string,
  valueType: string,
  extra: Partial<WidgetParam> = {},
): WidgetParam {
  return {
    name,
    "value-type": valueType,
    options: [],
    required: false,
    read_only: false,
    hidden: false,
    ...extra,
  };
}

function action(extra: Partial<DeclaredAction> = {}): DeclaredAction {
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
    confirm: true,
    confirmMessage: "",
    params: [],
    successMessage: "",
    refresh: "auto",
    resultView: "dialog",
    rowAction: false,
    hidden: false,
    app: "",
    managed: false,
    ...extra,
  };
}

function surface(): ActionSurface {
  return {
    kind: "form",
    doctype: "Task",
    name: "TASK-0001",
    facts: {
      roles: "",
      customPermissions: "",
      canWrite: true,
      canCreate: true,
      canDelete: true,
      canSubmit: true,
      canCancel: true,
      canAmend: true,
      isNew: false,
      isDirty: false,
      selectionCount: 0,
      page: "form",
      doc: {},
    },
    evaluate: () => true,
    navigate: () => {},
  };
}

interface Calls {
  submits: Array<{
    action: string;
    surface: ActionSurface;
    args: Record<string, string>;
  }>;
  closes: number;
}

/**
 * The runner's contract in miniature: reactive dialog state, and a `submit`
 * that advances a confirmation to the parameter phase before executing.
 */
function fakeRunner(initial: ActionDialogState): { runner: ActionRunner; calls: Calls } {
  const [state, setState] = createSignal<ActionDialogState | null>(initial);
  const calls: Calls = { submits: [], closes: 0 };
  const runner: ActionRunner = {
    run: async () => {},
    submit: async (chosen, chosenSurface, args) => {
      const open = state();
      if (open !== null && open.mode === "confirm" && open.action.name === chosen.name) {
        if (chosen.params.length > 0) {
          setState({ action: chosen, surface: chosenSurface, mode: "params" });
          return;
        }
        setState(null);
      } else {
        setState(null);
      }
      calls.submits.push({ action: chosen.name, surface: chosenSurface, args });
    },
    isBusy: () => false,
    dialog: () => state(),
    closeDialog: () => {
      calls.closes += 1;
      setState(null);
    },
    available: () => true,
  };
  return { runner, calls };
}

function open(state: ActionDialogState): Calls {
  installCatalogue(CATALOGUE, "en");
  const { runner, calls } = fakeRunner(state);
  render(() => <ActionDialog runner={runner} />);
  return calls;
}

/**
 * The dialog's action buttons live in the footer. The SDK portals the dialog
 * under a wrapper jsdom keeps hidden, so a role query with the default
 * accessible-name filter cannot see them; the footer is the stable anchor.
 */
function footerButton(name: string): HTMLButtonElement {
  const footer = document.querySelector('[data-slot="dialog-footer"]');
  const match = Array.from(footer?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === name,
  );
  if (match === undefined) {
    throw new Error(`no footer button “${name}”`);
  }
  return match;
}

/** The section box whose accessible name is this heading. */
function sectionNamed(name: string): HTMLElement {
  const section = document.querySelector(`section[aria-label="${name}"]`);
  if (section === null) {
    throw new Error(`no section “${name}”`);
  }
  return section as HTMLElement;
}

describe("ActionDialog confirmation", () => {
  it("paints a default message and a destructive accept for a danger action", () => {
    open({
      action: action({ variant: "danger" }),
      surface: surface(),
      mode: "confirm",
    });

    expect(screen.getByText("Run “Archive”?")).toBeTruthy();
    expect(footerButton("Run action").dataset.variant).toBe("destructive");
  });

  it("submits with no args when the action declares no parameters", () => {
    const calls = open({
      action: action(),
      surface: surface(),
      mode: "confirm",
    });

    fireEvent.click(footerButton("Run action"));

    expect(calls.submits).toHaveLength(1);
    expect(calls.submits[0]?.args).toEqual({});
    expect(calls.closes).toBe(0);
  });

  it("advances to the parameter phase instead of submitting", async () => {
    const calls = open({
      action: action({ params: [param("note", "Data", { label: "Note" })] }),
      surface: surface(),
      mode: "confirm",
    });

    fireEvent.click(footerButton("Run action"));

    // Solid 2 schedules the phase change; wait for the settled dialog.
    await waitFor(() => expect(screen.getByLabelText(/Note/)).toBeTruthy());
    expect(footerButton("Apply")).toBeTruthy();
    expect(calls.submits).toHaveLength(0);
  });

  it("closes without submitting when the user cancels", () => {
    const calls = open({
      action: action(),
      surface: surface(),
      mode: "confirm",
    });

    fireEvent.click(footerButton("Cancel"));

    expect(calls.closes).toBe(1);
    expect(calls.submits).toHaveLength(0);
  });
});

describe("ActionDialog parameters", () => {
  it("does not let a required parameter hidden by depends_on block Apply", async () => {
    core.answers.set("doc.mode == 'advanced'", false);
    const calls = open({
      action: action({
        params: [
          param("mode", "Data", { label: "Mode", default: "basic" }),
          param("amount", "number", {
            label: "Amount",
            required: true,
            depends_on: "doc.mode == 'advanced'",
          }),
        ],
      }),
      surface: surface(),
      mode: "params",
    });

    await waitFor(() => expect(screen.queryByLabelText(/Amount/)).toBeNull());
    fireEvent.click(footerButton("Apply"));

    expect(calls.submits).toHaveLength(1);
    expect(calls.submits[0]?.args).toEqual({ mode: "basic", amount: "" });
  });

  it("evaluates a complex condition and blocks Apply on the visible required field", async () => {
    const expression = "enabled && (doc.mode == 'advanced' || !doc.locked)";
    core.answers.set(expression, true);
    const calls = open({
      action: action({
        params: [
          param("enabled", "Check", { label: "Enabled" }),
          param("locked", "Check", { label: "Locked" }),
          param("amount", "number", {
            label: "Amount",
            required: true,
            depends_on: expression,
          }),
        ],
      }),
      surface: surface(),
      mode: "params",
    });

    await waitFor(() => expect(core.expressions).toContain(expression));
    expect(screen.getByLabelText(/Amount/)).toBeTruthy();

    fireEvent.click(footerButton("Apply"));

    await waitFor(() => expect(screen.getByText("Required")).toBeTruthy());
    expect(calls.submits).toHaveLength(0);
  });

  it("paints tabs, sections and columns from the layout markers", async () => {
    open({
      action: action({
        params: [
          param("tab-data", "Tab Break", { label: "Data" }),
          param("first", "Data", { label: "First" }),
          param("column", "Column Break"),
          param("second", "Data", { label: "Second" }),
          param("section", "Section Break", {
            label: "Advanced",
            options: ["collapsible"],
          }),
          param("third", "Data", { label: "Third" }),
          param("tab-more", "Tab Break", { label: "More" }),
          param("fourth", "Data", { label: "Fourth" }),
        ],
      }),
      surface: surface(),
      mode: "params",
    });

    // Two tabs: the selected one paints its fields, the other stays closed.
    expect(screen.getByText("Data")).toBeTruthy();
    expect(screen.getByText("More")).toBeTruthy();
    expect(screen.getByLabelText("First")).toBeTruthy();
    expect(screen.getByLabelText("Second")).toBeTruthy();
    expect(screen.queryByLabelText("Fourth")).toBeNull();

    // Two columns come from the `Column Break`; the section heading is real.
    const columns = screen
      .getByLabelText("First")
      .closest("section")
      ?.querySelector("div.grid");
    expect(columns?.className).toContain("md:grid-cols-2");
    expect(sectionNamed("Advanced")).toBeTruthy();
    expect(screen.getByLabelText("Third")).toBeTruthy();

    fireEvent.click(screen.getByText("More"));
    await waitFor(() => expect(screen.getByLabelText("Fourth")).toBeTruthy());
  });
});

describe("ActionDialog result", () => {
  it("paints the outcome message and a key/value table for object data", () => {
    open({
      action: action(),
      surface: surface(),
      mode: "result",
      outcome: {
        ok: true,
        message: "Archived 2 tasks",
        refresh: "list",
        data: { archived: 2, label: "Q4" },
      },
    });

    expect(screen.getByText("Archived 2 tasks")).toBeTruthy();
    expect(screen.getByText("archived")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("label")).toBeTruthy();
    expect(screen.getByText("Q4")).toBeTruthy();
  });

  it("falls back to readable JSON for array data", () => {
    open({
      action: action(),
      surface: surface(),
      mode: "result",
      outcome: { ok: true, message: "Done", data: ["A", "B"] },
    });

    const block = document.querySelector("pre");
    expect(block?.textContent).toContain('"A"');
  });

  it("closes the dialog from the result phase", () => {
    const calls = open({
      action: action(),
      surface: surface(),
      mode: "result",
      outcome: { ok: true },
    });

    // The corner close button and the footer button both close the dialog.
    fireEvent.click(footerButton("Close"));

    expect(calls.closes).toBe(1);
  });
});
