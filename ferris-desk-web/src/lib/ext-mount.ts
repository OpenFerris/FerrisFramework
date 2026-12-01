/**
 * DOM mounting for the app-declared whole document view (`form.view`) and the
 * small helpers the widget/page hosts share.
 *
 * Everything here is the Solid counterpart of `ferris-web/src/ext/mount.rs`:
 *
 * - the anchor gets an **open** shadow root; plugin elements live in a
 *   `[data-ferris-mount]` container so a re-mount never wipes the styles;
 * - the declaring app's CSS is adopted into that root (scoped, never global);
 * - the element is created with `document.createElement(tag)` — never JSX — so
 *   the browser upgrades the custom element as soon as its definition lands;
 * - `data-*` attributes are the one-way prop channel (`data-props` is a JSON
 *   array of pairs, `$field` values projected from the document).
 *
 * The exported pure helpers ([`componentTag`], [`resolveProps`],
 * [`doctypeMatches`]) are what the unit tests drive; the DOM functions are
 * browser-only.
 */

import {
  doctypeMatches,
  type UiExtension,
} from "@/components/dashboard/model";
import { tOr } from "@/app/text";
import { releaseShadowStyles, sameOriginPath } from "./ext-assets";

export { doctypeMatches };

/** The one whole-view declaration: mounted instead of the metadata form. */
export const SLOT_FORM_VIEW = "form.view";

/**
 * `"invoice-actions"` → `"ferris-invoice-actions"`. Lowercased; every
 * non-alphanumeric character becomes `-`, which keeps the tag in the reserved
 * `ferris-` namespace and guarantees the hyphen a custom element needs.
 */
export function componentTag(component: string): string {
  const cleaned = component.toLowerCase().replace(/[^a-z0-9]/g, "-");
  return `ferris-${cleaned}`;
}

/**
 * Resolve a declaration's props against a row document: a value written
 * `"$field"` projects `field` (JSON-typed; `null` when absent); every other
 * value is sent verbatim as a string.
 */
export function resolveProps(
  props: ReadonlyArray<readonly [string, string]>,
  row?: unknown,
): Array<[string, unknown]> {
  return props.map(([name, value]) => {
    if (value.startsWith("$")) {
      const field = value.slice(1);
      const projected =
        row !== null && typeof row === "object"
          ? (row as Record<string, unknown>)[field]
          : undefined;
      return [name, projected ?? null];
    }
    return [name, value];
  });
}

/** The `data-props` payload, or `undefined` when there is nothing to send. */
export function propsJson(
  props: ReadonlyArray<readonly [string, string]>,
  row?: unknown,
): string | undefined {
  if (props.length === 0) {
    return undefined;
  }
  try {
    return JSON.stringify(resolveProps(props, row));
  } catch {
    return undefined;
  }
}

/* -------------------------------------------------------------------------- */
/* Shadow root plumbing                                                       */
/* -------------------------------------------------------------------------- */

/** The anchor's open shadow root, created once. */
export function shadowRootOf(anchor: HTMLElement): ShadowRoot | null {
  if (anchor.shadowRoot !== null) {
    return anchor.shadowRoot;
  }
  try {
    return anchor.attachShadow({ mode: "open" });
  } catch {
    return null;
  }
}

/** The child that holds the mounted elements (styles stay its siblings). */
export function mountContainer(shadow: ShadowRoot): HTMLElement {
  const existing = shadow.querySelector<HTMLElement>("[data-ferris-mount]");
  if (existing !== null) {
    return existing;
  }
  const container = document.createElement("div");
  container.dataset.ferrisMount = "";
  shadow.appendChild(container);
  return container;
}

function clear(container: Element): void {
  let child = container.firstChild;
  while (child !== null) {
    container.removeChild(child);
    child = container.firstChild;
  }
}

function setWhenPresent(element: Element, name: string, value: string | null | undefined): void {
  if (value !== null && value !== undefined && value !== "") {
    element.setAttribute(name, value);
  }
}

/* -------------------------------------------------------------------------- */
/* The form.view element                                                      */
/* -------------------------------------------------------------------------- */

export interface ExtensionElementOptions {
  /** Doctype the element is mounted for; stamped as `data-doctype`. */
  doctype?: string;
  /** Document whose fields a `$field` prop projects. */
  rowData?: unknown;
}

/**
 * Create the element one declaration asks for: a `ferris-*` custom element, or
 * a same-origin `<iframe>` for `component: "iframe"`. Used by the whole-view
 * (`form.view`) host so it never mounts `<ferris-iframe>` by mistake.
 */
