/**
 * The administrator preview of a `Web Page`/`Web Form` document.
 *
 * The dialog shows the configuration the server applies — the resolved form
 * (route, flags, inputs and unsupported uploads) or the page's route and
 * publication state — never a fake render of the public site. It lives beside
 * `FormTopBar` so the bar component stays a dispatcher and the preview has one
 * owner.
 */

import { createMemo, For, Match, Switch } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Notice, PageLoading } from "@/components/ui/page";
import type { WebsiteFormConfig } from "@/lib/website";

export type WebPreviewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "form"; value: WebsiteFormConfig }
  | { kind: "page"; route: string; published: boolean };

export interface WebPreviewDialogProps {
  open: boolean;
  /** A `Web Page` uses the page projection; a `Web Form` the resolved form. */
  page: boolean;
  state: WebPreviewState;
  onClose: () => void;
}

export function WebPreviewDialog(props: WebPreviewDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={
        props.page
          ? t("desk.website.preview_page_title")
          : t("desk.website.preview_title")
      }
      description={
        props.page
          ? t("desk.website.preview_page_description")
          : t("desk.website.preview_description")
      }
      onClose={() => props.onClose()}
      footer={
        <Button variant="outline" onClick={() => props.onClose()}>
          {t("common.close")}
        </Button>
      }
    >
      <PreviewBody state={props.state} />
    </Dialog>
  );
}

/** The resolved configuration, never a fake render of the page. */
function PreviewBody(props: { state: WebPreviewState }) {
  const error = createMemo(() => {
    const state = props.state;
    return state.kind === "error" ? state.message : null;
  });
  const form = createMemo(() => {
    const state = props.state;
    return state.kind === "form" ? state.value : null;
  });
  const page = createMemo(() => {
    const state = props.state;
    return state.kind === "page" ? state : null;
  });
  return (
    <Switch>
      <Match when={props.state.kind === "loading"}>
        <PageLoading lines={3} label={t("desk.website.preview_loading")} />
      </Match>
      <Match when={error()}>
        {(message) => <Notice message={message()} />}
      </Match>
      <Match when={page()}>
        {(current) => (
          <div class="flex flex-col gap-4">
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt class="text-muted-foreground">{t("desk.website.preview_route")}</dt>
              <dd class="break-all">{current().route === "" ? "—" : current().route}</dd>
              <dt class="text-muted-foreground">{t("desk.website.preview_flags")}</dt>
              <dd>
                {current().published
                  ? t("desk.website.published")
                  : t("desk.website.draft")}
              </dd>
            </dl>
            <Notice tone="muted" message={t("desk.website.preview_page_note")} />
          </div>
        )}
      </Match>
      <Match when={form()}>
        {(config) => (
          <div class="flex flex-col gap-4">
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt class="text-muted-foreground">{t("desk.website.preview_route")}</dt>
              <dd class="break-all">{config().route === "" ? "—" : config().route}</dd>
              <dt class="text-muted-foreground">{t("desk.website.preview_doctype")}</dt>
              <dd class="break-words">{config().doctype}</dd>
              <dt class="text-muted-foreground">{t("desk.website.preview_flags")}</dt>
              <dd class="flex flex-wrap gap-1.5">
                <span>
                  {config().published
                    ? t("desk.website.published")
                    : t("desk.website.draft")}
                </span>
                {config().requireLogin ? <span>· {t("desk.website.flag_login")}</span> : null}
                {config().allowGuest ? <span>· {t("desk.website.flag_guest")}</span> : null}
                {config().allowMultiple ? (
                  <span>· {t("desk.website.flag_multiple")}</span>
                ) : null}
                {config().allowEdit ? <span>· {t("desk.website.flag_edit")}</span> : null}
                {config().showList ? <span>· {t("desk.website.flag_list")}</span> : null}
              </dd>
            </dl>

            <div class="flex flex-col gap-1.5">
              <h3 class="text-sm font-medium">{t("desk.website.preview_fields")}</h3>
              <ul class="flex flex-col divide-y divide-border rounded-lg border border-border">
                <For each={config().fields}>
                  {(field) => (
                    <li class="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2 text-sm">
                      <span class="font-medium">{field.label}</span>
                      <span class="text-xs text-muted-foreground">
                        {field.fieldtype}
                        {field.reqd ? ` · ${t("desk.website.preview_required")}` : ""}
                        {field.supported
                          ? ""
                          : ` · ${t("desk.website.preview_unsupported_field")}`}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </div>

            {config().unsupported.length > 0 ? (
              <Notice
                tone="warning"
                title={t("desk.website.preview_unsupported")}
                message={config().unsupported.join(", ")}
              />
            ) : null}
          </div>
        )}
      </Match>
    </Switch>
  );
}
