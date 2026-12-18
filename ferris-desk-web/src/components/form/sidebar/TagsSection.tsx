/**
 * The sidebar's Tags section: chips for the document's own `tags` field.
 *
 * Tags are not an engagement endpoint; every change goes through the ordinary
 * form command (`onSetField("tags", …)`) as the field would.
 */

import { For, Show } from "solid-js";

import { t } from "@/app/text";
import { DocPicker } from "../DocPicker";
import { FormIcon } from "../FormIcon";
import { SidebarRow } from "./SidebarRow";

export interface TagsSectionProps {
  entries: readonly string[];
  open: boolean;
  readOnly: boolean;
  onToggle: () => void;
  onChange: (tags: string[]) => void;
  onRemove: (tag: string) => void;
}

export function TagsSection(props: TagsSectionProps) {
  return (
    <section class="flex flex-col gap-2">
      <SidebarRow
        icon="tag"
        label={t("components.form.sidebar.tags")}
        ariaLabel={t("components.form.sidebar.add_tag")}
        onAdd={() => props.onToggle()}
      />
      <Show when={props.entries.length > 0}>
        <div class="flex flex-wrap gap-1">
          <For each={props.entries}>
            {(tag) => (
              <span class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                <span class="truncate">{tag}</span>
                <Show when={!props.readOnly}>
                  <button
                    type="button"
                    class="shrink-0 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    aria-label={t("components.form.sidebar.remove_tag", [["tag", tag]])}
                    onClick={() => props.onRemove(tag)}
                  >
                    <FormIcon name="x" class="size-3" />
                  </button>
                </Show>
              </span>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.open}>
        <div class="flex items-center gap-2">
          <DocPicker
            id="sidebar-tags"
            target="Tag"
            values={props.entries}
            mode="multiple"
            placeholder={t("components.form.field.tags_placeholder")}
            readOnly={props.readOnly}
            allowFreeText
            showChips={false}
            autofocus
            onChange={(next) => props.onChange(next)}
          />
        </div>
      </Show>
    </section>
  );
}
