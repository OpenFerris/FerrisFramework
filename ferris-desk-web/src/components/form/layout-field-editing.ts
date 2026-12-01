/**
 * Create/delete of runtime custom fields from the layout editor.
 *
 * The panel only paints what this hook returns: one draft spec at a time, the
 * POST that creates it and the DELETE that removes it. The editor keeps the
 * shared `saving`/`error` signals and the refresh so the whole canvas disables
 * while the server writes.
 */

import { createSignal, type Accessor } from "solid-js";

import { t } from "@/app/text";
import { apiRequest, errorText } from "@/lib/effects";

import { jsonBody, type CustomFieldSpec } from "./api-types";
import type { HistoryOp } from "./layout-history";

export type LayoutNotify = (
  level: "info" | "success" | "warning" | "error",
  text: string,
) => void;

export interface FieldEditingDeps {
  base: () => string;
  setSaving: (value: boolean) => void;
  setError: (message: string | null) => void;
  record: (op: HistoryOp) => void;
  selected: () => string | null;
  setSelected: (fieldname: string | null) => void;
  onRefresh: () => Promise<void>;
  onNotify: LayoutNotify;
  /** Re-read the customization after a successful write. */
  reload: () => Promise<void>;
}

export interface FieldEditing {
  creating: Accessor<CustomFieldSpec | null>;
  beginCreate: () => void;
  patchCreate: (patch: Partial<CustomFieldSpec>) => void;
  cancelCreate: () => void;
  commitCreate: () => Promise<void>;
  deleteCustomField: (spec: CustomFieldSpec) => Promise<void>;
}

export function createFieldEditing(deps: FieldEditingDeps): FieldEditing {
  const [creating, setCreating] = createSignal<CustomFieldSpec | null>(null);

  const beginCreate = () => {
    setCreating({
      fieldname: "",
      fieldtype: "Data",
      label: "",
      reqd: false,
      hidden: false,
      read_only: false,
    });
  };

  const patchCreate = (patchValue: Partial<CustomFieldSpec>) => {
    setCreating((current) => (current === null ? null : { ...current, ...patchValue }));
  };

  const cancelCreate = () => setCreating(null);

  const commitCreate = async () => {
    const spec = creating();
    if (spec === null) {
      return;
    }
    if (!/^[a-z][a-z0-9_]*$/.test(spec.fieldname)) {
      deps.setError(t("components.form.layout.fieldname_invalid"));
      return;
    }
    deps.setSaving(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `${deps.base()}/fields`,
      body: jsonBody(spec),
    });
    deps.setSaving(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      deps.setError(errorText(outcome, t("components.form.layout.create_failed")));
      return;
    }
    deps.record({ kind: "field-create", spec });
    setCreating(null);
    deps.setSelected(spec.fieldname);
    deps.onNotify(
      "success",
      t("components.form.layout.field_created", [["field", spec.fieldname]]),
    );
    await deps.onRefresh();
    await deps.reload();
  };

  const deleteCustomField = async (spec: CustomFieldSpec) => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        t("components.form.layout.delete_confirm", [["field", spec.fieldname]]),
      )
    ) {
      return;
    }
    deps.setSaving(true);
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${deps.base()}/fields/${encodeURIComponent(spec.fieldname)}`,
      body: null,
    });
    deps.setSaving(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      deps.setError(errorText(outcome, t("components.form.layout.delete_failed")));
      return;
    }
    deps.record({ kind: "field-delete", spec });
    if (deps.selected() === spec.fieldname) {
      deps.setSelected(null);
    }
    deps.onNotify(
      "success",
      t("components.form.layout.field_deleted", [["field", spec.fieldname]]),
    );
    await deps.onRefresh();
    await deps.reload();
  };

  return {
    creating,
    beginCreate,
    patchCreate,
    cancelCreate,
    commitCreate,
    deleteCustomField,
  };
}
