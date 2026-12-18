
import { ariaBool } from "@/lib/aria";
/**
 * DocType-driven extras of the form sidebar: Actions and Connections.
 *
 * The two panels are the end-user half of the reference's *Actions and Links*
 * (`ferris-web/src/components/views/form/sidebar_extra.rs`) and they follow it
 * one for one:
 *
 * - every declared action goes through the shared runner with the form's
 *   surface, so confirm, parameters, the server call, refresh and the result
 *   policy are decided in one place;
 * - a widget action belongs to the form bar (`/plugins/{app}/widget/{name}`),
 *   never to this panel;
 * - Connections come from `GET /api/doctype/connections/{doctype}/{name}`; the
 *   server already applied the caller's read permission to every document in
 *   the payload.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { t } from "@/app/text";
import { actionLabel, type ConnectionGroup } from "@/lib/form-doctype";
import type {
  ActionRunner,
  ActionSurface,
  DeclaredAction,
} from "@/lib/action-model";

export interface DocTypeActionsProps {
  actions: readonly DeclaredAction[];
  /** The one runner every surface shares. */
  runner: ActionRunner;
  /** The open document: doctype, name, doc and rule facts. */
  surface: ActionSurface;
}

export function DocTypeActionsPanel(props: DocTypeActionsProps) {
  return (
    <Show when={props.actions.length > 0}>
      <section class="flex flex-col gap-2" aria-label={t("components.form.sidebar.actions")}>
        <h3 class="text-sm font-semibold">{t("components.form.sidebar.actions")}</h3>
        <For each={props.actions}>
          {(action) => {
            const busy = () => props.runner.isBusy(action.name);
            return (
              <Button
                variant="outline"
                size="sm"
                aria-busy={ariaBool(busy())}
                disabled={busy()}
                onClick={() => void props.runner.run(action, props.surface)}
              >
                {actionLabel(action)}
              </Button>
            );
          }}
        </For>
      </section>
    </Show>
  );
}

export interface ConnectionsPanelProps {
  connections: readonly ConnectionGroup[];
  error: string | null;
  /** `link_doctype` -> module segment, resolved from the effective metadata. */
  modules: Readonly<Record<string, string>>;
}

export function ConnectionsPanel(props: ConnectionsPanelProps) {
  const segment = (value: string) => encodeURIComponent(value.trim());
  const moduleOf = (linkDoctype: string): string => {
    const known = props.modules[linkDoctype];
    return known !== undefined && known.trim() !== "" ? known : linkDoctype;
  };

  return (
    <Show when={props.connections.length > 0 || props.error !== null}>
      <div class="h-px w-full shrink-0 bg-border" role="presentation" />
      <section class="flex flex-col gap-2" aria-label={t("components.form.sidebar.connections")}>
        <h3 class="text-sm font-semibold">{t("components.form.sidebar.connections")}</h3>
        <Show when={props.error}>
          {(message) => (
            <p class="text-xs break-words text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <For each={props.connections}>
          {(group) => {
            const heading = () =>
              group.group !== null && group.group.trim() !== ""
                ? group.group
                : group.linkDoctype;
            return (
              <div class="flex flex-col gap-1">
                <p class="text-xs text-muted-foreground">
                  {t("components.form.sidebar.connections_group", [
                    ["heading", heading()],
                    ["count", String(group.count)],
                  ])}
                </p>
                <For each={group.documents}>
                  {(document) => (
                    <a
                      class="truncate text-sm text-primary underline-offset-4 hover:underline"
                      href={`/desk/${segment(moduleOf(group.linkDoctype))}/${segment(group.linkDoctype)}/${segment(document.name)}`}
                    >
                      {document.title !== null && document.title !== ""
                        ? document.title
                        : document.name}
                    </a>
                  )}
                </For>
              </div>
            );
          }}
        </For>
      </section>
    </Show>
  );
}
