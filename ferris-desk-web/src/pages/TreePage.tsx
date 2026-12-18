/**
 * `/tree/:doctype`: records nested by the `Link` field the doctype declares as
 * its parent.
 *
 * Ported from `ferris-web/src/views/tree_view/{mod,node,model}.rs`. The tree is
 * metadata-driven end to end: the nesting field, the label field and how many
 * levels open on first paint come from the doctype definition. A doctype that
 * declares `in_tree_view` but no parent field gets an explanation and a link to
 * its settings instead of an invented hierarchy.
 *
 * Expansion is persisted per module/doctype in `localStorage` with the same key
 * and shape as the Rust view (`ferris.tree.{module}.{doctype}`), so returning
 * to the page reopens the branches the user left open. A search overrides the
 * persisted state and opens every surviving branch: a match behind a collapsed
 * ancestor would look like a failed search.
 *
 * The hierarchy itself (cycles, unknown parents, pruning) is in `@/lib/tree`.
 *
 * Writing is the document API, not a tree API: a move sends `PATCH
 * /api/resource/{doctype}/{name}` with the parent field alone, and a delete
 * sends `DELETE /api/resource/{doctype}/{name}`. Both are offered only when the
 * metadata grants `write`/`delete`, and neither touches the local hierarchy
 * before the server accepted it. A delete does not cascade: the children keep
 * the dangling link and `buildTree` promotes them to roots, so the branch is
 * never hidden.
 */

import { on } from "@/lib/solid-compat";

import { useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { TreeDeleteDialog, TreeMoveDialog } from "@/components/collections/tree/TreeDialogs";
import { TreeRows } from "@/components/collections/tree/TreeRows";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Notice, PageHeader, PageLoading } from "@/components/ui/page";
import { t, tOr } from "@/app/text";
import { Icon } from "@/app/icons";
import { useSession } from "@/app/session";
import { useDeskModule } from "@/app/workspace-route";
import { useRememberCollectionView } from "@/app/collection-view";
import { useCollectionActions } from "@/lib/collection-actions";
import { apiRequest, errorText, pushToast, readPersisted, writePersisted } from "@/lib/effects";
import { canDelete, canWrite, readListMeta } from "@/lib/list-meta";
import {
  buildTree,
  countNodes,
  defaultExpanded,
  effectiveExpansion,
  filterTree,
  flattenTree,
  nodeLabel,
  parseTreeState,
  readTreeConfig,
  reparentBody,
  reparentOptions,
  reparentRefusal,
  serializeTreeState,
  staleTreeFields,
  withParent,
  withoutRow,
  type TreeConfig,
  type TreeNode,
} from "@/lib/tree";
import {
  TREE_MAX_PAGES,
  TREE_PAGE,
  fetchTreeMeta,
  fetchTreePage,
  treeStorageKey,
} from "@/lib/tree-data";
import type { JsonValue } from "@/types/bridge";

