/**
 * The layout editor at `/desk/:module/:doctype/layout`.
 *
 * The form route's `layout` segment opens this canvas: the same `FormView` the
 * document form renders, but every field is a selectable row and the right
 * column becomes a properties inspector. A save writes **property setters**
 * (`/api/customization/<doctype>/properties`), which the engine applies to the
 * effective metadata on the next read — a compiled field moves and changes just
 * like a custom one, exactly as `edit_mode/*` does in the Leptos Desk.
 *
 * Functional slice: positions are edited with `insert_after` (up/down/“move
 * before”), which is enough to move a field between sections and columns
 * because the section and column breaks are ordinary fields in that list.
 * Creating and deleting custom fields is supported, as are the listing flags
 * (`in_list_view`, `in_standard_filter`, `unique`), the DocType-level settings
 * dialog and the whole-customization fixture export. Drag-and-drop reordering,
 * the scoped (ticked) export and the remaining advanced field properties are
 * the gaps named at the bottom of the inspector.
 */

import { ariaBool, boolAttr } from "@/lib/aria";
import { on } from "@/lib/solid-compat";


import { createTrackedEffect, createSignal, For, onCleanup, onSettled, Show, createEffect } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { t } from "@/app/text";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { metaText } from "@/lib/form-doctype";
import { dropAnchor, fieldLabel, isRecord, itemIndex } from "@/lib/form-layout";
import type { FieldState, FormView } from "@/types/bridge";

import {
  jsonBody,
  parseCustomization,
  type CustomFieldSpec,
  type Customization,
} from "./api-types";
import { LayoutExport } from "./LayoutExport";
import { LayoutSettings } from "./LayoutSettings";

const FIELD_TYPES = [
  "Data",
  "Text",
  "Small Text",
  "Long Text",
  "Text Editor",
  "Markdown Editor",
  "Code",
  "HTML Editor",
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Check",
  "Select",
  "Date",
  "Datetime",
  "Time",
  "Week",
  "Color",
  "Password",
  "Email",
  "Phone",
  "URL",
  "JSON",
  "Attach",
  "Attach Image",
  "Attachment Gallery",
  "Geolocation",
  "Signature",
  "Barcode",
  "Rating",
  "Duration",
  "Table MultiSelect",
  "Link",
  "Dynamic Link",
  "Table",
  "HTML",
  "Heading",
  "Button",
  "Widget",
  "Read Only",
  "Tab Break",
  "Section Break",
  "Column Break",
] as const;

type HistoryOp =
  | {
      kind: "property";
      fieldname: string;
      property: string;
      before: string | null;
      after: string | null;
    }
  | { kind: "field-create"; spec: CustomFieldSpec }
  | { kind: "field-delete"; spec: CustomFieldSpec };

interface Draft {
  label: string;
  fieldtype: string;
  options: string;
  defaultValue: string;
  description: string;
  dependsOn: string;
  placeholder: string;
  reqd: boolean;
  hidden: boolean;
  readOnly: boolean;
  bold: boolean;
  allowOnSubmit: boolean;
  fetchFrom: string;
  fetchIfEmpty: boolean;
  precision: string;
  maxLength: string;
  minValue: string;
  maxValue: string;
  /** Listing properties, seeded from the effective metadata. */
  inListView: boolean;
  inStandardFilter: boolean;
  unique: boolean;
  /** Advanced properties the engine applies but the first section omits. */
  inGlobalSearch: boolean;
  ignoreUserPermissions: boolean;
  permlevel: string;
  mask: boolean;
}

const EMPTY_DRAFT: Draft = {
  label: "",
  fieldtype: "Data",
  options: "",
  defaultValue: "",
  description: "",
  dependsOn: "",
  placeholder: "",
  reqd: false,
  hidden: false,
  readOnly: false,
  bold: false,
  allowOnSubmit: false,
  fetchFrom: "",
  fetchIfEmpty: false,
  precision: "",
  maxLength: "",
  minValue: "",
  maxValue: "",
  inListView: false,
  inStandardFilter: false,
  unique: false,
  inGlobalSearch: false,
  ignoreUserPermissions: false,
  permlevel: "",
  mask: false,
};

export interface LayoutEditorProps {
  view: FormView;
  module: string;
  onRefresh: () => Promise<void>;
  onNotify: (level: "info" | "success" | "warning" | "error", text: string) => void;
}

