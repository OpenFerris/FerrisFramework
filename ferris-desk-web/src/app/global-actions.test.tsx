// @vitest-environment jsdom
/**
 * The global action list and the bar partition.
 *
 * The shell asks `GET /api/actions` once per signed-in account, drops hidden
 * rows and never reuses another account's answer. A `Button` row has no field
 * to host it in a global context, so it is painted in the menu; `primary` only
 * takes the slot while it is free and everything else lands in the "⋯" group.
 * The surface handed to the runner carries the global facts and the core's
 * evaluator (fail-open while the artifact is missing).
 */

import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeclaredAction } from "@/lib/action-model";
import type { RulesArtifact } from "@/lib/wasm";
import type { WebUser } from "./types";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  loadDesk: vi.fn(),
  state: {
    status: "authenticated" as string,
    user: { id: "u1", roles: ["System Manager"] } as { id: string; roles: string[] } | null,
  },
}));

vi.mock("./session", () => ({
  useSession: () => ({
    status: () => mocks.state.status,
    user: () => mocks.state.user,
  }),
}));

vi.mock("@/lib/effects", () => ({
  apiGet: mocks.apiGet,
}));

vi.mock("@/lib/wasm", () => ({
  loadDesk: mocks.loadDesk,
  evaluateRule: (
    module: RulesArtifact | null,
    expression: string,
    fieldsJson: string,
  ) => (module === null || expression === "" ? true : module.eval_rule(expression, fieldsJson)),
}));

import {
  GLOBAL_ACTIONS_PATH,
  globalActionEnabled,
  globalActionSurface,
  invalidateGlobalActions,
  paintGlobalActions,
  useGlobalActions,
} from "./global-actions";

const apiGet = vi.mocked(mocks.apiGet);

function user(id: string, roles: string[]): WebUser {
  return {
    id,
    email: id,
    full_name: id,
    username: id,
    roles,
    user_type: "system_user",
    language: "en",
  };
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "nightly",
    label: "Run nightly job",
    action: "ops.nightly",
    action_type: "Server Action",
    context: "Global",
    target: "None",
    placement: "Menu",
    order: 0,
    ...overrides,
  };
}

function action(overrides: Partial<DeclaredAction> = {}): DeclaredAction {
  return {
    name: "nightly",
    doctype: "",
    label: "Run nightly job",
    actionType: "Server Action",
    action: "ops.nightly",
    context: "global",
    target: "none",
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
    successMessage: "Run nightly job",
    refresh: "auto",
    resultView: "toast",
    rowAction: false,
    hidden: false,
    app: "",
    managed: false,
    ...overrides,
  };
}

function Harness() {
  const value = useGlobalActions();
  return (
    <div>
      <span data-testid="status">{value.status()}</span>
      <span data-testid="labels">
        {value.actions()
          .map((entry) => `${entry.label}:${entry.placement}`)
          .join(",")}
      </span>
    </div>
  );
}

beforeEach(() => {
  invalidateGlobalActions();
  mocks.state.status = "authenticated";
  mocks.state.user = { id: "u1", roles: ["System Manager"] };
  apiGet.mockReset();
  apiGet.mockResolvedValue({ ok: true, status: 200, body: { actions: [] } });
  mocks.loadDesk.mockReset();
  mocks.loadDesk.mockResolvedValue({ ok: false });
});

afterEach(() => {
  cleanup();
  invalidateGlobalActions();
});

describe("useGlobalActions", () => {
  it("reads the global rows once and drops the hidden ones", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [row(), row({ name: "hidden", hidden: true })] },
    });

    const first = render(() => <Harness />);
    await waitFor(() => expect(first.getByTestId("status").textContent).toBe("ready"));

    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(apiGet).toHaveBeenCalledWith(GLOBAL_ACTIONS_PATH);
    expect(first.getByTestId("labels").textContent).toBe("Run nightly job:menu");

    // A remount in the same tab reuses the answer: the shell is the only
    // consumer and the rows are per-account metadata, not per-page.
    cleanup();
    const second = render(() => <Harness />);
    await waitFor(() => expect(second.getByTestId("status").textContent).toBe("ready"));
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it("drops the previous account's rows and reads again", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [row({ label: "First account" })] },
    });
    const first = render(() => <Harness />);
    await waitFor(() => expect(first.getByTestId("status").textContent).toBe("ready"));
    cleanup();

    mocks.state.user = { id: "u2", roles: [] };
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [row({ label: "Second account" })] },
    });
    const second = render(() => <Harness />);
    await waitFor(() =>
      expect(second.getByTestId("labels").textContent).toBe("Second account:menu"),
    );
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it("asks nothing while there is no signed-in session", async () => {
    mocks.state.status = "anonymous";
    mocks.state.user = null;

    const view = render(() => <Harness />);
    await waitFor(() => expect(view.getByTestId("status").textContent).toBe("idle"));

    expect(apiGet).not.toHaveBeenCalled();
    expect(view.getByTestId("labels").textContent).toBe("");
  });

  it("keeps a failed read out of the cache", async () => {
    apiGet.mockResolvedValueOnce({ ok: false, code: "network", message: "offline" });
    const first = render(() => <Harness />);
    await waitFor(() => expect(first.getByTestId("status").textContent).toBe("error"));
    cleanup();

    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [row()] },
    });
    const second = render(() => <Harness />);
    await waitFor(() => expect(second.getByTestId("status").textContent).toBe("ready"));
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it("paints a global Button row in the menu", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [row({ placement: "Button" })] },
    });

    const view = render(() => <Harness />);
    await waitFor(() => expect(view.getByTestId("status").textContent).toBe("ready"));
    expect(view.getByTestId("labels").textContent).toBe("Run nightly job:menu");
  });
});

