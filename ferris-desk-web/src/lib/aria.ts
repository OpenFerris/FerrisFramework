/**
 * ARIA boolean attributes expect the strings `"true"`/`"false"` in Solid 2.
 *
 * The 1.x JSX types accepted a boolean and serialized it; 2.0 keeps the
 * platform contract, where an absent value means "not set" and the attribute
 * is textual. This helper keeps the call sites readable and omits the
 * attribute for `undefined` (never writes `"undefined"`).
 */
export function ariaBool(
  value: boolean | undefined | null,
): "true" | "false" | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return value ? "true" : "false";
}

/** The same `"true"`/`"false"` rule for boolean-looking HTML attributes (`draggable`). */
export const boolAttr = ariaBool;
