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

import { createTrackedEffect, createSignal, createEffect, onSettled, Show } from "solid-js";

import { on } from "@/lib/solid-compat";
import { t } from "@/app/text";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { metaText } from "@/lib/form-doctype";
import { dropAnchor, isRecord } from "@/lib/form-layout";
import type { FieldState, FormView } from "@/types/bridge";

import {
  jsonBody,
  parseCustomization,
  type Customization,
} from "./api-types";
import { LayoutCanvas } from "./LayoutCanvas";
import { LayoutCustomFields } from "./LayoutCustomFields";
import { LayoutExport } from "./LayoutExport";
import { createFieldEditing } from "./layout-field-editing";
import { EMPTY_DRAFT, type Draft } from "./layout-fields";
import { LayoutInspector } from "./LayoutInspector";
import { LayoutSettings } from "./LayoutSettings";
import { LayoutToolbar } from "./LayoutToolbar";
import { createFieldDrag, moveDownTarget, moveEndTarget, moveUpTarget } from "./layout-drag";
import { createLayoutHistory, type HistoryOp } from "./layout-history";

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
  const [moveBefore, setMoveBefore] = createSignal("");
  const [meta, setMeta] = createSignal<unknown>(null);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [exportOpen, setExportOpen] = createSignal(false);

  const history = createLayoutHistory();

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
        history.record({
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
    const op = history.top(redo);
    if (op === undefined) {
      return;
    }
    setSaving(true);
    if (!(await runOp(op, redo))) {
      setError(t("components.form.layout.undo_failed"));
      setSaving(false);
      return;
    }
    history.commit(op, redo);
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
    history.record({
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
    const last = moveEndTarget(flatNames(), fieldname);
    if (last !== undefined) {
      await moveWithAnchor(fieldname, last);
    }
  };

  const moveUp = (fieldname: string) => {
    const before = moveUpTarget(flatNames(), fieldname);
    if (before !== undefined) {
      void moveField(fieldname, before);
    }
  };

  const moveDown = (fieldname: string) => {
    const before = moveDownTarget(flatNames(), fieldname);
    if (before !== undefined) {
      void moveField(fieldname, before);
    } else {
      void moveToEnd(fieldname);
    }
  };

  const drag = createFieldDrag((fieldname, before) => {
    void moveField(fieldname, before);
  });

  /* --------------------------------------------------------------- create */

  const editing = createFieldEditing({
    base,
    setSaving: (value) => setSaving(value),
    setError: (message) => setError(message),
    record: (op) => history.record(op),
    selected,
    setSelected: (fieldname) => setSelected(fieldname),
    onRefresh: () => props.onRefresh(),
    onNotify: (level, text) => props.onNotify(level, text),
    reload: () => loadCustom(),
  });

  /* ---------------------------------------------------------------- render */

  return (
    <section class="flex min-w-0 flex-col gap-3" aria-labelledby="layout-title">
      <LayoutToolbar
        doctype={props.view.doctype}
        module={props.module}
        saving={saving()}
        canUndo={history.undoStack().length > 0}
        canRedo={history.redoStack().length > 0}
        metaLoaded={meta() !== null}
        onUndo={() => void step(false)}
        onRedo={() => void step(true)}
        onReload={() => {
          void props.onRefresh();
          void loadCustom();
          void loadMeta();
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      <Show when={error()}>
        {(message) => (
          <p class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            {message()}
          </p>
        )}
      </Show>

      <div class="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div class="flex min-w-0 flex-col gap-4">
          <LayoutCanvas
            view={props.view}
            fields={flatFields()}
            selected={selected()}
            saving={saving()}
            drag={drag}
            onSelect={(fieldname) => setSelected(fieldname)}
            onMoveUp={moveUp}
            onMoveDown={moveDown}
          />
          <LayoutCustomFields
            specs={custom()?.fields ?? []}
            names={flatNames()}
            creating={editing.creating()}
            saving={saving()}
            onBeginCreate={editing.beginCreate}
            onPatchCreate={editing.patchCreate}
            onCancelCreate={editing.cancelCreate}
            onCommitCreate={() => void editing.commitCreate()}
            onDelete={(spec) => void editing.deleteCustomField(spec)}
          />
        </div>

        <LayoutInspector
          field={selectedField()}
          draft={draft()}
          names={flatNames()}
          saving={saving()}
          dirty={isDirty()}
          moveBefore={moveBefore()}
          onPatch={patch}
          onReset={() => {
            const field = selectedField();
            if (field !== undefined) {
              setDraft(seed(field));
            }
          }}
          onSave={() => void saveDraft()}
          onMove={(fieldname, before) => void moveField(fieldname, before)}
          onMoveEnd={(fieldname) => void moveToEnd(fieldname)}
          onMoveBeforeChange={(value) => setMoveBefore(value)}
        />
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