export function createExtensionElement(
  extension: UiExtension,
  options: ExtensionElementOptions,
): Element | null {
  if (typeof document === "undefined") {
    return null;
  }
  return extension.component === "iframe"
    ? createIframeElement(extension, options)
    : createCustomElement(extension, options);
}

/** Upgrade a subtree, including elements already inside a shadow root. */
export function upgradeTree(root: Element): void {
  if (typeof customElements === "undefined") {
    return;
  }
  for (const element of [root, ...root.querySelectorAll("*")]) {
    try {
      customElements.upgrade(element);
    } catch {
      // A tag the app never defined stays an inert element; the caller keeps
      // the rest of its surface.
    }
  }
}

function createCustomElement(
  extension: UiExtension,
  options: ExtensionElementOptions,
): Element | null {
  let element: Element;
  try {
    element = document.createElement(componentTag(extension.component));
  } catch {
    return null;
  }
  stampExtensionAttributes(element, extension, options);
  return element;
}

/**
 * The `data-*` prop channel of a mounted element: the declaration's own slot
 * (`form.view`), the doctype it was mounted for, its label, component and the
 * projected props.
 */
function stampExtensionAttributes(
  element: Element,
  extension: UiExtension,
  options: ExtensionElementOptions,
): void {
  element.setAttribute("data-slot", extension.slot);
  setWhenPresent(element, "data-doctype", options.doctype);
  setWhenPresent(element, "data-label", extension.label);
  element.setAttribute("data-component", extension.component);
  const props = propsJson(extension.props, options.rowData);
  setWhenPresent(element, "data-props", props);
}

/**
 * The `component: "iframe"` escape hatch: a **same-origin** iframe, not a
 * `<ferris-iframe>`. Its declared props carry `src` (or `url`); only a
 * root-relative, traversal-free path is accepted. The element receives the
 * same `data-*` channel as a custom element plus a `title` for assistive tech,
 * and the remaining props stay available in `data-props`.
 *
 * A declaration without a valid `src` is not mounted as an error element; the
 * anchor keeps a labelled `data-error` node instead, so a bad declaration is
 * visible and diagnosable rather than a silent hole.
 */
function createIframeElement(
  extension: UiExtension,
  options: ExtensionElementOptions,
): Element | null {
  const source = extension.props.find(([name]) => name === "src" || name === "url")?.[1];
  const src = sameOriginPath(source);
  if (src === null) {
    const fallback = document.createElement("div");
    fallback.setAttribute("data-slot", extension.slot);
    fallback.setAttribute("data-component", "iframe");
    fallback.setAttribute("data-error", "iframe-src");
    fallback.textContent = tOr(
      "components.ext.feed_format_error",
      "The extensions catalogue arrived in an unexpected format.",
    );
    return fallback;
  }
  const frame = document.createElement("iframe");
  stampExtensionAttributes(frame, extension, options);
  frame.setAttribute("src", src);
  frame.setAttribute("title", extension.label ?? `${extension.slot} iframe`);
  frame.setAttribute("width", "100%");
  frame.setAttribute("height", "100%");
  frame.setAttribute("loading", "lazy");
  return frame;
}

/** Empty the mount and release the styles it adopted. */
export function disposeSlot(anchor: HTMLElement): void {
  const shadow = anchor.shadowRoot;
  if (shadow === null) {
    return;
  }
  const container = shadow.querySelector("[data-ferris-mount]");
  if (container !== null) {
    clear(container);
  }
  releaseShadowStyles(shadow);
  try {
    shadow.adoptedStyleSheets = [];
  } catch {
    // A root without adopted sheets has only the inline fallbacks, released
    // above by `releaseShadowStyles`.
  }
}

/**
 * Wait until `tag` is defined, or give up after `timeoutMs`.
 *
 * `customElements.whenDefined` never rejects and never resolves for a script
 * that failed to load, so a page that waited on it alone would show a hole
 * forever. A timeout turns that into an explicit fallback the host can paint.
 */
export async function waitForElement(tag: string, timeoutMs = 10_000): Promise<boolean> {
  if (typeof customElements === "undefined") {
    return false;
  }
  let timer: number | undefined;
  try {
    const defined = customElements.whenDefined(tag).then(() => true);
    const timeout = new Promise<boolean>((resolve) => {
      timer = window.setTimeout(() => resolve(false), timeoutMs);
    });
    return await Promise.race([defined, timeout]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}
