
import { ariaBool } from "@/lib/aria";
/**
 * The `DocType`'s own settings, as a dialog of the layout editor.
 *
 * The tabs follow the collection views the DocType declares (`in_kanban`,
 * `in_calendar`, `in_tree_view`, `in_gantt`, `in_report_view`), exactly like
 * `edit_mode/settings/views.rs`: a doctype that adds a view gets its tab
 * without a code change, and `list` is always present because it is the
 * collection index of every doctype.
 *
 * Every input maps to a property `apply_doctype_property` applies, and a save
 * writes one `Property Setter` per change (with no `fieldname`), deleting it
 * when the user empties the input. Empty means "the declared metadata again",
 * never "an empty override".
 */

import { createTrackedEffect, createMemo, createSignal, For, Show, createEffect } from "solid-js";

import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { t } from "@/app/text";
import {
  availableViews,
  dateFields,
  groupingFields,
  labelFields,
  progressFields,
  selfLinkFields,
  VIEW_LABELS,
  type FieldOption,
  type ViewKind,
} from "@/lib/form-doctype";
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
  choices?: ReadonlyArray<[string, string]>;
  /** Choices derived from the metadata (a field picker). */
  fields?: (meta: unknown) => FieldOption[];
}

const GENERAL = (meta: unknown): readonly SettingControl[] => {
  const views = availableViews(meta);
  return [
    {
      key: "title_field",
      label: "components.form.settings.title_field",
      hint: "components.form.settings.title_field_hint",
    },
    {
      key: "naming_series",
      label: "components.form.settings.naming_series",
      hint: "components.form.settings.naming_series_hint",
    },
    {
      key: "description",
      label: "components.form.settings.doctype_description",
      multiline: true,
    },
    {
      key: "default_view",
      label: "components.form.view.default_view",
      hint: "components.form.view.default_view_hint",
      choices: [
        ["", "components.form.view.list"],
        ...views.map((view) => [view, VIEW_LABELS[view]] as [string, string]),
      ],
    },
  ];
};

const LIST_VIEW: readonly SettingControl[] = [
  {
    key: "sort_field",
    label: "components.form.view.sort_field",
    hint: "components.form.view.sort_field_hint",
  },
  {
    key: "sort_order",
    label: "components.form.view.sort_order",
    hint: "components.form.view.sort_order_hint",
    choices: [
      ["", "components.form.view.sort_default"],
      ["asc", "components.form.view.sort_asc"],
      ["desc", "components.form.view.sort_desc"],
    ],
  },
  {
    key: "search_fields",
    label: "components.form.view.search_fields",
    hint: "components.form.view.search_fields_hint",
  },
];

const VIEW_CONTROLS: Record<
  Exclude<ViewKind, "list" | "report">,
  readonly SettingControl[]
> = {
  kanban: [
    {
      key: "kanban_group_field",
      label: "components.form.view.group_field",
      hint: "components.form.view.group_field_hint",
      fields: groupingFields,
    },
    {
      key: "kanban_card_fields",
      label: "components.form.view.card_fields",
      hint: "components.form.view.card_fields_hint",
    },
  ],
  calendar: [
    {
      key: "date_field",
      label: "components.form.view.date_field",
      hint: "components.form.view.date_field_hint",
      fields: dateFields,
    },
    {
      key: "calendar_end_field",
      label: "components.form.view.end_field",
      hint: "components.form.view.calendar_end_hint",
      fields: dateFields,
    },
    {
      key: "calendar_title_field",
      label: "components.form.view.title_field",
      hint: "components.form.view.calendar_title_hint",
      fields: labelFields,
    },
  ],
  tree: [
    {
      key: "tree_parent_field",
      label: "components.form.view.parent_field",
      hint: "components.form.view.parent_field_hint",
      fields: selfLinkFields,
    },
    {
      key: "tree_label_field",
      label: "components.form.view.label_field",
      hint: "components.form.view.label_field_hint",
      fields: labelFields,
    },
    {
      key: "tree_expanded_levels",
      label: "components.form.view.expanded_levels",
      hint: "components.form.view.expanded_levels_hint",
    },
  ],
  gantt: [
    {
      key: "gantt_start_field",
      label: "components.form.view.start_field",
      hint: "components.form.view.start_field_hint",
      fields: dateFields,
    },
    {
      key: "gantt_end_field",
      label: "components.form.view.end_field",
      hint: "components.form.view.gantt_end_hint",
      fields: dateFields,
    },
    {
      key: "gantt_dependency_field",
      label: "components.form.view.dependency_field",
      hint: "components.form.view.dependency_field_hint",
      fields: selfLinkFields,
    },
    {
      key: "gantt_progress_field",
      label: "components.form.view.progress_field",
      hint: "components.form.view.progress_field_hint",
      fields: progressFields,
    },
  ],
};

