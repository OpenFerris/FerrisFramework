/**
 * Ambient types for the vendored browser libraries that do not ship their own.
 *
 * `leaflet` 1.9 has no bundled `.d.ts` (its `@types/leaflet` package lives in
 * DefinitelyTyped), and this app only touches a small, dynamic surface through
 * `lib/form-vendors.ts`. Declaring the module keeps `tsc --noEmit` honest
 * without pulling a type package whose version would have to track the runtime
 * one for no benefit: every call site is already guarded by feature checks and
 * a `try`/`catch`.
 */
declare module "leaflet" {
  /** The Leaflet factory namespace (`L`). */
  const leaflet: Record<string, unknown>;
  export default leaflet;
}

/**
 * `leaflet-draw` is a UMD plugin that attaches to a global `L`; the loader in
 * `lib/form-vendors.ts` installs Leaflet there before importing it. Nothing in
 * the app imports the plugin directly.
 */
declare module "leaflet-draw";
