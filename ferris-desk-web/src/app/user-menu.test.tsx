// @vitest-environment jsdom
/**
 * The account menu is not a language editor: the locale lives on the `User`
 * record, so the menu keeps the profile row (which opens that form) and no
 * second control that could disagree with it.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";

import type { WebUser } from "./types";

vi.mock("./session", () => ({
  useSession: () => ({ signOut: vi.fn() }),
}));

import { UserMenu } from "./user-menu";

/** jsdom ships no `scrollIntoView`; the menu focuses its first item. */
const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

afterAll(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

const CATALOGUE = {
  "desk.topbar.user_menu": "Open user menu",
  "desk.user_menu.profile": "My profile",
  "nav.settings": "Settings",
  "desk.theme.change": "Change theme",
  "nav.logout": "Sign out",
  "desk.language.label": "Language",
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

function renderMenu(): void {
  const Router = createRouter({
    routes: [
      {
        path: "*",
        component: () => (
          <UserMenu user={USER} workspaces={[]} onOpenTheme={() => undefined} />
        ),
      },
    ],
    history: memoryHistory("/desk"),
  });
  render(() => <Router>{(props) => props.children}</Router>);
}

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
});

describe("UserMenu", () => {
  it("keeps the profile row and no language selector", async () => {
    installCatalogue(CATALOGUE, "en");
    renderMenu();

    fireEvent.keyDown(screen.getByLabelText("Open user menu"), { key: "ArrowDown" });

    expect(await screen.findByText("My profile")).toBeTruthy();
    expect(screen.queryByLabelText("Language")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
