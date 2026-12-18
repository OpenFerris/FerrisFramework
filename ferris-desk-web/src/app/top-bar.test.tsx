// @vitest-environment jsdom
/**
 * The shell bar's account shortcuts and the global action group.
 *
 * The account menu and its bell are the desk-home bar's, not the whole
 * `/desk/*` chrome: a list, a form, a workspace page or the console keeps them
 * in the rail, where they are already available. Global actions are the
 * opposite — the install's rows belong to the shell, so every route offers them
 * in the "⋯" group and runs them through the one action runner.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";

const mocks = vi.hoisted(() => {
  const user = {
    id: "admin@local",
    email: "admin@local",
    full_name: "Admin",
    username: "admin",
    roles: ["System Manager"],
    user_type: "system_user",
    language: "en",
  };
  return {
    user,
    session: { status: "authenticated", user: user as typeof user | null },
    form: { current: null as unknown },
    run: vi.fn(),
    available: vi.fn(() => true),
    busy: new Set<string>(),
    apiGet: vi.fn(),
    loadDesk: vi.fn(),
  };
});

vi.mock("./session", () => ({
  useSession: () => ({
    status: () => mocks.session.status,
    user: () => mocks.session.user,
    signOut: vi.fn(),
  }),
}));

vi.mock("@/lib/action-runner", () => ({
  useActionRunner: () => ({
    run: mocks.run,
    submit: vi.fn(),
    isBusy: (name: string) => mocks.busy.has(name),
    dialog: () => null,
    closeDialog: vi.fn(),
    available: mocks.available,
  }),
}));

vi.mock("@/lib/effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/effects")>();
  return { ...actual, apiGet: mocks.apiGet };
});

vi.mock("@/lib/wasm", () => ({
  loadDesk: mocks.loadDesk,
  evaluateRule: () => true,
}));

vi.mock("@/components/form/form-bar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/form/form-bar")>();
  return {
    ...actual,
    useFormBar: () => ({
      state: () => mocks.form.current as import("@/components/form/form-bar").FormBarState | null,
      publish: () => undefined,
    }),
  };
});

import { invalidateGlobalActions } from "./global-actions";
import { TopBar } from "./top-bar";
import { DEFAULT_SITE_SETTINGS, type WebUser } from "./types";

// jsdom has neither API; the Solid UI menu scrolls the highlighted row into
// view and waits for its closing animation. Both are inert in a test DOM.
Element.prototype.scrollIntoView = () => undefined;
Element.prototype.getAnimations = () => [];

const CATALOGUE = {
  "desk.nav.search": "Search",
  "desk.topbar.user_menu": "Open user menu",
  "desk.topbar.home": "Home",
  "desk.notifications.title": "Notifications",
  "desk.notifications.label_unread": "{count} unread",
  "desk.topbar.more_actions": "More actions",
  "ui.spinner.loading": "Loading",
};

const USER: WebUser = mocks.user;

const apiGet = vi.mocked(mocks.apiGet);

function renderBar(pathname: string): void {
  const Router = createRouter({
    routes: [{ path: "*", component: () => bar() }],
    history: memoryHistory(pathname),
  });
  render(() => <Router>{(props) => props.children}</Router>);
}

function bar() {
  return (
    <TopBar
      user={USER}
      workspaces={[]}
      activeWorkspace={null}
      site={DEFAULT_SITE_SETTINGS}
      crumbs={[]}
      unread={0}
      onOpenNotifications={() => undefined}
      onOpenTheme={() => undefined}
      onOpenSearch={() => undefined}
      onOpenProfile={() => undefined}
      onBack={() => undefined}
      onToggleSidebar={() => undefined}
      notificationsOpen={false}
      profileOpen={false}
    />
  );
}

function globalRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "nightly",
    label: "Run nightly job",
    action: "ops.nightly",
    action_type: "Server Action",
    context: "Global",
    target: "None",
    placement: "Menu",
    group: "",
    order: 0,
    ...overrides,
  };
}

async function openMenu(): Promise<HTMLElement> {
  const trigger = await screen.findByRole("button", { name: "More actions" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return trigger;
}

/**
 * The SDK menu ports its content and marks it `popover`, which jsdom computes
 * as not-rendered even while `data-open` is set; `hidden: true` reads the same
 * tree a browser would paint.
 */
function menuItem(name: RegExp): HTMLElement {
  return screen.getByRole("menuitem", { name, hidden: true });
}

async function findMenuItem(name: RegExp): Promise<HTMLElement> {
  return screen.findByRole("menuitem", { name, hidden: true });
}

beforeEach(() => {
  invalidateGlobalActions();
  installCatalogue(CATALOGUE, "en");
  mocks.session.status = "authenticated";
  mocks.session.user = mocks.user;
  mocks.form.current = null;
  mocks.busy.clear();
  mocks.run.mockReset();
  mocks.available.mockReset();
  mocks.available.mockReturnValue(true);
  apiGet.mockReset();
  apiGet.mockResolvedValue({ ok: true, status: 200, body: { actions: [] } });
  mocks.loadDesk.mockReset();
  mocks.loadDesk.mockResolvedValue({ ok: false });
});

afterEach(() => {
  cleanup();
  invalidateGlobalActions();
  installCatalogue({}, "en");
});

