// @vitest-environment jsdom
/**
 * The route a Desk install cannot resolve is still a screen: it has to name
 * the path that failed (so the user can fix the URL) and offer real next
 * steps. Those two facts are the contract; the layout is not asserted here.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";

import { installCatalogue } from "@/lib/translate";

import NotFound from "./NotFound";

/** The subset of the Core catalogue this screen reads. */
const CATALOGUE = {
  "views.common.not_found_title": "Nothing lives at {path}",
  "views.common.not_found_route_hint":
    "The Desk route is /desk/<module>/<doctype> for a list.",
  "views.common.open_doctype": "Open a DocType",
  "views.common.go_to_desk": "Go to the desk",
};

function renderNotFound(path: string) {
  const Router = createRouter({
    routes: [{ path: "*", component: NotFound }],
    history: memoryHistory(path),
  });
  return render(() => <Router>{(props) => props.children}</Router>);
}

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
});

describe("NotFound", () => {
  it("names the path nothing answered", () => {
    installCatalogue(CATALOGUE, "en");
    renderNotFound("/desk/Users/Nope");

    expect(screen.getByText("Nothing lives at /desk/Users/Nope")).toBeTruthy();
    expect(
      screen.getByText(
        "The Desk route is /desk/<module>/<doctype> for a list.",
      ),
    ).toBeTruthy();
  });

  it("offers the desk home and the browser's back as the two ways out", () => {
    installCatalogue(CATALOGUE, "en");
    renderNotFound("/kanban/Task");

    const open = screen.getByRole("link", { name: "Open a DocType" });
    const desk = screen.getByRole("link", { name: "Go to the desk" });

    expect(open.getAttribute("href")).toBe("/");
    expect(desk.getAttribute("href")).toBe("/desk");
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
});
