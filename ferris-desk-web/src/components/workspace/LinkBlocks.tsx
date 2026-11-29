/**
 * `Workspace Shortcut` and `Workspace Link` rows.
 *
 * A shortcut names its discriminant in `type` (`DocType`, `Report`, `Page`,
 * `Dashboard`, `URL`); a link names it in `link_type`. Both resolve through
 * `blockHref`, which mirrors the server's convention: a non-DocType target is
 * a Desk route when it already starts with `/`, otherwise the Desk's own
 * route for that kind. A row with no usable target is painted as disabled
 * rather than dropped, so the page says the block is misconfigured.
 */

import { Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import type { DeskModule, WorkspaceBlock } from "@/app/types";
import { blockHref } from "@/lib/workspaces";

/* -------------------------------------------------------------------------- */
/* Shortcuts and links                                                        */
/* -------------------------------------------------------------------------- */

export function ShortcutTile(props: { page: DeskModule; block: WorkspaceBlock }) {
  const label = (): string =>
    props.block.label !== "" ? props.block.label : (props.block.link_to ?? props.block.url ?? "");
  const link = () => blockHref(props.page, props.block, "shortcut");
  const icon = (): string => props.block.icon || "file";
  const tileClass =
    "flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

  return (
    <Show
      when={link()}
      fallback={
        <div aria-disabled="true" class={`${tileClass} opacity-60`} title={t("desk.workspace.unconfigured")}>
          <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon name={icon()} class="size-4" />
          </span>
          <span class="min-w-0 flex-1 truncate">{label()}</span>
        </div>
      }
    >
      {(target) => (
        <a
          href={target().href}
          class={tileClass}
          target={target().external ? "_blank" : undefined}
          rel={target().external ? "noopener noreferrer" : undefined}
          aria-label={
            target().external
              ? t("desk.workspace.opens_new_tab", [["label", label()]])
              : undefined
          }
        >
          <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon name={icon()} class="size-4" />
          </span>
          <span class="min-w-0 flex-1 truncate">{label()}</span>
          <Show when={target().external}>
            <Icon name="external" class="size-3.5 shrink-0 text-muted-foreground" />
          </Show>
        </a>
      )}
    </Show>
  );
}

export function LinkRow(props: { page: DeskModule; block: WorkspaceBlock }) {
  const label = (): string =>
    props.block.label !== "" ? props.block.label : (props.block.link_to ?? "");
  const link = () => blockHref(props.page, props.block, "link");
  const rowClass =
    "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

  return (
    <Show
      when={link()}
      fallback={
        <span aria-disabled="true" class={`${rowClass} opacity-60`}>
          <Icon name={props.block.icon || "file"} class="size-4 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{label()}</span>
        </span>
      }
    >
      {(target) => (
        <a
          href={target().href}
          class={rowClass}
          target={target().external ? "_blank" : undefined}
          rel={target().external ? "noopener noreferrer" : undefined}
          aria-label={
            target().external
              ? t("desk.workspace.opens_new_tab", [["label", label()]])
              : undefined
          }
        >
          <Icon name={props.block.icon || "file"} class="size-4 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{label()}</span>
          <Show when={target().external}>
            <Icon name="external" class="size-3.5 shrink-0 text-muted-foreground" />
          </Show>
        </a>
      )}
    </Show>
  );
}
