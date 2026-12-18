
/**
 * The widget catalogue drawer: `/api/ui-extensions` widgets grouped by their
 * declared category, with "All widgets" first and the untagged shelf last.
 *
 * Two levels, like the Leptos palette: a root shelf of category cards, then the
 * chosen shelf's widget cards. Clicking a widget adds one instance and closes
 * the panel. The drawer is the shared `Sheet`, so Escape, the focus trap and
 * the backdrop are the browser's.
 */

import { createTrackedEffect, createMemo, createSignal, For, Show, createEffect } from "solid-js";

import { AppSheet as Sheet } from "@/components/ui/sheet";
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
  /** Title of the selected container the next widget will join, if any. */
  containerTarget?: string;
  onClose: () => void;
  onAdd: (owner: string, def: WidgetDef) => void;
}

const ALL = "views.dashboard.all_widgets";

export function WidgetPalette(props: WidgetPaletteProps) {
  const [shelf, setShelf] = createSignal<string | null>(null);

  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        setShelf(null);
      }
    },
  );

  const total = createMemo(() => props.groups.reduce((sum, group) => sum + group.entries.length, 0));
  const allEntries = createMemo(() => props.groups.flatMap((group) => group.entries));
  const active = createMemo(() =>
    shelf() === null || shelf() === ALL
      ? allEntries()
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
      <Show when={props.containerTarget !== undefined && props.containerTarget !== ""}>
        <p class="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          {tOr("views.dashboard.container_palette_hint", "Adding inside {title}", [
            ["title", props.containerTarget ?? ""],
          ])}
        </p>
      </Show>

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
                previews={allEntries()}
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
                    previews={group.entries}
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
  previews: CatalogEntry[];
  onClick: () => void;
}) {
  const mosaic = () => props.previews.slice(0, 4);
  return (
    <button
      type="button"
      class="flex w-full flex-col overflow-hidden rounded-lg bg-background text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={props.onClick}
    >
      <span class="flex items-center gap-3 border-b border-border px-3 py-2">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Icon name={props.glyph} class="size-4" />
        </span>
        <span class="min-w-0 flex-1 truncate text-sm font-medium">{props.title}</span>
        <span class="shrink-0 text-xs text-muted-foreground">
          {tOr("views.dashboard.widget_count", "{count} widgets", [
            ["count", String(props.count)],
          ])}
        </span>
      </span>
      <Show when={mosaic().length > 0}>
        <span
          class={["grid gap-1 bg-background p-2", { "grid-cols-1": mosaic().length <= 1, "grid-cols-2": mosaic().length > 1 }]}
        >
          <For each={mosaic()}>
            {(entry) => <WidgetPreview def={entry.def} owner={entry.owner} />}
          </For>
        </span>
      </Show>
    </button>
  );
}

function WidgetCard(props: { entry: CatalogEntry; onAdd: () => void }) {
  const label = () =>
    props.entry.def.label === "" ? `${props.entry.owner}.${props.entry.def.name}` : props.entry.def.label;
  return (
    <button
      type="button"
      class="flex h-full w-full flex-col overflow-hidden rounded-lg bg-background text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={props.onAdd}
    >
      <span class="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
        <span class="min-w-0 truncate text-sm font-medium">{label()}</span>
        <Badge variant="secondary" size="sm">
          {props.entry.owner}
        </Badge>
      </span>
      <span class="flex justify-center bg-background p-2">
        <WidgetPreview def={props.entry.def} owner={props.entry.owner} />
      </span>
      <span class="flex flex-col gap-1 px-3 py-2">
        <span class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="rounded bg-muted px-1.5 py-0.5">{props.entry.def.type || "widget"}</span>
          <span class="min-w-0 truncate">{`${props.entry.owner}.${props.entry.def.name}`}</span>
        </span>
        <Show when={props.entry.def.description !== undefined}>
          <span class="line-clamp-2 text-xs text-muted-foreground">
            {props.entry.def.description}
          </span>
        </Show>
      </span>
    </button>
  );
}

/**
 * A plugin asset preview. The shipped host images live under
 * `/static/previews`, which the Solid server does not mount (the bundle is
 * `dist/` only), so only URLs that are actually served are requested; every
 * other definition gets the kind illustration below. A failing URL also falls
 * back instead of leaving a broken image.
 */
function previewUrl(def: WidgetDef): string | null {
  const raw = (def.preview ?? "").trim();
  if (raw === "") {
    return null;
  }
  // The host catalog points at `/static/previews/*` (the Leptos asset route).
  // The Solid bundle carries the same files under `public/previews`, copied to
  // `dist/previews`, so the shipped image renders instead of the fallback sketch.
  if (raw.startsWith("/static/previews/")) {
    return raw.replace("/static/previews/", "/previews/");
  }
  if (raw.startsWith("/plugins/") || /^https?:\/\//.test(raw) || raw.startsWith("data:image/")) {
    return raw;
  }
  return null;
}

function WidgetPreview(props: { def: WidgetDef; owner: string }) {
  const [failed, setFailed] = createSignal(false);
  const src = () => previewUrl(props.def);
  const alt = () =>
    t("views.dashboard.preview_alt", [
      ["title", props.def.label === "" ? `${props.owner}.${props.def.name}` : props.def.label],
    ]);
  return (
    <span class="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded border border-border bg-background">
      <Show
        when={src() !== null && !failed()}
        fallback={<KindPreview kind={props.def.type} />}
      >
        <img
          src={src() ?? ""}
          alt={alt()}
          loading="lazy"
          class="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      </Show>
    </span>
  );
}

/** The kind fallback: a token-only sketch of a stat, a chart or a table. */
function KindPreview(props: { kind: string }) {
  const kind = () => props.kind;
  return (
    <span class="flex h-full w-full flex-col gap-1.5 p-2" aria-hidden="true">
      <span class="h-1.5 w-8 rounded-full bg-muted-foreground/50" />
      <Show
        when={kind() === "stat"}
        fallback={
          <Show
            when={kind() === "table"}
            fallback={
              <span class="flex min-h-0 flex-1 items-end gap-1 pt-1">
                <For each={[55, 75, 40, 88, 62]}>
                  {(height) => (
                    <span class="flex-1 rounded-t bg-primary/30" style={{ height: `${height}%` }} />
                  )}
                </For>
              </span>
            }
          >
            <span class="flex min-h-0 flex-1 flex-col justify-center gap-1">
              <span class="h-1.5 w-full rounded-full bg-muted" />
              <span class="h-1.5 w-5/6 rounded-full bg-muted" />
              <span class="h-1.5 w-full rounded-full bg-muted" />
            </span>
          </Show>
        }
      >
        <span class="flex min-h-0 flex-1 items-center justify-between gap-2 pt-1">
          <span class="h-5 w-12 rounded bg-foreground/80" />
          <span class="h-8 w-10 rounded bg-muted" />
        </span>
        <span class="h-2 w-16 rounded bg-primary/20" />
      </Show>
    </span>
  );
}
