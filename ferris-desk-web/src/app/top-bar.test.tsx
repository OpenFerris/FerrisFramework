// @vitest-environment jsdom
/**
 * The account shortcut and its bell are the desk-home bar's, not the whole
 * `/desk/*` chrome: a list, a form, a workspace page or the console keeps them
 * in the rail, where they are already available. This file pins that boundary.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SITE_SETTINGS, type WebUser } from "./types";
import { installCatalogue } from "@/lib/translate";

vi.mock("./session", () => ({
  useSession: () => ({ signOut: vi.fn() }),
}));

import { TopBar } from "./top-bar";

const CATALOGUE = {
  "desk.topbar.user_menu": "Open user menu",
  "desk.topbar.home": "Home",
  "desk.notifications.title": "Notifications",
  "desk.notifications.label_unread": "{count} unread",
};

const USER: WebUser = {
  id: "admin@local",
  email: "admin@local",
  full_name: "Admin",
  username: "admin",
  roles: ["System Manager"],
  user_type: "system_user",
  language: "en",
};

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
      site={DEFAULT_SITE_SETTINGS}
      crumbs={[]}
      unread={0}
      onOpenNotifications={() => undefined}
      onOpenTheme={() => undefined}
      notificationsOpen={false}
    />
  );
}

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
});

describe("TopBar account actions", () => {
  it("offers the account menu and the bell on the desk grid", () => {
    installCatalogue(CATALOGUE, "en");
    renderBar("/desk");

    expect(screen.getByLabelText("Open user menu")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
  });

  it("keeps them out of every other desk route", () => {
    installCatalogue(CATALOGUE, "en");
    renderBar("/desk/Users/User");

    expect(screen.queryByLabelText("Open user menu")).toBeNull();
    expect(screen.queryByRole("button", { name: "Notifications" })).toBeNull();
  });
});
