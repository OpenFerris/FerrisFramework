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
 * The caller keeps owning the selection: the picker reports every change
 * (`onChange`, including free typing in single mode) and, separately, only the
 * real picks/removals (`onSelect`).
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createSignal, For, onCleanup, onSettled, Show, createEffect } from "solid-js";

import { Input } from "@/components/ui/input";
import { t } from "@/app/text";
import { loadDocumentLabel, searchDocuments, type PickerHit } from "@/lib/form-picker";

import { FormIcon } from "./FormIcon";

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
  placeholder?: string;
  readOnly?: boolean;
  /** Maximum rows in the listbox. */
  limit?: number;
  showChips?: boolean;
  autofocus?: boolean;
  /** Accept a typed value with no stored document (tags, free references). */
  allowFreeText?: boolean;
  /** Every change, including single-mode typing. */
  onChange: (next: string[]) => void;
  /** Only real picks and chip removals. */
  onSelect?: (next: string[]) => void;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-required"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}

/** The 1.x boolean or the 2.0 string spelling of an ARIA boolean. */
function ariaValue(value: boolean | "true" | "false" | undefined) {
  return typeof value === "boolean" ? ariaBool(value) : value;
}

export function DocPicker(props: DocPickerProps) {
  const multiple = () => (props.mode ?? "single") === "multiple";
  const limit = () => Math.max(1, props.limit ?? 5);
  const hasTarget = () => props.target.trim() !== "";
  const listboxId = () => `${props.id}-listbox`;

  const [query, setQuery] = createSignal(multiple() ? "" : (props.values[0] ?? ""));
  const [rows, setRows] = createSignal<PickerHit[]>([]);
  const [labels, setLabels] = createSignal<Record<string, string>>({});
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  const [loading, setLoading] = createSignal(false);

  let container: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;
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

  /* External changes (document load, fetch_from, another widget) flow in. */
  createEffect(
    () => [multiple(), props.values, query()] as const,
    ([isMultiple]) => {
      if (isMultiple) {
        return;
      }
      const current = props.values[0] ?? "";
      if (query() !== current) {
        setQuery(current);
      }
    },
  );

  /* Debounced search. An empty query lists the first page on purpose. */
  createTrackedEffect(
    on(
      () => [props.target, query(), open()] as const,
      ([target, text, isOpen]) => {
        if (!isOpen || target.trim() === "") {
          return;
        }
        const generation = ++sequence;
        if (timer !== undefined) {
          window.clearTimeout(timer);
        }
        setLoading(true);
        timer = window.setTimeout(async () => {
          const hits = await searchDocuments(target, text, limit(), props.displayField);
          if (disposed || generation !== sequence) {
            return;
          }
          remember(hits);
          setRows(hits);
          setActive(0);
          setLoading(false);
        }, 200);
      },
    ),
  );

  /* Resolve the label of a selected name no search has seen yet. */
  createTrackedEffect(
    on(
      () => props.values.join("\u0000"),
      () => {
        if (!multiple() || !hasTarget()) {
          return;
        }
        for (const name of props.values) {
          const trimmed = name.trim();
          if (trimmed === "" || labels()[trimmed] !== undefined) {
            continue;
          }
          void loadDocumentLabel(props.target, trimmed, props.displayField).then((label) => {
            if (label !== null && !disposed) {
              setLabels((current) => ({ ...current, [trimmed]: label }));
            }
          });
        }
      },
    ),
  );

  const report = (next: string[]) => props.onChange(next);
  const select = (next: string[]) => {
    props.onSelect?.(next);
    props.onChange(next);
  };

  const pick = (hit: PickerHit) => {
    const next = multiple()
      ? props.values.includes(hit.name)
        ? [...props.values]
        : [...props.values, hit.name]
      : [hit.name];
    setLabels((current) => ({ ...current, [hit.name]: hit.label }));
    if (multiple()) {
      setQuery("");
      input?.focus();
    } else {
      setQuery(hit.name);
      setOpen(false);
    }
    select(next);
  };

  const remove = (name: string) => {
    const next = props.values.filter((value) => value !== name);
    if (!multiple()) {
      setQuery("");
    }
    select(next);
  };

  const acceptFreeText = () => {
    const text = query().trim();
    if (text === "") {
      return;
    }
    pick({ name: text, label: text, suffix: false });
  };

  const onInput = (text: string) => {
    setQuery(text);
    setOpen(true);
    if (!multiple()) {
      report(text.trim() === "" ? [] : [text]);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const list = rows();
    if (event.key === "ArrowDown" && list.length > 0) {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, list.length - 1));
      return;
    }
    if (event.key === "ArrowUp" && list.length > 0) {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Enter" && open() && list.length > 0) {
      event.preventDefault();
      const hit = list[Math.min(active(), list.length - 1)];
      if (hit !== undefined) {
        pick(hit);
      }
      return;
    }
    if (event.key === "Enter" && props.allowFreeText && query().trim() !== "") {
      event.preventDefault();
      acceptFreeText();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === "Backspace" && multiple() && query() === "") {
      const last = props.values[props.values.length - 1];
      if (last !== undefined) {
        remove(last);
      }
    }
  };

  onSettled(() => {
    if (props.autofocus && !focusedOnce) {
      focusedOnce = true;
      input?.focus();
    }
    const onPointerDown = (event: PointerEvent) => {
      if (container !== undefined && !container.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);


    return () => document.removeEventListener("pointerdown", onPointerDown);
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

  return (
    <div class="relative min-w-0" ref={(node) => (container = node)}>
      <div class="flex flex-wrap items-center gap-1">
        <Show when={multiple() && (props.showChips ?? true)}>
          <For each={props.values}>
            {(name) => (
              <span
                class="flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-sm text-secondary-foreground"
                title={name}
              >
                <span class="min-w-0 truncate">{labelFor(name)}</span>
                <Show when={!props.readOnly}>
                  <button
                    type="button"
                    class="shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    aria-label={t("components.doc_picker.remove", [["name", name]])}
                    onClick={() => remove(name)}
                  >
                    <FormIcon name="x" class="size-3" />
                  </button>
                </Show>
              </span>
            )}
          </For>
        </Show>

        <div class="relative min-w-0 flex-1">
          <Input
            id={props.id}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={ariaBool(open())}
            aria-controls={listboxId()}
            aria-activedescendant={
              open() ? `${props.id}-opt-${active()}` : undefined
            }
            aria-invalid={ariaValue(props["aria-invalid"])}
            aria-required={ariaValue(props["aria-required"])}
            aria-describedby={props["aria-describedby"]}
            autocomplete="off"
            spellcheck={false}
            readonly={props.readOnly}
            value={query()}
            placeholder={placeholder()}
            onFocus={() => {
              if (!props.readOnly && hasTarget()) {
                setOpen(true);
              }
            }}
            onInput={(event) => onInput(event.currentTarget.value)}
            onKeyDown={onKeyDown}
            ref={(node) => (input = node)}
          />
          <div class="pointer-events-none absolute inset-y-0 end-2 flex items-center gap-1">
            <Show when={loading() && open()}>
              <span class="size-3.5 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
            </Show>
            <Show when={!props.readOnly && props.values.length > 0}>
              <button
                type="button"
                class="pointer-events-auto rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                aria-label={t("components.form.field.clear")}
                onClick={() => {
                  setQuery("");
                  select([]);
                }}
              >
                <FormIcon name="x" class="size-3.5" />
              </button>
            </Show>
            <Show when={hasTarget() && !loading() && props.values.length === 0}>
              <FormIcon name="search" class="size-4 text-muted-foreground" />
            </Show>
          </div>
        </div>
      </div>

      <Show when={open()}>
        <div
          id={listboxId()}
          role="listbox"
          class="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-md border bg-popover py-1 text-popover-foreground shadow-lg"
        >
          <Show when={rows().length === 0 && !loading()}>
            <p class="px-3 py-2 text-sm text-muted-foreground">
              {props.allowFreeText
                ? t("components.doc_picker.empty_free_text")
                : t("components.doc_picker.empty")}
            </p>
          </Show>
          <For each={rows()}>
            {(hit, index) => (
              <button
                type="button"
                id={`${props.id}-opt-${index()}`}
                role="option"
                aria-selected={ariaBool(active() === index())}
                class={`block w-full truncate px-3 py-1.5 text-start text-sm ${
                  active() === index()
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent"
                }`}
                onClick={() => pick(hit)}
              >
                {hit.label}
                <Show when={hit.suffix}>
                  <span class="ms-1 text-xs text-muted-foreground">{hit.name}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
