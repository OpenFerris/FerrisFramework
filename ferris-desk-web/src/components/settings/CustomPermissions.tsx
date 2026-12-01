
/**
 * Settings -> Permissions: the custom permission types.
 *
 * One card for `/api/doctype/permissions/{doctype}/manage`: a matrix of the
 * permission types an app declares against the DocType's roles. Each checkbox
 * writes immediately (the server rebuilds the installed policy per write), so
 * exactly one cell is in flight and every refusal is shown verbatim.
 */

import { createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";

import { loadPermissionMatrix, setCustomPermission } from "./api";
import type { PermissionMatrix } from "./permissions-model";
import { DocTypeSelect, Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

export function CustomPermissionsCard(props: { catalogue: string[] }) {
  const [doctype, setDoctype] = createSignal("");
  const [matrix, setMatrix] = createSignal<PermissionMatrix | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** `(role, permission type)` of the one cell currently being written. */
  const [busy, setBusy] = createSignal<string | null>(null);
  /**
   * The value the native checkbox is showing while its write is in flight.
   *
   * The matrix is only updated after the server accepts, so without this the
   * DOM would keep a refusal's click and the row would lie. Clearing the entry
   * puts `checked` back on the matrix value, which reverts a failed write.
   */
  const [pending, setPending] = createSignal<Record<string, boolean>>({});

  const cellKey = (role: string, permType: string): string => `${role}\u0000${permType}`;

  const dropPending = (role: string, permType: string): void => {
    const key = cellKey(role, permType);
    setPending((current) => {
      if (current[key] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const load = async (): Promise<void> => {
    const requested = doctype().trim();
    if (requested === "") {
      setError(tOr("views.permissions.choose_doctype", "Choose a DocType from the list."));
      return;
    }
    setLoading(true);
    setError(null);
    const result = await loadPermissionMatrix(requested);
    setLoading(false);
    if (doctype().trim() !== requested) {
      return;
    }
    if (!result.ok) {
      setMatrix(null);
      setError(result.message);
      return;
    }
    setMatrix(result.value);
  };

  const toggle = async (
    role: string,
    permType: string,
    granted: boolean,
  ): Promise<void> => {
    const target = doctype().trim();
    if (target === "" || busy() !== null) {
      // No write was attempted: the checkbox must not keep the click.
      dropPending(role, permType);
      return;
    }
    setBusy(cellKey(role, permType));
    setError(null);
    const result = await setCustomPermission(target, role, permType, granted);
    setBusy(null);
    if (!result.ok) {
      // A refusal (403/500) leaves the matrix untouched. Dropping the pending
      // value makes `checked` read the matrix again and the box visibly reverts.
      dropPending(role, permType);
      setError(result.message);
      return;
    }
    setMatrix((current) =>
      current === null
        ? current
        : {
            ...current,
            grants: current.grants.map((grant) =>
              grant.role === role && grant.perm_type === permType
                ? { ...grant, granted }
                : grant,
            ),
          },
    );
    // The accepted value now lives in the matrix; the pending override is no
    // longer needed and would otherwise mask a later external reload.
    dropPending(role, permType);
  };

  const granted = (role: string, permType: string): boolean =>
    matrix()?.grants.some(
      (grant) => grant.role === role && grant.perm_type === permType && grant.granted,
    ) ?? false;

  /** What the checkbox draws: the in-flight value, else the matrix's answer. */
  const checked = (role: string, permType: string): boolean => {
    const optimistic = pending()[cellKey(role, permType)];
    return optimistic === undefined ? granted(role, permType) : optimistic;
  };

  return (
    <SettingsPanel
      title={tOr("views.permissions.title", "Custom permission types")}
      description={tOr(
        "views.permissions.description",
        "Grant the permission types an app declares for a DocType. Each change rebuilds the installed policy immediately. Requires System Manager or Administrator.",
      )}
    >
      <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
        <SettingsField
          id="permission-doctype"
          class="w-full sm:w-72"
          label={tOr("views.docperm.doctype_label", "DocType")}
        >
          <DocTypeSelect
            id="permission-doctype"
            value={doctype()}
            options={props.catalogue}
            disabled={loading()}
            onChange={(value) => {
              setDoctype(value);
              // The loaded matrix — and any in-flight override — belongs to the
              // previous DocType.
              setMatrix(null);
              setPending({});
              setError(null);
            }}
          />
        </SettingsField>
        <Button variant="default" size="sm" disabled={loading()} onClick={() => void load()}>
          {tOr("views.permissions.load", "Load")}
        </Button>
      </div>

      <Show when={loading()}>
        <LoadingBlock lines={3} label={tOr("views.permissions.loading", "Loading…")} />
      </Show>

      <Feedback kind="error" message={error()} />

      <Show when={matrix()}>
        {(current) => (
          <>
            <Show when={!current().editable}>
              <Feedback
                kind="info"
                message={tOr(
                  "views.permissions.read_only",
                  "You may read this matrix but not change it.",
                )}
              />
            </Show>
            <Show
              when={current().perm_types.length > 0}
              fallback={
                <p class="text-sm text-muted-foreground">
                  {tOr(
                    "views.permissions.no_types",
                    "This DocType declares no custom permission types.",
                  )}
                </p>
              }
            >
              <div
                class="w-full overflow-x-auto"
                role="region"
                aria-label={tOr(
                  "views.permissions.table_aria",
                  "Custom permission type matrix",
                )}
                tabindex={0}
              >
                <table class="w-full min-w-[480px] border-collapse text-sm">
                  <thead class="bg-muted/40">
                    <tr class="border-b border-border">
                      <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                        {tOr("views.permissions.column", "Permission")}
                      </th>
                      <For each={current().roles}>
                        {(role) => (
                          <th
                            scope="col"
                            class="px-3 py-2 text-center font-semibold whitespace-nowrap text-foreground"
                          >
                            {role}
                          </th>
                        )}
                      </For>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={current().perm_types}>
                      {(permType) => (
                        <tr class="border-b border-border last:border-0">
                          <th
                            scope="row"
                            class="px-3 py-2 text-left font-medium whitespace-nowrap text-foreground"
                          >
                            {permType}
                          </th>
                          <For each={current().roles}>
                            {(role) => (
                              <td class="px-3 py-2 text-center">
                                <Checkbox
                                  class="size-5 sm:size-4"
                                  aria-label={tOr(
                                    "views.permissions.grant_aria",
                                    "Grant {permission} to {role}",
                                    [
                                      ["permission", permType],
                                      ["role", role],
                                    ],
                                  )}
                                  checked={checked(role, permType)}
                                  disabled={!current().editable || busy() !== null}
                                  onCheckedChange={(next) => {
                                    // Show the click immediately; the write either updates
                                    // the matrix (kept) or drops the override (reverted).
                                    setPending((current) => ({
                                      ...current,
                                      [cellKey(role, permType)]: next,
                                    }));
                                    void toggle(role, permType, next);
                                  }}
                                />
                              </td>
                            )}
                          </For>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            </Show>
          </>
        )}
      </Show>
    </SettingsPanel>
  );
}
