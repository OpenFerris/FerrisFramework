/**
 * The layout editor's properties inspector.
 *
 * It edits one field's metadata as a draft and hands the whole draft to
 * `LayoutEditor` on save; every write is a property setter the server applies
 * to the effective metadata. Moves stay here too (up, before, to the end) so
 * the canvas does not need a second menu.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { t } from "@/app/text";
import type { FieldState } from "@/types/bridge";

import { FIELD_TYPES, isBreak, type Draft } from "./layout-fields";

export interface LayoutInspectorProps {
  field: FieldState | undefined;
  draft: Draft;
  names: readonly string[];
  saving: boolean;
  dirty: boolean;
  moveBefore: string;
  onPatch: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  onReset: () => void;
  onSave: () => void;
  onMove: (fieldname: string, before: string) => void;
  onMoveEnd: (fieldname: string) => void;
  onMoveBeforeChange: (value: string) => void;
}

export function LayoutInspector(props: LayoutInspectorProps) {
  return (
    <aside
      class="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3"
      aria-label={t("components.form.edit_mode.field_properties")}
    >
      <h2 class="text-sm font-semibold">
        {t("components.form.edit_mode.field_properties")}
      </h2>
      <Show
        when={props.field}
        fallback={
          <p class="text-xs text-muted-foreground">
            {t("components.form.layout.select_hint")}
          </p>
        }
      >
        {(field) => (
          <div class="flex flex-col gap-2">
            <p class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span class="font-mono">{field().fieldname}</span>
              <span>·</span>
              <span>{field().fieldtype}</span>
            </p>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.label")}
              <Input
                value={props.draft.label}
                onInput={(event) => props.onPatch("label", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.type")}
              <Select
                value={props.draft.fieldtype}
                disabled={isBreak(field())}
                onChange={(event) => props.onPatch("fieldtype", event.currentTarget.value)}
              >
                <For each={FIELD_TYPES}>
                  {(type) => <option value={type}>{type}</option>}
                </For>
                <Show
                  when={!(FIELD_TYPES as readonly string[]).includes(props.draft.fieldtype)}
                >
                  <option value={props.draft.fieldtype}>{props.draft.fieldtype}</option>
                </Show>
              </Select>
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.layout.options_newline")}
              <Textarea
                rows={2}
                value={props.draft.options}
                onInput={(event) => props.onPatch("options", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.default_value")}
              <Input
                value={props.draft.defaultValue}
                onInput={(event) => props.onPatch("defaultValue", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.description")}
              <Textarea
                rows={2}
                value={props.draft.description}
                onInput={(event) => props.onPatch("description", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.placeholder_field")}
              <Input
                value={props.draft.placeholder}
                onInput={(event) => props.onPatch("placeholder", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.visibility_condition")}
              <Input
                value={props.draft.dependsOn}
                placeholder={t("components.form.edit_mode.depends_example")}
                onInput={(event) => props.onPatch("dependsOn", event.currentTarget.value)}
              />
            </label>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.edit_mode.prop.fetch_from")}
              <Input
                value={props.draft.fetchFrom}
                placeholder={t("components.form.layout.fetch_from_placeholder")}
                onInput={(event) => props.onPatch("fetchFrom", event.currentTarget.value)}
              />
            </label>

            <div class="grid grid-cols-2 gap-2">
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.prop.precision")}
                <Input
                  value={props.draft.precision}
                  inputmode="numeric"
                  onInput={(event) => props.onPatch("precision", event.currentTarget.value)}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.prop.max_length")}
                <Input
                  value={props.draft.maxLength}
                  inputmode="numeric"
                  onInput={(event) => props.onPatch("maxLength", event.currentTarget.value)}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.prop.min_value")}
                <Input
                  value={props.draft.minValue}
                  onInput={(event) => props.onPatch("minValue", event.currentTarget.value)}
                />
              </label>
              <label class="flex flex-col gap-1 text-xs font-medium">
                {t("components.form.edit_mode.prop.max_value")}
                <Input
                  value={props.draft.maxValue}
                  onInput={(event) => props.onPatch("maxValue", event.currentTarget.value)}
                />
              </label>
            </div>

            <div class="flex flex-col gap-1">
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.reqd}
                  onCheckedChange={(checked) => props.onPatch("reqd", checked)}
                />
                {t("components.form.edit_mode.required")}
              </label>
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.readOnly}
                  onCheckedChange={(checked) => props.onPatch("readOnly", checked)}
                />
                {t("components.form.edit_mode.read_only")}
              </label>
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.hidden}
                  onCheckedChange={(checked) => props.onPatch("hidden", checked)}
                />
                {t("components.form.edit_mode.hidden")}
              </label>
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.bold}
                  onCheckedChange={(checked) => props.onPatch("bold", checked)}
                />
                {t("components.form.edit_mode.prop.bold")}
              </label>
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.allowOnSubmit}
                  onCheckedChange={(checked) => props.onPatch("allowOnSubmit", checked)}
                />
                {t("components.form.edit_mode.prop.allow_on_submit")}
              </label>
              <label class="flex items-center gap-2 text-xs font-medium">
                <Checkbox
                  checked={props.draft.fetchIfEmpty}
                  onCheckedChange={(checked) => props.onPatch("fetchIfEmpty", checked)}
                />
                {t("components.form.edit_mode.prop.fetch_if_empty")}
              </label>
              <div class="mt-2 border-t pt-2">
                <p class="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {t("components.form.edit_mode.section_listing")}
                </p>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.inListView}
                    onCheckedChange={(checked) => props.onPatch("inListView", checked)}
                  />
                  {t("components.form.edit_mode.in_list_view")}
                </label>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.inStandardFilter}
                    onCheckedChange={(checked) => props.onPatch("inStandardFilter", checked)
                    }
                  />
                  {t("components.form.edit_mode.in_filters")}
                </label>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.unique}
                    onCheckedChange={(checked) => props.onPatch("unique", checked)}
                  />
                  {t("components.form.edit_mode.unique")}
                </label>
              </div>
              <div class="mt-2 border-t pt-2">
                <p class="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {t("components.form.edit_mode.section_advanced")}
                </p>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.inGlobalSearch}
                    onCheckedChange={(checked) => props.onPatch("inGlobalSearch", checked)
                    }
                  />
                  {t("components.form.edit_mode.prop.in_global_search")}
                </label>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.ignoreUserPermissions}
                    onCheckedChange={(checked) => props.onPatch("ignoreUserPermissions", checked)
                    }
                  />
                  {t("components.form.edit_mode.prop.ignore_user_permissions")}
                </label>
                <label class="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    checked={props.draft.mask}
                    onCheckedChange={(checked) => props.onPatch("mask", checked)}
                  />
                  {t("components.form.edit_mode.prop.mask")}
                </label>
                <label class="mt-1 flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.prop.permlevel")}
                  <Input
                    value={props.draft.permlevel}
                    inputmode="numeric"
                    onInput={(event) => props.onPatch("permlevel", event.currentTarget.value)}
                  />
                </label>
              </div>
            </div>

            <label class="flex flex-col gap-1 text-xs font-medium">
              {t("components.form.layout.move_before")}
              <Select
                value={props.moveBefore}
                onChange={(event) => {
                  const target = event.currentTarget.value;
                  props.onMoveBeforeChange("");
                  if (target !== "") {
                    props.onMove(field().fieldname, target);
                  }
                }}
              >
                <option value="">—</option>
                <For each={props.names.filter((name) => name !== field().fieldname)}>
                  {(name) => <option value={name}>{name}</option>}
                </For>
              </Select>
            </label>

            <div class="flex flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={props.saving}
                onClick={() => props.onMoveEnd(field().fieldname)}
              >
                {t("components.form.layout.move_to_end")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={props.saving || !props.dirty}
                onClick={() => props.onReset()}
              >
                {t("components.form.edit_mode.reset")}
              </Button>
              <Button
                variant="default"
                size="sm"
                disabled={props.saving || !props.dirty}
                onClick={() => props.onSave()}
              >
                {props.saving
                  ? t("components.form.layout.saving")
                  : t("components.form.edit_mode.save_properties")}
              </Button>
            </div>
          </div>
        )}
      </Show>

      <p class="mt-2 border-t pt-2 text-xs text-muted-foreground">
        {t("components.form.layout.drag_help")}
      </p>
    </aside>
  );
}
