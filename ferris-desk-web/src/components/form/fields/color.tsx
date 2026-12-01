/**
 * The `Color` fieldtype: a native picker beside the raw value.
 *
 * The picker is only a shortcut — the text input is the value the document
 * stores, so a colour written as `rgb()` or a name stays editable even though
 * the swatch falls back to black until it matches `#rrggbb`.
 */

import { ariaBool } from "@/lib/aria";

import { Input } from "@/components/ui/input";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

export function ColorControl(props: ControlProps) {
  return (
    <div class="flex min-w-0 items-center gap-2">
      <input
        id={props.id}
        type="color"
        class="h-9 w-14 shrink-0 cursor-pointer rounded-md border bg-background p-1 disabled:cursor-not-allowed disabled:opacity-50"
        value={/^#[0-9a-fA-F]{6}$/.test(props.field.value.text) ? props.field.value.text : "#000000"}
        disabled={props.readOnly}
        aria-label={t("components.form.field.color_aria", [
          ["label", props.field.label || props.field.fieldname],
        ])}
        onInput={(event) => props.onText(event.currentTarget.value)}
      />
      <Input
        type="text"
        class="font-mono text-xs"
        value={props.field.value.text}
        readonly={props.readOnly}
        placeholder={t("components.form.field.color_placeholder")}
        aria-label={t("components.form.field.value_aria", [
          ["label", props.field.label || props.field.fieldname],
        ])}
        aria-invalid={ariaBool(props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        onInput={(event) => props.onText(event.currentTarget.value)}
        onBlur={() => props.onBlur()}
      />
    </div>
  );
}
