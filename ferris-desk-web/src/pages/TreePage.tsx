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
 */

import { on } from "@/lib/solid-compat";

import { useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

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
import { useCollectionActions } from "@/lib/collection-actions";
import {
  apiGet,
  apiRequest,
  errorText,
  readPersisted,
  writePersisted,
} from "@/lib/effects";
import {
  buildTree,
  countNodes,
  defaultExpanded,
  effectiveExpansion,
  filterTree,
  flattenTree,
  parseTreeState,
  readTreeConfig,
  serializeTreeState,
  staleTreeFields,
  type TreeConfig,
  type TreeNode,
} from "@/lib/tree";
import type { JsonValue } from "@/types/bridge";

/** Rows fetched per request while walking the doctype. */
const PAGE = 500;
/** Stop after this many pages: a tree over more rows is a report. */
const MAX_PAGES = 5;

interface ListBody {
  data: JsonValue[];
  total: number;
}

function isListBody(body: unknown): body is ListBody {
  if (body === null || typeof body !== "object") {
    return false;
  }
  const candidate = body as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

async function fetchMeta(doctype: string): Promise<unknown> {
  const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.common.metadata_failed", [["doctype", doctype]])));
  }
  return outcome.body;
}

async function fetchPage(doctype: string, start: number): Promise<ListBody> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/list`,
    body: {
      limit_start: start,
      limit_page_length: PAGE,
      order_by: "creation asc",
      filters: null,
      fields: null,
      search: null,
    },
  });
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.tree.load_failed")));
  }
  if (!isListBody(outcome.body)) {
    throw new Error(t("views.common.invalid_list_body"));
  }
  return outcome.body;
}

function treeKey(module: string, doctype: string): string {
  return `ferris.tree.${module}.${doctype}`;
}

export default function TreePage() {
  const params = useParams();

  const doctype = () => params.doctype ?? "";
  const routeModule = () => params.module ?? "";

  const [config, setConfig] = createSignal<TreeConfig | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [roots, setRoots] = createSignal<TreeNode[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [search, setSearch] = createSignal("");
  const [expandedNames, setExpandedNames] = createSignal<string[]>([]);

  let disposed = false;
  let loadToken = 0;

  const moduleName = () => {
    const configured = config()?.module ?? "";
    if (configured !== "") {
      return configured;
    }
    return routeModule() !== "" ? routeModule() : doctype();
  };
  const storeKey = () => treeKey(moduleName(), doctype());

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
    setRoots([]);
    setTotal(0);
    setSearch("");
    setExpandedNames([]);

    try {
      const meta = await fetchMeta(type);
      if (stale()) {
        return;
      }
      const read = readTreeConfig(meta);
      setMetaRaw(meta);
      setConfig(read);

      let all: JsonValue[] = [];
      let documents = 0;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const body = await fetchPage(type, page * PAGE);
        if (stale()) {
          return;
        }
        documents = body.total;
        all = all.concat(body.data);
        if (body.data.length === 0 || all.length >= documents) {
          break;
        }
      }
      setTotal(documents);

      const built = read.parentField === null ? [] : buildTree(all, read.parentField);
      setRoots(built);

      const key = treeKey(read.module !== "" ? read.module : routeModule(), type);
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
          <Show when={total() > PAGE * MAX_PAGES}>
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
              onToggle={toggle}
            />
          </Show>
        </div>
      </Show>
    </section>
  );
}
