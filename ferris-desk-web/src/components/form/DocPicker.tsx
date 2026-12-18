/**
 * The universal document picker (`ferris-web/src/components/pickers/doc_picker.rs`).
 *
 * One control serves every place the Desk references another document: a
 * `Link` field, a `Table MultiSelect`, the tags row, an assignment and a share.
 * It searches one DocType through `lib/form-picker.ts` (which goes through the
 * single `fetch` in `effects.ts`), shows the human label with the raw name as a
 * suffix, and supports the same keyboard model as the reference:
 *
 * - `ArrowDown`/`ArrowUp` move the active option;
 * - `Enter` picks it, or accepts typed free text when `allowFreeText`;
 * - `Escape` closes; `Backspace` in an empty multi box removes the last chip.
 *
 * The markup is Solid UI's Combobox (ADR 0005): the SDK owns the ARIA
 * combobox/listbox wiring, the highlight and the chips, while this file keeps
 * the server search, its 200 ms debounce and the stale-answer guard. The
 * caller keeps owning the selection: the picker reports every change
 * (`onChange`, including free typing in single mode) and, separately, only the
 * real picks/removals (`onSelect`).
 */

import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { ariaBool } from "@/lib/aria";
import {
  Combobox,
  ComboboxChip,
  ComboboxChipInput,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxClear,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import { loadDocumentLabel, searchDocuments, type PickerHit } from "@/lib/form-picker";

export type PickerMode = "single" | "multiple";

export interface DocPickerProps {
  /** The field's DOM id, so the form label points at the combobox. */
  id: string;
  /** DocType to search. Empty disables the search but keeps typing usable. */
  target: string;
  values: readonly string[];
  mode?: PickerMode;
  /** Field shown as the row label instead of the heuristic. */
  displayField?: string | null;
  /**
   * The `Link` field's `link_filters` (JSON list-filter rows). The server
   * validates and applies it with `search`; `null`/absent offers every
   * document the caller may read.
   */
  filters?: string | null;
  placeholder?: string;
  readOnly?: boolean;
  /** Maximum rows in the listbox. */
  limit?: number;
  showChips?: boolean;
  autofocus?: boolean;
  /** Accept a typed value with no stored document (tags, free references). */
  allowFreeText?: boolean;
  /**
   * Resolve selected names to document labels. Tags and roles store names that
   * are already their own labels and are not always documents; turning this off
   * avoids a 404 per chip.
   */
  resolveLabels?: boolean;
  /** Every change, including single-mode typing. */
  onChange: (next: string[]) => void;
  /** Only real picks and chip removals. */
  onSelect?: (next: string[]) => void;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-required"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}

/** The value shape a combobox reports: one name, a list, or nothing. */
type PickerValue = string | string[] | null;

/** The part of the SDK's change details this control reads. */
interface PickerChange {
  reason: string;
  event?: Event;
}

/** Whether a free-text commit came from Enter rather than a closing popup. */
function committedByEnter(details: PickerChange): boolean {
  const event = details.event;
  return typeof KeyboardEvent !== "undefined" && event instanceof KeyboardEvent && event.key === "Enter";
}

/** The 1.x boolean or the 2.0 string spelling of an ARIA boolean. */
function ariaValue(value: boolean | "true" | "false" | undefined) {
  return typeof value === "string" ? value : ariaBool(value);
}

export function DocPicker(props: DocPickerProps) {
  const multiple = () => (props.mode ?? "single") === "multiple";
  const limit = () => Math.max(1, props.limit ?? 5);
  const hasTarget = () => props.target.trim() !== "";

  // Start with the stored name when there is one; the external-change effect
  // replaces it with the human label as soon as it resolves. Starting blank
  // made a selected Link look empty (with a clear button) during that fetch.
  const [query, setQuery] = createSignal(
    multiple() ? "" : (props.values[0] ?? ""),
  );
  const [rows, setRows] = createSignal<PickerHit[]>([]);
  const [labels, setLabels] = createSignal<Record<string, string>>({});
  const [open, setOpen] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  /** The server's message for the last failed search, if any. */
  const [searchError, setSearchError] = createSignal<string | null>(null);
  const [focused, setFocused] = createSignal(false);

  let container: HTMLDivElement | undefined;
  let disposed = false;
  let sequence = 0;
  let timer: number | undefined;
  let focusedOnce = false;

  const labelFor = (name: string): string => labels()[name] ?? name;

  const remember = (hits: readonly PickerHit[]) => {
    if (hits.length === 0) {
      return;
    }
    setLabels((current) => {
      const next = { ...current };
      for (const hit of hits) {
        next[hit.name] = hit.label;
      }
      return next;
    });
  };

  /*
   * External changes (document load, `fetch_from`, another widget) flow in.
   * A Link shows the linked document's human label, never its stored name; the
   * name is still what `props.values` carries. While the user is typing the
   * input is theirs, so the label resolution does not overwrite it.
   */
  createEffect(
    () => [multiple(), props.values.join("\u0000")] as const,
    ([isMultiple]) => {
      if (isMultiple) {
        return;
      }
      const current = props.values[0] ?? "";
      if (focused() || open()) {
        return;
      }
      if (current === "") {
        if (query() !== "") {
          setQuery("");
        }
        return;
      }
      const known = labels()[current];
      if (known !== undefined) {
        if (query() !== known) {
          setQuery(known);
        }
        return;
      }
      void loadDocumentLabel(props.target, current, props.displayField).then((label) => {
        if (disposed || focused() || (props.values[0] ?? "") !== current) {
          return;
        }
        if (label !== null) {
          setLabels((previous) => ({ ...previous, [current]: label }));
          setQuery(label);
        } else if (query() !== current) {
          setQuery(current);
        }
      });
    },
  );

  /* Debounced search. An empty query lists the first page on purpose. */
  createEffect(
    () => [props.target, props.filters, query(), open()] as const,
    ([target, filters, text, isOpen]) => {
      if (!isOpen || target.trim() === "") {
        return;
      }
      const generation = ++sequence;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      setLoading(true);
      setSearchError(null);
      timer = window.setTimeout(async () => {
        const result = await searchDocuments(
          target,
          text,
          limit(),
          props.displayField,
          filters,
        );
        if (disposed || generation !== sequence) {
          return;
        }
        remember(result.hits);
        setRows(result.hits);
        setSearchError(result.error);
        setLoading(false);
      }, 200);
    },
  );

  /* Resolve the label of a selected name no search has seen yet. */
  createEffect(
    () => [multiple(), props.target, props.values.join("\u0000")] as const,
    ([isMultiple, target]) => {
      if (!isMultiple || props.resolveLabels === false || target.trim() === "") {
        return;
      }
      for (const name of props.values) {
        const trimmed = name.trim();
        if (trimmed === "" || labels()[trimmed] !== undefined) {
          continue;
        }
        void loadDocumentLabel(target, trimmed, props.displayField).then((label) => {
          if (label !== null && !disposed) {
            setLabels((current) => ({ ...current, [trimmed]: label }));
          }
        });
      }
    },
  );

  const report = (next: string[]) => props.onChange(next);
  const select = (next: string[]) => {
    props.onSelect?.(next);
    props.onChange(next);
  };

  /** The wire names a combobox value carries, without empty entries. */
  const namesOf = (value: PickerValue): string[] => {
    if (value === null || value === "") {
      return [];
    }
    return Array.isArray(value) ? [...value] : [value];
  };

  const onQueryChange = (next: string, details: PickerChange) => {
    /* The clear part empties the text even when there was nothing selected. */
    if (details.reason === "clear-press") {
      setQuery(next);
      return;
    }
    /* Choosing an item or closing the popup also proposes text: keep ours. */
    if (details.reason !== "input-change") {
      return;
    }
    setQuery(next);
    if (!multiple()) {
      report(next.trim() === "" ? [] : [next]);
    }
  };

  const onValueChange = (next: PickerValue, details: PickerChange) => {
    const values = namesOf(next);
    if (details.reason === "item-press") {
      /*
       * Pressing an already selected row must not remove it: the reference
       * (and the previous picker) only ever appended. Chips are the way to
       * remove a value.
       */
      if (multiple() && values.length < props.values.length) {
        report([...props.values]);
        return;
      }
      /* The rows already carry the label the search decoded. */
      remember(rows());
      if (multiple()) {
        setQuery("");
      } else {
        const picked = rows().find((hit) => hit.name === values[0]);
        setQuery(picked?.label ?? values[0] ?? "");
      }
      select(values);
      return;
    }
    if (details.reason === "remove-press" || details.reason === "clear-press") {
      /* Clear empties the text too; removing a chip keeps what is typed. */
      if (details.reason === "clear-press" || !multiple()) {
        setQuery("");
      }
      select(values);
      return;
    }
    /*
     * `allowCustomValue` commits typed text on Enter, and (single mode) when
     * the popup closes. Typing already reported through `onQueryChange`; only
     * Enter is a real pick, so closing never fires `onSelect`.
     */
    if (details.reason === "input-change" && props.allowFreeText) {
      if (!multiple() && !committedByEnter(details)) {
        return;
      }
      remember(values.map((name) => ({ name, label: name, suffix: false })));
      if (!multiple()) {
        setQuery(values[0] ?? "");
      }
      select(values);
    }
  };

  onSettled(() => {
    if (props.autofocus && !focusedOnce) {
      focusedOnce = true;
      container?.querySelector("input")?.focus();
    }
  });

  onCleanup(() => {
    disposed = true;
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  });

  const placeholder = () =>
    props.placeholder !== undefined && props.placeholder.trim() !== ""
      ? props.placeholder
      : hasTarget()
        ? t("components.doc_picker.search_in", [["doctype", props.target]])
        : t("components.doc_picker.type");

  const pickerValue = () => (multiple() ? [...props.values] : (props.values[0] ?? null));

  const inputProps = () => ({
    id: props.id,
    placeholder: placeholder(),
    "aria-invalid": ariaValue(props["aria-invalid"]),
    "aria-required": ariaValue(props["aria-required"]),
    "aria-describedby": props["aria-describedby"],
    autocomplete: "off" as const,
    spellcheck: false,
    onFocus: (event: FocusEvent) => {
      setFocused(true);
      if (!props.readOnly && hasTarget()) {
        setOpen(true);
      }
      // Frappe selects the current link so typing replaces it; the stored
      // value remains the document name until a new pick or free text.
      const input = event.currentTarget as HTMLInputElement | null;
      if (!multiple() && props.values[0] !== undefined) {
        input?.select();
      }
    },
    onBlur: () => setFocused(false),
  });

  const searchControl = () => (
    <Show when={loading() && open()}>
      <Spinner class="size-3.5 text-muted-foreground" aria-label={t("ui.spinner.loading")} />
    </Show>
  );

  return (
    <div class="relative min-w-0" data-name="DocPicker" ref={(node) => (container = node)}>
      <Combobox<string, boolean>
        multiple={multiple()}
        value={pickerValue()}
        query={query()}
        open={open()}
        onOpenChange={(next) => {
          setOpen(next);
        }}
        onQueryChange={(next, details) => onQueryChange(next, details)}
        onValueChange={(next, details) => onValueChange(next, details)}
        filter={false}
        allowCustomValue={props.allowFreeText ?? false}
        autoHighlight="always"
        loop={false}
        readOnly={props.readOnly ?? false}
        status={loading() ? "loading" : "idle"}
        itemToLabel={labelFor}
      >
        <Show
          when={multiple()}
          fallback={
            <div class="relative min-w-0">
              <ComboboxInput
                {...inputProps()}
                showClear={false}
                triggerLabel={t("components.doc_picker.show_options")}
              >
                <Show when={!props.readOnly && props.values.length > 0}>
                  <ComboboxClear aria-label={t("components.doc_picker.clear")} />
                </Show>
                <Show when={!loading() && props.values.length === 0 && !props.readOnly}>
                  <Icon name="search" class="size-4 text-muted-foreground" />
                </Show>
                {searchControl()}
              </ComboboxInput>
            </div>
          }
        >
          <ComboboxChips class="min-w-0">
            <Show when={props.showChips ?? true}>
              <For each={props.values}>
                {(name) => (
                  <ComboboxChip value={name} title={name} class="max-w-full min-w-0">
                    <span class="min-w-0 truncate">{labelFor(name)}</span>
                    <Show when={!props.readOnly}>
                      <ComboboxChipRemove
                        aria-label={t("components.doc_picker.remove", [["name", name]])}
                      />
                    </Show>
                  </ComboboxChip>
                )}
              </For>
            </Show>
            <ComboboxChipInput {...inputProps()} />
            {searchControl()}
            <InputGroupAddon align="inline-end">
              <Show when={!props.readOnly && props.values.length > 0}>
                <ComboboxClear aria-label={t("components.doc_picker.clear")} />
              </Show>
              <ComboboxTrigger
                disabled={props.readOnly}
                aria-label={placeholder()}
                class="group-has-data-[slot=combobox-clear]/input-group:hidden"
              />
            </InputGroupAddon>
          </ComboboxChips>
        </Show>

        <ComboboxContent>
          <Show when={!loading()}>
            <ComboboxEmpty>
              <Show when={searchError() !== null} fallback={
                props.allowFreeText
                  ? t("components.doc_picker.empty_free_text")
                  : t("components.doc_picker.empty")
              }>
                <span class="text-destructive" role="alert">
                  {t("components.doc_picker.error", [["message", searchError() ?? ""]])}
                </span>
              </Show>
            </ComboboxEmpty>
          </Show>
          <ComboboxList>
            <For each={rows()}>
              {(hit) => (
                <ComboboxItem value={hit.name} label={hit.label} data-name="DocPickerOption">
                  <span class="min-w-0 truncate">{hit.label}</span>
                  <Show when={hit.suffix}>
                    <span class="ms-1 text-xs text-muted-foreground">{hit.name}</span>
                  </Show>
                </ComboboxItem>
              )}
            </For>
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
