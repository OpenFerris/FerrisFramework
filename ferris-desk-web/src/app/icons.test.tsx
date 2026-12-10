// @vitest-environment jsdom
/**
 * The icon resolver. The contract an app relies on: any Lucide id resolves
 * without a code change, and a custom inline SVG is drawn instead of the
 * fallback circle.
 */

import { render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";

import { Icon, iconFor, isIcon } from "./icons";

describe("icon resolution", () => {
  it("resolves a Lucide id outside the curated set", () => {
    expect(iconFor("thermometer-snowflake")).toBe("thermometer-snowflake");
    expect(iconFor("ThermometerSnowflake")).toBe("thermometer-snowflake");
    expect(iconFor("activity")).toBe("activity");
  });

  it("keeps the curated glyphs and their semantic aliases", () => {
    expect(iconFor("dashboard")).toBe("dashboard");
    expect(iconFor("refresh")).toBe("refresh");
    expect(iconFor("")).toBe("circle");
    expect(iconFor("definitely-not-an-icon")).toBe("circle");
  });

  it("treats an id, an SVG and a URL as drawable", () => {
    expect(isIcon("thermometer")).toBe(true);
    expect(isIcon('<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>')).toBe(true);
    expect(isIcon("https://example.com/a.svg")).toBe(true);
    expect(isIcon("nope-not-an-icon")).toBe(false);
    expect(isIcon("")).toBe(false);
  });
});

describe("<Icon>", () => {
  it("draws an arbitrary Lucide id as an svg", () => {
    const { container } = render(() => <Icon name="thermometer-snowflake" />);
    const svg = container.querySelector("svg");
    expect(svg).toBeTruthy();
    expect(svg?.getAttribute("data-lucide")).toBe("thermometer-snowflake");
  });

  it("draws a custom inline SVG, sanitised", () => {
    const { container } = render(() => (
      <Icon name={'<svg viewBox="0 0 24 24"><script>x</script><path d="M0 0h10"/></svg>'} />
    ));
    const span = container.querySelector('span[data-icon-name="custom"]');
    expect(span).toBeTruthy();
    expect(span?.innerHTML).toContain("<path");
    expect(span?.innerHTML).not.toContain("script");
  });

  it("draws an image URL as an img", () => {
    const { container } = render(() => <Icon name="https://example.com/a.svg" />);
    const img = container.querySelector('img[data-icon-name="custom"]');
    expect(img?.getAttribute("src")).toBe("https://example.com/a.svg");
  });
});
