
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

import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { navLabels, type Workspace } from "@/lib/modules";
import { matchCommands, searchDesk, searchGroupFor } from "@/lib/search";
import type { DeskSearchHit } from "./types";
import { Icon } from "./icons";
import { st } from "./text";
import { usePreferences } from "./preferences";
import { useSession } from "./session";

const RESULT_LIMIT = 20;
/** The group order the palette paints for a non-empty query. */
const GROUP_ORDER = [
  "desk.search.group.commands",
  "desk.search.group.pages",
  "desk.search.group.reports",
  "desk.search.group.documents",
];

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

function parseSaved(value: unknown): SavedEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (entry): entry is SavedEntry =>
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as SavedEntry).label === "string" &&
      typeof (entry as SavedEntry).route === "string" &&
      typeof (entry as SavedEntry).doctype === "string",
  );
}

function readEntries(
  preferences: Record<string, unknown>,
  key: "recents" | "favorites",
): SavedEntry[] {
  return parseSaved(preferences[key]);
}

function remember(entries: SavedEntry[], entry: SavedEntry, limit: number): SavedEntry[] {
  const next = entries.filter((saved) => saved.route !== entry.route);
  next.unshift(entry);
  return next.slice(0, limit);
}

function toggleFavorite(entries: SavedEntry[], entry: SavedEntry): SavedEntry[] {
  const without = entries.filter((saved) => saved.route !== entry.route);
  return without.length === entries.length ? [...entries, entry] : without;
}

export interface SearchDialogProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
}

function iconFor(group: string): string {
  switch (group) {
    case "desk.search.group.commands":
      return "zap";
    case "desk.search.group.pages":
      return "file";
    case "desk.search.group.reports":
      return "report";
    case "desk.search.group.documents":
      return "table";
    case "desk.search.group.favorites":
      return "star";
    case "desk.search.group.recents":
      return "clock";
    default:
      return "search";
  }
}

