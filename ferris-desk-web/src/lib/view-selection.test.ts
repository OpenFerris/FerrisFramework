// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { lastViewKey, rememberedView, rememberView } from "./view-selection";

beforeEach(() => {
  window.localStorage.clear();
});

describe("last opened collection view", () => {
  it("keys the preference by DocType inside the ferris.view namespace", () => {
    expect(lastViewKey("Work Part")).toBe("ferris.view.last_view.Work%20Part");
  });

  it("reads a remembered view and ignores absent or malformed values", () => {
    const key = lastViewKey("Work Part");
    expect(rememberedView({ [key]: "calendar" }, "Work Part")).toBe("calendar");
    expect(rememberedView({}, "Work Part")).toBeNull();
    expect(rememberedView({ [key]: "timeline" }, "Work Part")).toBeNull();
    expect(rememberedView({ [key]: 7 }, "Work Part")).toBeNull();
  });

  it("persists the view so the index resolves it on the next visit", () => {
    rememberView("Work Part", "calendar");
    expect(window.localStorage.getItem(lastViewKey("Work Part"))).toBe("calendar");
    rememberView("Work Part", "list");
    expect(window.localStorage.getItem(lastViewKey("Work Part"))).toBe("list");
    rememberView("  ", "calendar");
    expect(window.localStorage.length).toBe(1);
  });
});