describe("TopBar account actions", () => {
  it("offers the account menu and the bell on the desk grid", () => {
    renderBar("/desk");

    expect(screen.getAllByLabelText("Open user menu").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Notifications" }).length).toBeGreaterThan(0);
  });

  it("keeps the phone's account cluster on every desk route", () => {
    renderBar("/desk/Users/User");

    // The mobile bar owns search, the bell and the avatar on every route; the
    // desktop rail keeps its own copies, so both labels stay reachable here.
    expect(screen.getByLabelText("Search")).toBeTruthy();
    expect(screen.getByLabelText("Open user menu")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
  });
});

describe("TopBar global actions", () => {
  it("offers the global group on a route that publishes no bar", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [globalRow()] },
    });

    renderBar("/desk/Users/User");
    await openMenu();

    expect(await findMenuItem(/Run nightly job/)).toBeTruthy();
  });

  it("runs a global row through the runner with the global surface", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [globalRow()] },
    });

    renderBar("/desk/Users/User");
    await openMenu();
    fireEvent.click(await findMenuItem(/Run nightly job/));

    expect(mocks.run).toHaveBeenCalledTimes(1);
    const [action, surface] = mocks.run.mock.calls[0] as [
      { name: string },
      {
        kind: string;
        doc: unknown;
        facts: { page: string; selectionCount: number };
      },
    ];
    expect(action.name).toBe("nightly");
    expect(surface.kind).toBe("global");
    expect(surface.facts.page).toBe("global");
    expect(surface.facts.selectionCount).toBe(0);
    expect(surface.doc).toEqual({});
  });

  it("paints a global toolbar row as a labelled button", async () => {
    apiGet.mockResolvedValue({
      ok: true,
      status: 200,
      body: { actions: [globalRow({ placement: "Toolbar", label: "Reindex" })] },
    });

    renderBar("/desk/Users/User");

    expect(await screen.findByRole("button", { name: "Reindex" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("paints the icon, description, shortcut and busy state of a row", async () => {
    mocks.form.current = {
      status: null,
      saving: false,
      primary: null,
      groups: [
        {
          items: [
            {
              label: "Reindex",
              icon: "refresh",
              description: "Rebuild the search index",
              shortcut: "⌘R",
              run: vi.fn(),
            },
            { label: "Nightly", busy: true, run: vi.fn() },
          ],
        },
      ],
      buttons: [{ label: "Save", icon: "save", busy: true, run: vi.fn() }],
    };

    renderBar("/desk/Users/User");

    const save = screen.getByRole("button", { name: "Save" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(save.getAttribute("aria-busy")).toBe("true");
    expect(save.querySelector('[data-slot="spinner"]')).toBeTruthy();

    await openMenu();
    const reindex = menuItem(/Reindex/);
    expect(reindex.querySelector('[data-lucide="refresh"]')).toBeTruthy();
    expect(reindex.textContent).toContain("Rebuild the search index");
    expect(reindex.textContent).toContain("⌘R");

    const nightly = menuItem(/Nightly/);
    expect(nightly.getAttribute("aria-busy")).toBe("true");
    expect(nightly.querySelector('[data-slot="spinner"]')).toBeTruthy();
  });

  it("paints the actions menu to the left of the primary action", () => {
    mocks.form.current = {
      status: null,
      saving: false,
      primary: { label: "Submit", disabled: false, run: vi.fn() },
      groups: [{ items: [{ label: "Tools", run: vi.fn() }] }],
    };

    renderBar("/desk/Users/User");

    const primary = screen.getByRole("button", { name: "Submit" });
    const menu = screen.getByRole("button", { name: "More actions" });
    expect(
      menu.compareDocumentPosition(primary) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("TopBar phone route row", () => {
  const routeRow = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(".ferris-topbar.border-b");

  it("drops the route row on phones when the view contributes nothing", async () => {
    renderBar("/desk/workspace/ops");

    await waitFor(() => expect(routeRow()).toBeTruthy());
    expect(routeRow()?.classList.contains("max-md:hidden")).toBe(true);
  });

  it("keeps the route row when an action is present", async () => {
    mocks.form.current = {
      status: null,
      saving: false,
      primary: { label: "Edit", disabled: false, run: vi.fn() },
      groups: [],
      actions: [],
      buttons: [],
    };

    renderBar("/desk/workspace/ops");

    await waitFor(() => expect(routeRow()).toBeTruthy());
    expect(routeRow()?.classList.contains("max-md:hidden")).toBe(false);
  });

  it("keeps the route row for a full-screen chrome title", async () => {
    mocks.form.current = {
      status: null,
      saving: false,
      primary: null,
      groups: [],
      actions: [],
      buttons: [],
      chrome: { fullscreen: true, title: "Ops" },
    };

    renderBar("/desk/workspace/ops");

    await waitFor(() => expect(routeRow()).toBeTruthy());
    expect(routeRow()?.classList.contains("max-md:hidden")).toBe(false);
  });

  it("drops an empty full-screen row when it has no title or surviving action", async () => {
    mocks.form.current = {
      status: null,
      saving: false,
      primary: { label: "Hidden in full screen", disabled: false, run: vi.fn() },
      groups: [{ items: [{ label: "Hidden too", run: vi.fn() }] }],
      actions: [],
      buttons: [],
      chrome: { fullscreen: true, title: null },
    };

    renderBar("/desk/workspace/ops");

    await waitFor(() => expect(routeRow()).toBeTruthy());
    expect(routeRow()?.classList.contains("max-md:hidden")).toBe(true);
  });
});
