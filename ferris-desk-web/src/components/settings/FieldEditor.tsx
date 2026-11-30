
/**
 * One row of the repeatable field editor in Settings -> DocTypes.
 *
 * Fully controlled: every input reads `props.field` and publishes a new whole
 * row. The parent keeps the draft immutable and renders the rows with
 * `For keyed={false}` (the old `Index`), so a keystroke updates the row without replacing its DOM (focus
 * stays in the input) while reordering moves values, not components.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { needsOptions, type DoctypeFieldDraft, type FieldTypeOption } from "@/lib/settings";

import { SettingsField } from "./Section";

export interface FieldEditorProps {
  field: DoctypeFieldDraft;
  index: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** The server's canonical vocabulary; the editor never hardcodes it. */
  fieldTypes: FieldTypeOption[];
  disabled?: boolean;
  onChange: (field: DoctypeFieldDraft) => void;
  onRemove: (id: number) => void;
  onMove: (id: number, delta: number) => void;
}

export function FieldEditor(props: FieldEditorProps) {
  const id = () => `doctype-field-${props.field.id}`;
  const knownTypes = () => new Set(props.fieldTypes.map((entry) => entry.name));
  const set = (patch: Partial<DoctypeFieldDraft>): void => {
    props.onChange({ ...props.field, ...patch });
  };

  return (
    <div class="flex flex-col gap-3 rounded-lg border border-border bg-background p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-medium text-foreground">
          {tOr("views.doctype_builder.field_heading", "Field {index}", [
            ["index", String(props.index + 1)],
          ])}
        </h3>
        <div class="flex flex-wrap items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={props.disabled === true || !props.canMoveUp}
            onClick={() => props.onMove(props.field.id, -1)}
          >
            {tOr("views.doctype_builder.move_up", "Move up")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={props.disabled === true || !props.canMoveDown}
            onClick={() => props.onMove(props.field.id, 1)}
          >
            {tOr("views.doctype_builder.move_down", "Move down")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={props.disabled === true}
            onClick={() => props.onRemove(props.field.id)}
          >
            {tOr("views.doctype_builder.remove_field", "Remove")}
          </Button>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SettingsField
          id={`${id()}-fieldname`}
          label={tOr("views.doctype_builder.field_fieldname", "Fieldname")}
        >
          <Input
            id={`${id()}-fieldname`}
            class="h-8"
            value={props.field.fieldname}
            disabled={props.disabled}
            placeholder="title"
            onInput={(event) => set({ fieldname: event.currentTarget.value })}
          />
        </SettingsField>

        <SettingsField
          id={`${id()}-fieldtype`}
          label={tOr("views.doctype_builder.field_fieldtype", "Type")}
        >
          <Select
            id={`${id()}-fieldtype`}
            class="h-8"
            value={props.field.fieldtype}
            disabled={props.disabled}
            onChange={(event) => set({ fieldtype: event.currentTarget.value })}
          >
            <Show when={!knownTypes().has(props.field.fieldtype)}>
              <option value={props.field.fieldtype}>{props.field.fieldtype}</option>
            </Show>
            <For each={props.fieldTypes}>
              {(type) => <option value={type.name}>{type.name}</option>}
            </For>
          </Select>
        </SettingsField>

        <SettingsField
          id={`${id()}-label`}
          label={tOr("views.doctype_builder.field_label", "Label")}
        >
          <Input
            id={`${id()}-label`}
            class="h-8"
            value={props.field.label}
            disabled={props.disabled}
            onInput={(event) => set({ label: event.currentTarget.value })}
          />
        </SettingsField>

        <div class="flex h-full items-end">
          <div class="flex items-center gap-2 pb-1">
            <Checkbox
              id={`${id()}-in-list-view`}
              checked={props.field.in_list_view}
              disabled={props.disabled}
              onCheckedChange={(checked) => set({ in_list_view: checked })}
            />
            <label for={`${id()}-in-list-view`} class="text-sm text-foreground">
              {tOr("views.doctype_builder.field_in_list_view", "List column")}
            </label>
          </div>
        </div>
      </div>

      <Show when={needsOptions(props.field.fieldtype)}>
        <SettingsField
          id={`${id()}-options`}
          label={tOr("views.doctype_builder.field_options", "Options")}
          hint={tOr(
            "views.doctype_builder.field_options_hint",
            "Comma-separated values for Select; a DocType name for Link or Table; the source field for Image.",
          )}
        >
          <Input
            id={`${id()}-options`}
            class="h-8"
            value={props.field.options}
            disabled={props.disabled}
            aria-describedby={`${id()}-options-hint`}
            onInput={(event) => set({ options: event.currentTarget.value })}
          />
        </SettingsField>
      </Show>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SettingsField
          id={`${id()}-default`}
          label={tOr("views.doctype_builder.field_default", "Default")}
        >
          <Input
            id={`${id()}-default`}
            class="h-8"
            value={props.field.default}
            disabled={props.disabled}
            onInput={(event) => set({ default: event.currentTarget.value })}
          />
        </SettingsField>

        <SettingsField
          id={`${id()}-depends-on`}
          label={tOr("views.doctype_builder.field_depends_on", "Depends on")}
          hint={tOr(
            "views.doctype_builder.field_depends_on_hint",
            "Show the field only when this expression is true.",
          )}
        >
          <Input
            id={`${id()}-depends-on`}
            class="h-8"
            value={props.field.depends_on}
            disabled={props.disabled}
            placeholder="doc.status == 'Open'"
            aria-describedby={`${id()}-depends-on-hint`}
            onInput={(event) => set({ depends_on: event.currentTarget.value })}
          />
        </SettingsField>

        <SettingsField
          id={`${id()}-mandatory-depends-on`}
          label={tOr(
            "views.doctype_builder.field_mandatory_depends_on",
            "Mandatory depends on",
          )}
          hint={tOr(
            "views.doctype_builder.field_mandatory_depends_on_hint",
            "Required only while this expression is true.",
          )}
        >
          <Input
            id={`${id()}-mandatory-depends-on`}
            class="h-8"
            value={props.field.mandatory_depends_on}
            disabled={props.disabled}
            aria-describedby={`${id()}-mandatory-depends-on-hint`}
            onInput={(event) => set({ mandatory_depends_on: event.currentTarget.value })}
          />
        </SettingsField>

        <SettingsField
          id={`${id()}-read-only-depends-on`}
          label={tOr(
            "views.doctype_builder.field_read_only_depends_on",
            "Read-only depends on",
          )}
          hint={tOr(
            "views.doctype_builder.field_read_only_depends_on_hint",
            "Read-only only while this expression is true.",
          )}
        >
          <Input
            id={`${id()}-read-only-depends-on`}
            class="h-8"
            value={props.field.read_only_depends_on}
            disabled={props.disabled}
            aria-describedby={`${id()}-read-only-depends-on-hint`}
            onInput={(event) => set({ read_only_depends_on: event.currentTarget.value })}
          />
        </SettingsField>
      </div>

      <div class="flex flex-col gap-3 border-t border-border pt-3">
        <h4 class="text-xs font-semibold text-foreground">
          {tOr("views.doctype_builder.field_advanced", "Advanced")}
        </h4>

        <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <SettingsField
            id={`${id()}-fetch-from`}
            label={tOr("views.doctype_builder.field_fetch_from", "Fetch from")}
            hint={tOr(
              "views.doctype_builder.field_fetch_from_hint",
              "source_field.target_field, copied when the link changes.",
            )}
          >
            <Input
              id={`${id()}-fetch-from`}
              class="h-8"
              value={props.field.fetch_from}
              disabled={props.disabled}
              placeholder="customer.customer_name"
              aria-describedby={`${id()}-fetch-from-hint`}
              onInput={(event) => set({ fetch_from: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-precision`}
            label={tOr("views.doctype_builder.field_precision", "Precision")}
          >
            <Input
              id={`${id()}-precision`}
              class="h-8"
              type="number"
              min="0"
              max="255"
              step="1"
              inputmode="numeric"
              value={props.field.precision}
              disabled={props.disabled}
              onInput={(event) => set({ precision: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-max-length`}
            label={tOr("views.doctype_builder.field_max_length", "Max length")}
          >
            <Input
              id={`${id()}-max-length`}
              class="h-8"
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              value={props.field.max_length}
              disabled={props.disabled}
              onInput={(event) => set({ max_length: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-columns`}
            label={tOr("views.doctype_builder.field_columns", "Columns")}
            hint={tOr(
              "views.doctype_builder.field_columns_hint",
              "Layout width out of twelve; empty uses the default.",
            )}
          >
            <Input
              id={`${id()}-columns`}
              class="h-8"
              type="number"
              min="0"
              max="255"
              step="1"
              inputmode="numeric"
              value={props.field.columns}
              disabled={props.disabled}
              aria-describedby={`${id()}-columns-hint`}
              onInput={(event) => set({ columns: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-min-value`}
            label={tOr("views.doctype_builder.field_min", "Minimum")}
          >
            <Input
              id={`${id()}-min-value`}
              class="h-8"
              value={props.field.min_value}
              disabled={props.disabled}
              onInput={(event) => set({ min_value: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-max-value`}
            label={tOr("views.doctype_builder.field_max", "Maximum")}
          >
            <Input
              id={`${id()}-max-value`}
              class="h-8"
              value={props.field.max_value}
              disabled={props.disabled}
              onInput={(event) => set({ max_value: event.currentTarget.value })}
            />
          </SettingsField>

          <SettingsField
            id={`${id()}-permlevel`}
            label={tOr("views.doctype_builder.field_permlevel", "Permission level")}
            hint={tOr(
              "views.doctype_builder.field_permlevel_hint",
              "0 is the document level; higher levels gate field access.",
            )}
          >
            <Input
              id={`${id()}-permlevel`}
              class="h-8"
              type="number"
              min="0"
              max="255"
              step="1"
              inputmode="numeric"
              value={props.field.permlevel}
              disabled={props.disabled}
              aria-describedby={`${id()}-permlevel-hint`}
              onInput={(event) => set({ permlevel: event.currentTarget.value })}
            />
          </SettingsField>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div class="flex items-center gap-2">
          <Checkbox
            id={`${id()}-reqd`}
            checked={props.field.reqd}
            disabled={props.disabled}
            onCheckedChange={(checked) => set({ reqd: checked })}
          />
          <label for={`${id()}-reqd`} class="text-sm text-foreground">
            {tOr("views.doctype_builder.field_reqd", "Required")}
          </label>
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id={`${id()}-read-only`}
            checked={props.field.read_only}
            disabled={props.disabled}
            onCheckedChange={(checked) => set({ read_only: checked })}
          />
          <label for={`${id()}-read-only`} class="text-sm text-foreground">
            {tOr("views.doctype_builder.field_read_only", "Read only")}
          </label>
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id={`${id()}-unique`}
            checked={props.field.unique}
            disabled={props.disabled}
            onCheckedChange={(checked) => set({ unique: checked })}
          />
          <label for={`${id()}-unique`} class="text-sm text-foreground">
            {tOr("views.doctype_builder.field_unique", "Unique")}
          </label>
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id={`${id()}-hidden`}
            checked={props.field.hidden}
            disabled={props.disabled}
            onCheckedChange={(checked) => set({ hidden: checked })}
          />
          <label for={`${id()}-hidden`} class="text-sm text-foreground">
            {tOr("views.doctype_builder.field_hidden", "Hidden")}
          </label>
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id={`${id()}-in-standard-filter`}
            checked={props.field.in_standard_filter}
            disabled={props.disabled}
            onCheckedChange={(checked) => set({ in_standard_filter: checked })}
          />
          <label for={`${id()}-in-standard-filter`} class="text-sm text-foreground">
            {tOr("views.doctype_builder.field_in_standard_filter", "Standard filter")}
          </label>
        </div>
      </div>
    </div>
  );
}
