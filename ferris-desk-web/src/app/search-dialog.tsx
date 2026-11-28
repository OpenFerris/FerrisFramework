
/**
 * The global search palette (Ctrl+K).
 *
 * Results come from `/api/search`; the query is debounced and a sequence number
 * drops an older answer that lands after a newer one. Opening a row remembers
 * it under `ferris.search.recents` and the star stores it under
 * `ferris.search.favorites` (the same two keys the Leptos palette uses), so the
 * empty state is the history the user actually built, never fake data.
 *
 * The palette is one list with one keyboard cursor: Arrow keys move, Enter
 * opens, Escape closes. Rows are grouped (favourites, recents, results) but the
 * cursor stays a single index, exactly like `desk/global_search.rs`. A failed
 * request renders `desk.search.unavailable` instead of an empty result list.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { navLabels, type Workspace } from "@/lib/modules";
import { searchDesk } from "@/lib/search";
import type { DeskSearchHit } from "./types";
import { Icon } from "./icons";
import { st } from "./text";

const RECENTS_KEY = "ferris.search.recents";
const FAVORITES_KEY = "ferris.search.favorites";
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
  favorite: boolean;
  group: string;
}

function storage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readList(key: string): SavedEntry[] {
  const store = storage();
  if (store === null) {
    return [];
  }
  try {
    const raw = store.getItem(key);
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

function writeList(key: string, entries: SavedEntry[]): void {
  try {
    storage()?.setItem(key, JSON.stringify(entries));
  } catch {
    // Storage disabled: history is a convenience, not a reason to fail.
  }
}

function remember(key: string, entry: SavedEntry, limit: number): SavedEntry[] {
  const next = readList(key).filter((saved) => saved.route !== entry.route);
  next.unshift(entry);
  const limited = next.slice(0, limit);
  writeList(key, limited);
  return limited;
}

function toggleFavorite(entry: SavedEntry): SavedEntry[] {
  const current = readList(FAVORITES_KEY);
  const without = current.filter((saved) => saved.route !== entry.route);
  const next =
    without.length === current.length ? [...current, entry] : without;
  writeList(FAVORITES_KEY, next);
  return next;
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
  const [favorites, setFavorites] = createSignal<SavedEntry[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let panel: HTMLDivElement | undefined;
  let opener: HTMLElement | null = null;
  let seq = 0;

  const labels = createMemo(() => navLabels(props.workspaces));
  const favoriteRoutes = createMemo(() => new Set(favorites().map((entry) => entry.route)));

  const rows = createMemo<Row[]>(() => {
    const favs = favoriteRoutes();
    if (query().trim() === "") {
      const rows: Row[] = [];
      for (const entry of favorites()) {
        rows.push({
          label: entry.label,
          subtitle: entry.doctype !== "" ? labels().doctype(entry.doctype) : entry.route,
          route: entry.route,
          saved: entry,
          favorite: true,
          group: "desk.search.group.favorites",
        });
      }
      for (const entry of recents()) {
        rows.push({
          label: entry.label,
          subtitle: entry.doctype !== "" ? labels().doctype(entry.doctype) : entry.route,
          route: entry.route,
          saved: entry,
          favorite: favs.has(entry.route),
          group: "desk.search.group.recents",
        });
      }
      return rows;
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
          favorite: favs.has(hit.route),
          group: "desk.search.group.results",
        };
      });
  });

  onSettled(() => {
    setRecents(readList(RECENTS_KEY));
    setFavorites(readList(FAVORITES_KEY));
    const onKey = (event: KeyboardEvent): void => {
      if (props.open && event.key === "Escape") {
        // Close through the same path as the input: clear the query and give
        // focus back to the opener. The raw `onClose` left both behind when
        // the focus was on a result's star button.
        close();
      }
    };
    window.addEventListener("keydown", onKey);


    return () => window.removeEventListener("keydown", onKey);
  });

  // Debounced request; the sequence guards against a slow answer overwriting a
  // newer one.
  createEffect(
    () => query().trim(),
    (text) => {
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
      return () => window.clearTimeout(timer);
    },
  );

  // Reopening starts at the top and focuses/selects the input.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        return;
      }
      setActive(0);
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      queueMicrotask(() => {
        input?.focus();
        input?.select();
      });
    },
  );

  const close = (): void => {
    props.onClose();
    setQuery("");
    queueMicrotask(() => opener?.focus());
  };

  const openRow = (row: Row): void => {
    if (row.route.trim() === "") {
      return;
    }
    setRecents(remember(RECENTS_KEY, row.saved, 8));
    close();
    navigate(row.route);
  };

  const toggleRowFavorite = (row: Row): void => {
    setFavorites(toggleFavorite(row.saved));
  };

  const optionId = (index: number): string => `desk-search-option-${index}`;

  const move = (delta: number): void => {
    const length = rows().length;
    if (length === 0) {
      return;
    }
    const next = Math.min(length - 1, Math.max(0, active() + delta));
    setActive(next);
  };

  const openActive = (): void => {
    const list = rows();
    const row = list[Math.min(active(), list.length - 1)];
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

  // A modal that lets Tab walk behind it is not modal. Cycle the focusable
  // controls of the panel; the overlay has no focusables, so two stops wrap.
  const trapFocus = (event: KeyboardEvent): void => {
    if (event.key !== "Tab" || panel === undefined) {
      return;
    }
    const focusables = [
      ...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((node) => node.offsetParent !== null);
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  // Keep the active row visible when the keyboard walks a long result list.
  createEffect(
    () => active(),
    () => {
      panel?.querySelector<HTMLElement>("[data-search-active=true]")?.scrollIntoView({
        block: "nearest",
      });
    },
  );

  return (
    <Show when={props.open}>
      <div class="fixed inset-0 z-[100] flex items-start justify-center p-3 pt-[6vh] sm:pt-24">
        <div
          data-slot="search-overlay"
          class="absolute inset-0 bg-foreground/20 backdrop-blur-sm"
          aria-hidden="true"
          onClick={close}
        />
        <div
          ref={(element) => (panel = element)}
          data-slot="search-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={st("desk.search.dialog")}
          class="relative flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={trapFocus}
        >
          <div class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
            <Icon name="search" class="size-5 shrink-0 text-muted-foreground" />
            <input
              ref={(element) => (input = element)}
              type="text"
              autocomplete="off"
              placeholder={st("desk.search.placeholder")}
              aria-label={st("desk.search.input_label")}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls="desk-search-results"
              aria-activedescendant={
                rows().length > 0 ? optionId(active()) : undefined
              }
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
            role="listbox"
            aria-label={st("desk.search.results")}
            class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <Show when={loading()}>
              <p class="px-4 py-6 text-sm text-muted-foreground">
                {st("desk.search.searching")}
              </p>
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
                <For each={rows()}>
                  {(row, index) => {
                    const previous = (): Row | undefined => rows()[index() - 1];
                    const heading = (): string | null =>
                      previous()?.group === row.group ? null : row.group;
                    return (
                      <>
                        <Show when={heading()}>
                          {(group) => (
                            <p class="px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">
                              {st(group())}
                            </p>
                          )}
                        </Show>
                        <div
                          class={["flex items-stretch", { "bg-muted": index() === active() }]}
                          data-name="GlobalSearchRow"
                          data-search-active={index() === active() ? "true" : "false"}
                        >
                          <button
                            id={optionId(index())}
                            type="button"
                            role="option"
                            aria-selected={index() === active() ? "true" : "false"}
                            class="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                            onClick={() => openRow(row)}
                          >
                            <span class="min-w-0 flex-1 truncate text-sm text-foreground">
                              {row.label}
                            </span>
                            <span class="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                              {row.subtitle}
                            </span>
                          </button>
                          <button
                            type="button"
                            class="shrink-0 px-3 text-muted-foreground transition-colors hover:text-warning focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                            aria-pressed={row.favorite ? "true" : "false"}
                            aria-label={
                              row.favorite
                                ? st("desk.search.favorite_remove")
                                : st("desk.search.favorite_add")
                            }
                            title={
                              row.favorite
                                ? st("desk.search.favorite_remove")
                                : st("desk.search.favorite_add")
                            }
                            onClick={() => toggleRowFavorite(row)}
                          >
                            <Icon
                              name="star"
                              class={
                                row.favorite
                                  ? "size-4 fill-current text-warning"
                                  : "size-4"
                              }
                            />
                          </button>
                        </div>
                      </>
                    );
                  }}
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
