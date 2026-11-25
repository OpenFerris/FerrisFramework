/**
 * One document on a kanban board.
 *
 * The card is a real drag source **and** a keyboard move: the `select` in the
 * footer changes the grouping field without a pointer, which is the accessible
 * equivalent of a drop (`aria-grabbed` / `aria-dropeffect` describe the drag to
 * assistive technology, but a screen reader cannot drag).
 *
 * The title is a link to the document's form, so a card keeps the Desk's
 * "click opens the form" contract; dragging is the write.
 */

import { A } from "@solidjs/router";
import { For, Show } from "solid-js";

import { Select } from "@/components/ui/input";
import { tOr } from "@/app/text";
import { columnLabel } from "@/lib/collection-kanban";
import { documentPath } from "@/lib/rows";

export interface KanbanCardDetail {
  label: string;
  value: string;
}

export interface KanbanCardProps {
  module: string;
  doctype: string;
  name: string;
  title: string;
  creation: string;
  details: KanbanCardDetail[];
  targets: string[];
  movable: boolean;
  moving: boolean;
  grabbed: boolean;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onMove: (name: string, target: string) => void;
}

export function KanbanCard(props: KanbanCardProps) {
  const href = () => documentPath(props.module, props.doctype, props.name);

  return (
    <li
      class="flex flex-col gap-1 rounded-md border border-border bg-card p-2 text-card-foreground shadow-xs transition-[opacity,box-shadow] duration-150 hover:shadow-sm focus-within:ring-[3px] focus-within:ring-ring/50 motion-reduce:transition-none"
      draggable={props.movable && !props.moving}
      aria-grabbed={props.movable ? props.grabbed : undefined}
      data-document={props.name}
      onDragStart={(event) => {
        if (!props.movable) {
          event.preventDefault();
          return;
        }
        event.dataTransfer?.setData("text/plain", props.name);
        if (event.dataTransfer !== null) {
          event.dataTransfer.effectAllowed = "move";
        }
        props.onDragStart(props.name);
      }}
      onDragEnd={() => props.onDragEnd()}
    >
      <div class="flex min-w-0 items-start justify-between gap-2">
        <A
          class="min-w-0 truncate text-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          href={href()}
          title={props.title}
        >
          {props.title}
        </A>
        <Show when={props.moving}>
          <span class="shrink-0 text-[11px] text-muted-foreground" role="status">
            {tOr("views.kanban.moving", "Moving…")}
          </span>
        </Show>
      </div>

      <Show when={props.details.length > 0}>
        <dl class="flex min-w-0 flex-col gap-0.5">
          <For each={props.details}>
            {(detail) => (
              <div class="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                <dt class="shrink-0 text-muted-foreground">{detail.label}</dt>
                <dd class="min-w-0 truncate text-foreground">{detail.value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>

      <div class="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span class="min-w-0 truncate text-xs text-muted-foreground">{props.creation}</span>
        <Show when={props.movable && props.targets.length > 0}>
          <div class="w-32 min-w-0" onDragStart={(event) => event.stopPropagation()}>
            <Select
              class="h-7 py-0 text-xs max-md:h-9"
              value=""
              disabled={props.moving}
              aria-label={tOr("views.kanban.move_card", "Move “{name}” to another column", [
                ["name", props.title],
              ])}
              onChange={(event) => {
                const target = event.currentTarget.value;
                event.currentTarget.value = "";
                if (target !== "") {
                  props.onMove(props.name, target);
                }
              }}
            >
              <option value="">{tOr("views.kanban.move_menu", "Move to…")}</option>
              <For each={props.targets}>
                {(target) => <option value={target}>{columnLabel(target)}</option>}
              </For>
            </Select>
          </div>
        </Show>
      </div>
    </li>
  );
}
