/**
 * The one executor every view uses for a `DocType Action`.
 *
 * A route stays inside the Desk, a full URL leaves it, a widget opens its app
 * world, and a server method posts to `/api/method/{name}`. A refusal is a
 * toast, never a silent no-op.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  declaredActionGroup,
  runDocTypeAction,
} from "./doctype-actions";
import type { DocTypeAction } from "./form-doctype";

vi.mock("@/lib/effects", () => ({
  apiRequest: vi.fn(),
  errorText: vi.fn(() => "the server refused it"),
  pushToast: vi.fn(),
}));

import { apiRequest, pushToast } from "@/lib/effects";

const request = vi.mocked(apiRequest);
const toast = vi.mocked(pushToast);

function action(overrides: Partial<DocTypeAction>): DocTypeAction {
  return {
    name: "a1",
    label: "Close task",
    actionType: "Server Action",
    action: "myapp.tasks.close",
    group: null,
    hidden: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("runDocTypeAction", () => {
  it("navigates an internal route", async () => {
    const navigate = vi.fn();
    const openExternal = vi.fn();
    await runDocTypeAction(
      action({ actionType: "Route", action: "/desk/Projects/Task" }),
      { module: "Projects", navigate, openExternal },
    );

    expect(navigate).toHaveBeenCalledWith("/desk/Projects/Task");
    expect(openExternal).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("opens an absolute URL outside the Desk", async () => {
    const navigate = vi.fn();
    const openExternal = vi.fn();
    await runDocTypeAction(
      action({ actionType: "Route", action: "https://example.test/report" }),
      { module: "Projects", navigate, openExternal },
    );

    expect(openExternal).toHaveBeenCalledWith("https://example.test/report");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opens a widget in the module when the row names no app", async () => {
    const navigate = vi.fn();
    await runDocTypeAction(
      action({ actionType: "Widget", action: "task-card" }),
      { module: "Projects", navigate },
    );

    expect(navigate).toHaveBeenCalledWith("/plugins/Projects/widget/task-card");
  });

  it("posts a server action and reports success", async () => {
    request.mockResolvedValue({ ok: true, status: 200, body: {} });

    const ran = await runDocTypeAction(action({}), {
      module: "Projects",
      navigate: () => undefined,
    });

    expect(ran).toBe(true);
    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/method/myapp.tasks.close",
      body: {},
    });
    expect(toast).toHaveBeenCalledWith(
      "success",
      "components.form.action.ran",
    );
  });

  it("reports a refused server action and does not claim it ran", async () => {
    request.mockResolvedValue({
      ok: true,
      status: 403,
      body: { message: "Not permitted" },
    });

    const ran = await runDocTypeAction(action({}), {
      module: "Projects",
      navigate: () => undefined,
    });

    expect(ran).toBe(false);
    expect(toast).toHaveBeenCalledWith(
      "error",
      "components.form.action.failed",
    );
  });
});

describe("declaredActionGroup", () => {
  it("is absent when the DocType declares no action", () => {
    expect(declaredActionGroup([], () => undefined)).toBeNull();
  });

  it("maps the visible rows to menu items and forwards the row", () => {
    const run = vi.fn();
    const row = action({});
    const group = declaredActionGroup([row], run);

    expect(group?.items.map((item) => item.label)).toEqual(["Close task"]);
    group?.items[0]?.run?.();
    expect(run).toHaveBeenCalledWith(row);
  });
});
