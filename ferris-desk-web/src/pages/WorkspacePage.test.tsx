// @vitest-environment jsdom
/**
 * `/workspace/:name` is a screen with three real states: the labelled first
 * read, the declared empty page, and the 404 the server answers for a page the
 * caller may not see. The block tables are covered by the pure tests in
 * `lib/workspaces.test.ts`; this file pins the page's own contract.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseDeskModule, type DeskModule } from "@/app/types";
import { installCatalogue } from "@/lib/translate";
import { fetchWorkspacePage } from "@/lib/workspaces";

import WorkspacePage from "./WorkspacePage";

vi.mock("@/app/session", () => ({
  useSession: () => ({
    user: () => ({ id: "admin@local", roles: ["System Manager"], user_type: "system_user" }),
  }),
}));

vi.mock("@/lib/workspaces", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspaces")>();
  return { ...actual, fetchWorkspacePage: vi.fn() };
});

const pin = vi.hoisted(() => vi.fn());

vi.mock("@/app/workspace-selection", () => ({
  pinWorkspace: pin,
}));

const fetchPage = vi.mocked(fetchWorkspacePage);

const CATALOGUE = {
  "views.common.loading": "Loading…",
  "views.common.go_to_desk": "Go to the desk",
  "desk.workspace.subtitle": "Shortcuts, links, charts and lists from this workspace.",
  "desk.workspace.empty_title": "This workspace has no blocks yet",
  "desk.workspace.empty_body": "Add shortcuts, links or charts in the workspace editor.",
  "desk.workspace.manage": "Manage",
  "desk.workspace.kind.workspace": "Workspace",
  "desk.workspace.not_found_title": "This workspace does not exist",
  "desk.workspace.not_found_body": "It may have been deleted, or it is private to another user.",
};

function emptyPage(): DeskModule {
  const parsed = parseDeskModule({ name: "ops", label: "Operations", module: "Selling" });
  if (parsed === null) {
    throw new Error("fixture does not parse");
  }
  return parsed;
}

function renderPage(): void {
  const Router = createRouter({
    routes: [{ path: "/workspace/:name", component: WorkspacePage }],
    history: memoryHistory("/workspace/ops"),
  });
  render(() => <Router>{(props) => props.children}</Router>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  installCatalogue({}, "en");
});

describe("WorkspacePage", () => {
  it("labels the first read instead of leaving the screen blank", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchPage.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(await screen.findByText("Loading…")).toBeTruthy();
  });

  it("declares a page with no blocks instead of inventing content", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchPage.mockResolvedValue({ ok: true, value: emptyPage() });
    renderPage();

    expect(await screen.findByText("This workspace has no blocks yet")).toBeTruthy();
    expect(fetchPage).toHaveBeenCalledWith("ops");
  });

  it("pins the workspace it opens for the shared-module routes", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchPage.mockResolvedValue({ ok: true, value: emptyPage() });
    renderPage();

    expect(await screen.findByText("This workspace has no blocks yet")).toBeTruthy();
    expect(pin).toHaveBeenCalledWith("ops");
  });

  it("paints the server's 404 as a not-found page with a way out", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchPage.mockResolvedValue({ ok: false, status: 404, message: "Workspace not found" });
    renderPage();

    expect(await screen.findByText("This workspace does not exist")).toBeTruthy();
    const back = screen.getByRole("link", { name: "Go to the desk" });
    expect(back.getAttribute("href")).toBe("/desk");
  });
});
