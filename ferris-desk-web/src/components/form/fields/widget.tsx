/**
 * The `Widget` fieldtype: a reserved slot for an extension host.
 *
 * The native Desk does not render app widgets inside a form (ADR 0007), so the
 * control names the reference the metadata declares and points at the
 * extension surface; it never loads third-party code.
 */

import { Show } from "solid-js";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

export function WidgetControl(props: ControlProps) {
  const reference = () => (props.field.options ?? "").trim();
  return (
    <div
      id={props.id}
      class="flex min-h-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-muted/40 px-3 py-4 text-center"
      role="note"
      aria-label={t("components.form.widget.placeholder")}
    >
      <p class="text-sm font-medium text-foreground">
        {props.field.label || t("components.form.widget.label")}
        <Show when={reference() !== ""}>
          <span class="text-muted-foreground"> · {reference()}</span>
        </Show>
      </p>
      <p class="text-xs text-muted-foreground">
        {t("components.form.widget.extension_host")}
      </p>
    </div>
  );
}
