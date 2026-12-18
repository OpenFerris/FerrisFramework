/**
 * The kanban board page: metadata -> a list handle -> grouped columns.
 *
 * There is no kanban reducer in the core, so the board reads the same list
 * contract the list page does (`openCollection`): the server already answered
 * with the documents, the total, the paging and the generation token. What this
 * page owns is the grouping (`lib/collection-kanban.ts`) and the one write a
 * move performs.
 *
 * The move is honest, like the Leptos view: the card is placed in the target
 * column immediately, the `PUT` is awaited, and a refusal puts the card back
 * and shows the server's message. A success reloads the page of records; the
 * optimistic position stays until the reload lands, so the card never snaps
 * back to the old column for the duration of the request.
 *
 * Routes served: `/desk/:module/:doctype/kanban` (canonical) and the legacy
 * `/kanban/:doctype`, whose module comes from the metadata.
 */

import { ariaBool } from "@/lib/aria";
import { useDeskModule } from "@/app/workspace-route";
import { useRememberCollectionView } from "@/app/collection-view";
import { on } from "@/lib/solid-compat";

import { useLocation, useParams } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";
import { createMinimumLoading } from "@/lib/loading";
import { createTrackedEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { t, tOr } from "@/app/text";
import { Icon } from "@/app/icons";
import { KanbanBoard, KanbanSkeleton } from "@/components/collections/kanban/KanbanBoard";
import { MissingArtifact } from "@/components/MissingArtifact";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input, Select } from "@/components/ui/input";
import { Notice, PageHeader } from "@/components/ui/page";
import {
  apiGet,
  apiRequest,
  errorText,
  listCommand,
  pushToast,
  type FetchOutcome,
  type FetchSuccess,
  type ListHooks,
} from "@/lib/effects";
import {
  kanbanColumns,
  moveBody,
  readKanbanMeta,
  staleKanbanGroupField,
  type KanbanMeta,
} from "@/lib/collection-kanban";
import { fieldByName, fieldLabel } from "@/lib/collection-meta";
import { closeCollection, KANBAN_PAGE, KANBAN_VIEW, openCollection } from "@/lib/collection-list";
import { loadMeta } from "@/lib/meta-cache";
import { useCollectionActions } from "@/lib/collection-actions";
import { asRow } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListView } from "@/types/bridge";

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function queryValue(search: string, key: string): string {
  return new URLSearchParams(search).get(key) ?? "";
}

