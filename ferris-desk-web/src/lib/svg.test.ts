// @vitest-environment jsdom
/**
 * The custom-icon SVG scrubber. An inline SVG is data from an app, so the test
 * proves the allow-list drops the dangerous parts and keeps a drawable glyph.
 */

import { describe, expect, it } from "vitest";

import { isIconUrl, isSvgMarkup, sanitizeSvg, svgHasPlate, svgSurfaceColor } from "./svg";

describe("isSvgMarkup / isIconUrl", () => {
  it("recognises inline SVG, an XML prologue and asset URLs", () => {
    expect(isSvgMarkup('<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>')).toBe(true);
    expect(isSvgMarkup('<?xml version="1.0"?><svg/>')).toBe(true);
    expect(isSvgMarkup("thermometer")).toBe(false);
    expect(isIconUrl("https://example.com/a.svg")).toBe(true);
    expect(isIconUrl("data:image/svg+xml,<svg/>")).toBe(true);
    expect(isIconUrl("/static/icons/a.svg")).toBe(true);
    expect(isIconUrl("thermometer")).toBe(false);
  });
});

describe("sanitizeSvg", () => {
  it("keeps the glyph and sizes it to its box", () => {
    const clean = sanitizeSvg(
      '<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="currentColor"/></svg>',
    );
    expect(clean).not.toBeNull();
    expect(clean).toContain("<path");
    expect(clean).toContain('d="M0 0h24v24H0z"');
    expect(clean).toContain('width="100%"');
    expect(clean).toContain('height="100%"');
  });

  it("strips scripts, event handlers, foreign content and styles", () => {
    const dirty =
      '<svg viewBox="0 0 24 24" onload="alert(1)" style="background:url(x)">' +
      "<script>alert(1)</script>" +
      "<foreignObject><body>x</body></foreignObject>" +
      '<path d="M0 0h24v24H0z"/>' +
      "</svg>";
    const clean = sanitizeSvg(dirty);
    expect(clean).not.toBeNull();
    expect(clean).toContain("<path");
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("style=");
  });

  it("drops an external href but keeps an internal reference", () => {
    const clean = sanitizeSvg(
      '<svg><use href="https://evil.example/x"/><use href="#glyph"/></svg>',
    );
    expect(clean).not.toBeNull();
    expect(clean).not.toContain("https://evil.example");
    expect(clean).toContain("#glyph");
  });

  it("refuses a value that is not a complete SVG", () => {
    expect(sanitizeSvg("not an svg")).toBeNull();
  });
});

describe("svgSurfaceColor / svgHasPlate", () => {
  const plaque =
    '<svg viewBox="0 0 64 64"><defs><linearGradient id="m"><stop stop-color="#2dd4bf"/>' +
    '<stop offset="1" stop-color="#115e59"/></linearGradient></defs>' +
    '<rect width="56" height="56" fill="url(#m)"/><path d="M0 0h10" fill="#f0fdfa"/></svg>';

  it("reads the plate colour from the gradient, not the glyph fill", () => {
    expect(svgSurfaceColor(plaque)).toBe("#2dd4bf");
  });

  it("skips values that cannot become a CSS colour", () => {
    expect(svgSurfaceColor('<svg><rect fill="url(#x)"/><path fill="none"/></svg>')).toBeUndefined();
    expect(svgSurfaceColor('<svg><path fill="currentColor"/></svg>')).toBeUndefined();
    expect(svgSurfaceColor('<svg><path fill="rgb(20 30 40)"/></svg>')).toBe("rgb(20 30 40)");
  });

  it("only calls a gradient-painted SVG a plate", () => {
    expect(svgHasPlate(plaque)).toBe(true);
    expect(svgHasPlate('<svg><path d="M0 0h10" fill="currentColor"/></svg>')).toBe(false);
  });
});