export function LayoutEditor(props: LayoutEditorProps) {
  const [custom, setCustom] = createSignal<Customization | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal<Draft>({ ...EMPTY_DRAFT });
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [undoStack, setUndoStack] = createSignal<HistoryOp[]>([]);
  const [redoStack, setRedoStack] = createSignal<HistoryOp[]>([]);
  const [moveBefore, setMoveBefore] = createSignal("");
  const [creating, setCreating] = createSignal<CustomFieldSpec | null>(null);
  const [meta, setMeta] = createSignal<unknown>(null);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [exportOpen, setExportOpen] = createSignal(false);
  const [dragging, setDragging] = createSignal<string | null>(null);

  const base = () => `/api/customization/${encodeURIComponent(props.view.doctype)}`;
  const flatFields = () => props.view.fields;
  const flatNames = () => flatFields().map((field) => field.fieldname);

  const loadCustom = async () => {
    const outcome = await apiGet(base());
    if (outcome.ok && outcome.status >= 200 && outcome.status < 300) {
      setCustom(parseCustomization(outcome.body));
    }
  };

  // The effective metadata carries the listing flags (`in_list_view`,
  // `unique`, `in_standard_filter`) and the DocType-level settings. `FormView`
  // projects fields for rendering, not every property, so the editor reads the
  // metadata endpoint too — the same source `edit_mode` seeds from.
  const loadMeta = async () => {
    const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(props.view.doctype)}`);
    if (outcome.ok && outcome.status >= 200 && outcome.status < 300) {
      setMeta(outcome.body);
    }
  };

  createEffect(
    () => props.view.doctype,
    () => {
      void loadCustom();
      void loadMeta();
    },
  );

  /** One raw field of the effective metadata, when it is there. */
  const metaField = (fieldname: string): Record<string, unknown> | null => {
    const source = meta();
    if (!isRecord(source)) {
      return null;
    }
    const fields = source["fields"];
    if (!Array.isArray(fields)) {
      return null;
    }
    for (const entry of fields) {
      if (isRecord(entry) && entry["fieldname"] === fieldname) {
        return entry;
      }
    }
    return null;
  };

  const metaFlag = (fieldname: string, property: string): boolean =>
    metaField(fieldname)?.[property] === true;

  const setterFor = (fieldname: string, property: string): string | null => {
    const found = custom()?.properties.find(
      (setter) => setter.fieldname === fieldname && setter.property === property,
    );
    return found === undefined ? null : found.value;
  };

  const seed = (field: FieldState): Draft => ({
    label: field.label,
    fieldtype: field.fieldtype,
    options: field.options ?? "",
    defaultValue: setterFor(field.fieldname, "default") ?? "",
    description: field.description ?? "",
    dependsOn: field.depends_on ?? "",
    placeholder: field.placeholder ?? "",
    reqd: field.reqd,
    hidden: setterFor(field.fieldname, "hidden") === "1",
    readOnly: field.read_only,
    bold: field.bold,
    allowOnSubmit: setterFor(field.fieldname, "allow_on_submit") === "1",
    fetchFrom: field.fetch_from ?? "",
    fetchIfEmpty: field.fetch_if_empty,
    precision: field.precision === null ? "" : String(field.precision),
    maxLength: field.max_length === null ? "" : String(field.max_length),
    minValue: field.min_value ?? "",
    maxValue: field.max_value ?? "",
    inListView: metaFlag(field.fieldname, "in_list_view"),
    inStandardFilter: metaFlag(field.fieldname, "in_standard_filter"),
    unique: metaFlag(field.fieldname, "unique"),
    inGlobalSearch: metaFlag(field.fieldname, "in_global_search"),
    ignoreUserPermissions: metaFlag(field.fieldname, "ignore_user_permissions"),
    permlevel: metaText(meta(), field.fieldname, "permlevel"),
    mask: metaFlag(field.fieldname, "mask"),
  });

  const selectedField = () =>
    selected() === null
      ? undefined
      : flatFields().find((field) => field.fieldname === selected());

  createTrackedEffect(
    on(
      () => [selected(), custom(), meta()] as const,
      () => {
        const field = selectedField();
        if (field === undefined) {
          return;
        }
        setDraft(seed(field));
        setMoveBefore("");
        setError(null);
      },
    ),
  );

  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const isDirty = () => {
    const field = selectedField();
    if (field === undefined) {
      return false;
    }
    return JSON.stringify(seed(field)) !== JSON.stringify(draft());
  };

  /* --------------------------------------------------------------- writes */

  const writeProperty = async (
    fieldname: string,
    property: string,
    value: string | null,
  ): Promise<boolean> => {
    const request =
      value === null
        ? apiRequest({
            method: "DELETE",
            path: `${base()}/properties/${encodeURIComponent(property)}?fieldname=${encodeURIComponent(fieldname)}`,
            body: null,
          })
        : apiRequest({
            method: "POST",
            path: `${base()}/properties`,
            body: { fieldname, property, value },
          });
    const outcome = await request;
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(
        errorText(outcome, t("components.form.layout.write_failed", [["property", property]])),
      );
      return false;
    }
    return true;
  };

  const record = (op: HistoryOp) => {
    setUndoStack((current) => [...current, op]);
    setRedoStack([]);
  };

  const saveDraft = async () => {
    const field = selectedField();
    if (field === undefined) {
      return;
    }
    const before = seed(field);
    const after = draft();
    const changes: Array<{ property: string; before: string | null; after: string | null }> = [];
    const textPair = (property: string, oldValue: string, newValue: string) => {
      if (oldValue === newValue) {
        return;
      }
      const previous = setterFor(field.fieldname, property);
      // Clearing a value only restores the declared one when a setter exists.
      // Deleting a setter that was never written would answer 404 and turn a
      // no-op into an error banner.
      if (newValue.trim() === "") {
        if (previous !== null) {
          changes.push({ property, before: previous, after: null });
        }
        return;
      }
      changes.push({ property, before: previous, after: newValue });
    };
    const flagPair = (property: string, oldValue: boolean, newValue: boolean) => {
      if (oldValue === newValue) {
        return;
      }
      const previous = setterFor(field.fieldname, property);
      if (!newValue) {
        if (previous !== null) {
          changes.push({ property, before: previous, after: null });
        }
        return;
      }
      changes.push({ property, before: previous, after: "1" });
    };

    textPair("label", before.label, after.label.trim());
    textPair("fieldtype", before.fieldtype, after.fieldtype);
    textPair("options", before.options, after.options);
    textPair("description", before.description, after.description);
    textPair("depends_on", before.dependsOn, after.dependsOn);
    textPair("placeholder", before.placeholder, after.placeholder);
    textPair("default", before.defaultValue, after.defaultValue);
    textPair("fetch_from", before.fetchFrom, after.fetchFrom);
    textPair("precision", before.precision, after.precision.trim());
    textPair("max_length", before.maxLength, after.maxLength.trim());
    textPair("min_value", before.minValue, after.minValue.trim());
    textPair("max_value", before.maxValue, after.maxValue.trim());
    flagPair("reqd", before.reqd, after.reqd);
    flagPair("read_only", before.readOnly, after.readOnly);
    flagPair("bold", before.bold, after.bold);
    flagPair("hidden", before.hidden, after.hidden);
    flagPair("allow_on_submit", before.allowOnSubmit, after.allowOnSubmit);
    flagPair("fetch_if_empty", before.fetchIfEmpty, after.fetchIfEmpty);
    flagPair("in_list_view", before.inListView, after.inListView);
    flagPair("in_standard_filter", before.inStandardFilter, after.inStandardFilter);
    flagPair("unique", before.unique, after.unique);
    flagPair("in_global_search", before.inGlobalSearch, after.inGlobalSearch);
    flagPair(
      "ignore_user_permissions",
      before.ignoreUserPermissions,
      after.ignoreUserPermissions,
    );
    textPair("permlevel", before.permlevel, after.permlevel.trim());
    flagPair("mask", before.mask, after.mask);

    if (changes.length === 0) {
      setError(null);
      return;
    }

    setSaving(true);
    setError(null);
    let written = 0;
    for (const change of changes) {
      if (await writeProperty(field.fieldname, change.property, change.after)) {
        written += 1;
        record({
          kind: "property",
          fieldname: field.fieldname,
          property: change.property,
          before: change.before,
          after: change.after,
        });
      }
    }
    setSaving(false);
    if (written > 0) {
      props.onNotify(
        "success",
        t(
          written === 1
            ? "components.form.layout.property_saved"
            : "components.form.layout.properties_saved",
          [["count", String(written)]],
        ),
      );
      await props.onRefresh();
      await loadCustom();
    } else {
      // Nothing could be written (all edits only "cleared" a declared value):
      // put the inspector back on the effective metadata instead of leaving an
      // empty box that looks like a pending change.
      setDraft(before);
    }
  };

  const runOp = async (op: HistoryOp, forward: boolean): Promise<boolean> => {
    if (op.kind === "property") {
      const value = forward ? op.after : op.before;
      return writeProperty(op.fieldname, op.property, value);
    }
    if (op.kind === "field-create") {
      if (forward) {
        const outcome = await apiRequest({
          method: "POST",
          path: `${base()}/fields`,
          body: jsonBody(op.spec),
        });
        return outcome.ok && outcome.status >= 200 && outcome.status < 300;
      }
      const outcome = await apiRequest({
        method: "DELETE",
        path: `${base()}/fields/${encodeURIComponent(op.spec.fieldname)}`,
        body: null,
      });
      return outcome.ok && outcome.status >= 200 && outcome.status < 300;
    }
    // field-delete
    if (forward) {
      const outcome = await apiRequest({
        method: "DELETE",
        path: `${base()}/fields/${encodeURIComponent(op.spec.fieldname)}`,
        body: null,
      });
      return outcome.ok && outcome.status >= 200 && outcome.status < 300;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/fields`,
      body: jsonBody(op.spec),
    });
    return outcome.ok && outcome.status >= 200 && outcome.status < 300;
  };

  const step = async (redo: boolean) => {
    const stack = redo ? redoStack() : undoStack();
    const op = stack[stack.length - 1];
    if (op === undefined) {
      return;
    }
    setSaving(true);
    if (!(await runOp(op, redo))) {
      setError(t("components.form.layout.undo_failed"));
      setSaving(false);
      return;
    }
    if (redo) {
      setRedoStack((current) => current.slice(0, -1));
      setUndoStack((current) => [...current, op]);
    } else {
      setUndoStack((current) => current.slice(0, -1));
      setRedoStack((current) => [...current, op]);
    }
    setSaving(false);
    await props.onRefresh();
    await loadCustom();
  };

  // Ctrl/⌘+Z and Ctrl/⌘+Shift+Z over the layout operation stack, exactly like
  // `topbar/shortcuts.rs`. An editable target keeps the browser's own text
  // undo: hijacking it inside a property input would make the editor feel
  // broken.
  onSettled(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["input", "textarea", "select"].includes(target.tagName.toLowerCase()))
      ) {
        return;
      }
      event.preventDefault();
      void step(event.shiftKey);
    };
    window.addEventListener("keydown", handler);


    return () => window.removeEventListener("keydown", handler);
  });


  /* ---------------------------------------------------------------- moves */

  const moveField = async (fieldname: string, before: string) => {
    const anchor = dropAnchor(flatNames(), fieldname, before);
    if (anchor === null) {
      return;
    }
    await moveWithAnchor(fieldname, anchor);
  };

  const moveWithAnchor = async (fieldname: string, anchor: string) => {
    const previous = setterFor(fieldname, "insert_after");
    if (previous === anchor) {
      return;
    }
    if (!(await writeProperty(fieldname, "insert_after", anchor))) {
      return;
    }
    record({
      kind: "property",
      fieldname,
      property: "insert_after",
      before: previous,
      after: anchor,
    });
    props.onNotify("success", t("components.form.write.done.move"));
    await props.onRefresh();
    await loadCustom();
  };

  const moveToEnd = async (fieldname: string) => {
    const names = flatNames().filter((name) => name !== fieldname);
    const last = names[names.length - 1];
    if (last !== undefined) {
      await moveWithAnchor(fieldname, last);
    }
  };

  const moveUp = (fieldname: string) => {
    const names = flatNames();
    const index = names.indexOf(fieldname);
    const before = index > 0 ? names[index - 1] : undefined;
    if (before !== undefined) {
      void moveField(fieldname, before);
    }
  };

  const moveDown = (fieldname: string) => {
    const names = flatNames();
    const index = names.indexOf(fieldname);
    const before = index >= 0 ? names[index + 2] : undefined;
    if (before !== undefined) {
      void moveField(fieldname, before);
    } else {
      void moveToEnd(fieldname);
    }
  };

  /* --------------------------------------------------------------- create */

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

  const commitCreate = async () => {
    const spec = creating();
    if (spec === null) {
      return;
    }
    if (!/^[a-z][a-z0-9_]*$/.test(spec.fieldname)) {
      setError(t("components.form.layout.fieldname_invalid"));
      return;
    }
    setSaving(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/fields`,
      body: jsonBody(spec),
    });
    setSaving(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.layout.create_failed")));
      return;
    }
    record({ kind: "field-create", spec });
    setCreating(null);
    setSelected(spec.fieldname);
    props.onNotify(
      "success",
      t("components.form.layout.field_created", [["field", spec.fieldname]]),
    );
    await props.onRefresh();
    await loadCustom();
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
    setSaving(true);
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/fields/${encodeURIComponent(spec.fieldname)}`,
      body: null,
    });
    setSaving(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.layout.delete_failed")));
      return;
    }
    record({ kind: "field-delete", spec });
    if (selected() === spec.fieldname) {
      setSelected(null);
    }
    props.onNotify(
      "success",
      t("components.form.layout.field_deleted", [["field", spec.fieldname]]),
    );
    await props.onRefresh();
    await loadCustom();
  };

  /* ---------------------------------------------------------------- render */

  const sectionBreakFor = (tab: string, heading: string): FieldState | undefined => {
    const fields = flatFields();
    const sectionIndex = props.view.sections.findIndex(
      (section) => section.tab === tab && section.heading === heading,
    );
    if (sectionIndex < 0) {
      return undefined;
    }
    const section = props.view.sections[sectionIndex];
    const first = section?.items[0];
    if (first === undefined) {
      return undefined;
    }
    for (let index = itemIndex(first) - 1; index >= 0; index -= 1) {
      const field = fields[index];
      if (field === undefined) {
        break;
      }
      if (field.fieldtype === "Section Break") {
        return field;
      }
      if (field.fieldtype === "Tab Break") {
        break;
      }
    }
    return undefined;
  };

  const tabBreakFor = (tab: string): FieldState | undefined =>
    flatFields().find(
      (field) => field.fieldtype === "Tab Break" && field.fieldname.trim() === tab,
    );

  /** The column breaks of one section, in reading order, for direct selection. */
  const columnBreaksFor = (tab: string, heading: string): FieldState[] => {
    const fields = flatFields();
    const breakField = sectionBreakFor(tab, heading);
    const start = breakField === undefined ? 0 : fields.indexOf(breakField) + 1;
    if (start < 0) {
      return [];
    }
    const out: FieldState[] = [];
    for (let index = start; index < fields.length; index += 1) {
      const field = fields[index];
      if (field === undefined) {
        break;
      }
      // The next section or tab closes the run: a column break there belongs
      // to the following section.
      if (field.fieldtype === "Section Break" || field.fieldtype === "Tab Break") {
        break;
      }
      if (field.fieldtype === "Column Break") {
        out.push(field);
      }
    }
    return out;
  };

  const isBreak = (field: FieldState) =>
    field.fieldtype === "Tab Break" ||
    field.fieldtype === "Section Break" ||
    field.fieldtype === "Column Break";

  const exitHref = () =>
    `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(props.view.doctype)}`;

  return (
    <section class="flex min-w-0 flex-col gap-3" aria-labelledby="layout-title">
      <header class="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2">
        <a class="ferris-button ferris-button--ghost inline-flex h-8 items-center rounded-md px-2" href={exitHref()}>
          <span aria-hidden="true">←</span> {t("components.form.menu.back_to_list")}
        </a>
        <div class="min-w-0 flex-1">
          <h1 id="layout-title" class="truncate text-base font-semibold">
            {t("components.form.layout.title", [["doctype", props.view.doctype]])}
          </h1>
          <p class="text-xs text-muted-foreground">
            {t("components.form.layout.subtitle")}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("components.form.layout.undo")}
          disabled={saving() || undoStack().length === 0}
          onClick={() => void step(false)}
        >
          <span aria-hidden="true">↶</span> {t("components.form.layout.undo_short")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("components.form.layout.redo")}
          disabled={saving() || redoStack().length === 0}
          onClick={() => void step(true)}
        >
          <span aria-hidden="true">↷</span> {t("components.form.layout.redo_short")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={saving()}
          onClick={() => {
            void props.onRefresh();
            void loadCustom();
            void loadMeta();
          }}
        >
          {t("components.form.menu.reload")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={saving() || meta() === null}
          onClick={() => setSettingsOpen(true)}
        >
          {t("components.form.menu.doctype_settings")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={saving()}
          onClick={() => setExportOpen(true)}
        >
          {t("components.form.menu.export_fixtures")}
        </Button>
        <a class="ferris-button ferris-button--outline inline-flex h-8 items-center rounded-md border px-3 text-sm" href={exitHref()}>
          {t("components.form.menu.exit_layout")}
        </a>
      </header>

      <Show when={error()}>
        {(message) => (
          <p class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            {message()}
          </p>
        )}
      </Show>

      <div class="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div class="flex min-w-0 flex-col gap-4">
          <For each={props.view.tabs}>
            {(tab) => {
              const tabValue = () => tab[0];
              const tabLabel = () => tab[1];
              const tabBreak = () => tabBreakFor(tabValue());
              return (
                <div class="flex min-w-0 flex-col gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <h2 class="text-sm font-semibold text-foreground">
                      {tabLabel() === "" ? t("components.form.general") : tabLabel()}
                    </h2>
                    <Show when={tabBreak()}>
                      {(field) => (
                        <Button
                          variant="ghost"
                          size="sm"
                          class="h-6 px-2 text-xs text-muted-foreground"
                          onClick={() => setSelected(field().fieldname)}
                        >
                          {t("components.form.layout.tab_properties")}
                        </Button>
                      )}
                    </Show>
                  </div>

                  <For
                    each={props.view.sections.filter((section) => section.tab === tabValue())}
                  >
                    {(section) => {
                      const breakField = () => sectionBreakFor(section.tab, section.heading);
                      return (
                        <section class="rounded-xl border bg-card p-3">
                          <div class="mb-2 flex flex-wrap items-center gap-2">
                            <h3 class="text-sm font-medium">
                              {section.heading === ""
                                ? t("components.form.layout.general_section")
                                : section.heading}
                            </h3>
                            <Badge variant="secondary" size="sm">
                              {t(
                                section.cols === 1
                                  ? "components.form.layout.column"
                                  : "components.form.layout.columns",
                                [["count", String(section.cols)]],
                              )}
                            </Badge>
                            <Show when={breakField()}>
                              {(field) => (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  class="h-6 px-2 text-xs text-muted-foreground"
                                  onClick={() => setSelected(field().fieldname)}
                                >
                                  {t("components.form.layout.section_properties")}
                                </Button>
                              )}
                            </Show>
                            <For each={columnBreaksFor(section.tab, section.heading)}>
                              {(field, index) => (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  class="h-6 px-2 text-xs text-muted-foreground"
                                  onClick={() => setSelected(field.fieldname)}
                                >
                                  {t("components.form.layout.column_properties", [
                                    ["index", String(index() + 1)],
                                  ])}
                                </Button>
                              )}
                            </For>
                          </div>

                          <ul class="flex flex-col divide-y divide-border">
                            <For each={section.items}>
                              {(item) => {
                                const field = () => flatFields()[itemIndex(item)];
                                return (
                                  <Show when={field()}>
                                    {(current) => (
                                      <li
                                        class={`flex min-w-0 items-center gap-2 py-1.5 ${
                                          dragging() === current().fieldname
                                            ? "opacity-60"
                                            : ""
                                        }`}
                                        draggable={boolAttr(!saving())}
                                        onDragStart={(event) => {
                                          setDragging(current().fieldname);
                                          if (event.dataTransfer !== null) {
                                            event.dataTransfer.effectAllowed = "move";
                                            event.dataTransfer.setData(
                                              "text/plain",
                                              current().fieldname,
                                            );
                                          }
                                        }}
                                        onDragEnd={() => setDragging(null)}
                                        onDragOver={(event) => {
                                          const from = dragging();
                                          if (from !== null && from !== current().fieldname) {
                                            event.preventDefault();
                                            if (event.dataTransfer !== null) {
                                              event.dataTransfer.dropEffect = "move";
                                            }
                                          }
                                        }}
                                        onDrop={(event) => {
                                          event.preventDefault();
                                          const from = dragging();
                                          setDragging(null);
                                          if (from !== null && from !== current().fieldname) {
                                            void moveField(from, current().fieldname);
                                          }
                                        }}
                                      >
                                        <button
                                          type="button"
                                          class="shrink-0 cursor-grab text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
                                          aria-label={t("components.form.layout.drag_field", [
                                            ["field", current().fieldname],
                                          ])}
                                          title={t("components.form.edit_mode.drag_hint")}
                                        >
                                          <span aria-hidden="true">⠿</span>
                                        </button>
                                        <button
                                          type="button"
                                          class={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                                            selected() === current().fieldname
                                              ? "bg-accent text-accent-foreground"
                                              : ""
                                          }`}
                                          aria-pressed={ariaBool(selected() === current().fieldname)}
                                          onClick={() => setSelected(current().fieldname)}
                                        >
                                          <span class="min-w-0 truncate font-medium">
                                            {fieldLabel(current())}
                                          </span>
                                          <span class="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                            {current().fieldname}
                                          </span>
                                          <Badge variant="outline" size="sm">
                                            {current().fieldtype}
                                          </Badge>
                                          <Show when={current().reqd}>
                                            <Badge variant="warning" size="sm">
                                              {t("components.form.edit_mode.required")}
                                            </Badge>
                                          </Show>
                                          <Show when={current().read_only}>
                                            <Badge variant="muted" size="sm">
                                              {t("components.form.edit_mode.read_only")}
                                            </Badge>
                                          </Show>
                                          <Show when={isBreak(current())}>
                                            <Badge variant="secondary" size="sm">
                                              {t("components.form.layout.marker")}
                                            </Badge>
                                          </Show>
                                        </button>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          aria-label={t("components.form.layout.move_up", [
                                            ["field", current().fieldname],
                                          ])}
                                          disabled={saving()}
                                          onClick={() => moveUp(current().fieldname)}
                                        >
                                          <span aria-hidden="true">↑</span>
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          aria-label={t("components.form.layout.move_down", [
                                            ["field", current().fieldname],
                                          ])}
                                          disabled={saving()}
                                          onClick={() => moveDown(current().fieldname)}
                                        >
                                          <span aria-hidden="true">↓</span>
                                        </Button>
                                      </li>
                                    )}
                                  </Show>
                                );
                              }}
                            </For>
                          </ul>
                        </section>
                      );
                    }}
                  </For>
                </div>
              );
            }}
          </For>

          <section class="rounded-xl border bg-card p-3">
            <div class="flex items-center justify-between gap-2">
              <h2 class="text-sm font-semibold">
                {t("components.form.export.custom_fields")}
              </h2>
              <Button variant="outline" size="sm" disabled={saving()} onClick={beginCreate}>
                {t("components.form.edit_mode.new_field")}
              </Button>
            </div>
            <Show
              when={(custom()?.fields.length ?? 0) > 0}
              fallback={
                <p class="mt-2 text-xs text-muted-foreground">
                  {t("components.form.layout.no_custom_fields")}
                </p>
              }
            >
              <ul class="mt-2 flex flex-col divide-y divide-border">
                <For each={custom()?.fields ?? []}>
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
                        disabled={saving()}
                        onClick={() => void deleteCustomField(spec)}
                      >
                        {t("components.form.edit_mode.delete_field")}
                      </Button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>

            <Show when={creating()}>
              {(spec) => (
                <div class="mt-3 flex flex-col gap-2 rounded-lg border border-dashed p-3">
                  <div class="grid gap-2 sm:grid-cols-2">
                    <label class="flex flex-col gap-1 text-xs font-medium">
                      {t("components.form.edit_mode.field_name")}
                      <Input
                        value={spec().fieldname}
                        placeholder={t("components.form.layout.fieldname_placeholder")}
                        onInput={(event) => patchCreate({ fieldname: event.currentTarget.value })}
                      />
                    </label>
                    <label class="flex flex-col gap-1 text-xs font-medium">
                      {t("components.form.edit_mode.type")}
                      <Select
                        value={spec().fieldtype}
                        onChange={(event) => patchCreate({ fieldtype: event.currentTarget.value })}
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
                        onInput={(event) => patchCreate({ label: event.currentTarget.value })}
                      />
                    </label>
                    <label class="flex flex-col gap-1 text-xs font-medium">
                      {t("components.form.edit_mode.options")}
                      <Input
                        value={spec().options ?? ""}
                        onInput={(event) => patchCreate({ options: event.currentTarget.value })}
                      />
                    </label>
                    <label class="flex flex-col gap-1 text-xs font-medium">
                      {t("components.form.edit_mode.insert_after")}
                      <Select
                        value={spec().insert_after ?? ""}
                        onChange={(event) =>
                          patchCreate({ insert_after: event.currentTarget.value || undefined })
                        }
                      >
                        <option value="">{t("components.form.layout.append")}</option>
                        <For each={flatNames()}>
                          {(name) => <option value={name}>{name}</option>}
                        </For>
                      </Select>
                    </label>
                    <label class="flex items-center gap-2 self-end text-xs font-medium">
                      <Checkbox
                        checked={spec().reqd}
                        onChange={(event) => patchCreate({ reqd: event.currentTarget.checked })}
                      />
                      {t("components.form.edit_mode.required")}
                    </label>
                  </div>
                  <div class="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setCreating(null)}>
                      {t("common.cancel")}
                    </Button>
                    <Button variant="default" size="sm" disabled={saving()} onClick={() => void commitCreate()}>
                      {t("components.form.layout.create_field")}
                    </Button>
                  </div>
                </div>
              )}
            </Show>
          </section>
        </div>

        <aside
          class="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3"
          aria-label={t("components.form.edit_mode.field_properties")}
        >
          <h2 class="text-sm font-semibold">
            {t("components.form.edit_mode.field_properties")}
          </h2>
          <Show
            when={selectedField()}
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
                    value={draft().label}
                    onInput={(event) => patch("label", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.type")}
                  <Select
                    value={draft().fieldtype}
                    disabled={isBreak(field())}
                    onChange={(event) => patch("fieldtype", event.currentTarget.value)}
                  >
                    <For each={FIELD_TYPES}>
                      {(type) => <option value={type}>{type}</option>}
                    </For>
                    <Show
                      when={!(FIELD_TYPES as readonly string[]).includes(draft().fieldtype)}
                    >
                      <option value={draft().fieldtype}>{draft().fieldtype}</option>
                    </Show>
                  </Select>
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.layout.options_newline")}
                  <Textarea
                    rows={2}
                    value={draft().options}
                    onInput={(event) => patch("options", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.default_value")}
                  <Input
                    value={draft().defaultValue}
                    onInput={(event) => patch("defaultValue", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.description")}
                  <Textarea
                    rows={2}
                    value={draft().description}
                    onInput={(event) => patch("description", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.placeholder_field")}
                  <Input
                    value={draft().placeholder}
                    onInput={(event) => patch("placeholder", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.visibility_condition")}
                  <Input
                    value={draft().dependsOn}
                    placeholder={t("components.form.edit_mode.depends_example")}
                    onInput={(event) => patch("dependsOn", event.currentTarget.value)}
                  />
                </label>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.edit_mode.prop.fetch_from")}
                  <Input
                    value={draft().fetchFrom}
                    placeholder={t("components.form.layout.fetch_from_placeholder")}
                    onInput={(event) => patch("fetchFrom", event.currentTarget.value)}
                  />
                </label>

                <div class="grid grid-cols-2 gap-2">
                  <label class="flex flex-col gap-1 text-xs font-medium">
                    {t("components.form.edit_mode.prop.precision")}
                    <Input
                      value={draft().precision}
                      inputmode="numeric"
                      onInput={(event) => patch("precision", event.currentTarget.value)}
                    />
                  </label>
                  <label class="flex flex-col gap-1 text-xs font-medium">
                    {t("components.form.edit_mode.prop.max_length")}
                    <Input
                      value={draft().maxLength}
                      inputmode="numeric"
                      onInput={(event) => patch("maxLength", event.currentTarget.value)}
                    />
                  </label>
                  <label class="flex flex-col gap-1 text-xs font-medium">
                    {t("components.form.edit_mode.prop.min_value")}
                    <Input
                      value={draft().minValue}
                      onInput={(event) => patch("minValue", event.currentTarget.value)}
                    />
                  </label>
                  <label class="flex flex-col gap-1 text-xs font-medium">
                    {t("components.form.edit_mode.prop.max_value")}
                    <Input
                      value={draft().maxValue}
                      onInput={(event) => patch("maxValue", event.currentTarget.value)}
                    />
                  </label>
                </div>

                <div class="flex flex-col gap-1">
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().reqd}
                      onChange={(event) => patch("reqd", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.required")}
                  </label>
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().readOnly}
                      onChange={(event) => patch("readOnly", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.read_only")}
                  </label>
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().hidden}
                      onChange={(event) => patch("hidden", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.hidden")}
                  </label>
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().bold}
                      onChange={(event) => patch("bold", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.prop.bold")}
                  </label>
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().allowOnSubmit}
                      onChange={(event) => patch("allowOnSubmit", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.prop.allow_on_submit")}
                  </label>
                  <label class="flex items-center gap-2 text-xs font-medium">
                    <Checkbox
                      checked={draft().fetchIfEmpty}
                      onChange={(event) => patch("fetchIfEmpty", event.currentTarget.checked)}
                    />
                    {t("components.form.edit_mode.prop.fetch_if_empty")}
                  </label>
                  <div class="mt-2 border-t pt-2">
                    <p class="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                      {t("components.form.edit_mode.section_listing")}
                    </p>
                    <label class="flex items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={draft().inListView}
                        onChange={(event) => patch("inListView", event.currentTarget.checked)}
                      />
                      {t("components.form.edit_mode.in_list_view")}
                    </label>
                    <label class="flex items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={draft().inStandardFilter}
                        onChange={(event) =>
                          patch("inStandardFilter", event.currentTarget.checked)
                        }
                      />
                      {t("components.form.edit_mode.in_filters")}
                    </label>
                    <label class="flex items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={draft().unique}
                        onChange={(event) => patch("unique", event.currentTarget.checked)}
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
                        checked={draft().inGlobalSearch}
                        onChange={(event) =>
                          patch("inGlobalSearch", event.currentTarget.checked)
                        }
                      />
                      {t("components.form.edit_mode.prop.in_global_search")}
                    </label>
                    <label class="flex items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={draft().ignoreUserPermissions}
                        onChange={(event) =>
                          patch("ignoreUserPermissions", event.currentTarget.checked)
                        }
                      />
                      {t("components.form.edit_mode.prop.ignore_user_permissions")}
                    </label>
                    <label class="flex items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={draft().mask}
                        onChange={(event) => patch("mask", event.currentTarget.checked)}
                      />
                      {t("components.form.edit_mode.prop.mask")}
                    </label>
                    <label class="mt-1 flex flex-col gap-1 text-xs font-medium">
                      {t("components.form.edit_mode.prop.permlevel")}
                      <Input
                        value={draft().permlevel}
                        inputmode="numeric"
                        onInput={(event) => patch("permlevel", event.currentTarget.value)}
                      />
                    </label>
                  </div>
                </div>

                <label class="flex flex-col gap-1 text-xs font-medium">
                  {t("components.form.layout.move_before")}
                  <Select
                    value={moveBefore()}
                    onChange={(event) => {
                      const target = event.currentTarget.value;
                      setMoveBefore("");
                      if (target !== "") {
                        void moveField(field().fieldname, target);
                      }
                    }}
                  >
                    <option value="">—</option>
                    <For each={flatNames().filter((name) => name !== field().fieldname)}>
                      {(name) => <option value={name}>{name}</option>}
                    </For>
                  </Select>
                </label>

                <div class="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={saving()}
                    onClick={() => void moveToEnd(field().fieldname)}
                  >
                    {t("components.form.layout.move_to_end")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={saving() || !isDirty()}
                    onClick={() => setDraft(seed(field()))}
                  >
                    {t("components.form.edit_mode.reset")}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={saving() || !isDirty()}
                    onClick={() => void saveDraft()}
                  >
                    {saving()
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
      </div>

      <LayoutSettings
        open={settingsOpen()}
        doctype={props.view.doctype}
        meta={meta()}
        onClose={() => setSettingsOpen(false)}
        onSaved={async () => {
          await props.onRefresh();
          await loadMeta();
          await loadCustom();
        }}
        onNotify={props.onNotify}
      />
      <LayoutExport
        open={exportOpen()}
        doctype={props.view.doctype}
        onClose={() => setExportOpen(false)}
        onNotify={props.onNotify}
      />
    </section>
  );
}
