/**
 * Settings: the pure `DocType` builder surface.
 *
 * Public facade re-exporting the three modules the builder is made of, so
 * `@/lib/settings` keeps being the single import for consumers:
 *
 * - `./field-types`: the server's field vocabulary and `needsOptions`.
 * - `./doctype-draft`: the draft model, wire projection, row operations and
 *   validation. Mirrors `settings_doctype_builder/draft.rs`, with a wider
 *   editable subset and an `extra` map so a save never drops metadata the
 *   builder does not show.
 * - `./doctype-diff`: the saved-vs-draft comparison behind the Save button.
 *
 * Free of Solid, the DOM and the network so it can be tested with plain Node.
 * Tab resolution lives in `components/settings/tabs.ts`; the endpoints live in
 * `components/settings/api.ts`. No module below calls `fetch`.
 */

export * from "./field-types";
export * from "./doctype-draft";
export * from "./doctype-diff";
