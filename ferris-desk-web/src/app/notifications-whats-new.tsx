/**
 * The what's-new tab: what changed in this build, no backend needed.
 *
 * Catalogue keys, not text, so the same list renders in the negotiated locale.
 */

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Badge } from "@/components/ui/badge";

import { Icon } from "./icons";
import { st } from "./text";

export function WhatsNew(): JSX.Element {
  const notes: Array<[string, string]> = [
    ["desk.notifications.whats_new.panel_title", "desk.notifications.whats_new.panel_body"],
    ["desk.notifications.whats_new.doctypes_title", "desk.notifications.whats_new.doctypes_body"],
    ["desk.notifications.whats_new.settings_title", "desk.notifications.whats_new.settings_body"],
  ];

  return (
    <ul class="flex flex-col gap-3">
      <For each={notes}>
        {([title, body]) => (
          <li class="flex items-start gap-3 rounded-lg border border-border/60 p-3">
            <Icon name="star" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-sm font-medium">{st(title)}</span>
              <span class="text-xs text-muted-foreground">{st(body)}</span>
            </div>
            <Badge variant="secondary" size="sm">
              {st("desk.notifications.whats_new.badge")}
            </Badge>
          </li>
        )}
      </For>
    </ul>
  );
}
