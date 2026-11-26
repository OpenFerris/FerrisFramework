/**
 * The `DocType`'s own settings, as a dialog of the layout editor.
 *
 * These properties describe the whole form and its collection views, not one
 * field; the reference keeps them in `edit_mode/settings/*` and opens them from
 * the editor's menu. Every input maps to a property `apply_doctype_property`
 * applies, and a save writes one `Property Setter` per change (with no
 * `fieldname`), deleting it when the user empties the input. Empty means "the
 * declared metadata again", never "an empty override".
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { apiRequest, errorText } from "@/lib/effects";
import {
  pendingDocSettings,
  readDocSettings,
  type DocSettingKey,
  type DocSettings,
} from "@/lib/form-settings";

export interface LayoutSettingsProps {
  open: boolean;
  doctype: string;
  /** The DocType's effective metadata, as `/api/doctype/meta` returned it. */
  meta: unknown;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onNotify: (level: "info" | "success" | "warning" | "error", text: string) => void;
}

interface SettingControl {
  key: DocSettingKey;
  label: string;
  hint?: string;
  multiline?: boolean;
  select?: ReadonlyArray<[string, string]>;
}

const GENERAL: readonly SettingControl[] = [
  { key: "title_field", label: "Title field", hint: "The field used as the document's label." },
  { key: "naming_series", label: "Naming series", hint: "The pattern new names follow." },
  {
    key: "description",
    label: "Description",
    hint: "Shown in the DocType's catalogue and settings.",
    multiline: true,
  },
  {
    key: "default_view",
    label: "Default view",
    hint: "Which collection view opens at the DocType index.",
    select: [
      ["", "Form / list (default)"],
      ["list", "List"],
      ["kanban", "Kanban"],
      ["calendar", "Calendar"],
      ["tree", "Tree"],
      ["gantt", "Gantt"],
      ["report", "Report"],
    ],
  },
];

const LIST_VIEW: readonly SettingControl[] = [
  { key: "sort_field", label: "Sort field" },
  {
    key: "sort_order",
    label: "Sort order",
    select: [
      ["", "Default"],
      ["asc", "Ascending"],
      ["desc", "Descending"],
    ],
  },
  { key: "search_fields", label: "Search fields", hint: "Comma separated." },
  { key: "date_field", label: "Calendar start field" },
  { key: "calendar_end_field", label: "Calendar end field" },
  { key: "calendar_title_field", label: "Calendar title field" },
];

const VIEWS: readonly SettingControl[] = [
  { key: "kanban_group_field", label: "Kanban group field" },
  { key: "kanban_card_fields", label: "Kanban card fields", hint: "Comma separated." },
  { key: "tree_parent_field", label: "Tree parent field" },
  { key: "tree_label_field", label: "Tree label field" },
  { key: "tree_expanded_levels", label: "Tree expanded levels" },
  { key: "gantt_start_field", label: "Gantt start field" },
  { key: "gantt_end_field", label: "Gantt end field" },
  { key: "gantt_dependency_field", label: "Gantt dependency field" },
  { key: "gantt_progress_field", label: "Gantt progress field" },
];

export function LayoutSettings(props: LayoutSettingsProps) {
  const [draft, setDraft] = createSignal<DocSettings>(readDocSettings(null));
  const [baseline, setBaseline] = createSignal<DocSettings>(readDocSettings(null));
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    if (!props.open) {
      return;
    }
    const seeded = readDocSettings(props.meta);
    setDraft(seeded);
    setBaseline(seeded);
    setError(null);
    setSaving(false);
  });

  const patch = (key: DocSettingKey, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    const changes = pendingDocSettings(baseline(), draft());
    if (changes.length === 0) {
      props.onClose();
      return;
    }
    const base = `/api/customization/${encodeURIComponent(props.doctype)}`;
    setSaving(true);
    setError(null);
    let written = 0;
    for (const change of changes) {
      const outcome = change.clear
        ? await apiRequest({
            method: "DELETE",
            path: `${base}/properties/${encodeURIComponent(change.property)}`,
            body: null,
          })
        : await apiRequest({
            method: "POST",
            path: `${base}/properties`,
            body: {
              fieldname: null,
              property: change.property,
              value: change.value,
            },
          });
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        setError(errorText(outcome, `Could not write ${change.property}`));
        break;
      }
      written += 1;
    }
    setSaving(false);
    if (written !== changes.length) {
      return;
    }
    props.onNotify(
      "success",
      `${written} DocType ${written === 1 ? "setting" : "settings"} saved`,
    );
    await props.onSaved();
    props.onClose();
  };

  const render = (control: SettingControl) => (
    <label class="flex flex-col gap-1 text-xs font-medium">
      <span>{control.label}</span>
      <Show
        when={control.select}
        fallback={
          <Show
            when={control.multiline}
            fallback={
              <Input
                type="text"
                value={draft()[control.key]}
                onInput={(event) => patch(control.key, event.currentTarget.value)}
              />
            }
          >
            <Textarea
              rows={2}
              value={draft()[control.key]}
              onInput={(event) => patch(control.key, event.currentTarget.value)}
            />
          </Show>
        }
      >
        {(options) => (
          <Select
            value={draft()[control.key]}
            onChange={(event) => patch(control.key, event.currentTarget.value)}
          >
            <For each={options()}>
              {([value, label]) => <option value={value}>{label}</option>}
            </For>
          </Select>
        )}
      </Show>
      <Show when={control.hint}>
        {(hint) => <span class="font-normal text-muted-foreground">{hint()}</span>}
      </Show>
    </label>
  );

  return (
    <Dialog
      open={props.open}
      title="DocType settings"
      description={`Form and view properties of ${props.doctype}.`}
      onClose={props.onClose}
      class="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="default" disabled={saving()} onClick={() => void save()}>
            {saving() ? "Saving…" : "Save settings"}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-5">
        <Show when={error()}>
          {(message) => (
            <p
              class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {message()}
            </p>
          )}
        </Show>

        <section class="flex flex-col gap-3" aria-label="General settings">
          <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            General
          </h4>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <For each={GENERAL}>{(control) => render(control)}</For>
          </div>
        </section>

        <section class="flex flex-col gap-3 border-t pt-4" aria-label="List and calendar settings">
          <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            List and calendar
          </h4>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <For each={LIST_VIEW}>{(control) => render(control)}</For>
          </div>
        </section>

        <section class="flex flex-col gap-3 border-t pt-4" aria-label="Collection view settings">
          <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Kanban, tree and Gantt
          </h4>
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <For each={VIEWS}>{(control) => render(control)}</For>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
