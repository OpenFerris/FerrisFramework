/**
 * Settings -> Workspaces: the pages the Desk can show, with the generic form as
 * the only editor (ADR 0009).
 *
 * The tab is a management *list*: it reads `GET /api/workspaces` (hidden pages
 * included, filtered by the page flags) and links every row to the existing
 * `Workspace` list/form route, so label, module, links, shortcuts and blocks are
 * edited where they always were — no second editor, no parallel form.
 *
 * Reset (`POST /api/workspace/{name}/reset`) reapplies a standard declaration
 * and is offered only for `standard` rows. Delete (`DELETE`) is never offered
 * for them: the server refuses it and the disabled button says why. Both ask
 * for confirmation first.
 *
 * Roles only decide which actions the screen *offers*: a user without
 * `System Manager`/`Administrator` gets the list (and the form link) without the
 * buttons, and the server authorizes every write anyway. Nothing here simulates
 * a permission.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { useSession } from "@/app/session";
import { t, tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageLoading } from "@/components/ui/page";
import { invalidateNavigation } from "@/lib/modules";

import {
  deleteWorkspacePage,
  fetchWorkspacePages,
  resetWorkspacePage,
} from "./api";
import { SettingsPanel } from "./Section";
import {
  canManageWorkspaces,
  workspaceFormRoute,
  workspaceVisibility,
  type WorkspacePageRow,
} from "./workspaces-model";

type PendingAction = { kind: "reset" | "delete"; row: WorkspacePageRow };

interface WorkspaceRowActionsProps {
  row: WorkspacePageRow;
  formBase: string;
  manage: boolean;
  /** Name of the row whose reset/delete is in flight; one write at a time. */
  busy: string | null;
  /** `xs` in the table, `lg` (a 40 px target) in the mobile cards. */
  size: "xs" | "lg";
  onRequest: (action: PendingAction) => void;
}

/**
 * Edit/Reset/Delete for one page, shared by the desktop table and the mobile
 * cards. The rules stay in one place: `manage` gates both writes, `standard`
 * blocks Delete (the server refuses it too), a write in flight disables the
 * row, and both writes ask for confirmation in the dialog above.
 */
function WorkspaceRowActions(props: WorkspaceRowActionsProps) {
  const iconSize = (): string => (props.size === "lg" ? "size-4" : "size-3.5");
  return (
    <>
      <Button
        as="a"
        href={workspaceFormRoute(props.formBase, props.row.name)}
        variant="outline"
        size={props.size}
        aria-label={tOr(
          "views.settings.workspaces.edit_aria",
          "Edit {name} in the Workspace form",
          [["name", props.row.name]],
        )}
      >
        <Icon name="pencil" class={iconSize()} />
        {tOr("views.settings.workspaces.edit", "Edit")}
      </Button>
      <Show when={props.manage && props.row.standard}>
        <Button
          variant="outline"
          size={props.size}
          disabled={props.busy !== null}
          title={tOr(
            "views.settings.workspaces.reset_hint",
            "Reapply the declaration this app ships.",
          )}
          aria-label={tOr(
            "views.settings.workspaces.reset_aria",
            "Reset {name} from its declaration",
            [["name", props.row.name]],
          )}
          onClick={() => props.onRequest({ kind: "reset", row: props.row })}
        >
          <Icon name="rotate" class={iconSize()} />
          {props.busy === props.row.name
            ? tOr("views.settings.workspaces.working", "Working…")
            : tOr("views.settings.workspaces.reset", "Reset")}
        </Button>
      </Show>
      <Show when={props.manage}>
        <Button
          variant="destructive"
          size={props.size}
          disabled={props.row.standard || props.busy !== null}
          title={
            props.row.standard
              ? tOr(
                  "views.settings.workspaces.standard_locked",
                  "A standard page cannot be deleted. Use Reset to restore its declaration.",
                )
              : undefined
          }
          aria-label={
            props.row.standard
              ? tOr(
                  "views.settings.workspaces.standard_locked",
                  "A standard page cannot be deleted. Use Reset to restore its declaration.",
                )
              : tOr("views.settings.workspaces.delete_aria", "Delete {name}", [
                  ["name", props.row.name],
                ])
          }
          onClick={() => props.onRequest({ kind: "delete", row: props.row })}
        >
          <Icon name="trash" class={iconSize()} />
          {tOr("views.settings.workspaces.delete", "Delete")}
        </Button>
      </Show>
    </>
  );
}

