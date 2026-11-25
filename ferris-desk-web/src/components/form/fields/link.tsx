/**
 * `Link`, `Dynamic Link`, `Table MultiSelect` and the standard `tags` field.
 *
 * M3 ships the identifier input for links: the name is typed and the target
 * DocType (or, for a `Dynamic Link`, the field that names it) is shown next to
 * the control. The full document picker — search, listbox, keyboard cursor — is
 * the follow-up the report names; it needs the picker contract, not a second
 * ad-hoc dropdown here.
 *
 * `Table MultiSelect` stores a JSON array of names, and `tags` the
 * comma-separated string the engine derives the Tag catalogue from. Both are
 * edited as chips, so adding or removing one is a single, explicit action.
 */

import { createSignal, For, Show } from "solid-js";

import { Input } from "@/components/ui/input";
import { encodeNameList, joinTags, parseNameList, splitTags } from "@/lib/form-layout";

import type { ControlProps } from "./types";

export function LinkControl(props: ControlProps) {
  const target = () => {
    if (props.field.fieldtype === "Dynamic Link") {
      return props.field.options === null || props.field.options === ""
        ? "the DocType named by another field"
        : `the DocType in “${props.field.options}”`;
    }
    return props.field.options !== null && props.field.options.trim() !== ""
      ? props.field.options
      : "no target DocType declared";
  };
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <Input
        id={props.id}
        name={props.field.fieldname}
        type="text"
        autocomplete="off"
        spellcheck={false}
        readonly={props.readOnly}
        value={props.field.value.text}
        placeholder={props.field.placeholder ?? "Document name"}
        aria-invalid={props.field.error !== null}
        aria-required={props.required}
        aria-describedby={props.describedBy}
        onInput={(event) => props.onText(event.currentTarget.value)}
        onBlur={() => props.onBlur()}
      />
      <p class="text-xs text-muted-foreground">Links to {target()}. Type the document id.</p>
    </div>
  );
}

interface ChipsProps extends ControlProps {
  values: () => string[];
  onChange: (next: string[]) => void;
  placeholder: string;
}

function ChipEditor(props: ChipsProps) {
  const [draft, setDraft] = createSignal("");

  const add = () => {
    const name = draft().trim();
    if (name === "") {
      return;
    }
    const current = props.values();
    if (!current.includes(name)) {
      props.onChange([...current, name]);
    }
    setDraft("");
  };

  const remove = (name: string) => {
    props.onChange(props.values().filter((value) => value !== name));
  };

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <div
        class="flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-background px-2 py-1"
        role="group"
        aria-label={props.field.label || props.field.fieldname}
        aria-describedby={props.describedBy}
      >
        <For each={props.values()}>
          {(name) => (
            <span class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
              <span class="truncate">{name}</span>
              <Show when={!props.readOnly}>
                <button
                  type="button"
                  class="shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  aria-label={`Remove ${name}`}
                  onClick={() => remove(name)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </Show>
            </span>
          )}
        </For>
        <Show when={props.values().length === 0}>
          <span class="px-1 text-xs text-muted-foreground">None</span>
        </Show>
      </div>
      <Show when={!props.readOnly}>
        <div class="flex min-w-0 items-center gap-2">
          <Input
            id={props.id}
            type="text"
            autocomplete="off"
            spellcheck={false}
            value={draft()}
            placeholder={props.placeholder}
            aria-label={`Add to ${props.field.label || props.field.fieldname}`}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                add();
              }
            }}
          />
          <button
            type="button"
            class="ferris-button ferris-button--outline inline-flex h-9 shrink-0 items-center rounded-md border px-3 text-sm"
            disabled={draft().trim() === ""}
            onClick={add}
          >
            Add
          </button>
        </div>
      </Show>
    </div>
  );
}

export function MultiLinkControl(props: ControlProps) {
  return (
    <ChipEditor
      {...props}
      values={() => parseNameList(props.field.value.text)}
      onChange={(next) => props.onText(encodeNameList(next))}
      placeholder={props.field.placeholder ?? "Document name, then Enter"}
    />
  );
}

export function TagsControl(props: ControlProps) {
  return (
    <ChipEditor
      {...props}
      values={() => splitTags(props.field.value.text)}
      onChange={(next) => props.onText(joinTags(next))}
      placeholder="Add a tag, then Enter"
    />
  );
}
