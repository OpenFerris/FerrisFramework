/**
 * `/workspace/:name`: one stored workspace page.
 *
 * The page is data, not schema (`ferris-schema/src/contract/desk.rs`): flags,
 * roles and six block tables read from `GET /api/workspace/{name}`. Every
 * block paints what its own document declares, and a block whose target is
 * missing says so instead of inventing a series or a number:
 *
 *   - shortcuts  -> tiles that open `link_type`/`link_to`/`url`;
 *   - links      -> cards grouped by their `Card Break` headers;
 *   - charts     -> `Dashboard Chart` + one real aggregate over its filter;
 *   - numbers    -> `Number Card` + its declared aggregate;
 *   - quick lists-> a bounded `/api/resource/{doctype}/list` table;
 *   - custom     -> `Custom HTML Block.html`, sanitized (never a script).
 *
 * The route owns no second action row: its title, badge and Edit/Manage/Reset
 * actions publish into the shell's one top bar through `useTopBar`. The server
 * decides everything that mutates; the buttons are only affordances.
 */

import { useNavigate, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { useSession } from "@/app/session";
import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import { pinWorkspace } from "@/app/workspace-selection";
import { useTopBar, type FormBarButton, type FormBarState } from "@/components/form/form-bar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageHeader, PageLoading } from "@/components/ui/page";
import type { DeskModule } from "@/app/types";
import { ChartCard, NumberCard } from "@/components/workspace/ChartBlocks";
import { CustomBlockCard, QuickListCard } from "@/components/workspace/DataBlocks";
import { LinkRow, ShortcutTile } from "@/components/workspace/LinkBlocks";
import { pushToast } from "@/lib/effects";
import {
  canManageWorkspaces,
  documentHref,
  doctypeHref,
  fetchWorkspacePage,
  groupLinkCards,
  hasEditablePage,
  resetWorkspacePage,
  visibleBlocks,
  workspaceModule,
} from "@/lib/workspaces";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string; missing: boolean }
  | { kind: "ready"; page: DeskModule };

