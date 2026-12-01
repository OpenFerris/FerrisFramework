
import { ariaBool } from "@/lib/aria";
/**
 * DocType-driven extras of the form sidebar: Actions and Connections.
 *
 * The two panels are the end-user half of the reference's *Actions and Links*
 * (`ferris-web/src/components/views/form/sidebar_extra.rs`) and they follow it
 * one for one:
 *
 * - a `Route` action is a real link; a `Server Action` calls the whitelisted
 *   method with Frappe's `kwargs` shape (`doctype`, `docname`, `doc`), reports
 *   the server's error instead of swallowing it, and reloads the form after a
 *   success so any write the method performed is visible;
 * - a hidden action is never drawn;
 * - Connections come from `GET /api/doctype/connections/{doctype}/{name}`; the
 *   server already applied the caller's read permission to every document in
 *   the payload.
 */

import { createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { apiRequest, errorText } from "@/lib/effects";
import { t } from "@/app/text";
import { exportPayload } from "@/lib/form-layout";
import {
  actionKind,
  actionLabel,
  type ConnectionGroup,
  type DocTypeAction,
} from "@/lib/form-doctype";
import type { FieldState } from "@/types/bridge";

export interface DocTypeActionsProps {
  actions: readonly DocTypeAction[];
  doctype: string;
  name: string;
  fields: readonly FieldState[];
  onReload: () => void;
}

export function DocTypeActionsPanel(props: DocTypeActionsProps) {
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const canRun = () => props.name.trim() !== "";

  const routeHref = (action: DocTypeAction): string | null => {
    const kind = actionKind(action);
    return kind?.kind === "route" ? kind.href : null;
  };

  const methodFor = (action: DocTypeAction): string | null => {
    const kind = actionKind(action);
    return kind?.kind === "method" ? kind.name : null;
  };

  const run = async (action: DocTypeAction, method: string) => {
    if (busy() || !canRun()) {
      return;
    }
    setBusy(true);
    setNotice(null);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/method/${encodeURIComponent(method)}`,
      body: {
        doctype: props.doctype,
        docname: props.name,
        doc: exportPayload(props.fields),
      },
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(
        errorText(
          outcome,
          t("components.form.action.failed_generic", [["label", actionLabel(action)]]),
        ),
      );
      return;
    }
    setNotice(t("components.form.action.ran", [["label", actionLabel(action)]]));
    props.onReload();
  };

  return (
    <Show when={props.actions.length > 0}>
      <section class="flex flex-col gap-2" aria-label={t("components.form.sidebar.actions")}>
        <h3 class="text-sm font-semibold">{t("components.form.sidebar.actions")}</h3>
        <For each={props.actions}>
          {(action) => (
            <Show
              when={routeHref(action)}
              fallback={
                <Button
                  variant="outline"
                  size="sm"
                  aria-busy={ariaBool(busy())}
                  disabled={busy() || !canRun() || methodFor(action) === null}
                  onClick={() => {
                    const method = methodFor(action);
                    if (method !== null) {
                      void run(action, method);
                    }
                  }}
                >
                  {actionLabel(action)}
                </Button>
              }
            >
              {(href) => (
                <a
                  class="truncate text-sm text-primary underline-offset-4 hover:underline"
                  href={href()}
                >
                  {actionLabel(action)}
                </a>
              )}
            </Show>
          )}
        </For>
        <Show when={error()}>
          {(message) => (
            <p class="text-xs break-words text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <Show when={notice()}>
          {(message) => <p class="text-xs text-muted-foreground">{message()}</p>}
        </Show>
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