export function LayoutSettings(props: LayoutSettingsProps) {
  const [draft, setDraft] = createSignal<DocSettings>(readDocSettings(null));
  const [baseline, setBaseline] = createSignal<DocSettings>(readDocSettings(null));
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<"general" | ViewKind>("general");

  createEffect(
    () => [props.open, props.meta] as const,
    ([open, meta]) => {
      if (!open) {
        return;
      }
      const seeded = readDocSettings(meta);
    setDraft(seeded);
    setBaseline(seeded);
      setError(null);
      setSaving(false);
      setTab("general");
    },
  );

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
        setError(errorText(
          outcome,
          t("components.form.settings.write_failed", [["property", change.property]]),
        ));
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
      t(
        written === 1
          ? "components.form.settings.saved_one"
          : "components.form.settings.saved",
        [["count", String(written)]],
      ),
    );
    await props.onSaved();
    props.onClose();
  };

  const choices = (control: SettingControl): ReadonlyArray<[string, string]> => {
    if (control.choices !== undefined) {
      return control.choices;
    }
    if (control.fields !== undefined) {
      return control.fields(props.meta).map(
        (option) => [option.name, option.label] as [string, string],
      );
    }
    return [];
  };

  const render = (control: SettingControl) => (
    <label class="flex flex-col gap-1 text-xs font-medium">
      <span>{t(control.label)}</span>
      <Show
        when={control.choices !== undefined || control.fields !== undefined}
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
        <Select
          value={draft()[control.key]}
          onChange={(event) => patch(control.key, event.currentTarget.value)}
        >
          <option value="">{t("components.form.settings.not_declared")}</option>
          <For each={choices(control)}>
            {([value, label]) => (
              <option value={value}>{control.choices === undefined ? label : t(label)}</option>
            )}
          </For>
        </Select>
      </Show>
      <Show when={control.hint}>
        {(hint) => <span class="font-normal text-muted-foreground">{t(hint())}</span>}
      </Show>
    </label>
  );

  const views = createMemo(() => availableViews(props.meta));
  const tabs = createMemo<Array<["general" | ViewKind, string]>>(() => [
    ["general", t("components.form.settings.general")],
    ...views().map((view) => [view, t(VIEW_LABELS[view])] as [ViewKind, string]),
  ]);
  // Stable across draft edits: a fresh array on every keystroke would remount
  // the controls and drop the cursor out of the input being typed into.
  const generalControls = createMemo(() => GENERAL(props.meta));

  const unsupported = (view: ViewKind) => view === "report";

  return (
    <Dialog
      open={props.open}
      title={t("components.form.menu.doctype_settings")}
      description={t("components.form.settings.description", [["doctype", props.doctype]])}
      onClose={props.onClose}
      class="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="default" disabled={saving()} onClick={() => void save()}>
            {saving() ? t("components.form.settings.saving") : t("components.form.settings.save")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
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

        <div
          class="flex flex-wrap gap-1 border-b pb-2"
          role="tablist"
          aria-label={t("components.form.view.settings_aria")}
          onKeyDown={(event) => {
            const values = tabs().map(([value]) => value);
            const direction =
              event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (direction === 0 || values.length === 0) {
              return;
            }
            event.preventDefault();
            const index = Math.max(0, values.indexOf(tab()));
            const next = values[(index + direction + values.length) % values.length];
            if (next !== undefined) {
              setTab(next);
              queueMicrotask(() =>
                document.getElementById(`layout-settings-tab-${next}`)?.focus(),
              );
            }
          }}
        >
          <For each={tabs()}>
            {([value, label]) => (
              <button
                id={`layout-settings-tab-${value}`}
                type="button"
                role="tab"
                tabindex={tab() === value ? 0 : -1}
                aria-selected={ariaBool(tab() === value)}
                class={`rounded-md px-3 py-1.5 text-sm ${
                  tab() === value
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:bg-accent"
                }`}
                onClick={() => setTab(value)}
              >
                {label}
              </button>
            )}
          </For>
        </div>

        <Show when={tab() === "general"}>
          <section
            role="tabpanel"
            id="layout-settings-panel-general"
            aria-labelledby="layout-settings-tab-general"
            class="flex flex-col gap-3"
            aria-label={t("components.form.settings.general_aria")}
          >
            <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t("components.form.settings.general")}
            </h4>
            <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
              <For each={generalControls()}>{(control) => render(control)}</For>
            </div>
          </section>
        </Show>

        <Show when={tab() === "list"}>
          <section
            role="tabpanel"
            id="layout-settings-panel-list"
            aria-labelledby="layout-settings-tab-list"
            class="flex flex-col gap-3"
            aria-label={t("components.form.view.settings_aria")}
          >
            <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t("components.form.view.list")}
            </h4>
            <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
              <For each={LIST_VIEW}>{(control) => render(control)}</For>
            </div>
          </section>
        </Show>

        <Show when={tab() !== "general" && tab() !== "list"}>
          <section
            role="tabpanel"
            id={`layout-settings-panel-${tab()}`}
            aria-labelledby={`layout-settings-tab-${tab()}`}
            class="flex flex-col gap-3"
            aria-label={t("components.form.view.settings_aria")}
          >
            <h4 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t(VIEW_LABELS[tab() as ViewKind])}
            </h4>
            <Show
              when={!unsupported(tab() as ViewKind)}
              fallback={
                <p class="rounded-lg border border-dashed bg-muted/40 p-3 text-xs text-muted-foreground">
                  {t("components.form.view.report_detail")}
                </p>
              }
            >
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <For
                  each={
                    VIEW_CONTROLS[
                      tab() as Exclude<ViewKind, "list" | "report">
                    ] ?? []
                  }
                >
                  {(control) => render(control)}
                </For>
              </div>
            </Show>
          </section>
        </Show>
      </div>
    </Dialog>
  );
}
