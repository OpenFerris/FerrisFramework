/**
 * Lazy loaders for the four libraries the reference Desk vendors.
 *
 * M3 could not add npm dependencies, so the first Solid form shipped
 * dependency-free slices (a `contenteditable`, a Markdown preview, a lat/lon
 * pair and a bit-strip barcode). This module is the replacement: every library
 * is a dynamic `import()`, so its code — and its CSS — only enters the bundle
 * when a field of that type is actually rendered. The global bundle cost is
 * zero for a form with no rich field.
 *
 * The loaders are cached by the module system and by the `Map` below: two
 * Quill fields on the same form share one constructor, and opening the same
 * document twice does not re-request the chunk. A failed load is cached too, so
 * a broken deploy does not retry on every keystroke; the caller degrades to the
 * non-vendored fallback instead of spinning.
 *
 * Only the stylesheet each library documents is loaded: Quill's `snow` theme
 * (the reference's `theme: "snow"`) and Leaflet's base CSS. marked and
 * JsBarcode ship no CSS.
 */

import { on } from "@/lib/solid-compat";

/** The subset of the Quill instance this form drives. */
export interface QuillInstance {
  root: HTMLElement;
  clipboard: { convert(input: { html?: string; text?: string }): unknown };
  setContents(delta: unknown): void;
  on(event: "text-change", handler: () => void): void;
  enable(enabled: boolean): void;
}

export type QuillConstructor = new (
  container: HTMLElement,
  options: Record<string, unknown>,
) => QuillInstance;

export interface MarkedNamespace {
  parse(source: string): string | Promise<string>;
}

/** Leaflet has no bundled types; the surface is reached through this alias. */
export type LeafletNamespace = Record<string, any>;

export type JsBarcodeRenderer = (
  element: Element,
  value: string,
  options?: Record<string, unknown>,
) => void;

const failed = new Set<string>();

async function cached<T>(key: string, load: () => Promise<T>): Promise<T | null> {
  if (failed.has(key)) {
    return null;
  }
  try {
    return await load();
  } catch (error) {
    failed.add(key);
    // A vendor chunk that cannot load is a deploy problem, not a document
    // problem: say so loudly and let the field fall back.
    console.error(`ferris: could not load the ${key} bundle`, error);
    return null;
  }
}

/** `quill` + the `snow` theme, exactly the reference's editor options. */
export function loadQuill(): Promise<QuillConstructor | null> {
  return cached("Quill", async () => {
    const [module] = await Promise.all([
      import("quill"),
      import("quill/dist/quill.snow.css"),
    ]);
    return (module.default ?? module) as unknown as QuillConstructor;
  });
}

/** `marked`, for the Markdown preview. */
export function loadMarked(): Promise<MarkedNamespace | null> {
  return cached("marked", async () => {
    const module = await import("marked");
    return module.marked as MarkedNamespace;
  });
}

/** `leaflet` + its base stylesheet. */
export function loadLeaflet(): Promise<LeafletNamespace | null> {
  return cached("Leaflet", async () => {
    const [module] = await Promise.all([
      import("leaflet"),
      import("leaflet/dist/leaflet.css"),
    ]);
    const namespace = (module.default ?? module) as LeafletNamespace;
    return namespace;
  });
}

/**
 * `leaflet-draw`, the drawing toolbar of the `Geolocation` field.
 *
 * The plugin is UMD and looks for a global `L`; a bundler does not provide one,
 * so Leaflet is installed on `window` first. The base library is a dependency
 * of this loader, not a separate bundle: a map without the toolbar still works
 * when the plugin fails to load.
 */
export function loadLeafletDraw(): Promise<LeafletNamespace | null> {
  return cached("LeafletDraw", async () => {
    const leaflet = await loadLeaflet();
    if (leaflet === null) {
      return null;
    }
    if (typeof window !== "undefined") {
      (window as unknown as { L?: LeafletNamespace }).L = leaflet;
    }
    await Promise.all([
      import("leaflet-draw"),
      import("leaflet-draw/dist/leaflet.draw.css"),
    ]);
    return leaflet;
  });
}

/** `jsbarcode`, the SVG barcode renderer. */
export function loadJsBarcode(): Promise<JsBarcodeRenderer | null> {
  return cached("JsBarcode", async () => {
    const module = await import("jsbarcode");
    const loaded = (module.default ?? module) as unknown;
    return typeof loaded === "function" ? (loaded as JsBarcodeRenderer) : null;
  });
}
