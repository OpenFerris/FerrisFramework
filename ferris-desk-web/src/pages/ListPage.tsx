/**
 * The list page: metadata -> `list_open` -> effects -> TanStack Table/Virtual.
 *
 * The core owns the query, the order, the selection and the paging. TanStack
 * only paints what the last `ListView` said: sorting a column dispatches
 * `ToggleSort`, scrolling dispatches `NextPage`, and every response is fed back
 * with the generation token the envelope claimed. There is no second source of
 * truth for `order` or `rows`.
 *
 * Selection is the one exception: `ListView` exposes `selection_count` and
 * `all_page_checked` but not the set of names, so the page mirrors the checked
 * names locally to draw the checkboxes. Commands always carry the name and the
 * core remains authoritative; the mirror is reconciled whenever the core says
 * the selection is empty or covers the whole loaded page. See the README for
 * the gap this works around.
 */

import { A, useNavigate, useParams } from "@solidjs/router";
import { createSolidTable, getCoreRowModel, type ColumnDef } from "@tanstack/solid-table";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show } from "solid-js";

import { MissingArtifact } from "@/components/MissingArtifact";
import { BulkDeleteDialog } from "@/components/ListDialogs";
import { ListToolbar, SelectionBar } from "@/components/ListToolbar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHeaderCell,
  TableRow,
  TableViewport,
  type AriaSort,
} from "@/components/ui/table";
import {
  apiGet,
  errorText,
  listCommand,
  pushToast,
  readPersisted,
  removePersisted,
  runListEffects,
  viewKey,
  type ListHooks,
} from "@/lib/effects";
import { isSingle } from "@/lib/meta";
import { asRow, cellText, documentPath, rowName, safeWidth, type Row } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, openList, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListCommand, ListView } from "@/types/bridge";

const ROW_HEIGHT = 44;
const SELECT_COLUMN = "2.5rem";

