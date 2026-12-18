import { describe, expect, it, vi } from "vitest";

import { invalidateLocalePolicy, loadLocalePolicy } from "./locale";
import {
  ensureCatalogue,
  installCatalogue,
  interpolate,
  resetCatalogue,
  translate,
} from "./translate";

describe("ensureCatalogue", () => {
  it("drops a failed promise so the session's retry fetches again", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", async () => {
      requests += 1;
      return new Response("{}", { status: 500 });
    });
    try {
      await ensureCatalogue();
      const afterFirst = requests;
      await ensureCatalogue();
      // The failed promise was not cached: the retry asks the policy (and the
      // catalogue endpoint) again instead of reusing the failure.
      expect(afterFirst).toBeGreaterThan(0);
      expect(requests).toBeGreaterThan(afterFirst);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads /api/i18n once when the catalogue and the policy share a boot", async () => {
    invalidateLocalePolicy();
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const path = String(input);
      paths.push(path);
      if (path === "/api/i18n") {
        return new Response(JSON.stringify({ default: "en", supported: ["en"] }), {
          status: 200,
        });
      }
      if (path.startsWith("/api/i18n/")) {
        return new Response(JSON.stringify({ "app.title": "Desk" }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });
    try {
      await Promise.all([ensureCatalogue(), loadLocalePolicy()]);
      expect(paths.filter((path) => path === "/api/i18n")).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      invalidateLocalePolicy();
    }
  });

  it("resetCatalogue forgets the locale policy so the retry re-reads it", async () => {
    invalidateLocalePolicy();
    let requests = 0;
    vi.stubGlobal("fetch", async () => {
      requests += 1;
      return new Response(JSON.stringify({ default: "en", supported: ["en"] }), {
        status: 200,
      });
    });
    try {
      await loadLocalePolicy();
      expect(requests).toBe(1);
      resetCatalogue();
      await loadLocalePolicy();
      expect(requests).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      invalidateLocalePolicy();
    }
  });
});

describe("interpolate", () => {
  it("replaces named placeholders", () => {
    expect(interpolate("Hello {name}, you have {count}", [["name", "Ada"], ["count", "2"]])).toBe(
      "Hello Ada, you have 2",
    );
  });

  it("accepts positional placeholders in order", () => {
    expect(interpolate("The {0} belongs to {1}", [["field", "title"], ["owner", "Ada"]])).toBe(
      "The title belongs to Ada",
    );
  });

  it("leaves unknown braces alone", () => {
    expect(interpolate("literal {braces}", [])).toBe("literal {braces}");
  });
});

describe("translate", () => {
  it("returns the key when the catalogue has no entry", () => {
    installCatalogue({});
    expect(translate({ key: "components.form.save", args: [] })).toBe("components.form.save");
  });

  it("reads the installed catalogue and its arguments", () => {
    installCatalogue({
      "components.form.validation.summary": "Check {fields}",
    });
    expect(
      translate({
        key: "components.form.validation.summary",
        args: [["fields", "Title, Status"]],
      }),
    ).toBe("Check Title, Status");
  });

  it("returns an empty string for no message", () => {
    expect(translate(null)).toBe("");
    expect(translate(undefined)).toBe("");
  });
});
