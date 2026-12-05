/**
 * Settings -> DocTypes: the identity block of the draft (name, module and the
 * two flags that decide what the table is).
 *
 * Fully controlled: it reads `props.draft` and publishes a patch; the container
 * keeps the immutable draft, so this component never holds state of its own.
 * The module select falls back to "Other (type below)…" both when the operator
 * asked for it and when the draft names a module the catalogue does not list.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Checkbox, Input, Select } from "@/components/ui/input";
import type { DoctypeDraft } from "@/lib/settings";

import { SettingsField } from "./Section";

export interface DoctypeIdentityFieldsProps {
  draft: DoctypeDraft;
  /** The module names the server publishes; empty when the read failed. */
  modules: string[];
  /** True once the operator chose "Other (type below)…". */
  customModule: boolean;
  /** The custom DocType being edited: its name and child flag are fixed. */
  editing: string | null;
  /** A read, save or delete is in flight. */
  busy: boolean;
  /** Why the module catalogue is missing, when that read failed. */
  metadataCatalogueError: string | null;
  onDraft: (patch: Partial<DoctypeDraft>) => void;
  onCustomModuleChange: (value: boolean) => void;
}

export function DoctypeIdentityFields(props: DoctypeIdentityFieldsProps) {
  const moduleValue = (): string =>
    props.customModule || !props.modules.includes(props.draft.module)
      ? "__custom"
      : props.draft.module;

  return (
    <div class="grid grid-cols-1 gap-3 lg:grid-cols-4">
      <SettingsField
        id="doctype-name"
        label={tOr("views.doctype_builder.name", "DocType name")}
        hint={tOr(
          "views.doctype_builder.name_hint",
          "Letters, digits, spaces and underscores. Names cannot be renamed later.",
        )}
      >
        <Input
          id="doctype-name"
          class="h-8"
          value={props.draft.name}
          readonly={props.editing !== null}
          aria-describedby="doctype-name-hint"
          placeholder="Invoice"
          autocomplete="off"
          onInput={(event) => props.onDraft({ name: event.currentTarget.value })}
        />
      </SettingsField>

      <SettingsField
        id="doctype-module"
        label={tOr("views.doctype_builder.module", "Module")}
        hint={
          props.metadataCatalogueError === null
            ? undefined
            : tOr(
                "views.doctype_builder.module_manual",
                "The module catalogue could not be loaded; type the module name.",
              )
        }
      >
        <Select
          id="doctype-module"
          class="h-8"
          value={moduleValue()}
          disabled={props.busy}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "__custom") {
              props.onCustomModuleChange(true);
              return;
            }
            props.onCustomModuleChange(false);
            props.onDraft({ module: value });
          }}
        >
          <For each={props.modules}>{(module) => <option value={module}>{module}</option>}</For>
          <option value="__custom">
            {tOr("views.doctype_builder.module_other", "Other (type below)…")}
          </option>
        </Select>
        <Show when={moduleValue() === "__custom"}>
          <Input
            id="doctype-module-custom"
            class="h-8"
            value={props.draft.module}
            placeholder="Custom"
            aria-label={tOr("views.doctype_builder.module_custom_label", "Module name")}
            onInput={(event) => props.onDraft({ module: event.currentTarget.value })}
          />
        </Show>
      </SettingsField>

      <div class="flex flex-col gap-1">
        <span class="text-xs font-medium text-foreground">
          {tOr("views.doctype_builder.searchable", "Searchable")}
        </span>
        <div class="flex items-start gap-2">
          <Checkbox
            id="doctype-searchable"
            class="mt-0.5"
            checked={props.draft.in_global_search}
            disabled={props.busy || props.draft.is_child_table}
            onCheckedChange={(checked) => props.onDraft({ in_global_search: checked })}
          />
          <div class="min-w-0">
            <label for="doctype-searchable" class="text-sm text-foreground">
              {tOr(
                "views.doctype_builder.searchable_hint",
                "Include this DocType in the global search.",
              )}
            </label>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.doctype_builder.searchable_child",
                "Child tables are never searched on their own.",
              )}
            </p>
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-1">
        <span class="text-xs font-medium text-foreground">
          {tOr("views.doctype_builder.child", "Child table")}
        </span>
        <div class="flex items-start gap-2">
          <Checkbox
            id="doctype-child"
            class="mt-0.5"
            checked={props.draft.is_child_table}
            disabled={props.editing !== null}
            onCheckedChange={(checked) =>
              props.onDraft({
                is_child_table: checked,
                // A child table cannot be submittable: clear the lifecycle
                // before the server rejects the combination.
                ...(checked
                  ? { extra: { ...props.draft.extra, is_submittable: false } }
                  : {}),
              })
            }
          />
          <div class="min-w-0">
            <label for="doctype-child" class="text-sm text-foreground">
              {tOr("views.doctype_builder.child_hint", "Rows are stored under a parent document.")}
            </label>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.doctype_builder.child_fixed",
                "The child-table flag cannot be changed after creation.",
              )}
            </p>
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-1">
        <span class="text-xs font-medium text-foreground">
          {tOr("views.doctype_builder.submittable", "Submittable")}
        </span>
        <div class="flex items-start gap-2">
          <Checkbox
            id="doctype-submittable"
            class="mt-0.5"
            checked={props.draft.extra.is_submittable === true}
            disabled={
              props.busy || props.draft.is_child_table || props.draft.extra.is_single === true
            }
            onCheckedChange={(checked) =>
              props.onDraft({ extra: { ...props.draft.extra, is_submittable: checked } })
            }
          />
          <div class="min-w-0">
            <label for="doctype-submittable" class="text-sm text-foreground">
              {tOr(
                "views.doctype_builder.submittable_hint",
                "Documents move through Draft, Submitted and Cancelled. Not available for Single or Child Table DocTypes.",
              )}
            </label>
            <Show when={props.draft.is_child_table || props.draft.extra.is_single === true}>
              <p class="text-xs text-muted-foreground">
                {tOr(
                  "views.doctype_builder.submittable_blocked",
                  "A Single or Child Table DocType cannot be submittable.",
                )}
              </p>
            </Show>
          </div>
        </div>
      </div>
    </div>
  );
}
