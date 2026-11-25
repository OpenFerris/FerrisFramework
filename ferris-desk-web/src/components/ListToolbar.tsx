/**
 * The list toolbar: search, the loaded counter and the pagination hint.
 *
 * Search is a form so Enter submits it and the button is a real submit; the
 * page dispatches `SetSearch` and the core re-queries. Nothing is filtered in
 * the browser.
 */

import { Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface ListToolbarProps {
  doctype: string;
  search: string;
  loaded: number;
  total: number;
  loadingMore: boolean;
  onSearchInput: (value: string) => void;
  onSearch: () => void;
  onClearSearch: () => void;
}

export function ListToolbar(props: ListToolbarProps) {
  return (
    <div class="fd-toolbar">
      <form
        class="fd-toolbar__search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSearch();
        }}
      >
        <Input
          type="search"
          aria-label={`Search ${props.doctype}`}
          placeholder="Search…"
          value={props.search}
          onInput={(event) => props.onSearchInput(event.currentTarget.value)}
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
        <Show when={props.search !== ""}>
          <Button variant="ghost" onClick={props.onClearSearch}>
            Clear
          </Button>
        </Show>
      </form>
      <span class="fd-toolbar__count" role="status">
        {props.loaded} of {props.total} loaded
        <Show when={props.loadingMore}> · loading more…</Show>
      </span>
    </div>
  );
}

export interface SelectionBarProps {
  count: number;
  running: boolean;
  onClear: () => void;
  onDelete: () => void;
}

/** The "N selected" bar; it disappears when the core's selection is empty. */
export function SelectionBar(props: SelectionBarProps) {
  return (
    <Show when={props.count > 0}>
      <div class="fd-banner" data-level="success" role="status">
        <span>
          {props.count} selected
          <Show when={props.running}> · deleting…</Show>
        </span>
        <div class="fd-page__actions">
          <Button variant="ghost" size="sm" onClick={props.onClear}>
            Clear selection
          </Button>
          <Button variant="destructive" size="sm" disabled={props.running} onClick={props.onDelete}>
            Delete selected
          </Button>
        </div>
      </div>
    </Show>
  );
}
