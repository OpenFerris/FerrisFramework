// @vitest-environment jsdom
/**
 * The action runner's state machine.
 *
 * The provider only wires `useSession`/`useNavigate`; the machine itself is
 * `createActionRunner`, so these tests drive it with a fake surface and a mocked
 * transport. Nothing here renders a dialog: `dialog()` is the contract B3 reads.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ActionFacts,
  ActionSurface,
  DeclaredAction,
} from "@/lib/action-model";
import { createActionRunner } from "@/lib/action-runner";

vi.mock("@/lib/effects", () => ({
  apiRequest: vi.fn(),
  pushToast: vi.fn(),
  errorText: vi.fn((outcome: unknown, fallback = "Request failed") => {
    if (typeof outcome !== "object" || outcome === null) {
      return fallback;
    }
    if ((outcome as { ok?: unknown }).ok !== true) {
      return (outcome as { message?: string }).message ?? fallback;
    }
    const body = (outcome as { body?: unknown }).body;
    if (typeof body === "object" && body !== null && "message" in body) {
      const message = (body as { message?: unknown }).message;
      if (typeof message === "string" && message !== "") {
        return message;
      }
    }
    return fallback;
  }),
}));

import { apiRequest, pushToast, type FetchOutcome } from "@/lib/effects";

const request = vi.mocked(apiRequest);
const toast = vi.mocked(pushToast);

function action(overrides: Partial<DeclaredAction> = {}): DeclaredAction {
  return {
    name: "ack",
    doctype: "Alerta",
    label: "Acknowledge",
    actionType: "Server Action",
    action: "alerts.ack",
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
    successMessage: "Acknowledged",
    refresh: "auto",
    resultView: "toast",
    rowAction: false,
    hidden: false,
    app: "",
    managed: false,
    ...overrides,
  };
}

function facts(overrides: Partial<ActionFacts> = {}): ActionFacts {
  return {
    roles: "Desk User",
    customPermissions: "",
    canWrite: true,
    canCreate: false,
    canDelete: false,
    canSubmit: false,
    canCancel: false,
    canAmend: false,
    isNew: false,
    isDirty: false,
    selectionCount: 0,
    page: "form",
    user: "ada",
    doc: {},
    ...overrides,
  };
}

function surface(overrides: Partial<ActionSurface> = {}): ActionSurface {
  const navigate = vi.fn();
  return {
    kind: "form",
    doctype: "Alerta",
    name: "ALERTA-0001",
    doc: { status: "active" },
    facts: facts(),
    evaluate: () => true,
    onRefreshDocument: vi.fn(),
    onRefreshList: vi.fn(),
    navigate,
    ...overrides,
  };
}

function runner() {
  return createActionRunner({
    navigate: vi.fn(),
    user: () => ({ id: "ada", roles: ["Desk User"] }),
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("run: client actions", () => {
  it("navigates an internal route without calling the server", async () => {
    const machine = runner();
    const target = surface();

    await machine.run(
      action({ actionType: "Route", action: "/desk/Build/Task" }),
      target,
    );

    expect(target.navigate).toHaveBeenCalledWith("/desk/Build/Task");
    expect(request).not.toHaveBeenCalled();
    expect(machine.dialog()).toBeNull();
  });

  it("opens a widget's app world, falling back to the surface DocType", async () => {
    const machine = runner();
    const target = surface();

    await machine.run(
      action({ actionType: "Widget", action: "card", app: "" }),
      target,
    );

    expect(target.navigate).toHaveBeenCalledWith("/plugins/Alerta/widget/card");
  });
});

describe("run: server actions", () => {
  it("posts the row name and applies refresh then toast", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({
      ok: true,
      status: 200,
      body: { ok: true, message: "Done", refresh: "document", data: { n: 1 } },
    });

    await machine.run(action(), target);

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/action/Alerta/ack",
      body: { context: "document", name: "ALERTA-0001", args: {} },
    });
    expect(target.onRefreshDocument).toHaveBeenCalledOnce();
    expect(target.onRefreshList).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("success", "Done");
    expect(machine.dialog()).toBeNull();
  });

  it("sends the loaded document version as expected_version", async () => {
    const machine = runner();
    const target = { ...surface(), expectedVersion: 7 };
    request.mockResolvedValue({ ok: true, status: 200, body: { ok: true } });

    await machine.run(action(), target);

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/action/Alerta/ack",
      body: {
        context: "document",
        name: "ALERTA-0001",
        args: {},
        expected_version: 7,
      },
    });
  });

  it("uses the global endpoint with only args", async () => {
    const machine = runner();
    const target = surface({ kind: "global", doctype: undefined, name: undefined });
    request.mockResolvedValue({ ok: true, status: 200, body: { ok: true } });

    await machine.run(
      action({ context: "global", target: "none", doctype: "" }),
      target,
    );

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/action/global/ack",
      body: { args: {} },
    });
  });

  it("sends the collection selection and filters", async () => {
    const machine = runner();
    const filters = [{ field: "status", operator: "=", value: "active" }];
    const target = surface({
      kind: "collection",
      name: undefined,
      selection: ["A", "B"],
      filters,
      facts: facts({ page: "list", selectionCount: 2 }),
    });
    request.mockResolvedValue({ ok: true, status: 200, body: { ok: true } });

    await machine.run(
      action({ context: "collection", target: "selection" }),
      target,
    );

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/action/Alerta/ack",
      body: { context: "collection", selection: ["A", "B"], filters, args: {} },
    });
  });

  it("reports a refusal as an error toast and does not refresh", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({
      ok: true,
      status: 409,
      body: { ok: false, message: "The alert is already closed" },
    });

    await machine.run(action(), target);

    expect(target.onRefreshDocument).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      "error",
      "components.form.action.failed",
    );
  });

  it("paints a result dialog unless the answer asks to close", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({
      ok: true,
      status: 200,
      body: { ok: true, data: { report: "x" }, close: false },
    });

    await machine.run(action({ resultView: "dialog" }), target);

    expect(machine.dialog()).toMatchObject({
      mode: "result",
      action: { name: "ack" },
      outcome: { ok: true, data: { report: "x" } },
    });
  });

  it("keeps the interaction dialog closed when the answer sets close", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({
      ok: true,
      status: 200,
      body: { ok: true, data: { report: "x" }, close: true },
    });

    await machine.run(action({ resultView: "dialog" }), target);

    expect(machine.dialog()).toBeNull();
  });
});

describe("confirm and params", () => {
  it("opens confirmation, then submit advances to the server call", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({ ok: true, status: 200, body: { ok: true } });
    const confirmed = action({ confirm: true, confirmMessage: "Sure?" });

    await machine.run(confirmed, target);
    expect(machine.dialog()).toMatchObject({ mode: "confirm", action: { name: "ack" } });
    expect(request).not.toHaveBeenCalled();

    await machine.submit(confirmed, target, {});

    expect(request).toHaveBeenCalledOnce();
    expect(machine.dialog()).toBeNull();
  });

  it("opens params, then submit posts the collected args", async () => {
    const machine = runner();
    const target = surface();
    request.mockResolvedValue({ ok: true, status: 200, body: { ok: true } });
    const parameterised = action({
      params: [
        {
          name: "note",
          "value-type": "text",
          options: [],
          required: true,
          read_only: false,
          hidden: false,
        },
      ],
    });

    await machine.run(parameterised, target);
    expect(machine.dialog()).toMatchObject({ mode: "params" });
    expect(request).not.toHaveBeenCalled();

    await machine.submit(parameterised, target, { note: "seen" });

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/action/Alerta/ack",
      body: { context: "document", name: "ALERTA-0001", args: { note: "seen" } },
    });
    expect(machine.dialog()).toBeNull();
  });

  it("asks for params after confirmation when the row declares both", async () => {
    const machine = runner();
    const target = surface();
    const both = action({
      confirm: true,
      params: [
        {
          name: "note",
          "value-type": "text",
          options: [],
          required: false,
          read_only: false,
          hidden: false,
        },
      ],
    });

    await machine.run(both, target);
    expect(machine.dialog()?.mode).toBe("confirm");

    await machine.submit(both, target, {});
    expect(machine.dialog()?.mode).toBe("params");
    expect(request).not.toHaveBeenCalled();
  });

  it("closes the interaction dialog on cancel", async () => {
    const machine = runner();
    await machine.run(action({ confirm: true }), surface());
    machine.closeDialog();
    await Promise.resolve();
    expect(machine.dialog()).toBeNull();
  });
});

describe("busy", () => {
  it("is keyed by action name while the request is in flight", async () => {
    const machine = runner();
    let release!: (value: FetchOutcome) => void;
    request.mockReturnValue(
      new Promise<FetchOutcome>((resolve) => {
        release = resolve;
      }),
    );

    const pending = machine.run(action(), surface());
    // Solid 2 stages a write and commits on the microtask queue; production
    // reads reactively after the flush, a direct test read must wait for it.
    await Promise.resolve();
    expect(machine.isBusy("ack")).toBe(true);
    expect(machine.isBusy("other")).toBe(false);

    release({ ok: true, status: 200, body: { ok: true } });
    await pending;

    expect(machine.isBusy("ack")).toBe(false);
  });

  it("ignores a second run of the same action while it is busy", async () => {
    const machine = runner();
    let release!: (value: FetchOutcome) => void;
    request.mockReturnValue(
      new Promise<FetchOutcome>((resolve) => {
        release = resolve;
      }),
    );

    const first = machine.run(action(), surface());
    await Promise.resolve();
    await machine.run(action(), surface());
    expect(request).toHaveBeenCalledOnce();

    release({ ok: true, status: 200, body: { ok: true } });
    await first;
  });
});

describe("available", () => {
  it("hides a statically hidden row", () => {
    const machine = runner();
    expect(machine.available(action({ hidden: true }), surface())).toBe(false);
  });

  it("matches the action's context to the surface", () => {
    const machine = runner();
    const collection = surface({
      kind: "collection",
      name: undefined,
      selection: ["A"],
      facts: facts({ page: "list", selectionCount: 1 }),
    });

    expect(machine.available(action({ target: "document" }), collection)).toBe(false);
    expect(
      machine.available(
        action({ context: "collection", target: "selection" }),
        collection,
      ),
    ).toBe(true);
    expect(
      machine.available(action({ context: "both", target: "selection" }), collection),
    ).toBe(true);
  });

  it("requires a non-empty selection for a selection action", () => {
    const machine = runner();
    const empty = surface({
      kind: "collection",
      name: undefined,
      selection: [],
      facts: facts({ page: "list", selectionCount: 0 }),
    });
    const filled = surface({
      kind: "collection",
      name: undefined,
      selection: ["A"],
      facts: facts({ page: "list", selectionCount: 1 }),
    });
    const selection = action({ context: "collection", target: "selection" });

    expect(machine.available(selection, empty)).toBe(false);
    expect(machine.available(selection, filled)).toBe(true);
  });

  it("requires a saved document for a document target", () => {
    const machine = runner();
    expect(machine.available(action(), surface({ name: "" }))).toBe(false);
    expect(machine.available(action(), surface())).toBe(true);
  });

  it("respects requires, visible_if and enabled_if", () => {
    const machine = runner();
    const target = surface({
      evaluate: (expression) => expression !== "blocked",
    });

    expect(machine.available(action({ requires: "blocked" }), target)).toBe(false);
    expect(machine.available(action({ visibleIf: "blocked" }), target)).toBe(false);
    expect(machine.available(action({ enabledIf: "blocked" }), target)).toBe(false);
  });

  it("keeps a disabled row on screen only with show_disabled", () => {
    const machine = runner();
    const target = surface({ evaluate: () => false });

    expect(machine.available(action({ enabledIf: "can_write" }), target)).toBe(false);
    expect(
      machine.available(
        action({ enabledIf: "can_write", showDisabled: true }),
        target,
      ),
    ).toBe(true);
  });

  it("offers row actions only on a row surface when row_action is set", () => {
    const machine = runner();
    const row = surface({ kind: "row", name: "ALERTA-0001" });

    expect(machine.available(action({ rowAction: false }), row)).toBe(false);
    expect(machine.available(action({ rowAction: true }), row)).toBe(true);
    // A row action is still a normal document action on the form.
    expect(machine.available(action({ rowAction: true }), surface())).toBe(true);
  });

  it("renders button placement only through a Button field", () => {
    const machine = runner();
    const button = surface({ kind: "button" });

    expect(machine.available(action({ placement: "menu" }), button)).toBe(false);
    expect(machine.available(action({ placement: "menu" }), surface())).toBe(true);
    expect(machine.available(action({ placement: "button" }), surface())).toBe(false);
    expect(machine.available(action({ placement: "button" }), button)).toBe(true);
  });

  it("fails open when the surface's evaluator throws", () => {
    const machine = runner();
    const target = surface({
      evaluate: () => {
        throw new Error("missing artifact");
      },
    });
    expect(machine.available(action({ requires: "can_write" }), target)).toBe(true);
  });
});
