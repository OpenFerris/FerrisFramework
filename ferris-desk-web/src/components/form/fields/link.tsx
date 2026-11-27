
import { ariaBool } from "@/lib/aria";
/**
 * `Link`, `Dynamic Link`, `Table MultiSelect` and the standard `tags` field.
 *
 * All four are thin adapters over `DocPicker` (`../DocPicker`), the universal
 * document picker: the debounce, the accessible listbox, the keyboard cursor
 * and the labels live there once. This module only translates the field's wire
 * shape — one name for `Link`, a JSON array of names for `Table MultiSelect`,
 * the comma-separated catalogue string for `tags` — into the picker's
 * `string[]` and back.
 *
 * A `Dynamic Link` reads its target from the field the metadata names; when
 * that field is empty the picker searches nothing and the input stays usable as
 * typed text, which is the reference's raw-name fallback.
 */

import { DocPicker } from "../DocPicker";
import { t } from "@/app/text";
import { encodeNameList, joinTags, parseNameList, splitTags } from "@/lib/form-layout";

import type { ControlProps } from "./types";

function targetOf(props: ControlProps): string {
  if (props.field.fieldtype === "Dynamic Link") {
    return props.field.options === null
      ? ""
      : props.ctx.fieldText(props.field.options).trim();
  }
  return (props.field.options ?? "").trim();
}

export function LinkControl(props: ControlProps) {
  const target = () => targetOf(props);
  const values = () => {
    const text = props.field.value.text.trim();
    return text === "" ? [] : [text];
  };
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <DocPicker
        id={props.id}
        target={target()}
        values={values()}
        mode="single"
        placeholder={props.field.placeholder ?? t("components.form.field.document_placeholder")}
        readOnly={props.readOnly}
        allowFreeText
        aria-invalid={ariaBool(props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        aria-describedby={props.describedBy}
        onChange={(next) => props.onText(next[0] ?? "")}
        onSelect={() => props.onBlur()}
      />
      <p class="text-xs text-muted-foreground">
        {target() === ""
          ? t("components.form.field.link_unresolved")
          : t("components.form.field.link_target", [["doctype", target()]])}
      </p>
    </div>
  );
}

export function MultiLinkControl(props: ControlProps) {
  return (
    <DocPicker
      id={props.id}
      target={(props.field.options ?? "").trim()}
      values={parseNameList(props.field.value.text)}
      mode="multiple"
      placeholder={props.field.placeholder ?? t("components.form.field.search_document")}
      readOnly={props.readOnly}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onChange={(next) => props.onText(encodeNameList(next))}
      onSelect={() => props.onBlur()}
    />
  );
}

export function TagsControl(props: ControlProps) {
  return (
    <DocPicker
      id={props.id}
      target="Tag"
      values={splitTags(props.field.value.text)}
      mode="multiple"
      placeholder={props.field.placeholder ?? t("components.form.field.tags_placeholder")}
      readOnly={props.readOnly}
      allowFreeText
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onChange={(next) => props.onText(joinTags(next))}
      onSelect={() => props.onBlur()}
    />
  );
}