export default function WorkspacePage() {
  const params = useParams();
  const navigate = useNavigate();
  const session = useSession();
  const bar = useTopBar();

  const [state, setState] = createSignal<State>({ kind: "loading" });
  const [resetOpen, setResetOpen] = createSignal(false);
  const [resetting, setResetting] = createSignal(false);

  let disposed = false;
  let token = 0;

  const name = (): string => (params.name ?? "").trim();
  const page = createMemo(() => {
    const current = state();
    return current.kind === "ready" ? current.page : null;
  });
  const moduleName = (): string => {
    const current = page();
    return current === null ? "" : workspaceModule(current);
  };
  const roleList = (): string[] => session.user()?.roles ?? [];

  const load = async (target: string): Promise<void> => {
    const current = ++token;
    const stale = (): boolean => disposed || current !== token;
    if (target === "") {
      setState({ kind: "error", message: t("views.common.route_no_doctype"), missing: true });
      return;
    }
    setState({ kind: "loading" });
    const result = await fetchWorkspacePage(target);
    if (stale()) {
      return;
    }
    if (!result.ok) {
      setState({ kind: "error", missing: result.status === 404, message: result.message });
      return;
    }
    setState({ kind: "ready", page: result.value });
  };

  // The split form: read the name in the compute phase, pin it and start the
  // load in the apply phase. A workspace page names its workspace outright, so
  // every later link keeps the same rail even when another workspace shares its
  // module. A reload after a reset goes through the same path.
  createEffect(
    () => name(),
    (target) => {
      if (target !== "") {
        pinWorkspace(target);
      }
      void load(target);
    },
  );
  onCleanup(() => {
    disposed = true;
    bar?.publish(null);
  });

  const resetPage = async (): Promise<void> => {
    const current = page();
    if (current === null || resetting()) {
      return;
    }
    setResetting(true);
    const result = await resetWorkspacePage(current.name);
    setResetting(false);
    if (disposed) {
      return;
    }
    if (!result.ok) {
      pushToast("error", t("desk.workspace.reset_failed", [["message", result.message]]));
      return;
    }
    setResetOpen(false);
    setState({ kind: "ready", page: result.value });
    pushToast("success", t("desk.workspace.reset_done"));
  };

  const kindBadge = (current: DeskModule): string => {
    switch ((current.kind ?? "").trim().toLowerCase()) {
      case "link":
        return t("desk.workspace.kind.link");
      case "url":
        return t("desk.workspace.kind.url");
      default:
        return t("desk.workspace.kind.workspace");
    }
  };

  // The one bar this route owns: title, kind badge and the actions its flags
  // admit. `Manage`/`Reset` are administrative; the server re-checks Write.
  createEffect(
    () => {
      const current = page();
      if (bar === null || current === null) {
        return null;
      }
      const manage = canManageWorkspaces(roleList());
      const hidden = current.hidden === true;
      const label = (current.label ?? "").trim();
      const buttons: FormBarButton[] = [];
      if (hasEditablePage(current)) {
        buttons.push({
          label: t("desk.workspace.edit"),
          icon: "pencil",
          variant: "outline",
          run: () => navigate(documentHref(moduleName(), "Workspace", current.name)),
        });
      }
      if (manage) {
        buttons.push({
          label: t("desk.workspace.manage"),
          icon: "list",
          variant: "outline",
          run: () => navigate(doctypeHref(moduleName(), "Workspace")),
        });
      }
      if (manage && current.standard === true) {
        buttons.push({
          label: t("desk.workspace.reset"),
          icon: "refresh",
          variant: "outline",
          run: () => setResetOpen(true),
        });
      }
      const published: FormBarState = {
        status: {
          label: hidden ? t("desk.workspace.hidden") : kindBadge(current),
          variant: hidden ? "warning" : "secondary",
        },
        title: label === "" ? current.name : label,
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

  const shortcuts = createMemo(() => visibleBlocks(page()?.blocks?.shortcuts));
  const linkCards = createMemo(() => groupLinkCards(page()?.blocks?.links));
  const charts = createMemo(() => visibleBlocks(page()?.blocks?.charts));
  const numberCards = createMemo(() => visibleBlocks(page()?.blocks?.number_cards));
  const quickLists = createMemo(() => visibleBlocks(page()?.blocks?.quick_lists));
  const customBlocks = createMemo(() => visibleBlocks(page()?.blocks?.custom_blocks));
  const hasContent = createMemo(
    () =>
      shortcuts().length > 0 ||
      linkCards().length > 0 ||
      charts().length > 0 ||
      numberCards().length > 0 ||
      quickLists().length > 0 ||
      customBlocks().length > 0,
  );

  return (
    <div class="flex h-full min-h-0 flex-col overflow-auto" data-name="WorkspacePage">
      <div class="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
        <Show when={state().kind === "loading"}>
          <PageLoading lines={4} />
        </Show>

        <Show when={state().kind === "error"}>
          {(_failed) => {
            const current = state() as { message: string; missing: boolean };
            return (
              <Show
                when={current.missing}
                fallback={
                  <Notice
                    title={tOr("common.error", "Something went wrong")}
                    message={current.message}
                    actionLabel={t("views.common.retry")}
                    onAction={() => void load(name())}
                  />
                }
              >
                <Empty role="alert" class="border border-dashed p-8">
                  <EmptyMedia variant="icon">
                    <Icon name="grid" class="size-5" />
                  </EmptyMedia>
                  <EmptyTitle>{t("desk.workspace.not_found_title")}</EmptyTitle>
                  <EmptyDescription>
                    {tOr(
                      "desk.workspace.not_found_body",
                      "It may have been deleted, or it is private to another user.",
                    )}
                  </EmptyDescription>
                  <Button as="a" variant="outline" size="sm" href="/desk">
                    {t("views.common.go_to_desk")}
                  </Button>
                </Empty>
              </Show>
            );
          }}
        </Show>

        <Show when={page()}>
          {(current) => (
            <>
              <PageHeader
                title={pageLabel(current())}
                description={tOr(
                  "desk.workspace.subtitle",
                  "Shortcuts, links, charts and lists from this workspace.",
                )}
              />

              <Show
                when={hasContent()}
                fallback={
                  <Empty class="border border-dashed p-8">
                    <EmptyMedia variant="icon">
                      <Icon name="grid" class="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>{t("desk.workspace.empty_title")}</EmptyTitle>
                    <EmptyDescription>
                      {tOr(
                        "desk.workspace.empty_body",
                        "Add shortcuts, links or charts in the workspace editor.",
                      )}
                    </EmptyDescription>
                    <Show
                      when={canManageWorkspaces(roleList())}
                      fallback={
                        <Button as="a" variant="outline" size="sm" href="/desk">
                          {t("views.common.go_to_desk")}
                        </Button>
                      }
                    >
                      <Button
                        as="a"
                        variant="outline"
                        size="sm"
                        href={doctypeHref(moduleName(), "Workspace")}
                      >
                        {t("desk.workspace.manage")}
                      </Button>
                    </Show>
                  </Empty>
                }
              >
                <Show when={shortcuts().length > 0}>
                  <BlockSection title={t("desk.workspace.shortcuts")}>
                    <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                      <For each={shortcuts()}>
                        {(block) => <ShortcutTile page={current()} block={block} />}
                      </For>
                    </div>
                  </BlockSection>
                </Show>

                <Show when={linkCards().length > 0}>
                  <BlockSection title={t("desk.workspace.links")}>
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      <For each={linkCards()}>
                        {(card) => (
                          <Card size="sm">
                            <CardHeader>
                              <CardTitle class="flex items-center gap-2">
                                <Show when={card.icon}>
                                  <Icon name={card.icon ?? "link"} class="size-4" />
                                </Show>
                                {card.label !== "" ? card.label : t("desk.workspace.links")}
                              </CardTitle>
                            </CardHeader>
                            <CardContent class="flex flex-col gap-0.5">
                              <For each={card.links}>
                                {(block) => <LinkRow page={current()} block={block} />}
                              </For>
                            </CardContent>
                          </Card>
                        )}
                      </For>
                    </div>
                  </BlockSection>
                </Show>

                <Show when={charts().length > 0}>
                  <BlockSection title={t("desk.workspace.charts")}>
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      <For each={charts()}>
                        {(block) => <ChartCard page={current()} block={block} />}
                      </For>
                    </div>
                  </BlockSection>
                </Show>

                <Show when={numberCards().length > 0}>
                  <BlockSection title={t("desk.workspace.number_cards")}>
                    <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                      <For each={numberCards()}>
                        {(block) => <NumberCard page={current()} block={block} />}
                      </For>
                    </div>
                  </BlockSection>
                </Show>

                <Show when={quickLists().length > 0}>
                  <BlockSection title={t("desk.workspace.quick_lists")}>
                    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <For each={quickLists()}>
                        {(block) => <QuickListCard page={current()} block={block} />}
                      </For>
                    </div>
                  </BlockSection>
                </Show>

                <Show when={customBlocks().length > 0}>
                  <BlockSection title={t("desk.workspace.custom_blocks")}>
                    <div class="flex flex-col gap-3">
                      <For each={customBlocks()}>
                        {(block) => <CustomBlockCard page={current()} block={block} />}
                      </For>
                    </div>
                  </BlockSection>
                </Show>
              </Show>
            </>
          )}
        </Show>
      </div>

      <Dialog
        open={resetOpen()}
        title={t("desk.workspace.reset_title")}
        description={t("desk.workspace.reset_body")}
        onClose={() => {
          if (!resetting()) {
            setResetOpen(false);
          }
        }}
        footer={
          <>
            <Button
              variant="outline"
              disabled={resetting()}
              onClick={() => setResetOpen(false)}
            >
              {t("components.form.action.cancel")}
            </Button>
            <Button disabled={resetting()} onClick={() => void resetPage()}>
              {t("desk.workspace.reset_confirm")}
            </Button>
          </>
        }
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Layout                                                                     */
/* -------------------------------------------------------------------------- */

/** The page's title: its label, or the workspace name when it has none. */
function pageLabel(page: DeskModule): string {
  const label = (page.label ?? "").trim();
  return label === "" ? page.name : label;
}

function BlockSection(props: { title: string; children: JSX.Element }) {
  return (
    <section class="flex flex-col gap-2.5">
      <h2 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}
