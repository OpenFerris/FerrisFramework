import { describe, expect, it, vi } from "vitest";

import { ensureCatalogue, installCatalogue, interpolate, translate } from "./translate";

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
      // The failed promise was not cached: the retry asks the two endpoints
      // (`/api/i18n` and the catalogue) again instead of reusing the failure.
      expect(afterFirst).toBeGreaterThan(0);
      expect(requests).toBeGreaterThan(afterFirst);
    } finally {
      vi.unstubAllGlobals();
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
