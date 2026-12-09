// @vitest-environment jsdom
/**
 * The Desk select is a custom dropdown over a hidden option list. Selecting an
 * item must report the value and close the popup; a popup that stays open
 * swallows the next click and strands a dialog's footer.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";

import { Select } from "./input";

// jsdom ships no Web Animations API; the SDK asks for it when the popup leaves.
if (typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}
// The menu focuses the first item and asks it to scroll into view.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => {};
}

afterEach(() => cleanup());

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Select", () => {
  it("closes the popup and reports the chosen value", async () => {
    const changes: string[] = [];
    render(() => (
      <Select
        aria-label="Width"
        value="12"
        onChange={(event) => changes.push(event.currentTarget.value)}
      >
        <option value="6">6</option>
        <option value="12">12</option>
        <option value="24">24</option>
      </Select>
    ));
    await tick();

    const trigger = screen.getByLabelText("Width");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    await tick();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const option = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (element) => element.textContent?.trim() === "6",
    );
    expect(option).toBeTruthy();
    if (option === undefined) {
      return;
    }
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    await tick();

    expect(changes).toEqual(["6"]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});