/**
 * Settings -> DocTypes: "Layout and placement", the part of the draft that
 * tells the Desk which field feeds each standard view and where the DocType
 * appears.
 *
 * Fully controlled: the container owns the draft and applies the change, so
 * this component only paints the server-declared keys (`DOCTYPE_LAYOUT_FIELDS`
 * and `DOCTYPE_LAYOUT_FLAGS`); it never hardcodes a field role or a flag.
 */

import { createMemo, For } from "solid-js";

import { tOr } from "@/app/text";
import { Checkbox, Input, Select } from "@/components/ui/input";
import {
  DOCTYPE_LAYOUT_FIELDS,
  DOCTYPE_LAYOUT_FLAGS,
  type DoctypeDraft,
} from "@/lib/settings";

import { SettingsField } from "./Section";

export type LayoutFieldKey = (typeof DOCTYPE_LAYOUT_FIELDS)[number][0];
export type LayoutFlagKey = (typeof DOCTYPE_LAYOUT_FLAGS)[number][0];

export interface DocTypeLayoutFieldsProps {
  draft: DoctypeDraft;
  /** A read, save or delete is in flight. */
  busy: boolean;
  onLayoutField: (key: LayoutFieldKey, value: string) => void;
  onLayoutFlag: (key: LayoutFlagKey, value: boolean) => void;
  onWorkflow: (value: string) => void;
}

export function DocTypeLayoutFields(props: DocTypeLayoutFieldsProps) {
  /** The draft's own fields are the only options; a role can only point at one. */
  const fieldnames = createMemo(() =>
    props.draft.fields
      .map((field) => field.fieldname.trim())
      .filter((fieldname) => fieldname !== ""),
  );

  return (
    <div class="flex flex-col gap-3 rounded-lg border border-border bg-background p-3">
      <div>
        <h3 class="text-sm font-semibold text-foreground">
          {tOr("views.doctype_builder.layout", "Layout and placement")}
        </h3>
        <p class="text-xs text-muted-foreground">
          {tOr(
            "views.doctype_builder.layout_hint",
            "Which field feeds each standard view, and where the DocType appears. Every value is metadata the Desk reads.",
          )}
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <For each={DOCTYPE_LAYOUT_FIELDS}>
          {([key, labelKey, label]) => (
            <SettingsField id={`doctype-${key}`} label={tOr(labelKey, label)}>
              <Select
                id={`doctype-${key}`}
                class="h-8"
                value={props.draft[key]}
                disabled={props.busy}
                onChange={(event) => props.onLayoutField(key, event.currentTarget.value)}
              >
                <option value="">{tOr("views.doctype_builder.layout_none", "None")}</option>
                <For each={fieldnames()}>
                  {(fieldname) => <option value={fieldname}>{fieldname}</option>}
                </For>
              </Select>
            </SettingsField>
          )}
        </For>
        <SettingsField
          id="doctype-workflow"
          label={tOr("views.doctype_builder.workflow", "Workflow")}
          hint={tOr(
            "views.doctype_builder.workflow_hint",
            "The workflow that governs this DocType; empty means none.",
          )}
        >
          <Input
            id="doctype-workflow"
            class="h-8"
            value={props.draft.workflow}
            disabled={props.busy}
            aria-describedby="doctype-workflow-hint"
            onInput={(event) => props.onWorkflow(event.currentTarget.value)}
          />
        </SettingsField>
      </div>

      <div class="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
        <For each={DOCTYPE_LAYOUT_FLAGS}>
          {([key, labelKey, label]) => (
            <div class="flex items-center gap-2">
              <Checkbox
                id={`doctype-${key}`}
                checked={props.draft[key]}
                disabled={props.busy}
                onCheckedChange={(checked) => props.onLayoutFlag(key, checked)}
              />
              <label for={`doctype-${key}`} class="text-sm text-foreground">
                {tOr(labelKey, label)}
              </label>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
