/**
 * The local-route rule behind "View on site": a stored CMS route becomes an
 * `href` only when it is a same-origin rooted path.
 */

import { describe, expect, it } from "vitest";

import { siteRoute } from "./website";

describe("siteRoute", () => {
  it("keeps only same-origin rooted paths for an href", () => {
    expect(siteRoute("/contact")).toBe("/contact");
    expect(siteRoute(" /contact ")).toBe("/contact");
    expect(siteRoute("contact")).toBeNull();
    expect(siteRoute("//evil.example")).toBeNull();
    expect(siteRoute("https://evil.example")).toBeNull();
    expect(siteRoute("/\\evil")).toBeNull();
    expect(siteRoute("")).toBeNull();
    expect(siteRoute(null)).toBeNull();
    expect(siteRoute(undefined)).toBeNull();
  });
});
