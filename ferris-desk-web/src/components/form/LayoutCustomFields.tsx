/**
 * The runtime custom fields panel at the bottom of the layout canvas.
 *
 * It lists what the database currently adds to the DocType and opens one
 * inline form to create another. Deleting asks for confirmation; the server
 * remains the only writer.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { t } from "@/app/text";

import type { CustomFieldSpec } from "./api-types";
import { FIELD_TYPES } from "./layout-fields";

export interface LayoutCustomFieldsProps {
  specs: readonly CustomFieldSpec[];
  names: readonly string[];
  creating: CustomFieldSpec | null;
  saving: boolean;
  onBeginCreate: () => void;
  onPatchCreate: (patch: Partial<CustomFieldSpec>) => void;
  onCancelCreate: () => void;
  onCommitCreate: () => void;
  onDelete: (spec: CustomFieldSpec) => void;
}

export function LayoutCustomFields(props: LayoutCustomFieldsProps) {
  return (
    <section class="rounded-xl border bg-card p-3">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-semibold">
          {t("components.form.export.custom_fields")}
        </h2>
        <Button variant="outline" size="sm" disabled={props.saving} onClick={() => props.onBeginCreate()}>
          {t("components.form.edit_mode.new_field")}
        </Button>
      </div>
      <Show
        when={props.specs.length > 0}
        fallback={
          <p class="mt-2 text-xs text-muted-foreground">
            {t("components.form.layout.no_custom_fields")}
          </p>
        }
      >
        <ul class="mt-2 flex flex-col divide-y divide-border">
          <For each={props.specs}>
            {(spec) => (
              <li class="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span class="min-w-0 truncate">
                  <span class="font-medium">{spec.fieldname}</span>
                  <span class="text-xs text-muted-foreground"> · {spec.fieldtype}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  class="text-destructive"
                  disabled={props.saving}
                  onClick={() => props.onDelete(spec)}
                >
                  {t("components.form.edit_mode.delete_field")}
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={props.creating}>
        {(spec) => (
          <div class="mt-3 flex flex-col gap-2 rounded-lg border border-dashed p-3">
            <div class="grid gap-2 sm:grid-cols-2">
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.field_name")}
                <Input
                  value={spec().fieldname}
                  placeholder={t("components.form.layout.fieldname_placeholder")}
                  onInput={(event) => props.onPatchCreate({ fieldname: event.currentTarget.value })}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.type")}
                <Select
                  value={spec().fieldtype}
                  onChange={(event) => props.onPatchCreate({ fieldtype: event.currentTarget.value })}
                >
                  <For each={FIELD_TYPES}>
                    {(type) => <option value={type}>{type}</option>}
                  </For>
                </Select>
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.label")}
                <Input
                  value={spec().label ?? ""}
                  onInput={(event) => props.onPatchCreate({ label: event.currentTarget.value })}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.options")}
                <Input
                  value={spec().options ?? ""}
                  onInput={(event) => props.onPatchCreate({ options: event.currentTarget.value })}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.insert_after")}
                <Select
                  value={spec().insert_after ?? ""}
                  onChange={(event) =>
                    props.onPatchCreate({ insert_after: event.currentTarget.value || undefined })
                  }
                >
                  <option value="">{t("components.form.layout.append")}</option>
                  <For each={props.names}>
                    {(name) => <option value={name}>{name}</option>}
                  </For>
                </Select>
              </label>
              <label class="flex items-center gap-2 self-end text-xs font-medium">
                <Checkbox
                  checked={spec().reqd}
                  onCheckedChange={(checked) => props.onPatchCreate({ reqd: checked })}
                />
                {t("components.form.edit_mode.required")}
              </label>
            </div>
            <div class="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => props.onCancelCreate()}>
                {t("common.cancel")}
              </Button>
              <Button variant="default" size="sm" disabled={props.saving} onClick={() => props.onCommitCreate()}>
                {t("components.form.layout.create_field")}
              </Button>
            </div>
          </div>
        )}
      </Show>
    </section>
  );
}
