// @vitest-environment jsdom
/**
 * A quick row is edited in place: picking an operator must not be undone by
 * the sync effect before the value is typed (an empty value is not an applied
 * filter yet).
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ListMetaField } from "@/lib/list-meta";
import type { ListFilter } from "@/types/bridge";

import { QuickFilters } from "./QuickFilters";

beforeAll(() => {
  // The row menu focuses its first item on open; jsdom implements no scrolling
  // and no Web Animations, which the popup's presence checks call.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.getAnimations = (() => []) as typeof Element.prototype.getAnimations;
});

afterEach(() => {
  cleanup();
});

const estado: ListMetaField = {
  fieldname: "estado",
  label: "Estado",
  fieldtype: "Select",
  options: "abierta\ncerrada",
  inListView: true,
  inStandardFilter: true,
};

describe("QuickFilters", () => {
  it("keeps the operator the user picked while the value is empty", async () => {
    const [filters, setFilters] = createSignal<ListFilter[]>([]);
    const onChange = vi.fn(setFilters);
    render(() => (
      <QuickFilters fields={[estado]} filters={filters()} onChange={onChange} />
    ));

    fireEvent.click(screen.getByRole("button", { name: "Filter type: Equals" }));
    const label = await screen.findByText("Is one of");
    const item = label.closest('[role="menuitem"]');
    expect(item).toBeTruthy();
    fireEvent.click(item as Element);

    // The applied set is still empty (there is no value yet), but the row must
    // keep the operator instead of snapping back to the default.
    expect(onChange).toHaveBeenCalled();
    expect(filters()).toEqual([]);
    expect(await screen.findByTitle("Is one of")).toBeTruthy();
  });
});