export default function ListPage() {
  const params = useParams();
  const navigate = useNavigate();

  const moduleName = () => params.module ?? "";
  const doctype = () => params.doctype ?? "";

  const [artifact, setArtifact] = createSignal<ListArtifact | null>(null);
  const [view, setView] = createSignal<ListView | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [search, setSearch] = createSignal("");

  let handle: number | null = null;
  let scrollElement: HTMLDivElement | undefined;
  let disposed = false;
  let fetchingMore = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;

  let hooks: ListHooks;
  hooks = {
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    reload: () => {
      const module = artifact();
      if (module !== null && handle !== null) {
        void listCommand(module, handle, "Reload", hooks);
      }
    },
    onEnvelope: (envelope) => {
      if (disposed) {
        return;
      }
      setView(envelope.view);
    },
  };

  const close = () => {
    const module = artifact();
    if (module !== null && handle !== null) {
      module.list_close(handle);
    }
    handle = null;
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const deskModule = moduleName();
    const type = doctype();
    if (type === "") {
      setFailure("The route does not name a DocType.");
      return;
    }

    close();
    setFailure(null);
    setMissing(null);
    setView(null);
    setSelected(new Set<string>());
    setSearch("");

    const loaded = await loadDesk("list");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    setArtifact(loaded.module);

    const meta = await apiGet(`/api/doctype/meta/${encodeURIComponent(type)}`);
    if (stale()) {
      return;
    }
    if (!meta.ok || meta.status < 200 || meta.status >= 300) {
      setFailure(errorText(meta, `Could not load the metadata of ${type}`));
      return;
    }
    if (isSingle(meta.body)) {
      void navigate(`/desk/${encodeURIComponent(deskModule)}/${encodeURIComponent(type)}/new`, {
        replace: true,
      });
      return;
    }

    const key = viewKey(deskModule, type, "list");
    const saved = readPersisted(key) ?? "";
    let envelope = openList(
      loaded.module,
      type,
      deskModule,
      "list",
      JSON.stringify(meta.body),
      saved,
    );
    if (!envelope.ok && envelope.error.code === "saved" && saved !== "") {
      // A persisted view the core cannot parse (older shape, hand-edited JSON)
      // must not brick the list: drop the entry and open with defaults once.
      removePersisted(key);
      envelope = openList(loaded.module, type, deskModule, "list", JSON.stringify(meta.body), "");
    }
    if (!envelope.ok) {
      setFailure(`Could not open the list (${envelope.error.code}): ${envelope.error.message}`);
      return;
    }

    handle = envelope.value.handle;
    setView(envelope.value.view);
    scrollElement?.scrollTo({ top: 0 });
    // The core computed `persist_key`; if it ever disagrees with the mirrored
    // key, the saved view was read from the wrong entry. Warn instead of
    // silently loading the wrong list on top of the right one.
    if (envelope.value.persist_key !== key) {
      console.warn(
        `[desk] persist key mismatch: core=${envelope.value.persist_key} shell=${key}`,
      );
    }
    const scoped: ListHooks = {
      ...hooks,
      onEnvelope: (next) => {
        if (!stale()) {
          setView(next.view);
        }
      },
    };
    await runListEffects(
      loaded.module,
      envelope.value.handle,
      envelope.value.effects,
      envelope.value.generation,
      scoped,
    );
  };

  createEffect(
    on(
      () => [moduleName(), doctype()] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
    close();
  });

  const send = (command: ListCommand): Promise<void> | undefined => {
    const module = artifact();
    if (module === null || handle === null) {
      return undefined;
    }
    return listCommand(module, handle, command, hooks);
  };

  // The view only exposes the count and "every loaded row is checked", so the
  // mirror is reconciled from those two facts.
  createEffect(() => {
    const current = view();
    if (current === null) {
      return;
    }
    if (current.selection_count === 0) {
      if (selected().size !== 0) {
        setSelected(new Set<string>());
      }
      return;
    }
    if (current.all_page_checked) {
      setSelected(new Set(current.rows.map((row) => rowName(asRow(row))).filter((name) => name !== "")));
    }
  });

  const isSelected = (name: string) => name !== "" && selected().has(name);

  const toggleRow = (name: string, checked: boolean) => {
    if (name === "") {
      return;
    }
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(name);
      } else {
        next.delete(name);
      }
      return next;
    });
    send({ SelectRow: { name, selected: checked } });
  };

  const columns = createMemo(() => view()?.columns ?? []);
  const hasNameColumn = () => columns().some((column) => column.fieldname === "name");

  const tableColumns = createMemo<ColumnDef<Row>[]>(() => {
    const definitions: ColumnDef<Row>[] = [];
    if (!hasNameColumn()) {
      definitions.push({
        id: "__document",
        header: "Document",
        enableSorting: false,
        accessorFn: (row) => rowName(row),
      });
    }
    for (const column of columns()) {
      definitions.push({
        id: column.fieldname,
        header: column.label,
        enableSorting: column.sortable,
        accessorFn: (row) => cellText(row, column.fieldname),
      });
    }
    return definitions;
  });

  const table = createSolidTable({
    get data() {
      return (view()?.rows ?? []) as Row[];
    },
    get columns() {
      return tableColumns();
    },
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
  });

  const gridTemplate = createMemo(() => {
    const widths: string[] = [SELECT_COLUMN];
    if (!hasNameColumn()) {
      widths.push("minmax(10rem, 1.4fr)");
    }
    for (const column of columns()) {
      widths.push(safeWidth(column.width));
    }
    return widths.join(" ");
  });

  const virtualizer = createVirtualizer({
    get count() {
      return view()?.rows.length ?? 0;
    },
    getScrollElement: () => scrollElement ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  // Infinite scroll: the virtualizer tells us when the last visible row is
  // close to the end of the loaded prefix. The explicit button in the footer is
  // the keyboard-accessible path to the same command.
  createEffect(() => {
    const current = view();
    if (
      current === null ||
      current.loading ||
      current.loading_more ||
      !current.has_more ||
      fetchingMore
    ) {
      return;
    }
    const items = virtualizer.getVirtualItems();
    const last = items[items.length - 1];
    if (last !== undefined && last.index >= current.rows.length - 4) {
      fetchingMore = true;
      const pending = send("NextPage");
      if (pending === undefined) {
        fetchingMore = false;
      } else {
        void pending.finally(() => {
          fetchingMore = false;
        });
      }
    }
  });

  createEffect(() => {
    const current = view();
    if (current === null || !current.loading_more) {
      fetchingMore = false;
    }
  });

  const sortDirection = (fieldname: string): AriaSort => {
    const sort = view()?.sort;
    if (sort === undefined) {
      return "none";
    }
    if (sort[0] !== fieldname) {
      return "none";
    }
    return sort[1] ? "descending" : "ascending";
  };

  return (
    <section aria-labelledby="list-title">
      <header class="fd-page__header">
        <div>
          <h1 class="fd-page__title" id="list-title">
            {doctype()}
          </h1>
          <p class="fd-page__subtitle">
            {moduleName()} · list view
            <Show when={view()}>{(current) => <span> · {current().total} documents</span>}</Show>
          </p>
        </div>
        <div class="fd-page__actions">
          <A
            class="fd-button fd-button--md"
            data-variant="outline"
            href={`/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}/new`}
          >
            New
          </A>
          <Button variant="outline" onClick={() => void load()}>
            Reload
          </Button>
        </div>
      </header>

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <div class="fd-banner" data-level="error" role="alert">
            <span>{message()}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        )}
      </Show>

      <Show when={view()}>
        {(current) => (
          <>
            <ListToolbar
              doctype={doctype()}
              search={search()}
              loaded={current().rows.length}
              total={current().total}
              loadingMore={current().loading_more}
              onSearchInput={setSearch}
              onSearch={() => send({ SetSearch: search() })}
              onClearSearch={() => {
                setSearch("");
                send({ SetSearch: "" });
              }}
            />

            <SelectionBar
              count={current().selection_count}
              running={current().bulk_running}
              onClear={() => send("ClearSelection")}
              onDelete={() => send("StartBulk")}
            />

            <Show when={current().error}>
              {(message) => (
                <div class="fd-banner" data-level="error" role="alert">
                  <span>{message()}</span>
                  <Button variant="outline" size="sm" onClick={() => send("Reload")}>
                    Retry
                  </Button>
                </div>
              )}
            </Show>

            <Show
              when={current().rows.length > 0}
              fallback={
                <div class="fd-empty" role="status">
                  <p class="fd-empty__title">
                    {current().loading ? "Loading…" : "No documents"}
                  </p>
                  <p class="fd-empty__body">
                    {current().loading
                      ? "The first page is on its way."
                      : "This view has no rows. Change the filters, or create the first document."}
                  </p>
                </div>
              }
            >
              <Table
                aria-label={`${doctype()} documents`}
                aria-busy={current().loading}
                aria-rowcount={current().total + 1}
                aria-colcount={columns().length + (hasNameColumn() ? 1 : 2)}
              >
                <TableViewport elementRef={(element) => (scrollElement = element)}>
                  <div class="fd-table__head" role="rowgroup">
                    <TableRow head columns={gridTemplate()}>
                      <div role="columnheader" class="fd-table__cell fd-table__cell--select">
                        <Checkbox
                          aria-label={
                            current().all_page_checked
                              ? "Deselect every loaded document"
                              : "Select every loaded document"
                          }
                          checked={current().all_page_checked}
                          onChange={(event) =>
                            send({ SelectAllVisible: event.currentTarget.checked })
                          }
                        />
                      </div>
                      <Index each={table.getHeaderGroups()[0]?.headers ?? []}>
                        {(header) => {
                          const column = () => header().column;
                          return (
                            <TableHeaderCell
                              sort={sortDirection(column().id)}
                              onSort={
                                column().getCanSort()
                                  ? () => send({ ToggleSort: { field: column().id } })
                                  : undefined
                              }
                            >
                              {String(column().columnDef.header ?? column().id)}
                            </TableHeaderCell>
                          );
                        }}
                      </Index>
                    </TableRow>
                  </div>

                  <TableBody height={virtualizer.getTotalSize()}>
                    <For each={virtualizer.getVirtualItems()}>
                      {(item) => {
                        const row = () => (view()?.rows ?? [])[item.index];
                        return (
                          <Show when={row()}>
                            {(value) => {
                              const record = () => asRow(value());
                              const name = () => rowName(record());
                              return (
                                <TableRow
                                  virtual
                                  columns={gridTemplate()}
                                  selected={isSelected(name())}
                                  aria-rowindex={item.index + 2}
                                  style={{
                                    transform: `translateY(${item.start}px)`,
                                    height: `${item.size}px`,
                                  }}
                                >
                                  <div
                                    role="cell"
                                    class="fd-table__cell fd-table__cell--select"
                                  >
                                    <Checkbox
                                      aria-label={`Select ${name() === "" ? `row ${item.index + 1}` : name()}`}
                                      checked={isSelected(name())}
                                      disabled={name() === ""}
                                      onChange={(event) =>
                                        toggleRow(name(), event.currentTarget.checked)
                                      }
                                    />
                                  </div>
                                  <Show when={!hasNameColumn()}>
                                    <TableCell>
                                      <Show when={name() !== ""} fallback={<span>—</span>}>
                                        <A
                                          class="fd-table__link"
                                          href={documentPath(moduleName(), doctype(), name())}
                                        >
                                          {name()}
                                        </A>
                                      </Show>
                                    </TableCell>
                                  </Show>
                                  <Index each={columns()}>
                                    {(column) => (
                                      <TableCell>
                                        <Show
                                          when={column().fieldname === "name"}
                                          fallback={cellText(record(), column().fieldname)}
                                        >
                                          <Show when={name() !== ""} fallback={<span>—</span>}>
                                            <A
                                              class="fd-table__link"
                                              href={documentPath(moduleName(), doctype(), name())}
                                            >
                                              {name()}
                                            </A>
                                          </Show>
                                        </Show>
                                      </TableCell>
                                    )}
                                  </Index>
                                </TableRow>
                              );
                            }}
                          </Show>
                        );
                      }}
                    </For>
                  </TableBody>
                </TableViewport>
                <TableFooter>
                  <span>
                    {current().rows.length} loaded · {current().total} total
                  </span>
                  <Show when={current().has_more}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={current().loading_more}
                      onClick={() => send("NextPage")}
                    >
                      {current().loading_more ? "Loading…" : "Load more"}
                    </Button>
                  </Show>
                </TableFooter>
              </Table>
            </Show>
          </>
        )}
      </Show>

      <BulkDeleteDialog
        open={view()?.bulk_confirm ?? false}
        count={view()?.selection_count ?? 0}
        onCancel={() => send("CancelBulk")}
        onConfirm={() => send("ConfirmBulk")}
      />
    </section>
  );
}
