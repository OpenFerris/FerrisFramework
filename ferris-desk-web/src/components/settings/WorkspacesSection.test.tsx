// @vitest-environment jsdom
/**
 * Settings -> Workspaces paints the same management list twice: the table from
 * `md` up and one card per page below it. Both copies share
 * `WorkspaceRowActions`, so this file pins the rules on the rendered output:
 * every row links to the form, a standard page offers Reset, Delete stays
 * disabled for it, and a role that cannot manage gets the link only. Layout
 * geometry stays in CSS and is not asserted here.
 */

import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

const sessionState = vi.hoisted(() => ({ roles: ["System Manager"] }));

vi.mock("@/app/session", () => ({
  useSession: () => ({
    user: () => ({
      id: "admin@local",
      roles: sessionState.roles,
      user_type: "system_user",
    }),
  }),
}));

vi.mock("@/lib/modules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/modules")>();
  return { ...actual, invalidateNavigation: vi.fn() };
});

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    fetchWorkspacePages: vi.fn(),
    resetWorkspacePage: vi.fn(),
    deleteWorkspacePage: vi.fn(),
  };
});

import { installCatalogue } from "@/lib/translate";

import { fetchWorkspacePages } from "./api";
import WorkspacesSection from "./WorkspacesSection";
import { parseWorkspacePages } from "./workspaces-model";

const fetchPages = vi.mocked(fetchWorkspacePages);

const CATALOGUE = {
  "views.common.reload": "Reload",
  "views.common.retry": "Retry",
  "views.settings.workspaces.title": "Workspace pages",
  "views.settings.workspaces.description": "Every workspace page this account may see.",
  "views.settings.workspaces.new": "New workspace",
  "views.settings.workspaces.loading": "Loading workspace pages…",
  "views.settings.workspaces.read_only":
    "Your role can read this list but not reset or delete pages. The server decides every write.",
  "views.settings.workspaces.empty_title": "No workspace pages",
  "views.settings.workspaces.empty_description":
    "This server returned no workspace page this account may see.",
  "views.settings.workspaces.column_module": "Module",
  "views.settings.workspaces.column_type": "Type",
  "views.settings.workspaces.column_visibility": "Visibility",
  "views.settings.workspaces.column_standard": "Standard",
  "views.settings.workspaces.column_hidden": "Hidden",
  "views.settings.workspaces.column_sequence": "Order",
  "views.settings.workspaces.visibility_roles": "Roles: {roles}",
  "views.settings.workspaces.visibility_public": "Public",
  "views.settings.workspaces.value_yes": "Yes",
  "views.settings.workspaces.value_no": "No",
  "views.settings.workspaces.edit": "Edit",
  "views.settings.workspaces.edit_aria": "Edit {name} in the Workspace form",
  "views.settings.workspaces.reset": "Reset",
  "views.settings.workspaces.reset_aria": "Reset {name} from its declaration",
  "views.settings.workspaces.reset_hint": "Reapply the declaration this app ships.",
  "views.settings.workspaces.delete": "Delete",
  "views.settings.workspaces.delete_aria": "Delete {name}",
  "views.settings.workspaces.standard_locked":
    "A standard page cannot be deleted. Use Reset to restore its declaration.",
};

const ROWS = parseWorkspacePages([
  {
    name: "build",
    label: "Build",
    module: "Build",
    icon: "hammer",
    kind: "Workspace",
    standard: true,
    public: true,
    sequence_id: 1,
    hidden: false,
  },
  {
    name: "operations",
    label: "Operations",
    module: "Selling",
    icon: "briefcase",
    kind: "Link",
    standard: false,
    public: false,
    roles: ["Sales User"],
    sequence_id: 7,
    hidden: true,
  },
]);

function stubCatalogue(): void {
  fetchPages.mockResolvedValue({
    ok: true,
    value: { rows: ROWS, formBase: "/desk/Build/Workspace" },
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  installCatalogue({}, "en");
  sessionState.roles = ["System Manager"];
});

describe("WorkspacesSection", () => {
  it("renders the same actions in the table and the mobile card", async () => {
    installCatalogue(CATALOGUE, "en");
    stubCatalogue();
    render(() => <WorkspacesSection />);

    // One copy in the `md+` table, one in the `<md` card list.
    expect(await screen.findAllByText("Operations")).toHaveLength(2);
    expect(screen.getAllByText("Selling")).toHaveLength(2);
    expect(screen.getAllByText("Roles: Sales User")).toHaveLength(2);

    const edits = screen.getAllByRole("link", {
      name: "Edit build in the Workspace form",
    });
    expect(edits).toHaveLength(2);
    expect(edits.every((link) => link.getAttribute("href") === "/desk/Build/Workspace/build")).toBe(
      true,
    );

    const resets = screen.getAllByRole("button", {
      name: "Reset build from its declaration",
    });
    expect(resets).toHaveLength(2);
  });

  it("blocks Delete on a standard page and offers it on the others", async () => {
    installCatalogue(CATALOGUE, "en");
    stubCatalogue();
    render(() => <WorkspacesSection />);

    const locked = await screen.findAllByRole("button", {
      name: "A standard page cannot be deleted. Use Reset to restore its declaration.",
    });
    expect(locked).toHaveLength(2);
    expect(locked.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);

    const removable = screen.getAllByRole("button", { name: "Delete operations" });
    expect(removable).toHaveLength(2);
    expect(removable.every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  });

  it("offers only the form link to a role that cannot manage", async () => {
    installCatalogue(CATALOGUE, "en");
    sessionState.roles = ["Desk User"];
    stubCatalogue();
    render(() => <WorkspacesSection />);

    expect(
      await screen.findAllByRole("link", { name: "Edit build in the Workspace form" }),
    ).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Reset build from its declaration" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete operations" })).toBeNull();
  });
});