export default function KanbanPage() {
  const params = useParams();
  const navigate = useViewTransitionNavigate();
  const location = useLocation();

  const routeModule = createMemo(() => useDeskModule());
  const doctype = () => params.doctype ?? "";
  const groupBy = createMemo(() => queryValue(location.search, "group_by"));

  const [view, setView] = createSignal<ListView | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [meta, setMeta] = createSignal<KanbanMeta | null>(null);
  useRememberCollectionView(doctype, "kanban", () => metaRaw() !== null);
  /** The applied full-text term; the debounce owns when it reaches the core. */
  const [search, setSearch] = createSignal("");
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [moved, setMoved] = createSignal<Record<string, string>>({});
  const [dragging, setDragging] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<string | null>(null);
  const [moving, setMoving] = createSignal<string | null>(null);

  let artifact: ListArtifact | null = null;
  let handle: number | null = null;
  let disposed = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;
  /** Debounce handle for the board's search box. */
  let searchTimer: number | undefined;
  /** The DocType the current search term belongs to. */
  let searchDoctype = "";

  const module = () => {
    const declared = meta()?.module ?? "";
    return declared !== "" ? declared : routeModule() !== "" ? routeModule() : doctype();
  };
  const title = () => {
    const current = meta();
    return current !== null && current.label !== "" ? current.label : doctype();
  };

  const choices = createMemo(() => {
    const current = meta();
    if (current === null) {
      return [];
    }
    const list = current.groupFields.map((field) => ({
      value: field.fieldname,
      label: fieldLabel(field),
    }));
    if (!list.some((choice) => choice.value === current.group.field)) {
      const field = fieldByName(current.fields, current.group.field);
      list.unshift({
        value: current.group.field,
        label: field === null ? current.group.field : fieldLabel(field),
      });
    }
    return list;
  });

  const columns = createMemo(() => {
    const current = meta();
    const loaded = view();
    if (current === null || loaded === null) {
      return [];
    }
    return kanbanColumns(loaded.rows.map(asRow), current.group, moved());
  });

  /** The declared grouping field when the metadata no longer declares it. */
  const staleSettings = createMemo(() => {
    const current = meta();
    if (current === null) {
      return "";
    }
    const field = staleKanbanGroupField(current);
    if (field === null) {
      return "";
    }
    const detail = tOr(
      "views.common.unresolved_field",
      "{label}: the field “{field}” does not exist in this DocType.",
      [
        ["label", tOr("views.kanban.group_field", "Grouping")],
        ["field", field],
      ],
    );
    return tOr(
      "views.common.stale_settings",
      "This view's configuration points at fields that no longer exist. {details}",
      [["details", detail]],
    );
  });

  /** The first page has not arrived yet: no rows to paint, a request in flight. */
  const firstLoadPending = () => {
    const current = view();
    return current !== null && current.loading && current.rows.length === 0;
  };
  // A cold open holds the skeleton for the minimum, so it reads as a load.
  const initialLoading = createMinimumLoading(firstLoadPending);

  const close = () => {
    closeCollection(artifact, handle);
    handle = null;
  };

  const makeHooks = (stale: () => boolean): ListHooks => ({
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    reload: () => {
      void reload();
    },
    onEnvelope: (envelope) => {
      if (!stale()) {
        setView(envelope.view);
      }
    },
  });
  let hooks: ListHooks = makeHooks(() => disposed);

  const reload = async () => {
    if (artifact !== null && handle !== null) {
      await listCommand(artifact, handle, "Reload", hooks);
    }
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();

    // A new DocType starts from a clean box; changing the grouping field on the
    // same board keeps the term the operator typed.
    if (type !== searchDoctype) {
      searchDoctype = type;
      if (searchTimer !== undefined) {
        window.clearTimeout(searchTimer);
        searchTimer = undefined;
      }
      setSearch("");
    }

    close();
    setView(null);
    setMetaRaw(null);
    setMeta(null);
    setFailure(null);
    setMissing(null);
    setMoved({});
    setOver(null);
    setDragging(null);
    setMoving(null);

    if (type === "") {
      setFailure(t("views.common.route_no_doctype"));
      return;
    }

    const loaded = await loadDesk("list");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    artifact = loaded.module;

    const metaBody = await loadMeta(type);
    if (stale()) {
      return;
    }
    if (metaBody === null) {
      setFailure(`Could not load the metadata of ${type}`);
      return;
    }
    const read = readKanbanMeta(metaBody, groupBy());
    setMetaRaw(metaBody);
    setMeta(read);

    const deskModule = read.module !== "" ? read.module : routeModule() !== "" ? routeModule() : type;
    hooks = makeHooks(stale);
    const opened = await openCollection({
      artifact: loaded.module,
      doctype: type,
      module: deskModule,
      viewId: KANBAN_VIEW,
      metaJson: JSON.stringify(metaBody),
      filters: [],
      pageSize: KANBAN_PAGE,
      hooks,
    });
    if (stale()) {
      if (opened.ok) {
        loaded.module.list_close(opened.handle);
      }
      return;
    }
    if (!opened.ok) {
      setFailure(opened.message);
      return;
    }
    handle = opened.handle;

    // `Initialise` deliberately drops a restored search, so a board reopened
    // after a grouping change re-applies the term the operator still sees.
    const term = search().trim();
    if (term !== "") {
      await listCommand(loaded.module, opened.handle, { SetSearch: term }, hooks);
    }
  };

  createTrackedEffect(
    on(
      () => [routeModule(), doctype(), groupBy()] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
    if (searchTimer !== undefined) {
      window.clearTimeout(searchTimer);
    }
    close();
  });

  // The shared collection bar: switcher, reload and "New". The board keeps its
  // search and grouping controls in the body, never a second action row.
  useCollectionActions(metaRaw, "kanban", () => {
    void reload();
  });

  /** Send one search term to the list engine the board already reads from. */
  const sendSearch = (value: string) => {
    if (artifact === null || handle === null) {
      return;
    }
    void listCommand(artifact, handle, { SetSearch: value }, hooks);
  };

  // Typing filters the board after a short pause: one query per burst, not one
  // per key. The core owns the text and the request, exactly like the list.
  const applySearch = (value: string) => {
    setSearch(value);
    if (searchTimer !== undefined) {
      window.clearTimeout(searchTimer);
    }
    searchTimer = window.setTimeout(() => {
      searchTimer = undefined;
      sendSearch(value);
    }, 250);
  };

  const clearSearch = () => {
    if (searchTimer !== undefined) {
      window.clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    setSearch("");
    sendSearch("");
  };

  const chooseGroup = (field: string) => {
    const search = new URLSearchParams(location.search);
    if (field === "") {
      search.delete("group_by");
    } else {
      search.set("group_by", field);
    }
    const suffix = search.toString();
    void navigate(`${location.pathname}${suffix === "" ? "" : `?${suffix}`}`, { replace: true });
  };

  const moveCard = async (name: string, target: string) => {
    const current = meta();
    if (current === null || !current.group.movable || moving() !== null || name === "") {
      return;
    }
    const type = doctype();
    if (type === "") {
      return;
    }
    setFailure(null);
    setMoving(name);
    setMoved((positions) => ({ ...positions, [name]: target }));

    const outcome = await apiRequest({
      method: "PUT",
      path: `/api/resource/${encodeURIComponent(type)}/${encodeURIComponent(name)}`,
      body: moveBody(current.group.field, target),
    });
    setMoving(null);

    if (!succeeded(outcome)) {
      setMoved((positions) => {
        const next = { ...positions };
        delete next[name];
        return next;
      });
      const message = tOr(
        "views.kanban.move_failed",
        "Could not move “{name}” to “{target}”: {message}",
        [
          ["name", name],
          ["target", target],
          ["message", errorText(outcome, "the update was refused")],
        ],
      );
      setFailure(message);
      pushToast("error", message);
      return;
    }

    await reload();
    if (view()?.error === null) {
      // The refreshed page carries the accepted move; the overlay has done its
      // job. A failed reload keeps it: the server did accept the write.
      setMoved({});
    }
  };

  const loadMore = () => {
    if (artifact !== null && handle !== null) {
      void listCommand(artifact, handle, "NextPage", hooks);
    }
  };

  return (
    <section
      aria-labelledby="kanban-title"
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
    >
      <PageHeader
        id="kanban-title"
        title={title()}
        description={tOr(
          "views.kanban.description",
          "Board of the document type: each column is a value of the grouping field.",
        )}
      >
        <div class="relative w-full min-w-0 sm:w-60">
          <Input
            type="search"
            class="h-9 pr-9 max-md:h-10"
            value={search()}
            aria-label={tOr("views.kanban.search", "Search the board")}
            placeholder={tOr("views.kanban.search_placeholder", "Search documents…")}
            onInput={(event) => applySearch(event.currentTarget.value)}
          />
          <Show when={search() !== ""}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground max-md:size-9"
              aria-label={tOr("views.kanban.clear_search", "Clear search")}
              title={tOr("views.kanban.clear_search", "Clear search")}
              onClick={clearSearch}
            >
              <Icon name="x" class="size-4" />
            </Button>
          </Show>
        </div>
        <Show when={choices().length > 1}>
          <div class="w-full min-w-0 sm:w-48">
            <Select
              class="h-9 max-md:h-10"
              aria-label={tOr("views.kanban.group_field", "Grouping")}
              value={meta()?.group.field ?? ""}
              onChange={(event) => chooseGroup(event.currentTarget.value)}
            >
              <option value="">{tOr("views.kanban.group_field", "Grouping")}</option>
              {choices().map((choice) => (
                <option value={choice.value}>{choice.label}</option>
              ))}
            </Select>
          </div>
        </Show>
      </PageHeader>

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={() => void load()}
          />
        )}
      </Show>

      <Show when={staleSettings()}>
        {(details) => <Notice tone="warning" message={details()} />}
      </Show>

      <Show when={view()?.error}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={() => void reload()}
          />
        )}
      </Show>

      <Show when={meta()} fallback={<Show when={!failure() && !missing()}><KanbanSkeleton /></Show>}>
        {(current) => (
          <Show when={view()} fallback={<Show when={!failure() && !missing()}><KanbanSkeleton /></Show>}>
            <Show when={!initialLoading()} fallback={<KanbanSkeleton />}>
              <Show
                when={(view()?.rows.length ?? 0) > 0}
                fallback={
                  <Empty>
                    <EmptyMedia variant="icon">
                      <Icon name="kanban" class="size-5" />
                    </EmptyMedia>
                    <EmptyHeader>
                      <EmptyTitle>{tOr("views.common.no_documents", "No documents")}</EmptyTitle>
                      <EmptyDescription>
                        {`${tOr(
                          "views.kanban.empty_description",
                          "This DocType has no documents to show on the board yet.",
                        )} ${tOr(
                          "views.common.empty_create_hint",
                          "Use New to create the first document.",
                        )}`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                }
              >
                <div
                  aria-busy={ariaBool(view()?.loading) ?? "false"}
                  data-view="kanban"
                  data-doctype={doctype()}
                  data-group-by={current().group.field}
                >
                  <KanbanBoard
                    module={module()}
                    doctype={doctype()}
                    titleField={current().titleField}
                    spec={current().group}
                    columns={columns()}
                    cardFields={current().cardFields}
                    moving={moving()}
                    busy={moving() !== null}
                    dragging={dragging()}
                    over={over()}
                    hasMore={view()?.has_more ?? false}
                    loadingMore={view()?.loading_more ?? false}
                    onMove={(name, target) => void moveCard(name, target)}
                    onDragStart={setDragging}
                    onDragEnd={() => setDragging(null)}
                    onDragOver={setOver}
                    onDrop={(name, target) => {
                      setDragging(null);
                      void moveCard(name, target);
                    }}
                    onLoadMore={loadMore}
                  />
                </div>
                <Show when={view()?.has_more}>
                  <p class="mt-2 text-xs text-muted-foreground" role="status">
                    {tOr("views.kanban.showing", "Showing the first {page} of {total} documents.", [
                      ["page", String(view()?.rows.length ?? 0)],
                      ["total", String(view()?.total ?? 0)],
                    ])}
                  </p>
                </Show>
              </Show>
            </Show>
          </Show>
        )}
      </Show>
    </section>
  );
}