export default function WorkspacesSection() {
  const session = useSession();
  const [rows, setRows] = createSignal<WorkspacePageRow[]>([]);
  const [formBase, setFormBase] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  /** Name of the row whose reset/delete is in flight. */
  const [busy, setBusy] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<PendingAction | null>(null);

  const manage = createMemo(() => canManageWorkspaces(session.user()?.roles ?? []));
  const empty = createMemo(() => !loading() && error() === null && rows().length === 0);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const result = await fetchWorkspacePages();
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setRows(result.value.rows);
    setFormBase(result.value.formBase);
  };

  onSettled(() => {
    void load();
  });

  const visibilityText = (row: WorkspacePageRow): string => {
    const visibility = workspaceVisibility(row);
    if (visibility.kind === "for_user") {
      return tOr("views.settings.workspaces.visibility_for_user", "Private to {user}", [
        ["user", visibility.user],
      ]);
    }
    if (visibility.kind === "roles") {
      return tOr("views.settings.workspaces.visibility_roles", "Roles: {roles}", [
        ["roles", visibility.roles.join(", ")],
      ]);
    }
    if (visibility.kind === "public") {
      return tOr("views.settings.workspaces.visibility_public", "Public");
    }
    return tOr("views.settings.workspaces.visibility_none", "Restricted");
  };

  const describePending = (): string => {
    const current = pending();
    if (current === null) {
      return "";
    }
    return current.kind === "delete"
      ? tOr(
          "views.settings.workspaces.delete_body",
          "Delete «{name}» permanently? Its links, shortcuts and blocks are removed with it. This cannot be undone.",
          [["name", current.row.name]],
        )
      : tOr(
          "views.settings.workspaces.reset_body",
          "Reapply the app's declaration to «{name}»? Stored edits are replaced; the page and its history are kept.",
          [["name", current.row.name]],
        );
  };

  const runPending = async (): Promise<void> => {
    const current = pending();
    if (current === null || busy() !== null) {
      return;
    }
    setPending(null);
    setBusy(current.row.name);
    setError(null);
    setNotice(null);
    const outcome =
      current.kind === "delete"
        ? await deleteWorkspacePage(current.row.name)
        : await resetWorkspacePage(current.row.name);
    setBusy(null);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    // A reset or a delete changes the sidebar feed: the cache must not serve
    // the pre-write layout to the next reader.
    invalidateNavigation();
    setNotice(
      current.kind === "delete"
        ? tOr("views.settings.workspaces.delete_done", "«{name}» was deleted.", [
            ["name", current.row.name],
          ])
        : tOr("views.settings.workspaces.reset_done", "«{name}» was reset from its declaration.", [
            ["name", current.row.name],
          ]),
    );
    await load();
  };

  const yes = (): string => tOr("views.settings.workspaces.value_yes", "Yes");
  const no = (): string => tOr("views.settings.workspaces.value_no", "No");

  return (
    <>
      <SettingsPanel
        title={tOr("views.settings.workspaces.title", "Workspace pages")}
        description={tOr(
          "views.settings.workspaces.description",
          "Every workspace page this account may see. Edit one in the generic Workspace form; reset a standard page to its declaration or delete a page you added.",
        )}
      >
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={loading()}
            onClick={() => void load()}
          >
            <Icon name="refresh" class="size-4" />
            {tOr("views.common.reload", "Reload")}
          </Button>
          <Show when={manage() && formBase() !== ""}>
            <Button
              as="a"
              href={workspaceFormRoute(formBase())}
              variant="default"
              size="sm"
            >
              <Icon name="plus" class="size-4" />
              {tOr("views.settings.workspaces.new", "New workspace")}
            </Button>
          </Show>
        </div>

        <Show when={!manage()}>
          <Notice
            tone="muted"
            message={tOr(
              "views.settings.workspaces.read_only",
              "Your role can read this list but not reset or delete pages. The server decides every write.",
            )}
          />
        </Show>

        <Show when={loading()}>
          <PageLoading
            lines={4}
            label={tOr("views.settings.workspaces.loading", "Loading workspace pages…")}
          />
        </Show>

        <Show when={error()}>
          {(message) => (
            <Notice
              tone="error"
              message={message()}
              actionLabel={tOr("views.common.retry", "Retry")}
              onAction={() => void load()}
            />
          )}
        </Show>

        <Show when={notice()}>
          {(message) => <Notice tone="success" message={message()} />}
        </Show>

        <Show when={empty()}>
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {tOr("views.settings.workspaces.empty_title", "No workspace pages")}
              </EmptyTitle>
              <EmptyDescription>
                {tOr(
                  "views.settings.workspaces.empty_description",
                  "This server returned no workspace page this account may see.",
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Show>

        <Show when={!loading() && rows().length > 0}>
          <div
            class="hidden w-full overflow-x-auto md:block"
            role="region"
            aria-label={tOr("views.settings.workspaces.table_aria", "Workspace pages")}
            tabindex={0}
          >
            <table class="w-full border-collapse text-sm md:min-w-[980px]">
              <thead class="bg-muted/40">
                <tr class="border-b border-border">
                  <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_label", "Label")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_module", "Module")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_type", "Type")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_visibility", "Visibility")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-center font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_standard", "Standard")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-center font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_hidden", "Hidden")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-right font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_sequence", "Order")}
                  </th>
                  <th scope="col" class="px-3 py-2 text-right font-semibold text-foreground">
                    {tOr("views.settings.workspaces.column_actions", "Actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                <For each={rows()}>
                  {(row) => (
                    <tr class="border-b border-border last:border-0">
                      <th scope="row" class="px-3 py-2 text-left font-medium text-foreground">
                        <span class="flex min-w-0 items-center gap-2">
                          <Icon name={row.icon || "grid"} class="size-4 shrink-0" />
                          <span class="min-w-0">
                            <span class="block truncate">{row.label}</span>
                            <Show when={row.label !== row.name}>
                              <span class="block truncate text-xs font-normal text-muted-foreground">
                                {row.name}
                              </span>
                            </Show>
                          </span>
                        </span>
                      </th>
                      <td class="px-3 py-2 text-muted-foreground">{row.module}</td>
                      <td class="px-3 py-2 text-muted-foreground">{row.kind}</td>
                      <td class="px-3 py-2 text-muted-foreground">{visibilityText(row)}</td>
                      <td class="px-3 py-2 text-center">
                        <Badge variant={row.standard ? "secondary" : "muted"}>
                          {row.standard ? yes() : no()}
                        </Badge>
                      </td>
                      <td class="px-3 py-2 text-center">
                        <Badge variant={row.hidden ? "warning" : "muted"}>
                          {row.hidden ? yes() : no()}
                        </Badge>
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {row.sequence_id}
                      </td>
                      <td class="px-3 py-2">
                        <div class="flex flex-wrap items-center justify-end gap-1">
                          <WorkspaceRowActions
                            row={row}
                            formBase={formBase()}
                            manage={manage()}
                            busy={busy()}
                            size="xs"
                            onRequest={setPending}
                          />
                        </div>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>

          {/* One card per page below `md`: the table's columns become a
              definition list, so no field needs a horizontal scroll. */}
          <ul class="flex flex-col gap-3 md:hidden">
            <For each={rows()}>
              {(row) => (
                <li>
                  <Card size="sm">
                    <CardContent class="flex flex-col gap-3">
                      <div class="flex min-w-0 items-start gap-3">
                        <Icon
                          name={row.icon || "grid"}
                          class="mt-0.5 size-5 shrink-0 text-muted-foreground"
                        />
                        <div class="min-w-0 flex-1">
                          <p class="truncate font-medium text-foreground">{row.label}</p>
                          <Show when={row.label !== row.name}>
                            <p class="truncate text-xs text-muted-foreground">{row.name}</p>
                          </Show>
                        </div>
                      </div>

                      <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-xs">
                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_module", "Module")}
                        </dt>
                        <dd class="min-w-0 break-words text-foreground">{row.module}</dd>

                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_type", "Type")}
                        </dt>
                        <dd class="min-w-0 break-words text-foreground">{row.kind}</dd>

                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_visibility", "Visibility")}
                        </dt>
                        <dd class="min-w-0 break-words text-foreground">{visibilityText(row)}</dd>

                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_standard", "Standard")}
                        </dt>
                        <dd>
                          <Badge variant={row.standard ? "secondary" : "muted"}>
                            {row.standard ? yes() : no()}
                          </Badge>
                        </dd>

                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_hidden", "Hidden")}
                        </dt>
                        <dd>
                          <Badge variant={row.hidden ? "warning" : "muted"}>
                            {row.hidden ? yes() : no()}
                          </Badge>
                        </dd>

                        <dt class="text-muted-foreground">
                          {tOr("views.settings.workspaces.column_sequence", "Order")}
                        </dt>
                        <dd class="tabular-nums text-foreground">{row.sequence_id}</dd>
                      </dl>

                      <div class="flex flex-wrap gap-2">
                        <WorkspaceRowActions
                          row={row}
                          formBase={formBase()}
                          manage={manage()}
                          busy={busy()}
                          size="lg"
                          onRequest={setPending}
                        />
                      </div>
                    </CardContent>
                  </Card>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </SettingsPanel>

      <Dialog
        open={pending() !== null}
        title={
          pending()?.kind === "delete"
            ? tOr("views.settings.workspaces.delete_title", "Delete workspace")
            : tOr("views.settings.workspaces.reset_title", "Reset workspace")
        }
        description={describePending()}
        onClose={() => setPending(null)}
        footer={
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setPending(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={pending()?.kind === "delete" ? "destructive" : "default"}
              size="sm"
              onClick={() => void runPending()}
            >
              {tOr("views.common.confirm", "Confirm")}
            </Button>
          </div>
        }
      />
    </>
  );
}
