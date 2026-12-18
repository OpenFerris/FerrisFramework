// @vitest-environment jsdom
/**
 * One section box is shared by the document form and the widget settings
 * panel. A collapsible section is a real disclosure button: `aria-expanded`
 * tracks the local state and the body is hidden from the accessibility tree,
 * never merely styled away.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";

import type { FormSection } from "@/types/bridge";

import { SectionCard } from "./SectionCard";

afterEach(cleanup);

function section(overrides: Partial<FormSection> = {}): FormSection {
  return {
    tab: "",
    heading: "Datos",
    cols: 2,
    collapsible: false,
    collapsed: false,
    items: [],
    ...overrides,
  };
}

describe("SectionCard", () => {
  it("toggles a collapsible section and keeps aria in sync", async () => {
    render(() => (
      <SectionCard section={section({ collapsible: true, collapsed: true })} entries={1}>
        <span>Campo</span>
      </SectionCard>
    ));

    const button = screen.getByRole("button", { name: "Datos" });
    const bodyId = button.getAttribute("aria-controls");
    expect(bodyId).toBeTruthy();
    const body = document.getElementById(bodyId!);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(body?.hasAttribute("hidden")).toBe(true);

    fireEvent.click(button);
    // Solid 2 schedules render effects; the disclosure updates on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(body?.hasAttribute("hidden")).toBe(false);
    expect(screen.getByText("Campo")).toBeTruthy();
  });

  it("renders a plain heading when the section is not collapsible", () => {
    render(() => (
      <SectionCard section={section()} entries={1} variant="plain">
        <span>Campo</span>
      </SectionCard>
    ));

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading", { name: "Datos" })).toBeTruthy();
  });
});
