
/**
 * Settings -> Permissions: the role matrix.
 *
 * Pick a DocType, read its live `DocPerm` rows and its role list, edit the 13
 * document rights plus "owner only", then save. The grid keeps `saved` and
 * `draft` snapshots (in `permissions-model.ts`), so "dirty" and "delete instead
 * of upsert" are decided without a second round trip.
 *
 * Only permission level 0 is editable. Rows at other levels are counted and
 * disclosed, never silently rewritten: `DELETE` removes every level for a role,
 * so a role with hidden rules is emptied with an upsert instead.
 */

import { createMemo, createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Checkbox, Input } from "@/components/ui/input";

import {
  deleteRolePermission,
  loadRolePermissions,
  upsertRolePermission,
  type Outcome,
} from "./api";
import {
  PERMISSION_RIGHTS,
  RIGHT_LABELS,
  assembleDocPermState,
  docPermChanges,
  draftRow,
  getRight,
  isDocPermDirty,
  restoreDocPermDraft,
  rowHasRights,
  setDocPermRow,
  setRight,
  type DocPermState,
  type PermissionRight,
} from "./permissions-model";
import {
  DocTypeSelect,
  Feedback,
  LoadingBlock,
  SettingsField,
  SettingsPanel,
} from "./Section";

export function RolePermissionsCard(props: { catalogue: string[] }) {
  const [query, setQuery] = createSignal("");
  const [doctype, setDoctype] = createSignal("");
  const [state, setState] = createSignal<DocPermState | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  // The filter narrows the picker but never drops the current selection, so
  // typing cannot silently change the DocType the loaded matrix belongs to.
  const filtered = createMemo(() => {
    const needle = query().trim().toLowerCase();
    const selected = doctype();
    const options = props.catalogue.filter(
      (name) => needle === "" || name.toLowerCase().includes(needle),
    );
    if (selected !== "" && props.catalogue.includes(selected) && !options.includes(selected)) {
      options.push(selected);
    }
    return options;
  });

  const dirty = createMemo(() => {
    const current = state();
    return current !== null && isDocPermDirty(current);
  });

  const load = async (): Promise<void> => {
    const requested = doctype().trim();
    if (requested === "") {
      setError(tOr("views.permissions.choose_doctype", "Choose a DocType from the list."));
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    const result = await loadRolePermissions(requested);
    setLoading(false);
    // The picker can move on while the two reads are in flight; a slow answer
    // for the old DocType must not overwrite the new selection.
    if (doctype().trim() !== requested) {
      return;
    }
    if (!result.ok) {
      setState(null);
      setError(result.message);
      return;
    }
    setState(assembleDocPermState(requested, result.value.matrix, result.value.rows));
  };

  const save = async (): Promise<void> => {
    const current = state();
    if (current === null || !isDocPermDirty(current) || saving()) {
      return;
    }
    const changes = docPermChanges(current);
    const hiddenRoles = current.fieldLevelRoles;
    const target = current.doctype;
    const savedMessage = tOr(
      "views.docperm.saved",
      "Role permissions saved. The live policy was rebuilt.",
    );

    setSaving(true);
    setError(null);
    setNotice(null);
    let failure: string | null = null;
    for (const change of changes) {
      let result: Outcome<null>;
      if (rowHasRights(change.row)) {
        result = await upsertRolePermission(change.row);
      } else if (!change.hadSavedRow) {
        continue;
      } else if (hiddenRoles.includes(change.role)) {
        // DELETE drops every level for the role. Keep the hidden field-level
        // rules and empty the visible level-0 row instead.
        result = await upsertRolePermission(change.row);
      } else {
        result = await deleteRolePermission(target, change.role);
      }
      if (!result.ok) {
        failure = result.message;
        break;
      }
    }

    // Re-read unconditionally: after a partial write the server is the only
    // honest source of what the screen may show.
    const reloaded = await loadRolePermissions(target);
    setSaving(false);
    if (doctype().trim() !== target) {
      return;
    }
    if (!reloaded.ok) {
      setState(null);
      setError(reloaded.message);
      return;
    }
    setState(assembleDocPermState(target, reloaded.value.matrix, reloaded.value.rows));
    if (failure !== null) {
      setError(failure);
    } else {
      setNotice(savedMessage);
    }
  };

  const toggleRight = (role: string, right: PermissionRight, value: boolean): void => {
    setState((current) =>
      current === null ? current : setDocPermRow(current, role, (row) => setRight(row, right, value)),
    );
  };

  const toggleOwner = (role: string, value: boolean): void => {
    setState((current) =>
      current === null
        ? current
        : setDocPermRow(current, role, (row) => ({ ...row, if_owner: value })),
    );
  };

  const discard = (): void => {
    setState((current) => (current === null ? current : restoreDocPermDraft(current)));
    setError(null);
    setNotice(null);
  };

  const idle = createMemo(() => !loading() && state() === null && error() === null);

  return (
    <SettingsPanel
      title={tOr("views.docperm.title", "Role permissions")}
      description={tOr(
        "views.docperm.description",
        "Choose which actions each role may perform on one DocType. Saving rebuilds the live policy immediately. Requires System Manager or Administrator.",
      )}
    >
      <div class="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-end">
        <SettingsField
          id="docperm-filter"
          class="w-full lg:w-60"
          label={tOr("views.docperm.filter_label", "Filter DocTypes")}
        >
          <Input
            id="docperm-filter"
            class="h-8"
            type="search"
            value={query()}
            placeholder={tOr("views.docperm.filter_placeholder", "Type to narrow the list…")}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </SettingsField>

        <SettingsField
          id="docperm-doctype"
          class="w-full lg:w-60"
          label={tOr("views.docperm.doctype_label", "DocType")}
        >
          <DocTypeSelect
            id="docperm-doctype"
            value={doctype()}
            options={filtered()}
            disabled={loading() || saving()}
            onChange={(value) => {
              setDoctype(value);
              // The matrix belongs to the previous DocType; keeping it on
              // screen would let its checkboxes write rows for the wrong one.
              setState(null);
              setError(null);
              setNotice(null);
            }}
          />
        </SettingsField>

        <div class="flex w-full flex-wrap items-center gap-2 lg:w-auto">
          <Button
            variant="default"
            size="sm"
            disabled={loading() || saving()}
            onClick={() => void load()}
          >
            {tOr("views.permissions.load", "Load")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={loading() || saving() || !dirty()}
            onClick={() => void save()}
          >
            {saving()
              ? tOr("views.docperm.saving", "Saving…")
              : tOr("views.docperm.save", "Save changes")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading() || saving() || !dirty()}
            onClick={discard}
          >
            {tOr("views.docperm.discard", "Discard changes")}
          </Button>
        </div>
      </div>

      <Show when={dirty()}>
        <p class="text-sm text-warning" role="status">
          {tOr("views.docperm.unsaved", "Unsaved changes.")}
        </p>
      </Show>

      <Show when={loading()}>
        <LoadingBlock lines={5} label={tOr("views.permissions.loading", "Loading…")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={idle()}>
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{tOr("views.docperm.empty_title", "Choose a DocType")}</EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.docperm.empty_description",
                "Filter the list, pick a DocType and press Load to edit its role permissions.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Show>

      <Show when={state()}>
        {(current) => (
          <>
            <Show
              when={current().roles.length > 0}
              fallback={
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>
                      {tOr("views.docperm.no_roles_title", "No roles to configure")}
                    </EmptyTitle>
                    <EmptyDescription>
                      {tOr(
                        "views.docperm.no_roles_description",
                        "The server returned no roles for this DocType.",
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              }
            >
              <div
                class="w-full overflow-x-auto"
                role="region"
                aria-label={tOr("views.docperm.table_aria", "Role permission matrix")}
                tabindex={0}
              >
                <table class="w-full min-w-[980px] border-collapse text-sm">
                  <thead class="bg-muted/40">
                    <tr class="border-b border-border">
                      <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                        {tOr("views.docperm.role", "Role")}
                      </th>
                      <For each={PERMISSION_RIGHTS}>
                        {(right) => (
                          <th
                            scope="col"
                            class="px-3 py-2 text-center font-semibold whitespace-nowrap text-foreground"
                          >
                            {tOr(RIGHT_LABELS[right].key, RIGHT_LABELS[right].fallback)}
                          </th>
                        )}
                      </For>
                      <th scope="col" class="px-3 py-2 text-center font-semibold text-foreground">
                        <span
                          title={tOr(
                            "views.docperm.if_owner_hint",
                            "The rule only applies to documents the user owns.",
                          )}
                        >
                          {tOr("views.docperm.if_owner", "Owner only")}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={current().roles}>
                      {(role) => (
                        <tr class="border-b border-border last:border-0">
                          <th
                            scope="row"
                            class="px-3 py-2 text-left font-medium whitespace-nowrap text-foreground"
                          >
                            {role}
                          </th>
                          <For each={PERMISSION_RIGHTS}>
                            {(right) => {
                              const label = tOr(
                                RIGHT_LABELS[right].key,
                                RIGHT_LABELS[right].fallback,
                              );
                              const aria = tOr(
                                "views.permissions.grant_aria",
                                "Grant {permission} to {role}",
                                [
                                  ["permission", label],
                                  ["role", role],
                                ],
                              );
                              return (
                                <td class="px-3 py-2 text-center">
                                  <Checkbox
                                    class="size-5 sm:size-4"
                                    aria-label={aria}
                                    checked={getRight(draftRow(current(), role), right)}
                                    disabled={saving()}
                                    onChange={(event) =>
                                      toggleRight(role, right, event.currentTarget.checked)
                                    }
                                  />
                                </td>
                              );
                            }}
                          </For>
                          <td class="px-3 py-2 text-center">
                            <Checkbox
                              class="size-5 sm:size-4"
                              aria-label={tOr(
                                "views.permissions.grant_aria",
                                "Grant {permission} to {role}",
                                [
                                  ["permission", tOr("views.docperm.if_owner", "Owner only")],
                                  ["role", role],
                                ],
                              )}
                              checked={draftRow(current(), role).if_owner}
                              disabled={saving()}
                              onChange={(event) => toggleOwner(role, event.currentTarget.checked)}
                            />
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            </Show>

            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.docperm.permlevel_note",
                "This matrix edits permission level 0. Field-level rules (permission level > 0) are stored but the engine reports them as untranslated today, so they are not shown here.",
              )}
              <Show when={current().fieldLevelRows > 0}>
                {" "}
                {tOr(
                  "views.docperm.permlevel_hidden",
                  "{count} stored rule(s) at permission level > 0 are hidden.",
                  [["count", String(current().fieldLevelRows)]],
                )}
              </Show>
            </p>
          </>
        )}
      </Show>
    </SettingsPanel>
  );
}
