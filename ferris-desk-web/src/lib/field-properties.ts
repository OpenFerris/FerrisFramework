/**
 * View-only field property overrides set by a Client Script.
 *
 * A script may change `label`, `read_only` or `hidden` for the open form. None
 * of that reaches persisted metadata or the server: the map lives beside the
 * core's `FormView`, this module projects it, and the server still validates
 * every write against the stored `DocType`. The functions are pure so the
 * affordance is testable without a DOM or a form handle.
 */

import type { FieldState } from "@bindings/FieldState";

import type { FieldProperties } from "@/lib/client-scripts";

/** Apply the `label` overrides, leaving `read_only`/`hidden` to the callbacks. */
export function applyFieldLabels(
  fields: readonly FieldState[],
  overrides: Record<string, FieldProperties>,
): FieldState[] {
  return fields.map((field) => {
    const label = overrides[field.fieldname]?.label;
    return label === undefined ? field : { ...field, label };
  });
}

/**
 * Whether the script hid the field.
 *
 * Only `hidden: true` hides; `hidden: false` (or no override) leaves the
 * metadata's `depends_on` decision untouched, so a script cannot force-show a
 * field the metadata hides.
 */
export function isFieldHidden(
  overrides: Record<string, FieldProperties>,
  fieldname: string,
): boolean {
  return overrides[fieldname]?.hidden === true;
}

/**
 * The script's `read_only` override, or `undefined` when the metadata decides.
 *
 * `read_only: false` makes an editable control for a field the metadata locks,
 * which is deliberate: the server revalidates the write, so the script is
 * trading a round trip for a clearer workflow, never a permission.
 */
export function readOnlyOverride(
  overrides: Record<string, FieldProperties>,
  fieldname: string,
): boolean | undefined {
  return overrides[fieldname]?.read_only;
}

/** Whether the script declared a label for the field. */
export function labelOverride(
  overrides: Record<string, FieldProperties>,
  fieldname: string,
): string | undefined {
  return overrides[fieldname]?.label;
}
