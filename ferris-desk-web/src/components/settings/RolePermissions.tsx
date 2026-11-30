/**
 * Settings -> Permissions: the role matrix, one permission level at a time.
 *
 * Pick a DocType, read its live `DocPerm` rows and its role list, choose a
 * permission level (0–9), edit the 13 document rights plus "owner only", then
 * save. The grid keeps `saved` and `draft` snapshots (in
 * `permissions-model.ts`), so "dirty" and "delete instead of upsert" are
 * decided without a second round trip.
 *
 * `(doctype, role, permlevel)` is the server's natural key, so one role can
 * hold one row per level. The card edits the selected level; the "Stored rules"
 * list shows every level that exists and removes exactly the chosen row through
 * `DELETE …?permlevel=N`. Saving never touches a level the user did not edit.
 */

import { createMemo, createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Checkbox, Input, Select } from "@/components/ui/input";

import {
  deleteRolePermission,
  loadRolePermissions,
  upsertRolePermission,
  type Outcome,
} from "./api";
import {
  PERMLEVELS,
  PERMISSION_RIGHTS,
  RIGHT_LABELS,
  assembleDocPermState,
  docPermChanges,
  draftRow,
  getRight,
  isDocPermDirty,
  isRowRemoved,
  removeDocPermRow,
  restoreDocPermDraft,
  restoreDocPermRow,
  rowHasRights,
  savedRowsAtLevel,
  setDocPermRow,
  setRight,
  storedPermlevels,
  type DocPermRow,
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
  const [level, setLevel] = createSignal(0);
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

  const levelsWithRows = createMemo(() => {
    const current = state();
    return current === null ? [] : storedPermlevels(current);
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
      if (change.delete) {
        // One level only: the role's other rows must survive, and a plain
        // DELETE without `permlevel` would drop all of them.
        result = await deleteRolePermission(target, change.role, change.permlevel);
      } else if (rowHasRights(change.row)) {
        result = await upsertRolePermission(change.row);
      } else {
        continue;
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
      current === null
        ? current
        : setDocPermRow(current, role, level(), (row) => setRight(row, right, value)),
    );
  };

  const toggleOwner = (role: string, value: boolean): void => {
    setState((current) =>
      current === null
        ? current
        : setDocPermRow(current, role, level(), (row) => ({ ...row, if_owner: value })),
    );
  };

  const removeRow = (role: string, permlevel: number): void => {
    setState((current) =>
      current === null ? current : removeDocPermRow(current, role, permlevel),
    );
    setNotice(null);
  };

  const keepRow = (role: string, permlevel: number): void => {
    setState((current) =>
      current === null ? current : restoreDocPermRow(current, role, permlevel),
    );
  };

  const discard = (): void => {
    setState((current) => (current === null ? current : restoreDocPermDraft(current)));
    setError(null);
    setNotice(null);
  };

  const idle = createMemo(() => !loading() && state() === null && error() === null);

  const levelLabel = (permlevel: number): string =>
    permlevel === 0
      ? tOr("views.docperm.level_zero", "Level 0 — document rules")
      : tOr("views.docperm.level_n", "Level {level} — field rules", [
          ["level", String(permlevel)],
        ]);

  const rightsSummary = (row: DocPermRow): string => {
    const granted = PERMISSION_RIGHTS.filter((right) => getRight(row, right)).map((right) =>
      tOr(RIGHT_LABELS[right].key, RIGHT_LABELS[right].fallback),
    );
    if (row.if_owner) {
      granted.push(tOr("views.docperm.if_owner", "Owner only"));
    }
    return granted.length === 0
      ? tOr("views.docperm.no_rights", "No rights")
      : granted.join(", ");
  };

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
              setLevel(0);
              // The matrix belongs to the previous DocType; keeping it on
              // screen would let its checkboxes write rows for the wrong one.
              setState(null);
              setError(null);
              setNotice(null);
            }}
          />
        </SettingsField>

        <SettingsField
          id="docperm-level"
          class="w-full lg:w-56"
          label={tOr("views.docperm.level_label", "Permission level")}
          hint={tOr(
            "views.docperm.level_hint",
            "Field rules apply to fields whose own permlevel matches this number.",
          )}
        >
          <Select
            id="docperm-level"
            class="h-8"
            value={String(level())}
            disabled={loading() || saving()}
            onChange={(event) => setLevel(Number(event.currentTarget.value))}
          >
            <For each={PERMLEVELS}>
              {(permlevel) => (
                <option value={String(permlevel)}>
                  {levelLabel(permlevel)}
                  {levelsWithRows().includes(permlevel)
                    ? tOr("views.docperm.level_stored", " (stored)")
                    : ""}
                </option>
              )}
            </For>
          </Select>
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
              <p class="text-sm font-medium text-foreground" role="status">
                {levelLabel(level())}
              </p>
              <div
                class="w-full overflow-x-auto"
                role="region"
                aria-label={tOr("views.docperm.table_aria", "Role permission matrix")}
                tabindex={0}
              >
                <table class="w-full min-w-[1040px] border-collapse text-sm">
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
                            <span>{role}</span>
                            <Show when={isRowRemoved(current(), role, level())}>
                              <span class="ms-2 text-xs font-normal text-warning">
                                {tOr("views.docperm.pending_removal", "Removal pending")}
                              </span>
                            </Show>
                          </th>
                          <For each={PERMISSION_RIGHTS}>
                            {(right) => {
                              const label = tOr(
                                RIGHT_LABELS[right].key,
                                RIGHT_LABELS[right].fallback,
                              );
                              const aria = tOr(
                                "views.permissions.grant_aria_level",
                                "Grant {permission} to {role} at level {level}",
                                [
                                  ["permission", label],
                                  ["role", role],
                                  ["level", String(level())],
                                ],
                              );
                              return (
                                <td class="px-3 py-2 text-center">
                                  <Checkbox
                                    class="size-5 sm:size-4"
                                    aria-label={aria}
                                    checked={getRight(
                                      draftRow(current(), role, level()),
                                      right,
                                    )}
                                    disabled={saving()}
                                    onCheckedChange={(checked) =>
                                      toggleRight(role, right, checked)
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
                                "views.permissions.grant_aria_level",
                                "Grant {permission} to {role} at level {level}",
                                [
                                  ["permission", tOr("views.docperm.if_owner", "Owner only")],
                                  ["role", role],
                                  ["level", String(level())],
                                ],
                              )}
                              checked={draftRow(current(), role, level()).if_owner}
                              disabled={saving()}
                              onCheckedChange={(checked) => toggleOwner(role, checked)}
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
                "Each level is stored as its own row. Level 0 holds the document rights; a field whose permlevel is N is governed by level N. Saving only touches the rows you changed.",
              )}
            </p>

            <section class="flex flex-col gap-2" aria-labelledby="docperm-stored-title">
              <h3 id="docperm-stored-title" class="text-sm font-semibold text-foreground">
                {tOr("views.docperm.stored_title", "Stored rules")}
              </h3>
              <Show
                when={storedPermlevels(current()).length > 0}
                fallback={
                  <p class="text-sm text-muted-foreground">
                    {tOr(
                      "views.docperm.stored_empty",
                      "No rules stored for this DocType yet.",
                    )}
                  </p>
                }
              >
                <ul class="flex flex-col divide-y divide-border rounded-lg border border-border">
                  <For each={storedPermlevels(current())}>
                    {(permlevel) => (
                      <li class="flex flex-col gap-2 p-3">
                        <p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                          {levelLabel(permlevel)}
                        </p>
                        <ul class="flex flex-col gap-2">
                          <For each={savedRowsAtLevel(current(), permlevel)}>
                            {(row) => (
                              <li class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div class="min-w-0">
                                  <p class="truncate text-sm font-medium text-foreground">
                                    {row.role}
                                  </p>
                                  <p class="text-xs break-words text-muted-foreground">
                                    {rightsSummary(row)}
                                  </p>
                                </div>
                                <Show
                                  when={isRowRemoved(current(), row.role, row.permlevel)}
                                  fallback={
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={saving()}
                                      onClick={() => removeRow(row.role, row.permlevel)}
                                    >
                                      {tOr("views.docperm.remove_level", "Remove level")}
                                    </Button>
                                  }
                                >
                                  <div class="flex items-center gap-2">
                                    <span class="text-xs text-warning">
                                      {tOr(
                                        "views.docperm.pending_removal",
                                        "Removal pending",
                                      )}
                                    </span>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      disabled={saving()}
                                      onClick={() => keepRow(row.role, row.permlevel)}
                                    >
                                      {tOr("views.docperm.keep_level", "Keep")}
                                    </Button>
                                  </div>
                                </Show>
                              </li>
                            )}
                          </For>
                        </ul>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </section>
          </>
        )}
      </Show>
    </SettingsPanel>
  );
}
