/**
 * A workspace's navigation as a grid of link cards.
 *
 * Shared by the `host.links` dashboard widget and the mobile "More" screen, so
 * a link's label, icon, external flag and grouped structure are painted once.
 */

import { For, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { safeHref, type WorkspaceItem } from "@/lib/modules";

export function WorkspaceLinkGrid(props: { items: WorkspaceItem[]; class?: string }) {
  return (
    <div
      class={`grid min-h-0 grid-cols-1 gap-1 overflow-auto p-0.5 sm:grid-cols-2 lg:grid-cols-3 ${props.class ?? ""}`}
    >
      <WorkspaceLinkList items={props.items} />
    </div>
  );
}

function WorkspaceLinkList(props: { items: WorkspaceItem[] }) {
  return (
    <For each={props.items}>
      {(item) =>
        item.kind === "group" ? (
          <section class="col-span-full flex flex-col gap-1">
            <h3 class="flex items-center gap-1 text-[0.7rem] font-medium text-muted-foreground">
              <Show when={item.icon}>
                <Icon name={item.icon ?? "folder"} class="size-3" />
              </Show>
              {item.label}
            </h3>
            <div class="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
              <WorkspaceLinkList items={item.children} />
            </div>
          </section>
        ) : (
          <WorkspaceLinkCard item={item} />
        )
      }
    </For>
  );
}

function WorkspaceLinkCard(props: { item: WorkspaceItem }) {
  const target = (): string | null =>
    props.item.kind === "url" ? safeHref(props.item.href ?? "") : props.item.route;
  const external = (): boolean => props.item.kind === "url" || props.item.open_in_new_tab;
  const label = (): string => props.item.label || props.item.doctype || "";

  return (
    <Show
      when={target()}
      fallback={
        <span class="flex min-w-0 items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground opacity-60">
          <Icon name={props.item.icon || "file"} class="size-3.5 shrink-0" />
          <span class="truncate">{label()}</span>
        </span>
      }
    >
      {(href) => (
        <a
          href={href()}
          target={external() ? "_blank" : undefined}
          rel={external() ? "noopener noreferrer" : undefined}
          class="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <Icon name={props.item.icon || "file"} class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{label()}</span>
          <Show when={external()}>
            <Icon name="external" class="size-3 shrink-0 text-muted-foreground" />
          </Show>
        </a>
      )}
    </Show>
  );
}
