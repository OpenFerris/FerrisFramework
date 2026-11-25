/**
 * The global search palette (Ctrl+K).
 *
 * Results come from `/api/search`; the query is debounced and a sequence number
 * drops an older answer that lands after a newer one. Opening a row remembers
 * it under `ferris.search.recents` (the same key the Leptos palette uses) so
 * the empty state is the history the user actually built, never fake data.
 *
 * The palette is one list with one keyboard cursor: Arrow keys move, Enter
 * opens, Escape closes. A failed request renders `desk.search.unavailable`
 * instead of an empty result list.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { navLabels, type Workspace } from "@/lib/modules";
import { searchDesk } from "@/lib/search";
import type { DeskSearchHit } from "./types";
import { Icon } from "./icons";
import { st } from "./text";

const RECENTS_KEY = "ferris.search.recents";
const RESULT_LIMIT = 20;

interface SavedEntry {
  label: string;
  route: string;
  doctype: string;
}

interface Row {
  label: string;
  subtitle: string;
  route: string;
  saved: SavedEntry;
}

function readRecents(): SavedEntry[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (entry): entry is SavedEntry =>
        entry !== null &&
        typeof entry === "object" &&
        typeof (entry as SavedEntry).label === "string" &&
        typeof (entry as SavedEntry).route === "string" &&
        typeof (entry as SavedEntry).doctype === "string",
    );
  } catch {
    return [];
  }
}

function remember(entry: SavedEntry): SavedEntry[] {
  const next = readRecents().filter((saved) => saved.route !== entry.route);
  next.unshift(entry);
  const limited = next.slice(0, 8);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(limited));
  } catch {
    // Storage disabled: recents are a convenience, not a reason to fail.
  }
  return limited;
}

export interface SearchDialogProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
}

export function SearchDialog(props: SearchDialogProps) {
  const navigate = useNavigate();
  const [query, setQuery] = createSignal("");
  const [hits, setHits] = createSignal<DeskSearchHit[]>([]);
  const [recents, setRecents] = createSignal<SavedEntry[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let seq = 0;

  const labels = createMemo(() => navLabels(props.workspaces));

  const rows = createMemo<Row[]>(() => {
    if (query().trim() === "") {
      return recents().map((entry) => ({
        label: entry.label,
        subtitle: entry.doctype !== "" ? entry.doctype : entry.route,
        route: entry.route,
        saved: entry,
      }));
    }
    return hits()
      .slice(0, RESULT_LIMIT)
      .map((hit) => {
        const label = hit.title !== "" ? hit.title : hit.name;
        return {
          label,
          subtitle: `${labels().module(hit.module)} · ${labels().doctype(hit.doctype)}`,
          route: hit.route,
          saved: { label, route: hit.route, doctype: hit.doctype },
        };
      });
  });

  onMount(() => {
    setRecents(readRecents());
    const onKey = (event: KeyboardEvent): void => {
      if (props.open && event.key === "Escape") {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  // Debounced request; the sequence guards against a slow answer overwriting a
  // newer one.
  createEffect(() => {
    const text = query().trim();
    seq += 1;
    const mine = seq;
    if (text === "") {
      setHits([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void (async () => {
        const result = await searchDesk(text);
        if (mine !== seq) {
          return;
        }
        if (result.kind === "unavailable") {
          setHits([]);
          setError(st("desk.search.unavailable"));
        } else {
          setHits(result.hits);
        }
        setLoading(false);
      })();
    }, 200);
    onCleanup(() => window.clearTimeout(timer));
  });

  // Reopening starts at the top and focuses the input.
  createEffect(() => {
    if (props.open) {
      setActive(0);
      queueMicrotask(() => input?.focus());
    }
  });

  const close = (): void => {
    props.onClose();
    setQuery("");
  };

  const openRow = (row: Row): void => {
    if (row.route.trim() === "") {
      return;
    }
    setRecents(remember(row.saved));
    close();
    navigate(row.route);
  };

  const move = (delta: number): void => {
    const length = rows().length;
    if (length === 0) {
      return;
    }
    const next = Math.min(length - 1, Math.max(0, active() + delta));
    setActive(next);
  };

  const openActive = (): void => {
    const row = rows()[active()];
    if (row !== undefined) {
      openRow(row);
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        close();
        break;
      case "ArrowDown":
        event.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        move(-1);
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(Math.max(0, rows().length - 1));
        break;
      case "Enter":
        event.preventDefault();
        openActive();
        break;
      default:
        break;
    }
  };

  return (
    <Show when={props.open}>
      <div class="fixed inset-0 z-[100] flex items-start justify-center p-3 pt-[6vh] sm:pt-24">
        <div class="absolute inset-0 bg-overlay backdrop-blur-sm" aria-hidden="true" onClick={close} />
        <div
          role="dialog"
          aria-modal="true"
          aria-label={st("desk.search.dialog")}
          class="relative flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
        >
          <div class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
            <Icon name="search" class="size-5 shrink-0 text-muted-foreground" />
            <input
              ref={(element) => (input = element)}
              type="text"
              autocomplete="off"
              placeholder={st("desk.search.placeholder")}
              aria-label={st("desk.search.input_label")}
              aria-controls="desk-search-results"
              class="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
              value={query()}
              onInput={(event) => {
                setQuery(event.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
            <span class="shrink-0 rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground">
              Esc
            </span>
          </div>

          <div
            id="desk-search-results"
            role="region"
            aria-label={st("desk.search.results")}
            class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <Show when={loading()}>
              <p class="px-4 py-6 text-sm text-muted-foreground">{st("desk.search.searching")}</p>
            </Show>

            <Show when={!loading() && error() !== null}>
              <p class="px-4 py-6 text-sm text-destructive" role="alert">
                {error()}
              </p>
            </Show>

            <Show when={!loading() && error() === null}>
              <Show
                when={rows().length > 0}
                fallback={
                  <p class="px-4 py-6 text-sm text-muted-foreground">
                    {query().trim() === ""
                      ? st("desk.search.empty_hint")
                      : st("desk.search.no_results")}
                  </p>
                }
              >
                <p class="px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">
                  {query().trim() === ""
                    ? st("desk.search.group.recents")
                    : st("desk.search.group.results")}
                </p>
                <For each={rows()}>
                  {(row, index) => (
                    <button
                      type="button"
                      class="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      classList={{ "bg-muted": index() === active() }}
                      onClick={() => openRow(row)}
                    >
                      <span class="min-w-0 flex-1 truncate text-sm">{row.label}</span>
                      <span class="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                        {row.subtitle}
                      </span>
                    </button>
                  )}
                </For>
              </Show>
            </Show>
          </div>

          <div class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground">
            <span>{st("desk.search.hint_nav")}</span>
            <span class="ml-auto hidden sm:inline">{st("desk.search.hint_toggle")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