export default function TreePage() {
  const params = useParams();
  const session = useSession();

  const doctype = () => params.doctype ?? "";
  const routeModule = createMemo(() => useDeskModule());

  const [config, setConfig] = createSignal<TreeConfig | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  useRememberCollectionView(doctype, "tree", () => metaRaw() !== null);
  /** The rows as the server sent them; a write updates this copy. */
  const [documents, setDocuments] = createSignal<JsonValue[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [search, setSearch] = createSignal("");
  const [expandedNames, setExpandedNames] = createSignal<string[]>([]);
  /** The document a `PATCH`/`DELETE` is in flight for. */
  const [saving, setSaving] = createSignal<string | null>(null);
  const [moving, setMoving] = createSignal<TreeNode | null>(null);
  const [deleting, setDeleting] = createSignal<TreeNode | null>(null);

  let disposed = false;
  let loadToken = 0;

  const moduleName = () => {
    const configured = config()?.module ?? "";
    if (configured !== "") {
      return configured;
    }
    return routeModule() !== "" ? routeModule() : doctype();
  };
  const storeKey = () => treeStorageKey(moduleName(), doctype());

  // Persist the expansion, including the "default already applied" flag: a
  // user who collapsed every branch must not see them reopen on reload.
  const persist = (names: readonly string[]) => {
    setExpandedNames([...names]);
    writePersisted(
      storeKey(),
      serializeTreeState({ expanded: [...names], initialized: true }),
    );
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();
    if (type === "") {
      setFailure(t("views.common.route_no_doctype"));
      setLoading(false);
      return;
    }

    setLoading(true);
    setFailure(null);
    setConfig(null);
    setMetaRaw(null);
    setTotal(0);
    setSearch("");
    setExpandedNames([]);
    setDocuments([]);

    try {
      const meta = await fetchTreeMeta(type);
      if (stale()) {
        return;
      }
      const read = readTreeConfig(meta);
      setMetaRaw(meta);
      setConfig(read);

      let all: JsonValue[] = [];
      let totalRows = 0;
      for (let page = 0; page < TREE_MAX_PAGES; page += 1) {
        const body = await fetchTreePage(type, page * TREE_PAGE);
        if (stale()) {
          return;
        }
        totalRows = body.total;
        all = all.concat(body.data);
        if (body.data.length === 0 || all.length >= totalRows) {
          break;
        }
      }
      setTotal(totalRows);
      setDocuments(all);

      const built = read.parentField === null ? [] : buildTree(all, read.parentField);

      const key = treeStorageKey(read.module !== "" ? read.module : routeModule(), type);
      const stored = parseTreeState(readPersisted(key));
      if (!stored.initialized && built.length > 0) {
        const seeded = defaultExpanded(built, read.levels);
        const names = [...seeded];
        setExpandedNames(names);
        writePersisted(key, serializeTreeState({ expanded: names, initialized: true }));
      } else {
        setExpandedNames(stored.expanded);
      }
    } catch (error) {
      if (!stale()) {
        setFailure(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!stale()) {
        setLoading(false);
      }
    }
  };

  createTrackedEffect(
    on(
      () => [routeModule(), doctype()] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
  });

  // The shared collection bar: switcher, reload and "New". The search box and
  // the hierarchy stay in the body.
  useCollectionActions(metaRaw, "tree", () => {
    void load();
  });

  const title = () => config()?.title ?? "";
  const searching = () => search().trim() !== "";

  // The hierarchy is rebuilt from the rows on every write: the same data the
  // server answered with, so a move or a delete shows its result without a
  // second request.
  const roots = createMemo(() => {
    const current = config();
    return current === null || current.parentField === null
      ? []
      : buildTree(documents(), current.parentField);
  });

  const mayWrite = () => canWrite(readListMeta(metaRaw()), session.user()?.roles ?? []);
  const mayDelete = () => canDelete(readListMeta(metaRaw()), session.user()?.roles ?? []);

  const visible = createMemo(() => {
    const current = config();
    if (current === null) {
      return [];
    }
    return filterTree(roots(), search(), current.labelField);
  });
  const expanded = createMemo(() =>
    effectiveExpansion(visible(), expandedNames(), searching()),
  );
  const rows = createMemo(() => flattenTree(visible(), expanded()));
  const matches = createMemo(() => countNodes(visible()));

  const toggle = (name: string) => {
    const next = new Set(expandedNames());
    if (next.has(name)) {
      next.delete(name);
    } else {
      next.add(name);
    }
    persist([...next]);
  };

  const writeFailed = (key: string, fallback: string, values: Array<[string, string]>) => {
    const message = tOr(key, fallback, values);
    setFailure(message);
    pushToast("error", message);
  };

  /**
   * Reparent the document the dialog was opened for.
   *
   * Only the parent field is sent (`PATCH`, the partial write), and the local
   * hierarchy changes **after** the server accepted it: a refused move must
   * leave the tree exactly where it was, not paint a branch twice.
   */
  const confirmMove = async (target: string) => {
    const node = moving();
    const current = config();
    if (node === null || current === null || current.parentField === null) {
      return;
    }
    const currentParent = current.parentField;
    if (target === node.parent) {
      // Nothing to write: the picker kept the parent the document already has.
      setMoving(null);
      return;
    }
    if (reparentRefusal(roots(), node.name, target) !== null) {
      writeFailed(
        "views.tree.move_blocked",
        "A document cannot be moved inside itself or one of its descendants.",
        [],
      );
      return;
    }

    setFailure(null);
    setSaving(node.name);
    const outcome = await apiRequest({
      method: "PATCH",
      path: `/api/resource/${encodeURIComponent(doctype())}/${encodeURIComponent(node.name)}`,
      body: reparentBody(currentParent, target),
    });
    if (disposed) {
      return;
    }
    setSaving(null);

    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      writeFailed(
        "views.tree.move_failed",
        "Could not move “{name}”: {message}",
        [
          ["name", node.name],
          ["message", errorText(outcome, tOr("views.common.write_refused", "the update was refused"))],
        ],
      );
      return;
    }

    setDocuments((list) => withParent(list, node.name, currentParent, target));
    setMoving(null);
    // The moved node must be visible in its new branch.
    if (target !== "") {
      const next = new Set(expandedNames());
      next.add(target);
      persist([...next]);
    }
    pushToast(
      "success",
      target === ""
        ? tOr("views.tree.move_done_root", "“{name}” moved to the top level.", [
            ["name", node.name],
          ])
        : tOr("views.tree.move_done", "“{name}” moved under “{parent}”.", [
            ["name", node.name],
            ["parent", target],
          ]),
    );
  };

  /**
   * Delete the document the confirmation names.
   *
   * The row leaves the local copy only after `DELETE` answered 2xx; its
   * children keep the dangling link and `buildTree` promotes them to roots.
   */
  const confirmDelete = async () => {
    const node = deleting();
    if (node === null) {
      return;
    }

    setFailure(null);
    setSaving(node.name);
    const outcome = await apiRequest({
      method: "DELETE",
      path: `/api/resource/${encodeURIComponent(doctype())}/${encodeURIComponent(node.name)}`,
      body: null,
    });
    if (disposed) {
      return;
    }
    setSaving(null);

    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      writeFailed(
        "views.tree.delete_failed",
        "Could not delete “{name}”: {message}",
        [
          ["name", node.name],
          ["message", errorText(outcome, tOr("views.common.write_refused", "the delete was refused"))],
        ],
      );
      return;
    }

    setDocuments((list) => withoutRow(list, node.name));
    setTotal((count) => Math.max(0, count - 1));
    setDeleting(null);
    persist(expandedNames().filter((name) => name !== node.name));
    pushToast("success", tOr("views.tree.delete_done", "“{name}” deleted.", [["name", node.name]]));
  };

  const staleSettings = createMemo(() => {
    const current = config();
    if (current === null) {
      return "";
    }
    const labels: Record<string, string> = {
      "views.tree.parent_field": t("views.tree.parent_field"),
      "views.tree.label_field": t("views.tree.label_field"),
    };
    return staleTreeFields(current)
      .map((entry) =>
        tOr("views.common.unresolved_field", "{label}: the field “{field}” no longer exists.", [
          ["label", tOr(entry.labelKey, labels[entry.labelKey] ?? entry.field)],
          ["field", entry.field],
        ]),
      )
      .join(" ");
  });

  const settingsHref = () =>
    `/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}/layout`;

  const nodeText = (node: TreeNode | null): string => {
    const current = config();
    return node === null || current === null ? "" : nodeLabel(node, current.labelField);
  };
  const moveOptions = createMemo(() => {
    const node = moving();
    const current = config();
    if (node === null || current === null) {
      return [];
    }
    return reparentOptions(roots(), current.labelField, node.name);
  });

  return (
    <section
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
      aria-labelledby="tree-title"
    >
      <PageHeader
        id="tree-title"
        title={title() !== "" ? title() : doctype()}
        description={tOr(
          "views.tree.description",
          "Documents nested by the parent field the DocType declares.",
        )}
      >
        <div class="flex w-full min-w-0 flex-col gap-1 sm:w-56">
          <label for="tree-search" class="text-xs font-medium text-muted-foreground">
            {tOr("views.tree.search_label", "Search the tree")}
          </label>
          <Input
            id="tree-search"
            type="search"
            value={search()}
            placeholder={tOr("views.common.search_placeholder", "Search…")}
            onInput={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
      </PageHeader>

      <Show when={staleSettings()}>
        {(details) => (
          <Notice
            tone="warning"
            message={tOr(
              "views.common.stale_settings",
              "This view's configuration points at fields that no longer exist. {details}",
              [["details", details()]],
            )}
          />
        )}
      </Show>

      <Show when={failure()}>
        {(message) => (
          <Notice
            title={tOr("common.error", "Something went wrong")}
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={() => void load()}
          />
        )}
      </Show>

      <Show when={loading()}>
        <PageLoading lines={3} />
      </Show>

      <Show when={!loading() && failure() === null && config() !== null && config()?.parentField === null}>
        <Empty>
          <EmptyMedia variant="icon">
            <Icon name="tree" class="size-5" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              {tOr("views.tree.missing_parent_title", "The parent field is missing")}
            </EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.tree.missing_parent_description",
                "The tree view needs a Link field to this same DocType. Configure it in the DocType's Tree view.",
              )}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button as="a" href={settingsHref()}>
              {tOr("views.common.open_doctype_settings", "Open DocType settings")}
            </Button>
          </EmptyContent>
        </Empty>
      </Show>

      <Show
        when={
          !loading() &&
          failure() === null &&
          config()?.parentField !== null &&
          roots().length === 0
        }
      >
        <Empty>
          <EmptyMedia variant="icon">
            <Icon name="tree" class="size-5" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{tOr("views.common.no_documents", "No documents")}</EmptyTitle>
            <EmptyDescription>
              {`${tOr(
                "views.tree.empty_description",
                "This DocType has no documents to nest yet.",
              )} ${tOr(
                "views.common.empty_create_hint",
                "Use New to create the first document.",
              )}`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Show>

      <Show when={!loading() && failure() === null && roots().length > 0}>
        <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            {tOr("views.common.documents", "{count} documents", [
              ["count", String(total())],
            ])}
          </span>
          <Show when={searching()}>
            <Badge variant="secondary" size="sm">
              {tOr("views.tree.matches", "{count} matches", [["count", String(matches())]])}
            </Badge>
          </Show>
          <Show when={total() > TREE_PAGE * TREE_MAX_PAGES}>
            <Badge variant="warning" size="sm">
              {tOr("views.tree.truncated", "Tree truncated: use the DocType filters to narrow it")}
            </Badge>
          </Show>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border p-2 sm:p-3">
          <Show
            when={visible().length > 0}
            fallback={
              <Empty>
                <EmptyMedia variant="icon">
                  <Icon name="search" class="size-5" />
                </EmptyMedia>
                <EmptyHeader>
                  <EmptyTitle>{tOr("views.tree.no_matches_title", "No matches")}</EmptyTitle>
                  <EmptyDescription>
                    {tOr(
                      "views.tree.no_matches_description",
                      "No document in the tree matches the search.",
                    )}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            }
          >
            <TreeRows
              rows={rows()}
              module={moduleName()}
              doctype={doctype()}
              labelField={config()?.labelField ?? "name"}
              parentField={config()?.parentField ?? null}
              canWrite={mayWrite()}
              canDelete={mayDelete()}
              busy={saving()}
              onToggle={toggle}
              onMove={(node) => setMoving(node)}
              onDelete={(node) => setDeleting(node)}
            />
          </Show>
        </div>
      </Show>

      <TreeMoveDialog
        open={moving() !== null}
        node={moving()}
        label={nodeText(moving())}
        options={moveOptions()}
        busy={saving() !== null}
        onClose={() => setMoving(null)}
        onConfirm={(target) => void confirmMove(target)}
      />

      <TreeDeleteDialog
        open={deleting() !== null}
        label={nodeText(deleting())}
        children={deleting()?.children.length ?? 0}
        busy={saving() !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
