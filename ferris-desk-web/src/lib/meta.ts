/**
 * Small readers over metadata the shell fetched as raw JSON.
 *
 * `DynMeta` lives in Core and has no `ts-rs` export, so the shell keeps the
 * server's object unmodified and reads only the flags it actually needs. The
 * core still owns what the flag means.
 */

/** `DynMeta::is_single`: the DocType has one stored record, not a list. */
export function isSingle(meta: unknown): boolean {
  return (
    meta !== null &&
    typeof meta === "object" &&
    (meta as { is_single?: unknown }).is_single === true
  );
}
