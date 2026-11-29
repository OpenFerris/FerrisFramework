/**
 * `/desk/portal/:form`: the authenticated portal over `Web Form` submissions.
 *
 * The page is deliberately small. The server owns the submission list (it
 * filters `owner` and re-checks the form flags and the target `DocType`), and
 * the document itself is edited in the generic form: opening a row navigates to
 * `/desk/{module}/{doctype}/{name}`, never to a second editor.
 *
 * States this page must paint:
 *
 * - the labelled first read;
 * - a form that does not publish its list (`show_list` off), explained rather
 *   than answered with an empty table;
 * - a form the caller may see but not edit (`allow_edit` off), read only;
 * - the empty list and the server's error, with a retry.
 *
 * It publishes its title and the "Open form" action into the shell's one top
 * bar through `useTopBar`; it grows no second action row.
 */

import { useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import { useTopBar, type FormBarButton, type FormBarState } from "@/components/form/form-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageHeader, PageLoading } from "@/components/ui/page";
import {
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { pushToast } from "@/lib/effects";
import { stampAge } from "@/lib/list-format";
import { fetchNavigation, type Workspace } from "@/lib/modules";
import {
  deleteSubmission,
  fetchWebsiteForm,
  listSubmissions,
  siteRoute,
  submissionRoute,
  websiteTitleField,
  websiteTitleLabel,
  type WebsiteFormConfig,
  type WebsiteSubmission,
} from "@/lib/website";

type ConfigState =
  | { kind: "loading" }
  | { kind: "error"; message: string; missing: boolean }
  | { kind: "ready"; form: WebsiteFormConfig };

type ListState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: WebsiteSubmission[] };

export default function PortalPage() {
  const params = useParams();
  const bar = useTopBar();

  const [config, setConfig] = createSignal<ConfigState>({ kind: "loading" });
  const [list, setList] = createSignal<ListState>({ kind: "idle" });
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  const [pendingDelete, setPendingDelete] = createSignal<WebsiteSubmission | null>(null);
  const [deleting, setDeleting] = createSignal(false);

  let disposed = false;
  let token = 0;

  const name = (): string => (params.form ?? "").trim();
  const form = createMemo(() => {
    const current = config();
    return current.kind === "ready" ? current.form : null;
  });
  const configError = createMemo(() => {
    const current = config();
    return current.kind === "error" ? current : null;
  });
  const listError = createMemo(() => {
    const current = list();
    return current.kind === "error" ? current : null;
  });
  const submissionRows = createMemo(() => {
    const current = list();
    return current.kind === "ready" ? current.rows : [];
  });

  const loadList = async (target: string, current: number): Promise<void> => {
    setList({ kind: "loading" });
    const result = await listSubmissions(target);
    if (disposed || current !== token) {
      return;
    }
    setList(
      result.ok
        ? { kind: "ready", rows: result.value }
        : { kind: "error", message: result.message },
    );
  };

  const load = async (target: string): Promise<void> => {
    const current = ++token;
    if (target === "") {
      setConfig({ kind: "error", message: t("views.portal.missing_name"), missing: true });
      return;
    }
    setConfig({ kind: "loading" });
    setList({ kind: "idle" });
    const result = await fetchWebsiteForm(target);
    if (disposed || current !== token) {
      return;
    }
    if (!result.ok) {
      setConfig({
        kind: "error",
        message: result.message,
        missing: result.status === 404,
      });
      return;
    }
    setConfig({ kind: "ready", form: result.value });
    if (result.value.showList) {
      void loadList(target, current);
    }
  };

  const reloadList = (): void => {
    const current = form();
    if (current !== null && current.showList) {
      void loadList(name(), token);
    }
  };

  // A local read is enough to resolve the module of the target DocType; the
  // navigation is shared and cached, and a failure simply falls back to the
  // `/desk/{doctype}/{doctype}` convention in `submissionRoute`.
  onSettled(() => {
    void fetchNavigation().then((navigation) => {
      if (!disposed && navigation !== null) {
        setWorkspaces(navigation.workspaces);
      }
    });
  });

  // The split form: read the name in the compute phase, start the load in the
  // apply phase.
  createEffect(
    () => name(),
    (target) => {
      void load(target);
    },
  );

  const confirmDelete = async (): Promise<void> => {
    const row = pendingDelete();
    const current = form();
    if (row === null || current === null || deleting()) {
      return;
    }
    setDeleting(true);
    const result = await deleteSubmission(name(), row.name);
    if (disposed) {
      return;
    }
    setDeleting(false);
    if (!result.ok) {
      pushToast("error", t("views.portal.delete_failed", [["message", result.message]]));
      return;
    }
    setPendingDelete(null);
    pushToast("success", t("views.portal.deleted"));
    reloadList();
  };

  // One bar: the title, whether the form is published, and the way to the
  // public page when it exists.
  createEffect(
    () => {
      const current = form();
      if (bar === null || current === null) {
        return null;
      }
      const route = siteRoute(current.route);
      const buttons: FormBarButton[] = [];
      if (current.published && route !== null) {
        buttons.push({
          label: t("views.portal.open_form"),
          icon: "external",
          variant: "outline",
          run: () => window.open(route, "_blank", "noopener,noreferrer"),
        });
      }
      const published: FormBarState = {
        status: {
          label: current.published ? t("views.portal.published") : t("views.portal.draft"),
          variant: current.published ? "success" : "secondary",
        },
        title: current.name,
        saving: false,
        primary: null,
        groups: [],
        buttons,
      };
      return published;
    },
    (published) => {
      bar?.publish(published);
    },
  );

  onCleanup(() => {
    disposed = true;
    token += 1;
    bar?.publish(null);
  });

  return (
    <div class="flex h-full min-h-0 flex-col overflow-auto" data-name="PortalPage">
      <div class="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
        <Show when={config().kind === "loading"}>
          <PageLoading lines={4} />
        </Show>

        <Show when={configError()}>
          {(failed) => (
            <Show
              when={failed().missing}
              fallback={
                <Notice
                  title={t("common.error")}
                  message={failed().message}
                  actionLabel={t("views.common.retry")}
                  onAction={() => void load(name())}
                />
              }
            >
              <Empty role="alert" class="border border-dashed p-8">
                <EmptyMedia variant="icon">
                  <Icon name="grid" class="size-5" />
                </EmptyMedia>
                <EmptyTitle>{t("views.portal.not_found_title")}</EmptyTitle>
                <EmptyDescription>{t("views.portal.not_found_body")}</EmptyDescription>
                <Button as="a" variant="outline" size="sm" href="/desk">
                  {t("views.common.go_to_desk")}
                </Button>
              </Empty>
            </Show>
          )}
        </Show>

        <Show when={form()}>
          {(current) => (
            <>
              <PageHeader
                title={current().name}
                description={t("views.portal.subtitle", [["doctype", current().doctype]])}
              />

              <Show
                when={current().showList}
                fallback={
                  <Empty class="border border-dashed p-8">
                    <EmptyMedia variant="icon">
                      <Icon name="grid" class="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>{t("views.portal.list_off_title")}</EmptyTitle>
                    <EmptyDescription>{t("views.portal.list_off_body")}</EmptyDescription>
                    <Show when={current().published && siteRoute(current().route) !== null}>
                      <Button
                        as="a"
                        variant="outline"
                        size="sm"
                        href={siteRoute(current().route) ?? "#"}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("views.portal.open_form")}
                      </Button>
                    </Show>
                  </Empty>
                }
              >
                <div class="flex flex-col gap-3">
                  <Show when={!current().allowEdit}>
                    <Notice tone="muted" message={t("views.portal.read_only")} />
                  </Show>

                  <Show when={list().kind === "loading"}>
                    <PageLoading lines={3} label={t("views.portal.loading_list")} />
                  </Show>

                  <Show when={listError()}>
                    {(failed) => (
                      <Notice
                        message={failed().message}
                        actionLabel={t("views.common.retry")}
                        onAction={reloadList}
                      />
                    )}
                  </Show>

                  <Show when={list().kind === "ready"}>
                    <Show
                      when={submissionRows().length > 0}
                      fallback={
                        <Empty class="border border-dashed p-8">
                          <EmptyMedia variant="icon">
                            <Icon name="inbox" class="size-5" />
                          </EmptyMedia>
                          <EmptyTitle>{t("views.portal.empty_title")}</EmptyTitle>
                          <EmptyDescription>{t("views.portal.empty_body")}</EmptyDescription>
                        </Empty>
                      }
                    >
                      <SubmissionTable
                        form={current()}
                        rows={submissionRows()}
                        workspaces={workspaces()}
                        onDelete={(row) => setPendingDelete(row)}
                        onRetry={reloadList}
                      />
                    </Show>
                  </Show>
                </div>
              </Show>
            </>
          )}
        </Show>
      </div>

      <Dialog
        open={pendingDelete() !== null}
        title={t("views.portal.delete_title")}
        description={t("views.portal.delete_body", [
          ["name", pendingDelete()?.name ?? ""],
        ])}
        onClose={() => {
          if (!deleting()) {
            setPendingDelete(null);
          }
        }}
        footer={
          <>
            <Button
              variant="outline"
              disabled={deleting()}
              onClick={() => setPendingDelete(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={deleting()}
              onClick={() => void confirmDelete()}
            >
              {t("views.portal.delete_confirm")}
            </Button>
          </>
        }
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Submission table                                                           */
/* -------------------------------------------------------------------------- */

interface SubmissionTableProps {
  form: WebsiteFormConfig;
  rows: WebsiteSubmission[];
  workspaces: Workspace[];
  onDelete: (row: WebsiteSubmission) => void;
  onRetry: () => void;
}

type SubmissionStatus = {
  label: string;
  variant: "success" | "secondary" | "destructive" | "outline";
};

/**
 * The title block shared by the desktop row and the mobile card: the document
 * link when the form allows editing, the plain title otherwise, plus the stored
 * name when the title differs.
 */
function SubmissionTitle(props: {
  row: WebsiteSubmission;
  title: string;
  editable: boolean;
  doctype: string;
  workspaces: Workspace[];
}): JSX.Element {
  return (
    <>
      <Show
        when={props.editable}
        fallback={<span class="block truncate font-medium">{props.title}</span>}
      >
        <a
          href={submissionRoute(props.workspaces, props.doctype, props.row.name)}
          class="block truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {props.title}
        </a>
      </Show>
      <Show when={props.title !== props.row.name}>
        <span class="block truncate text-xs text-muted-foreground">{props.row.name}</span>
      </Show>
    </>
  );
}

/** One delete affordance, so both layouts post the same confirmation. */
function SubmissionDeleteButton(props: {
  title: string;
  size: "sm" | "lg";
  onDelete: () => void;
}): JSX.Element {
  return (
    <Button
      variant="ghost"
      size={props.size}
      aria-label={`${t("views.common.delete")}: ${props.title}`}
      onClick={() => props.onDelete()}
    >
      {t("views.common.delete")}
    </Button>
  );
}

function SubmissionTable(props: SubmissionTableProps): JSX.Element {
  const titleField = (): string => websiteTitleField(props.form);
  const titleLabel = (): string =>
    websiteTitleLabel(props.form) || t("views.portal.column_name");
  const editable = (): boolean => props.form.allowEdit;
  const columns = (): string =>
    editable()
      ? "minmax(0, 2fr) minmax(6rem, auto) minmax(6rem, auto) auto"
      : "minmax(0, 2fr) minmax(6rem, auto) minmax(6rem, auto)";

  const titleOf = (row: WebsiteSubmission): string =>
    cellText(row.values[titleField()]) || row.name;

  const statusOf = (row: WebsiteSubmission): SubmissionStatus => {
    if (row.workflowState !== null) {
      return { label: row.workflowState, variant: "outline" };
    }
    switch (row.docstatus) {
      case 1:
        return { label: t("components.list.status.submitted"), variant: "success" };
      case 2:
        return { label: t("components.list.status.cancelled"), variant: "destructive" };
      default:
        return { label: t("components.list.status.draft"), variant: "secondary" };
    }
  };

  return (
    <>
      <Table class="hidden border-0 md:block">
        <TableRow head columns={columns()}>
          <TableHeaderCell>{titleLabel()}</TableHeaderCell>
          <TableHeaderCell>{t("views.portal.column_modified")}</TableHeaderCell>
          <TableHeaderCell>{t("views.portal.column_status")}</TableHeaderCell>
          <Show when={editable()}>
            <TableHeaderCell class="text-right">
              {t("views.portal.column_actions")}
            </TableHeaderCell>
          </Show>
        </TableRow>
        <For each={props.rows}>
          {(row) => {
            const age = stampAge(row.modified);
            const status = statusOf(row);
            return (
              <TableRow columns={columns()}>
                <TableCell class="min-w-0">
                  <SubmissionTitle
                    row={row}
                    title={titleOf(row)}
                    editable={editable()}
                    doctype={props.form.doctype}
                    workspaces={props.workspaces}
                  />
                </TableCell>
                <TableCell>
                  <span title={age.exact}>{age.age}</span>
                </TableCell>
                <TableCell>
                  <Badge variant={status.variant}>{status.label}</Badge>
                </TableCell>
                <Show when={editable()}>
                  <TableCell class="text-right">
                    <SubmissionDeleteButton
                      title={titleOf(row)}
                      size="sm"
                      onDelete={() => props.onDelete(row)}
                    />
                  </TableCell>
                </Show>
              </TableRow>
            );
          }}
        </For>
      </Table>

      {/* Below `md` the four-column grid would clip the actions: the same row
          becomes a card with the title, the stamp, the status and the link. */}
      <ul class="flex flex-col gap-3 md:hidden">
        <For each={props.rows}>
          {(row) => {
            const age = stampAge(row.modified);
            const status = statusOf(row);
            return (
              <li>
                <Card size="sm">
                  <CardContent class="flex flex-col gap-3">
                    <div class="min-w-0">
                      <SubmissionTitle
                        row={row}
                        title={titleOf(row)}
                        editable={editable()}
                        doctype={props.form.doctype}
                        workspaces={props.workspaces}
                      />
                    </div>
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
                      <span class="text-muted-foreground">
                        {t("views.portal.column_modified")}:{" "}
                        <span class="text-foreground" title={age.exact}>
                          {age.age}
                        </span>
                      </span>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </div>
                    <Show when={editable()}>
                      <div class="flex justify-end">
                        <SubmissionDeleteButton
                          title={titleOf(row)}
                          size="lg"
                          onDelete={() => props.onDelete(row)}
                        />
                      </div>
                    </Show>
                  </CardContent>
                </Card>
              </li>
            );
          }}
        </For>
      </ul>
    </>
  );
}

/** A field value as a table cell: text, number or boolean, never `[object]`. */
function cellText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}
