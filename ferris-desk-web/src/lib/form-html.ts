/**
 * HTML handling for the two rich text fieldtypes.
 *
 * `Text Editor` stores HTML and `Markdown Editor` stores Markdown source. The
 * Desk renders both with vendored libraries (Quill / marked) in the Leptos
 * build; this module is the dependency-free slice: a strict allow-list scrub
 * for stored HTML, plus a small Markdown preview that never lets raw HTML
 * through.
 *
 * `HTML` *fields* are metadata-authored blocks and deliberately bypass this
 * (see `field_renderer.rs`): the metadata is written by someone who may already
 * change the form, so its markup is trusted. A document body is data, and data
 * is scrubbed.
 */

const BLOCKED = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "svg",
  "math",
]);

const ALLOWED_TAGS = new Set([
  "a",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "del",
  "p",
  "br",
  "hr",
  "span",
  "div",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "img",
]);

const ALLOWED_ATTRS = new Set([
  "href",
  "title",
  "alt",
  "src",
  "class",
  "colspan",
  "rowspan",
  "width",
  "height",
]);

/** Escape text so it can be interpolated into HTML without executing. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Scrub a stored HTML value down to text-level markup.
 *
 * Uses the browser's parser (so a malformed fragment cannot smuggle a tag past
 * a regex) and drops every attribute that is not in the allow-list — event
 * handlers, `style`, `srcdoc` and `javascript:` URLs included. When there is no
 * `DOMParser` (the unit tests run in Node), the value is escaped instead of
 * passed through.
 */
export function sanitizeHtml(html: string): string {
  if (typeof DOMParser === "undefined") {
    return escapeHtml(html);
  }
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const body = parsed.body;
  scrub(body);
  return body.innerHTML;
}

function scrub(root: ParentNode): void {
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (BLOCKED.has(tag)) {
      element.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      // An unknown wrapper (a layout div from an editor, a custom element):
      // keep its text, drop the element itself.
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (!ALLOWED_ATTRS.has(name) || name.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if ((name === "href" || name === "src") && !safeUrl(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
    if (tag === "a" && element.getAttribute("href") !== null) {
      element.setAttribute("rel", "noopener noreferrer");
      element.setAttribute("target", "_blank");
    }
  }
}

function safeUrl(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  return (
    value.startsWith("http://") ||
    value.startsWith("https://") ||
    value.startsWith("mailto:") ||
    value.startsWith("/") ||
    value.startsWith("#") ||
    value.startsWith("data:image/")
  );
}
