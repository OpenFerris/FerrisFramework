/**
 * Custom icon SVGs.
 *
 * An app may name an icon two ways: a Lucide id (`thermometer`) or, when it
 * needs artwork the catalogue does not carry, a small inline SVG. The second
 * form is data from outside the Desk, so it goes through a strict allow-list
 * before it reaches the DOM: scripts, frames, foreign objects, animation,
 * external references, inline `style` and every event handler are dropped. The
 * result is re-serialised, never injected verbatim.
 *
 * The parser is the browser's own (`DOMParser`), so a malformed fragment cannot
 * smuggle an element past a regex. Without a DOM (the pure unit tests run in
 * Node) a custom SVG is refused and the caller falls back to the default glyph.
 */

/** Elements an icon may contain. Anything else is removed. */
const ALLOWED_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "mask",
  "pattern",
  "filter",
  "fegaussianblur",
  "feoffset",
  "feblend",
  "fecolormatrix",
  "femerge",
  "femergenode",
  "feflood",
  "fecomposite",
  "fecomponenttransfer",
  "fefunca",
  "fefuncr",
  "fefuncg",
  "fefuncb",
]);

/**
 * Attributes that never belong on an icon, even when the element is allowed.
 * Everything else is kept: SVG presentation attributes are numerous and a
 * deny-list keeps a legitimate gradient or transform working.
 */
const BLOCKED_ATTRS = new Set(["style", "srcdoc", "externalresourcesrequired"]);

/** Whether a string is inline SVG markup rather than an icon id. */
export function isSvgMarkup(value: string): boolean {
  const clean = value.trim();
  return /^<svg[\s/>]/i.test(clean) || /^<\?xml[\s\S]*?<svg[\s/>]/i.test(clean);
}

/** Whether a string is a data URL, an absolute URL or a root-relative asset. */
export function isIconUrl(value: string): boolean {
  return /^(data:image\/|https?:\/\/|\/\/|\/)/i.test(value.trim());
}

/** A colour an SVG may declare inline, safe to place in a CSS custom property. */
const INLINE_COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%/]+\))$/;

/**
 * Whether an SVG paints an **edge-to-edge plate** (a gradient-filled rect, the
 * usual brand-mark background) rather than line art on transparent ground.
 *
 * The distinction decides how the artwork meets the tile: a plate is treated as
 * the tile's surface and bled to its edges, while line art stays centered at the
 * tile's inner scale. A gradient paint is the signal for a plate; a plain
 * `fill="currentColor"` glyph never is.
 */
export function svgHasPlate(markup: string): boolean {
  return /fill\s*=\s*["']url\(/i.test(markup);
}

/**
 * The surface colour an SVG paints, for a caller that has to continue the
 * artwork outside its own box (a folder tab painted in the icon's colour).
 *
 * The search goes from the most "background-like" declaration to the least: a
 * gradient stop (the fill of a gradient-painted shape), then a solid `fill`,
 * then a `stroke`. `none`, `currentColor` and `url(#…)` are skipped because
 * they cannot become a CSS colour; nothing safe found means `undefined`, and the
 * caller keeps its own token.
 */
export function svgSurfaceColor(markup: string): string | undefined {
  const attributes = ["stop-color", "fill", "stroke"];
  for (const attribute of attributes) {
    const pattern = new RegExp(`${attribute}\\s*=\\s*["']([^"']+)["']`, "gi");
    for (const match of markup.matchAll(pattern)) {
      const value = (match[1] ?? "").trim();
      if (INLINE_COLOR.test(value)) {
        return value;
      }
    }
  }
  return undefined;
}

/**
 * Scrub an inline SVG down to safe, drawable markup and size it to its box.
 *
 * Returns `null` when the input is not a complete `<svg>` element, when the
 * parser rejects it, or when there is no DOM to parse with. The caller then
 * draws the default glyph instead of an empty icon.
 */
export function sanitizeSvg(markup: string): string | null {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return null;
  }
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
  const root = parsed.documentElement;
  if (root === null || root.nodeName.toLowerCase() !== "svg") {
    return null;
  }
  if (parsed.querySelector("parsererror") !== null) {
    return null;
  }
  scrub(root);
  // The Desk sizes the wrapper; the glyph fills it. A custom `viewBox` still
  // decides the internal aspect ratio.
  root.setAttribute("width", "100%");
  root.setAttribute("height", "100%");
  return new XMLSerializer().serializeToString(root);
}

function scrub(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    const tag = element.tagName.toLowerCase();
    if (!ALLOWED_ELEMENTS.has(tag)) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || BLOCKED_ATTRS.has(name)) {
        element.removeAttribute(attr.name);
        continue;
      }
      // A reference is only ever internal (`#gradient`, `#clip`). An external
      // href can load a document or run a `javascript:` URL.
      if ((name === "href" || name === "xlink:href") && !attr.value.trim().startsWith("#")) {
        element.removeAttribute(attr.name);
      }
    }
  }
}