export function SearchDialog(props: SearchDialogProps) {
  const navigate = useNavigate();
  const preferences = usePreferences();
  const session = useSession();
  const searchPrefs = () => preferences.preferences().search_preferences;
  const [query, setQuery] = createSignal("");
  const [hits, setHits] = createSignal<DeskSearchHit[]>([]);
  const [recents, setRecents] = createSignal<SavedEntry[]>([]);
  const [favorites, setFavorites] = createSignal<SavedEntry[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal(0);
  // Enter/exit: the panel stays mounted through the closing transition so the
  // sheet can animate out instead of vanishing with the `<Show>`.
  const [rendered, setRendered] = createSignal(props.open);
  const [closing, setClosing] = createSignal(false);
  // Drag-to-dismiss (phones): the handle tracks the finger and the panel
  // follows it until release.
  const [dragY, setDragY] = createSignal(0);
  const [dragging, setDragging] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let panel: HTMLDivElement | undefined;
  let opener: HTMLElement | null = null;
  let dragPointer: number | null = null;
  let dragOrigin = 0;
  let seq = 0;

  const labels = createMemo(() => navLabels(props.workspaces));
  const favoriteRoutes = createMemo(() => new Set(favorites().map((entry) => entry.route)));

  const rows = createMemo<Row[]>(() => {
    const favs = favoriteRoutes();
    if (query().trim() === "") {
      const savedRows: Row[] = [];
      for (const entry of favorites()) {
        savedRows.push({
          label: entry.label,
          subtitle: entry.doctype !== "" ? labels().doctype(entry.doctype) : entry.route,
          route: entry.route,
          saved: entry,
          favorite: true,
          group: "desk.search.group.favorites",
        });
      }
      for (const entry of recents()) {
        savedRows.push({
          label: entry.label,
          subtitle: entry.doctype !== "" ? labels().doctype(entry.doctype) : entry.route,
          route: entry.route,
          saved: entry,
          favorite: favs.has(entry.route),
          group: "desk.search.group.recents",
        });
      }
      return savedRows;
    }
    const roles = session.user()?.roles ?? [];
    const commands: Row[] = matchCommands(query(), roles).map((command) => {
      const label = st(command.labelKey);
      return {
        label,
        subtitle: st("desk.search.group.commands"),
        route: command.route,
        saved: { label, route: command.route, doctype: "" },
        favorite: favs.has(command.route),
        group: searchGroupFor("command"),
      };
    });
    const hitRows: Row[] = hits().map((hit) => {
      const label = hit.title !== "" ? hit.title : hit.name;
      return {
        label,
        subtitle:
          hit.kind === "command"
            ? st("desk.search.group.commands")
            : `${labels().module(hit.module)} · ${labels().doctype(hit.doctype)}`,
        route: hit.route,
        saved: { label, route: hit.route, doctype: hit.doctype },
        favorite: favs.has(hit.route),
        group: searchGroupFor(hit.kind),
      };
    });
    // `Array.prototype.sort` is stable, so hits keep the server's order inside
    // each bucket while commands/pages/reports/documents get a fixed order.
    return [...commands, ...hitRows]
      .sort((left, right) => GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group))
      .slice(0, RESULT_LIMIT);
  });

  onSettled(() => {
    setRecents(readEntries(searchPrefs(), "recents"));
    setFavorites(readEntries(searchPrefs(), "favorites"));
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

  // The server envelope may land after the palette mounted (or another tab may
  // change it); the palette mirrors it without writing back.
  createEffect(
    () => searchPrefs(),
    (value) => {
      setRecents(readEntries(value, "recents"));
      setFavorites(readEntries(value, "favorites"));
    },
  );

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

  // Reopening starts at the top and focuses/selects the input. Closing is
  // deferred to the transition so the sheet animates out; reduced motion drops
  // it on the next frame instead.
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        setRendered(true);
        setClosing(false);
        setActive(0);
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        queueMicrotask(() => {
          input?.focus();
          input?.select();
        });
        return;
      }
      if (!rendered()) {
        return;
      }
      if (prefersReducedMotion()) {
        setClosing(false);
        setRendered(false);
      } else {
        setClosing(true);
      }
    },
  );

  const close = (): void => {
    props.onClose();
    setDragY(0);
    queueMicrotask(() => opener?.focus());
  };

  /** Unmount once the sheet has finished sliding away. */
  const finishClose = (event: TransitionEvent): void => {
    if (event.target !== panel || event.propertyName !== "transform" || !closing()) {
      return;
    }
    setClosing(false);
    setRendered(false);
    setQuery("");
  };

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  const onHandleDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    dragPointer = event.pointerId;
    dragOrigin = event.clientY;
    setDragging(true);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const onHandleMove = (event: PointerEvent): void => {
    if (!dragging() || event.pointerId !== dragPointer) {
      return;
    }
    setDragY(Math.max(0, event.clientY - dragOrigin));
  };

  /** Release: flick or drag far enough and the sheet leaves; else it springs. */
  const endDrag = (dismiss: boolean): void => {
    if (!dragging()) {
      return;
    }
    const travelled = dragY();
    dragPointer = null;
    setDragging(false);
    if (dismiss && travelled > 110) {
      setDragY(0);
      close();
      return;
    }
    setDragY(0);
  };

  const openRow = (row: Row): void => {
    if (row.route.trim() === "") {
      return;
    }
    const next = remember(recents(), row.saved, 8);
    setRecents(next);
    preferences.setSearchPrefs({ ...searchPrefs(), recents: next });
    close();
    navigate(row.route);
  };

  const toggleRowFavorite = (row: Row): void => {
    const next = toggleFavorite(favorites(), row.saved);
    setFavorites(next);
    preferences.setSearchPrefs({ ...searchPrefs(), favorites: next });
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
    <Show when={rendered()}>
      <div class="fixed inset-0 z-[100] flex items-start justify-center p-3 pt-[6vh] sm:pt-24">
        <div
          data-slot="search-overlay"
          data-state={closing() ? "closed" : "open"}
          class="absolute inset-0 bg-foreground/20 backdrop-blur-sm"
          aria-hidden="true"
          onClick={close}
        />
        <div
          ref={(element) => (panel = element)}
          data-slot="search-dialog"
          data-state={closing() ? "closed" : "open"}
          data-dragging={dragging() ? "true" : undefined}
          role="dialog"
          aria-modal="true"
          aria-label={st("desk.search.dialog")}
          class="ferris-search-panel relative flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
          style={{ "--search-drag-y": `${dragY()}px` }}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={trapFocus}
          onTransitionEnd={finishClose}
        >
          <div
            class="ferris-search-handle"
            aria-hidden="true"
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={() => endDrag(true)}
            onPointerCancel={() => endDrag(false)}
            onLostPointerCapture={() => endDrag(false)}
          />
          <div class="ferris-search-field flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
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
              <p class="ferris-search-state px-4 py-6 text-sm text-muted-foreground">
                {st("desk.search.searching")}
              </p>
            </Show>

            <Show when={!loading() && error() !== null}>
              <p class="ferris-search-state px-4 py-6 text-sm text-destructive" role="alert">
                {error()}
              </p>
            </Show>

            <Show when={!loading() && error() === null}>
              <Show
                when={rows().length > 0}
                fallback={
                  <p class="ferris-search-state px-4 py-6 text-sm text-muted-foreground">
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
                          class={["ferris-search-row flex items-stretch", { "bg-muted": index() === active() }]}
                          data-name="GlobalSearchRow"
                          data-search-active={index() === active() ? "true" : "false"}
                        >
                          <button
                            id={optionId(index())}
                            type="button"
                            role="option"
                            aria-selected={index() === active() ? "true" : "false"}
                            class="ferris-search-row__main flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                            onClick={() => openRow(row)}
                          >
                            <span class="ferris-search-row__icon" aria-hidden="true">
                              <Icon name={iconFor(row.group)} class="size-4" />
                            </span>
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

          <div class="ferris-search-footer flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground">
            <span>{st("desk.search.hint_nav")}</span>
            <span class="ml-auto hidden sm:inline">{st("desk.search.hint_toggle")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}

export default SearchDialog;
