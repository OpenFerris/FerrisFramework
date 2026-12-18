import { describe, expect, it } from "vitest";

import {
  adoptServerPreferences,
  defaultDeskPreferences,
  mergeDeskPreferences,
  parseDeskPreferences,
} from "./desk-preferences";
import { SIDEBAR_PREFS_VERSION, type SidebarPrefs } from "./sidebar-prefs";

const sidebar: SidebarPrefs = {
  version: SIDEBAR_PREFS_VERSION,
  workspaces: {
    Desk: { order: ["b", "a"], hidden: ["c"], collapsed: ["group"] },
  },
};

const envelope = {
  theme: "dark",
  sidebar_preferences: sidebar,
  mobile_preferences: {
    bottom_nav: false,
    sidebar_drawer: false,
    form_sidebar: true,
    tabs: { global: ["desk", "Desk"], workspaces: { Desk: ["/desk/Task"] } },
  },
  view_preferences: { list: { page_size: 50 } },
  search_preferences: { recents: ["Task"] },
  tree_preferences: { expanded: ["Accounts"] },
};

describe("parseDeskPreferences", () => {
  it("decodes the full envelope", () => {
    expect(parseDeskPreferences(envelope)).toEqual(envelope);
  });

  it("rejects a body that is not an object", () => {
    expect(parseDeskPreferences(null)).toBeNull();
    expect(parseDeskPreferences("nope")).toBeNull();
    expect(parseDeskPreferences([])).toBeNull();
    expect(parseDeskPreferences(42)).toBeNull();
  });

  it("fills every missing key with its default", () => {
    const parsed = parseDeskPreferences({});
    expect(parsed).toEqual(defaultDeskPreferences());
    expect(parsed?.mobile_preferences).toEqual({
      bottom_nav: true,
      sidebar_drawer: true,
      form_sidebar: false,
      tabs: {},
    });
  });

  it("ignores an unknown sidebar version instead of guessing its shape", () => {
    const parsed = parseDeskPreferences({
      sidebar_preferences: { version: 99, workspaces: { Desk: { order: ["a"] } } },
    });
    expect(parsed?.sidebar_preferences).toEqual({
      version: SIDEBAR_PREFS_VERSION,
      workspaces: {},
    });
  });

  it("normalizes a malformed theme and non-object preference families", () => {
    const parsed = parseDeskPreferences({
      theme: "  dark  ",
      sidebar_preferences: [],
      mobile_preferences: "x",
      view_preferences: null,
      search_preferences: ["a"],
      tree_preferences: 3,
    });
    expect(parsed?.theme).toBe("dark");
    expect(parsed?.view_preferences).toEqual({});
    expect(parsed?.search_preferences).toEqual({});
    expect(parsed?.tree_preferences).toEqual({});
    expect(parsed?.mobile_preferences.bottom_nav).toBe(true);
  });

  it("decodes a partial mobile object with defaults for absent flags", () => {
    const parsed = parseDeskPreferences({ mobile_preferences: { bottom_nav: false } });
    expect(parsed?.mobile_preferences).toEqual({
      bottom_nav: false,
      sidebar_drawer: true,
      form_sidebar: false,
      tabs: {},
    });
  });
});

describe("mergeDeskPreferences", () => {
  it("replaces only the patched fields", () => {
    const base = defaultDeskPreferences("light");
    const merged = mergeDeskPreferences(base, { theme: "dark" });
    expect(merged.theme).toBe("dark");
    expect(merged.sidebar_preferences).toEqual(base.sidebar_preferences);
    expect(merged.mobile_preferences).toEqual(base.mobile_preferences);
  });

  it("merges object fields one level deep", () => {
    const base = defaultDeskPreferences("light");
    const merged = mergeDeskPreferences(base, {
      view_preferences: { list: { page_size: 20 } },
    });
    expect(merged.view_preferences).toEqual({ list: { page_size: 20 } });
  });

  it("keeps the base value when a key is absent from the patch", () => {
    const base = {
      ...defaultDeskPreferences("light"),
      view_preferences: { keep: true },
      sidebar_preferences: sidebar,
    };
    const merged = mergeDeskPreferences(base, { mobile_preferences: base.mobile_preferences });
    expect(merged.view_preferences).toEqual({ keep: true });
    expect(merged.sidebar_preferences).toEqual(sidebar);
  });
});

describe("adoptServerPreferences", () => {
  it("keeps the painted theme when the account never chose one", () => {
    const server = { ...defaultDeskPreferences(""), theme: "" };
    const cached = defaultDeskPreferences("dark");
    expect(adoptServerPreferences(server, cached).theme).toBe("dark");
  });

  it("takes the server theme when it is present", () => {
    const server = defaultDeskPreferences("light");
    const cached = defaultDeskPreferences("dark");
    expect(adoptServerPreferences(server, cached).theme).toBe("light");
  });

  it("always follows the server's object fields, even when empty", () => {
    const server = parseDeskPreferences({ theme: "light" });
    expect(server).not.toBeNull();
    if (server === null) {
      return;
    }
    const cached = {
      ...defaultDeskPreferences("light"),
      sidebar_preferences: sidebar,
      mobile_preferences: {
        bottom_nav: false,
        sidebar_drawer: false,
        form_sidebar: true,
        tabs: {},
      },
    };
    const adopted = adoptServerPreferences(server, cached);
    expect(adopted.sidebar_preferences).toEqual({
      version: SIDEBAR_PREFS_VERSION,
      workspaces: {},
    });
    expect(adopted.mobile_preferences.bottom_nav).toBe(true);
  });
});
