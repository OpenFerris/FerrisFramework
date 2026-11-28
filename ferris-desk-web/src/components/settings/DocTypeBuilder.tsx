/**
 * Settings -> DocTypes: the runtime `DocType` builder.
 *
 * The same flow as `ferris-web/src/views/settings_doctype_builder`:
 *
 *   1. type/pick the name of an existing `DocType` and Load, or start a new one;
 *   2. a compiled declaration is read-only (changing it would vanish on the
 *      next boot), so the form is replaced by that explanation;
 *   3. a custom `DocType` edits name/module/child flag and a repeatable field
 *      list;
 *   4. Save sends the whole metadata body; creating materializes the table and
 *      the same screen continues as an edit.
 *
 * The draft is immutable (`lib/settings.ts` owns the model), so "dirty" is the
 * difference between the loaded body and the current one, not a flag the user
 * has to remember to clear.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { tOr } from "@/app/text";
import { invalidateMeta } from "@/lib/meta-cache";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Checkbox, Input, Select } from "@/components/ui/input";

import {
  appendField,
  blankDoctypeDraft,
  DOCTYPE_LAYOUT_FIELDS,
  DOCTYPE_LAYOUT_FLAGS,
  draftDiff,
  moveField,
  removeField,
  replaceField,
  validateDoctypeDraft,
  type DoctypeDraft,
  type FieldTypeOption,
} from "@/lib/settings";

import {
  createDocType,
  deleteDocType,
  fetchDeskCatalogue,
  fetchFieldTypes,
  fetchModuleCatalogue,
  loadDocType,
  updateDocType,
} from "./api";
import { FieldEditor } from "./FieldEditor";
import { DocTypeSelect, Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

export default function DocTypeBuilder() {
  const [catalogue, setCatalogue] = createSignal<string[]>([]);
  const [catalogueError, setCatalogueError] = createSignal<string | null>(null);
  const [fieldTypes, setFieldTypes] = createSignal<FieldTypeOption[]>([]);
  const [modules, setModules] = createSignal<string[]>([]);
  const [metadataCatalogueError, setMetadataCatalogueError] = createSignal<string | null>(null);
  const [customModule, setCustomModule] = createSignal(false);
  const [lookup, setLookup] = createSignal("");
  const [draft, setDraft] = createSignal<DoctypeDraft>(blankDoctypeDraft());
  /** The server snapshot the draft is compared against; `null` = new. */
  const [savedDraft, setSavedDraft] = createSignal<DoctypeDraft | null>(null);
  /** The custom DocType being edited; its name is fixed. */
  const [editing, setEditing] = createSignal<string | null>(null);
  /** A compiled DocType the operator tried to edit; the form stays hidden. */
  const [compiled, setCompiled] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  /** The delete panel: armed, typed confirmation, and the force confirmation. */
  const [deleteArmed, setDeleteArmed] = createSignal(false);
  const [deleteConfirm, setDeleteConfirm] = createSignal("");
  const [deleteForce, setDeleteForce] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);

  const diff = createMemo(() => draftDiff(savedDraft(), draft()));
  const busy = () => loading() || saving() || deleting();
  const hasFields = () => draft().fields.length > 0;
  const knownTypes = createMemo(() => new Set(fieldTypes().map((entry) => entry.name)));
  const fieldnames = createMemo(() =>
    draft()
      .fields.map((field) => field.fieldname.trim())
      .filter((fieldname) => fieldname !== ""),
  );
  const moduleValue = () =>
    customModule() || !modules().includes(draft().module) ? "__custom" : draft().module;
  type LayoutFieldKey = (typeof DOCTYPE_LAYOUT_FIELDS)[number][0];
  type LayoutFlagKey = (typeof DOCTYPE_LAYOUT_FLAGS)[number][0];
  const setLayoutField = (key: LayoutFieldKey, value: string): void => {
    setDraft((current) => {
      const next: DoctypeDraft = { ...current };
      next[key] = value;
      return next;
    });
  };
  const setLayoutFlag = (key: LayoutFlagKey, value: boolean): void => {
    setDraft((current) => {
      const next: DoctypeDraft = { ...current };
      next[key] = value;
      return next;
    });
  };

  /** What the next save would change, in the user's words. */
  const diffSummary = (): string => {
    const current = diff();
    const named = (fields: string[]): string =>
      fields.filter((name) => name !== "").join(", ");
    const parts: string[] = [];
    if (current.added.length > 0 && named(current.added) !== "") {
      parts.push(
        tOr("views.doctype_builder.diff_added", "Added: {fields}.", [
          ["fields", named(current.added)],
        ]),
      );
    }
    if (current.removed.length > 0 && named(current.removed) !== "") {
      parts.push(
        tOr("views.doctype_builder.diff_removed", "Removed: {fields}.", [
          ["fields", named(current.removed)],
        ]),
      );
    }
    if (current.changed.length > 0 && named(current.changed) !== "") {
      parts.push(
        tOr("views.doctype_builder.diff_changed", "Changed: {fields}.", [
          ["fields", named(current.changed)],
        ]),
      );
    }
    if (current.reordered) {
      parts.push(tOr("views.doctype_builder.diff_reordered", "Field order changed."));
    }
    if (current.moduleChanged) {
      parts.push(tOr("views.doctype_builder.diff_module", "Module changed."));
    }
    if (current.layoutChanged) {
      parts.push(
        tOr(
          "views.doctype_builder.diff_layout",
          "Search, field roles or placement changed.",
        ),
      );
    }
    return parts.join(" ");
  };

  const loadCatalogue = async (): Promise<void> => {
    const result = await fetchDeskCatalogue();
    if (result.ok) {
      setCatalogue(result.value.doctypes);
      setCatalogueError(null);
    } else {
      setCatalogueError(result.message);
    }
  };

  const loadBuilderCatalogues = async (): Promise<void> => {
    const [types, names] = await Promise.all([fetchFieldTypes(), fetchModuleCatalogue()]);
    if (types.ok) {
      setFieldTypes(types.value);
    } else {
      setMetadataCatalogueError(types.message);
    }
    if (names.ok) {
      setModules(names.value);
    } else {
      setMetadataCatalogueError(names.message);
    }
  };

  onSettled(() => {
    void loadCatalogue();
    void loadBuilderCatalogues();
  });

  const load = async (): Promise<void> => {
    const name = lookup().trim();
    if (name === "") {
      setError(tOr("views.doctype_builder.choose", "Type the name of a DocType to load."));
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    setDeleteArmed(false);
    setDeleteConfirm("");
    setDeleteForce(false);
    // `compiled` is replaced only by the answer: a failed load must not turn
    // the previous "declared in code" explanation into a blank form.
    const result = await loadDocType(name);
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (!result.value.custom || result.value.draft === null) {
      setDraft(blankDoctypeDraft());
      setSavedDraft(null);
      setEditing(null);
      setCompiled(name);
      return;
    }
    const loaded = result.value.draft;
    setDraft(loaded);
    setSavedDraft(loaded);
    setEditing(loaded.name);
    setCompiled(null);
    setLookup(loaded.name);
    setNotice(tOr("views.doctype_builder.loaded", "Loaded `{name}`.", [["name", name]]));
  };

  const startNew = (): void => {
    setDraft(blankDoctypeDraft());
    setSavedDraft(null);
    setEditing(null);
    setCompiled(null);
    setLookup("");
    setError(null);
    setNotice(null);
    setDeleteArmed(false);
    setDeleteConfirm("");
    setDeleteForce(false);
    setCustomModule(false);
  };

  const save = async (): Promise<void> => {
    if (
      compiled() !== null ||
      busy() ||
      (savedDraft() !== null && !diff().dirty)
    ) {
      return;
    }
    const current = draft();
    const target = editing();
    if (target !== null && current.name.trim() !== target) {
      setError(
        tOr(
          "views.doctype_builder.rename_forbidden",
          "The name of an existing DocType cannot be changed here.",
        ),
      );
      return;
    }
    const problem = validateDoctypeDraft(
      current,
      knownTypes().size > 0 ? knownTypes() : undefined,
    );
    if (problem !== null) {
      setError(problem);
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    const result =
      target === null ? await createDocType(current) : await updateDocType(target, current);
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }

    const saved = result.value;
    setDraft(saved);
    setSavedDraft(saved);
    setEditing(saved.name);
    setCompiled(null);
    setLookup(saved.name);
    invalidateMeta(saved.name);
    setDeleteArmed(false);
    setDeleteConfirm("");
    setDeleteForce(false);
    setNotice(
      target === null
        ? tOr(
            "views.doctype_builder.created",
            "DocType created. Its table is ready for documents.",
          )
        : tOr(
            "views.doctype_builder.saved",
            "DocType saved. The table and the registry are up to date.",
          ),
    );
    // A new DocType may now appear in the Desk catalogue.
    void loadCatalogue();
  };

  /**
   * Delete the DocType currently being edited.
   *
   * The typed name is the second confirmation (the first is arming the panel);
   * `force` is the operator's explicit acceptance that the documents go too.
   * The server still decides: a compiled, referenced or non-empty DocType is
   * refused with its own message, shown verbatim.
   */
  const remove = async (): Promise<void> => {
    const target = editing();
    if (target === null || deleting() || deleteConfirm().trim() !== target) {
      return;
    }
    setDeleting(true);
    setError(null);
    setNotice(null);
    const result = await deleteDocType(target, deleteForce());
    setDeleting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const dropped = result.value.documents;
    invalidateMeta(target);
    startNew();
    setNotice(
      dropped > 0
        ? tOr(
            "views.doctype_builder.deleted_with_documents",
            "Deleted `{name}`: {count} document(s) and its table are gone. This cannot be undone.",
            [["name", target], ["count", String(dropped)]],
          )
        : tOr(
            "views.doctype_builder.deleted",
            "Deleted `{name}` and its table. This cannot be undone.",
            [["name", target]],
          ),
    );
    void loadCatalogue();
  };

  return (
    <SettingsPanel
      title={tOr("views.doctype_builder.title", "DocType builder")}
      description={tOr(
        "views.doctype_builder.description",
        "Create a runtime DocType or edit a custom one. Requires System Manager or Administrator.",
      )}
    >
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,18rem)_auto] lg:items-start">
        <SettingsField
          id="doctype-catalogue"
          class="w-full lg:w-56"
          label={tOr("views.doctype_builder.catalogue_label", "Available DocTypes")}
        >
          <DocTypeSelect
            id="doctype-catalogue"
            value={catalogue().includes(lookup()) ? lookup() : ""}
            options={catalogue()}
            disabled={busy()}
            onChange={(value) => setLookup(value)}
          />
        </SettingsField>

        <SettingsField
          id="doctype-lookup"
          class="w-full lg:w-64"
          label={tOr("views.doctype_builder.lookup_label", "Load an existing DocType")}
          hint={tOr(
            "views.doctype_builder.lookup_hint",
            "A name the catalogue does not list can still be typed here.",
          )}
        >
          <Input
            id="doctype-lookup"
            class="h-8"
            value={lookup()}
            placeholder={tOr("views.doctype_builder.lookup_placeholder", "e.g. Sales Invoice")}
            aria-describedby="doctype-lookup-hint"
            onInput={(event) => setLookup(event.currentTarget.value)}
          />
        </SettingsField>

        <div class="flex flex-wrap items-center gap-2 lg:pt-6">
          <Button variant="default" size="sm" disabled={busy()} onClick={() => void load()}>
            {tOr("views.doctype_builder.load", "Load")}
          </Button>
          <Button variant="outline" size="sm" disabled={busy()} onClick={startNew}>
            {tOr("views.doctype_builder.new", "New DocType")}
          </Button>
        </div>
      </div>

      <Show when={catalogueError()}>
        {(message) => <Feedback kind="warning" message={message()} />}
      </Show>
      <Show when={metadataCatalogueError()}>
        {(message) => <Feedback kind="warning" message={message()} />}
      </Show>

      <Show when={loading()}>
        <LoadingBlock lines={3} label={tOr("common.loading", "Loading…")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />
      <Show when={compiled()}>
        {(name) => (
          <Feedback
            kind="warning"
            message={tOr(
              "views.doctype_builder.compiled",
              "`{name}` is declared in code, so it cannot be edited here. Only custom DocTypes are editable.",
              [["name", name()]],
            )}
          />
        )}
      </Show>
      <Show when={editing()}>
        {(name) => (
          <Feedback
            kind="info"
            message={tOr(
              "views.doctype_builder.editing",
              "Editing `{name}`. The name is fixed; add or remove fields and save.",
              [["name", name()]],
            )}
          />
        )}
      </Show>

      <Show when={compiled() === null}>
        <form
          class="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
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
                value={draft().name}
                readonly={editing() !== null}
                aria-describedby="doctype-name-hint"
                placeholder="Invoice"
                autocomplete="off"
                onInput={(event) =>
                  setDraft((current) => ({ ...current, name: event.currentTarget.value }))
                }
              />
            </SettingsField>

            <SettingsField
              id="doctype-module"
              label={tOr("views.doctype_builder.module", "Module")}
              hint={
                metadataCatalogueError() === null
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
                disabled={busy()}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  if (value === "__custom") {
                    setCustomModule(true);
                    return;
                  }
                  setCustomModule(false);
                  setDraft((current) => ({ ...current, module: value }));
                }}
              >
                <For each={modules()}>
                  {(module) => <option value={module}>{module}</option>}
                </For>
                <option value="__custom">
                  {tOr("views.doctype_builder.module_other", "Other (type below)…")}
                </option>
              </Select>
              <Show when={moduleValue() === "__custom"}>
                <Input
                  id="doctype-module-custom"
                  class="h-8"
                  value={draft().module}
                  placeholder="Custom"
                  aria-label={tOr(
                    "views.doctype_builder.module_custom_label",
                    "Module name",
                  )}
                  onInput={(event) =>
                    setDraft((current) => ({ ...current, module: event.currentTarget.value }))
                  }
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
                  checked={draft().in_global_search}
                  disabled={busy() || draft().is_child_table}
                  onCheckedChange={(checked) =>
                    setDraft((current) => ({ ...current, in_global_search: checked }))
                  }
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
                  checked={draft().is_child_table}
                  disabled={editing() !== null}
                  onCheckedChange={(checked) => setDraft((current) => ({
                      ...current,
                      is_child_table: checked,
                    }))
                  }
                />
                <div class="min-w-0">
                  <label for="doctype-child" class="text-sm text-foreground">
                    {tOr(
                      "views.doctype_builder.child_hint",
                      "Rows are stored under a parent document.",
                    )}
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
          </div>

          <div class="grid grid-cols-1 gap-2">
            <p class="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
              {tOr(
                "views.doctype_builder.warning_column",
                "Adding a field adds a nullable column. Existing documents start empty; fill the field before making it required.",
              )}
            </p>
            <p class="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
              {tOr(
                "views.doctype_builder.warning_removal",
                "Removing a field stops serving it, but its column and data stay in the database.",
              )}
            </p>
            <p class="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
              {tOr(
                "views.doctype_builder.warning_table",
                "A Table field needs its child DocType created first; enter that DocType in Options.",
              )}
            </p>
          </div>

          <Show when={!draft().is_child_table}>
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
                    <SettingsField
                      id={`doctype-${key}`}
                      label={tOr(labelKey, label)}
                    >
                      <Select
                        id={`doctype-${key}`}
                        class="h-8"
                        value={draft()[key]}
                        disabled={busy()}
                        onChange={(event) => setLayoutField(key, event.currentTarget.value)}
                      >
                        <option value="">
                          {tOr("views.doctype_builder.layout_none", "None")}
                        </option>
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
                    value={draft().workflow}
                    disabled={busy()}
                    aria-describedby="doctype-workflow-hint"
                    onInput={(event) =>
                      setDraft((current) => ({ ...current, workflow: event.currentTarget.value }))
                    }
                  />
                </SettingsField>
              </div>

              <div class="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
                <For each={DOCTYPE_LAYOUT_FLAGS}>
                  {([key, labelKey, label]) => (
                    <div class="flex items-center gap-2">
                      <Checkbox
                        id={`doctype-${key}`}
                        checked={draft()[key]}
                        disabled={busy()}
                        onCheckedChange={(checked) => setLayoutFlag(key, checked)}
                      />
                      <label for={`doctype-${key}`} class="text-sm text-foreground">
                        {tOr(labelKey, label)}
                      </label>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-semibold text-foreground">
                {tOr("views.doctype_builder.fields", "Fields")}
              </h3>
              <Button
                variant="outline"
                size="sm"
                disabled={saving()}
                onClick={() => setDraft((current) => appendField(current).draft)}
              >
                {tOr("views.doctype_builder.add_field", "Add field")}
              </Button>
            </div>

            <Show
              when={hasFields()}
              fallback={
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>
                      {tOr("views.doctype_builder.empty_title", "No fields yet")}
                    </EmptyTitle>
                    <EmptyDescription>
                      {tOr(
                        "views.doctype_builder.empty_description",
                        "Add the first field to describe what a document stores.",
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      variant="default"
                      size="sm"
                      onClick={() => setDraft((current) => appendField(current).draft)}
                    >
                      {tOr("views.doctype_builder.add_first_field", "Add the first field")}
                    </Button>
                  </EmptyContent>
                </Empty>
              }
            >
              <div class="flex flex-col gap-3">
                <For each={draft().fields} keyed={false}>
                  {(field, index) => (
                    <FieldEditor
                      field={field()}
                      index={index}
                      canMoveUp={index > 0}
                      canMoveDown={index < draft().fields.length - 1}
                      fieldTypes={fieldTypes()}
                      disabled={saving()}
                      onChange={(next) =>
                        setDraft((current) => replaceField(current, next))
                      }
                      onRemove={(id) => setDraft((current) => removeField(current, id))}
                      onMove={(id, delta) => setDraft((current) => moveField(current, id, delta))}
                    />
                  )}
                </For>
              </div>
            </Show>
          </div>

          <Show when={diff().dirty}>
            <p class="text-sm text-warning" role="status">
              {tOr("views.doctype_builder.unsaved", "Unsaved changes.")}
              <Show when={diffSummary() !== ""}>
                <span class="ms-1 text-muted-foreground">{diffSummary()}</span>
              </Show>
            </p>
          </Show>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="default"
              size="sm"
              // A new form may be saved while blank so the same validation the
              // reference shows can speak; an existing one only when it changed.
              disabled={busy() || (savedDraft() !== null && !diff().dirty)}
            >
              {saving()
                ? tOr("views.doctype_builder.saving", "Saving…")
                : tOr("views.doctype_builder.save", "Save")}
            </Button>
            <span class="text-xs text-muted-foreground">
              {tOr(
                "views.doctype_builder.permissions_note",
                "Permission rules are preserved from the loaded DocType; a new DocType starts with none.",
              )}
            </span>
          </div>
        </form>
        <Show when={editing()}>
          {(name) => (
            <section
              class="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
              aria-labelledby="doctype-delete-heading"
            >
              <div>
                <h3 id="doctype-delete-heading" class="text-sm font-semibold text-foreground">
                  {tOr("views.doctype_builder.delete_title", "Delete this DocType")}
                </h3>
                <p class="text-xs text-muted-foreground">
                  {tOr(
                    "views.doctype_builder.delete_consequences",
                    "This permanently drops the `{table}` table and every document in it, then removes the DocType row, its fields, custom fields, property setters, permissions, actions, links and form tours. It cannot be undone. A DocType another declaration or workspace still links to is refused.",
                    [["table", `tab${name().replace(/\s+/g, "")}`]],
                  )}
                </p>
              </div>

              <Show
                when={deleteArmed()}
                fallback={
                  <div>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy()}
                      onClick={() => {
                        setDeleteConfirm("");
                        setDeleteForce(false);
                        setDeleteArmed(true);
                      }}
                    >
                      {tOr("views.doctype_builder.delete_action", "Delete DocType…")}
                    </Button>
                  </div>
                }
              >
                <div class="flex flex-col gap-3">
                  <SettingsField
                    id="doctype-delete-confirm"
                    label={tOr(
                      "views.doctype_builder.delete_confirm_label",
                      "Type the DocType name to confirm",
                    )}
                    hint={tOr(
                      "views.doctype_builder.delete_confirm_hint",
                      "The name must match exactly: `{name}`.",
                      [["name", name()]],
                    )}
                  >
                    <Input
                      id="doctype-delete-confirm"
                      class="h-8"
                      value={deleteConfirm()}
                      disabled={deleting()}
                      autocomplete="off"
                      aria-describedby="doctype-delete-confirm-hint"
                      onInput={(event) => setDeleteConfirm(event.currentTarget.value)}
                    />
                  </SettingsField>

                  <div class="flex items-start gap-2">
                    <Checkbox
                      id="doctype-delete-force"
                      class="mt-0.5"
                      checked={deleteForce()}
                      disabled={deleting()}
                      onCheckedChange={(checked) => setDeleteForce(checked)}
                    />
                    <div class="min-w-0">
                      <label for="doctype-delete-force" class="text-sm text-foreground">
                        {tOr(
                          "views.doctype_builder.delete_force",
                          "Delete its documents too (force)",
                        )}
                      </label>
                      <p class="text-xs text-muted-foreground">
                        {tOr(
                          "views.doctype_builder.delete_force_hint",
                          "Required when the table is not empty. Every row in it is destroyed.",
                        )}
                      </p>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2">
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={
                        deleting() ||
                        deleteConfirm().trim() !== name()
                      }
                      onClick={() => void remove()}
                    >
                      {deleting()
                        ? tOr("views.doctype_builder.deleting", "Deleting…")
                        : tOr("views.doctype_builder.delete_confirm", "Delete permanently")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={deleting()}
                      onClick={() => {
                        setDeleteArmed(false);
                        setDeleteConfirm("");
                        setDeleteForce(false);
                      }}
                    >
                      {tOr("common.cancel", "Cancel")}
                    </Button>
                  </div>
                </div>
              </Show>
            </section>
          )}
        </Show>
      </Show>
    </SettingsPanel>
  );
}
