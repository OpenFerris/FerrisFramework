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
 *
 * This file is the container: it owns the draft, the loaded snapshot and the
 * read/save/delete calls. The search row (`doctype-picker.tsx`), the identity
 * block (`doctype-identity-fields.tsx`), "Layout and placement"
 * (`doctype-layout-fields.tsx`) and the destructive panel
 * (`doctype-delete.tsx`) are controlled views over that state.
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

import {
  appendField,
  blankDoctypeDraft,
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
import { DocTypeDeletePanel } from "./doctype-delete";
import { DoctypeIdentityFields } from "./doctype-identity-fields";
import {
  DocTypeLayoutFields,
  type LayoutFieldKey,
  type LayoutFlagKey,
} from "./doctype-layout-fields";
import { DocTypePicker } from "./doctype-picker";
import { FieldEditor } from "./FieldEditor";
import { Feedback, LoadingBlock, SettingsPanel } from "./Section";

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
  /** One change to an immutable draft; every control publishes through this. */
  const patchDraft = (partial: Partial<DoctypeDraft>): void => {
    setDraft((current) => ({ ...current, ...partial }));
  };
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

  /** First confirmation of the delete: open the panel with a blank form. */
  const armDelete = (): void => {
    setDeleteConfirm("");
    setDeleteForce(false);
    setDeleteArmed(true);
  };

  /** Back out of the delete without touching the draft. */
  const cancelDelete = (): void => {
    setDeleteArmed(false);
    setDeleteConfirm("");
    setDeleteForce(false);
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
      <DocTypePicker
        catalogue={catalogue()}
        catalogueError={catalogueError()}
        metadataCatalogueError={metadataCatalogueError()}
        value={lookup()}
        busy={busy()}
        onValueChange={setLookup}
        onLoad={() => void load()}
        onNew={startNew}
      />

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
          <DoctypeIdentityFields
            draft={draft()}
            modules={modules()}
            customModule={customModule()}
            editing={editing()}
            busy={busy()}
            metadataCatalogueError={metadataCatalogueError()}
            onDraft={patchDraft}
            onCustomModuleChange={setCustomModule}
          />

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
            <DocTypeLayoutFields
              draft={draft()}
              busy={busy()}
              onLayoutField={setLayoutField}
              onLayoutFlag={setLayoutFlag}
              onWorkflow={(value) => patchDraft({ workflow: value })}
            />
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
            <DocTypeDeletePanel
              name={name()}
              armed={deleteArmed()}
              confirm={deleteConfirm()}
              force={deleteForce()}
              deleting={deleting()}
              busy={busy()}
              onArm={armDelete}
              onCancel={cancelDelete}
              onConfirmChange={setDeleteConfirm}
              onForceChange={setDeleteForce}
              onDelete={() => void remove()}
            />
          )}
        </Show>
      </Show>
    </SettingsPanel>
  );
}
