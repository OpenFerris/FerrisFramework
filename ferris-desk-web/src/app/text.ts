/**
 * Translation helpers for the shell.
 *
 * `translate()` in `lib/translate.ts` takes the core's `MessageKey` shape. The
 * shell only ever needs a plain catalogue key (it is chrome, not a reducer
 * message), so this wrapper keeps callers from constructing `{ key, args }` by
 * hand at every label.
 *
 * `st()` is the chrome label: it reads the catalogue and nothing else. Every
 * chrome key ships in the Core catalogues (`FerrisCore/ferris-core/src/i18n`),
 * so there is no second, English copy of the desk to fall out of sync. A key
 * that is genuinely optional (a theme's label, a dynamic month) uses `tOr`
 * with the declared value as its fallback.
 */

import { interpolate, translate } from "@/lib/translate";

export function t(key: string, args: Array<[string, string]> = []): string {
  return translate({ key, args });
}

/**
 * A catalogue label, or `fallback` when the catalogue does not carry the key.
 *
 * Reserved for optional keys whose value is itself data (a theme registered by
 * an app, a calendar month), never for chrome that should live in the core
 * catalogue.
 */
export function tOr(key: string, fallback: string, args: Array<[string, string]> = []): string {
  const value = t(key, args);
  return value === key ? interpolate(fallback, args) : value;
}

/** A catalogue key. Chrome strings have no English fallback by design. */
export function st(key: string, args: Array<[string, string]> = []): string {
  return t(key, args);
}