describe("paintGlobalActions", () => {
  it("honours toolbar and primary, and sends the rest to the menu", () => {
    const toolbar = action({ name: "reindex", label: "Reindex", placement: "toolbar" });
    const primary = action({ name: "publish", label: "Publish", placement: "primary" });
    const menu = action({ name: "nightly", label: "Run nightly", placement: "menu" });

    const paint = paintGlobalActions([menu, primary, toolbar], false);
    expect(paint.toolbar.map((entry) => entry.name)).toEqual(["reindex"]);
    expect(paint.primary?.name).toBe("publish");
    expect(paint.menu.map((entry) => entry.name)).toEqual(["nightly"]);
  });

  it("moves a primary into the menu when the bar already has one", () => {
    const primary = action({ name: "publish", placement: "primary" });
    const paint = paintGlobalActions([primary], true);

    expect(paint.primary).toBeNull();
    expect(paint.menu.map((entry) => entry.name)).toEqual(["publish"]);
  });

  it("keeps only the first global primary and falls the second back to the menu", () => {
    const first = action({ name: "a", label: "A", placement: "primary", order: 0 });
    const second = action({ name: "b", label: "B", placement: "primary", order: 1 });

    const paint = paintGlobalActions([second, first], false);
    expect(paint.primary?.name).toBe("a");
    expect(paint.menu.map((entry) => entry.name)).toEqual(["b"]);
  });

  it("sorts by group (empty first), order and label", () => {
    const grouped = action({ name: "c", label: "C", group: "Ops", order: 0 });
    const later = action({ name: "b", label: "B", order: 2 });
    const earlier = action({ name: "a", label: "A", order: 1 });

    const paint = paintGlobalActions([grouped, later, earlier], false);
    expect(paint.menu.map((entry) => entry.name)).toEqual(["a", "b", "c"]);
  });
});

describe("globalActionSurface", () => {
  it("carries the global facts and evaluates with the artifact", () => {
    const evalRule = vi.fn((_expression: string, _fieldsJson: string) => false);
    const artifact = { eval_rule: evalRule } as unknown as RulesArtifact;
    const navigate = vi.fn();
    const surface = globalActionSurface({
      user: user("ada", ["System Manager", "Desk User"]),
      artifact: () => artifact,
      navigate,
    });

    expect(surface.kind).toBe("global");
    expect(surface.facts.page).toBe("global");
    expect(surface.facts.roles).toBe("System Manager,Desk User");
    expect(surface.facts.selectionCount).toBe(0);
    expect(surface.facts.doc).toEqual({});
    expect(surface.doc).toEqual({});
    expect(surface.evaluate("can_write")).toBe(false);
    expect(evalRule).toHaveBeenCalledWith("can_write", expect.any(String));

    const fields = JSON.parse(evalRule.mock.calls[0]?.[1] as string) as Array<{
      fieldname: string;
      value: { text: string };
    }>;
    expect(fields.find((field) => field.fieldname === "page")?.value.text).toBe("global");
    expect(fields.find((field) => field.fieldname === "selection_count")?.value.text).toBe("0");
  });

  it("fails open before the rule artifact loads", () => {
    const surface = globalActionSurface({
      user: null,
      artifact: () => null,
      navigate: vi.fn(),
    });
    expect(surface.evaluate("roles.includes('System Manager')")).toBe(true);
  });

  it("disables a row whose enabled_if is false, and fails open on a throw", () => {
    const surface = globalActionSurface({
      user: null,
      artifact: () => null,
      navigate: vi.fn(),
    });

    expect(globalActionEnabled(action(), surface)).toBe(true);

    const closed = {
      ...surface,
      evaluate: () => false,
    };
    expect(globalActionEnabled(action({ enabledIf: "can_write" }), closed)).toBe(false);

    const broken = {
      ...surface,
      evaluate: () => {
        throw new Error("bad expression");
      },
    };
    expect(globalActionEnabled(action({ enabledIf: "can_write" }), broken)).toBe(true);
  });
});
