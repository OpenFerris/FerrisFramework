/**
 * The widget catalogue drawer: `/api/ui-extensions` widgets grouped by their
 * declared category, with "All widgets" first and the untagged shelf last.
 *
 * Two levels, like the Leptos palette: a root shelf of category cards, then the
 * chosen shelf's widget cards. Clicking a widget adds one instance and closes
 * the panel. The drawer is the shared `Sheet`, so Escape, the focus trap and
 * the backdrop are the browser's.
 */

import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { Sheet } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import {
  catalogByCategory,
  UNGROUPED,
  type CatalogEntry,
  type CatalogGroup,
  type WidgetDef,
} from "@/lib/dashboard";

export interface WidgetPaletteProps {
  open: boolean;
  groups: CatalogGroup[];
  onClose: () => void;
  onAdd: (owner: string, def: WidgetDef) => void;
}

const ALL = "views.dashboard.all_widgets";

export function WidgetPalette(props: WidgetPaletteProps) {
  const [shelf, setShelf] = createSignal<string | null>(null);

  createEffect(() => {
    if (!props.open) {
      setShelf(null);
    }
  });

  const total = createMemo(() => props.groups.reduce((sum, group) => sum + group.entries.length, 0));
  const active = createMemo(() =>
    shelf() === null || shelf() === ALL
      ? props.groups.flatMap((group) => group.entries)
      : (props.groups.find((group) => group.key === shelf())?.entries ?? []),
  );

  const heading = (): string => {
    const key = shelf();
    if (key === null) {
      return t("views.dashboard.add_widget");
    }
    if (key === ALL) {
      return t(ALL);
    }
    return key === UNGROUPED ? t(UNGROUPED) : key;
  };

  return (
    <Sheet
      open={props.open}
      title={heading()}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_palette")}
      class="w-[min(30rem,100vw)]"
    >
      <Show when={shelf() !== null}>
        <Button
          variant="ghost"
          size="sm"
          class="w-fit"
          aria-label={t("views.dashboard.back_categories")}
          onClick={() => setShelf(null)}
        >
          <span aria-hidden="true">←</span>
          {t("views.dashboard.back")}
        </Button>
      </Show>

      <Show
        when={shelf() === null}
        fallback={
          <Show
            when={active().length > 0}
            fallback={
              <p class="text-xs text-muted-foreground">
                {t("views.dashboard.category_empty")}
              </p>
            }
          >
            <ul class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <For each={active()}>
                {(entry) => (
                  <li>
                    <WidgetCard entry={entry} onAdd={() => props.onAdd(entry.owner, entry.def)} />
                  </li>
                )}
              </For>
            </ul>
          </Show>
        }
      >
        <Show
          when={total() > 0}
          fallback={
            <p class="text-xs text-muted-foreground">{t("views.dashboard.catalog_empty")}</p>
          }
        >
          <ul class="flex flex-col gap-2">
            <li>
              <ShelfCard
                title={t(ALL)}
                count={total()}
                glyph="grid"
                onClick={() => setShelf(ALL)}
              />
            </li>
            <For each={props.groups}>
              {(group) => (
                <li>
                  <ShelfCard
                    title={group.key === UNGROUPED ? t(UNGROUPED) : group.key}
                    count={group.entries.length}
                    glyph={group.key === UNGROUPED ? "folder" : "grid"}
                    onClick={() => setShelf(group.key)}
                  />
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </Sheet>
  );
}

function ShelfCard(props: {
  title: string;
  count: number;
  glyph: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class="flex w-full items-center gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={props.onClick}
    >
      <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon name={props.glyph} class="size-4" />
      </span>
      <span class="min-w-0 flex-1 truncate text-sm font-medium">{props.title}</span>
      <span class="shrink-0 text-xs text-muted-foreground">
        {tOr("views.dashboard.widget_count", "{count} widgets", [
          ["count", String(props.count)],
        ])}
      </span>
    </button>
  );
}

function WidgetCard(props: { entry: CatalogEntry; onAdd: () => void }) {
  const label = () =>
    props.entry.def.label === "" ? `${props.entry.owner}.${props.entry.def.name}` : props.entry.def.label;
  return (
    <button
      type="button"
      class="flex h-full w-full flex-col gap-2 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={props.onAdd}
    >
      <span class="flex items-start justify-between gap-2">
        <span class="min-w-0 truncate text-sm font-medium">{label()}</span>
        <Badge variant="secondary" size="sm">
          {props.entry.owner}
        </Badge>
      </span>
      <span class="flex items-center gap-2 text-xs text-muted-foreground">
        <span class="rounded bg-muted px-1.5 py-0.5">{props.entry.def.type || "widget"}</span>
        <span class="min-w-0 truncate">{`${props.entry.owner}.${props.entry.def.name}`}</span>
      </span>
      <Show when={props.entry.def.description !== undefined}>
        <span class="line-clamp-2 text-xs text-muted-foreground">
          {props.entry.def.description}
        </span>
      </Show>
    </button>
  );
}
