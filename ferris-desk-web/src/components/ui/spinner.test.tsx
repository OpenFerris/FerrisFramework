// @vitest-environment jsdom
/**
 * `Spinner` is a status region, not decoration: an assistive technology only
 * sees the accessible name, and that name must come from the shared catalogue
 * (never a second English literal in the component).
 */

import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";

import { installCatalogue } from "@/lib/translate";

import { Spinner } from "./spinner";

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
});

describe("Spinner", () => {
  it("takes its accessible name from the catalogue", () => {
    installCatalogue({ "ui.spinner.loading": "Cargando" }, "es");
    render(() => <Spinner />);

    const status = screen.getByRole("status", { name: "Cargando" });
    expect(status.getAttribute("data-slot")).toBe("spinner");
  });

  it("follows a catalogue that arrives after the first paint", async () => {
    installCatalogue({}, "en");
    render(() => <Spinner />);
    // The catalogue is empty, so the accessible name is the raw key rather
    // than an invented English fallback.
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe(
      "ui.spinner.loading",
    );

    installCatalogue({ "ui.spinner.loading": "Loading" }, "en");
    // Solid 2 schedules render effects; the label updates on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });

  it("lets the caller label a specific wait", () => {
    installCatalogue({ "ui.spinner.loading": "Loading" }, "en");
    render(() => <Spinner aria-label="Saving the document" />);

    expect(
      screen.getByRole("status", { name: "Saving the document" }),
    ).toBeTruthy();
  });
});
