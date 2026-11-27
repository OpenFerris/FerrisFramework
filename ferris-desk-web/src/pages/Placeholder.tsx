
/**
 * A Desk screen whose milestone has not landed yet.
 *
 * ADR 0003 forbids two things that are easy to do by accident: filling a
 * missing view with invented data, and letting the route fall through to a
 * silent 404. This component is the third option: it names the screen and says
 * it is not migrated, inside the normal chrome, so a link never lies about
 * where it went.
 *
 * Use it for kanban/calendar/gantt/tree/report/dashboard/settings/desktop/
 * layout/plugin-page until M4–M7 replace each one.
 */

import { Show } from "solid-js";

import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";
import { st } from "@/app/text";

export interface PlaceholderProps {
  /** The screen's name: `Kanban`, `Calendar`, `Settings`, … */
  view: string;
  /** The route's subject (a doctype, a document, a module), when it has one. */
  name?: string;
  /** Extra context: the module, the section, the opened board. */
  note?: string;
  /** The path that was opened, shown so the screen can be bookmarked and reported. */
  path?: string;
}

export default function Placeholder(props: PlaceholderProps) {
  return (
    <div class="flex h-full items-center justify-center p-4">
      <Empty
        class="w-full max-w-xl"
        data-name="DeskPlaceholder"
        data-view={props.view}
        aria-labelledby="desk-placeholder-title"
      >
        <EmptyTitle id="desk-placeholder-title">
          {props.view}
          <Show when={props.name !== undefined && props.name !== ""}>
            <span class="text-muted-foreground"> · {props.name}</span>
          </Show>
        </EmptyTitle>
        <EmptyDescription>{st("views.common.not_migrated")}</EmptyDescription>
        <Show when={props.note !== undefined && props.note !== ""}>
          <EmptyDescription class="text-xs">{props.note}</EmptyDescription>
        </Show>
        <Show when={props.path !== undefined && props.path !== ""}>
          <p class="text-xs text-muted-foreground">
            <code>{props.path}</code>
          </p>
        </Show>
      </Empty>
    </div>
  );
}
