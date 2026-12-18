
import { boolAttr } from "@/lib/aria";
/**
 * One document on a kanban board.
 *
 * The card is a real drag source **and** a keyboard move: the chevrons in the
 * footer move it to the neighbouring column, which is the accessible equivalent
 * of a drop (the ARIA drag-and-drop attributes were deprecated, so the move is
 * described in text instead of `aria-grabbed` / `aria-dropeffect`). This is the
 * same pair of arrows `kanban_view/mod.rs` renders, so a board behaves the same
 * with a pointer, a keyboard or a touch screen. Nothing on the board requires a
 * drag: every move has a button.
 *
 * The title is a link to the document's form, so a card keeps the Desk's
 * "click opens the form" contract; dragging is the write. The list item is
 * named by the title plus its current column, and described by the move hint
 * (`views.kanban.move_card`) that the footer buttons act on.
 */


import { createUniqueId, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Icon } from "@/app/icons";
import { tOr } from "@/app/text";
import { stampAge } from "@/lib/list-format";
import { documentPath } from "@/lib/rows";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { workspaceDocumentRoute } from "@/lib/modules";

export interface KanbanCardDetail {
  label: string;
  value: string;
}

export interface KanbanCardProps {
  module: string;
  doctype: string;
  name: string;
  title: string;
  /** The column this card is in, as its heading reads it. */
  column: string;
  creation: string;
  details: KanbanCardDetail[];
  /** The column before/after this one, in board order; `null` at the edge. */
  prev: string | null;
  next: string | null;
  movable: boolean;
  /** A move of this card is in flight. */
  moving: boolean;
  /** A move of any card is in flight: the write is serialized on the board. */
  busy: boolean;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onMove: (name: string, target: string) => void;
}

function moveLabel(target: string): string {
  return tOr("views.kanban.move_to", "Move to {target}", [["target", target]]);
}

export function KanbanCard(props: KanbanCardProps) {
  const workspace = useWorkspaceRoute();
  const href = () =>
    workspace === null
      ? documentPath(props.module, props.doctype, props.name)
      : workspaceDocumentRoute(workspace.name, props.doctype, props.name);
  const created = () => stampAge(props.creation);
  const titleId = createUniqueId();
  const columnId = createUniqueId();
  const hintId = createUniqueId();

  return (
    <li
      class="flex flex-col gap-1 rounded-md bg-background p-2 transition-[opacity,box-shadow] duration-[var(--motion-base)] focus-within:ring-[3px] focus-within:ring-ring/50 motion-reduce:transition-none"
      draggable={boolAttr(props.movable && !props.busy)}
      aria-labelledby={`${titleId} ${columnId}`}
      aria-describedby={props.movable ? hintId : undefined}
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
        <a
          id={titleId}
          class="min-w-0 truncate text-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          href={href()}
          title={props.title}
          onMouseEnter={() => {
            if (props.name !== "") {
              void import("@/lib/prefetch").then((m) =>
                m.prefetchDocument(props.doctype, props.name, false),
              );
            }
          }}
        >
          {props.title}
        </a>
        <Show when={props.moving}>
          <span class="shrink-0 text-[11px] text-muted-foreground" role="status">
            {tOr("views.kanban.moving", "Moving…")}
          </span>
        </Show>
      </div>

      <Show when={props.movable}>
        <span id={hintId} class="sr-only">
          {tOr("views.kanban.move_card", "Move “{name}” to another column", [
            ["name", props.title],
          ])}
        </span>
      </Show>

      <span id={columnId} class="sr-only">
        {props.column}
      </span>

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

      <div class="mt-1 flex min-w-0 items-center justify-between gap-2">
        <span
          class="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
          title={created().exact}
        >
          <Icon name="calendar" class="size-3 shrink-0" />
          <span class="truncate">{created().age}</span>
          <span class="sr-only">
            {tOr("views.kanban.created", "Created {date}", [
              ["date", created().exact],
            ])}
          </span>
        </span>
        <Show when={props.movable && (props.prev !== null || props.next !== null)}>
          <div class="flex shrink-0 items-center gap-1">
            <Show when={props.prev !== null}>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={props.busy}
                aria-label={moveLabel(props.prev ?? "")}
                onClick={() => {
                  if (props.prev !== null) {
                    props.onMove(props.name, props.prev);
                  }
                }}
              >
                <Icon name="chevron-right" class="size-4 rotate-180" />
              </Button>
            </Show>
            <Show when={props.next !== null}>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={props.busy}
                aria-label={moveLabel(props.next ?? "")}
                onClick={() => {
                  if (props.next !== null) {
                    props.onMove(props.name, props.next);
                  }
                }}
              >
                <Icon name="chevron-right" class="size-4" />
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </li>
  );
}
