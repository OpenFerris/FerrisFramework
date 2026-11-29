/**
 * The three fieldtypes that are not inputs: `HTML` (raw markup the server
 * authored), `Heading` (a section title) and `Button` (which invokes a
 * document method through the form context).
 *
 * None of them holds a value, so none of them writes: the shell skips their
 * label/error chrome (`NO_CAPTION`) and the control is the whole row.
 */

import { Button } from "@/components/ui/button";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

export function HtmlBlockControl(props: ControlProps) {
  return (
    <div
      id={props.id}
      class="text-sm text-foreground"
      innerHTML={props.field.options ?? ""}
      data-name="__HtmlBlockField"
    />
  );
}

export function HeadingControl(props: ControlProps) {
  return (
    <h3 id={props.id} class="pt-2 text-base font-semibold text-foreground">
      {props.field.label || props.field.fieldname}
    </h3>
  );
}

export function ButtonControl(props: ControlProps) {
  const method = (props.field.options ?? "").trim();
  const label = () => props.field.label || method || t("components.form.button.run");
  const disabled = () => props.ctx.isNew || props.ctx.name === "" || method === "";
  return (
    <Button
      id={props.id}
      variant="default"
      size="sm"
      disabled={disabled()}
      title={disabled() ? t("components.form.button.save_first") : undefined}
      onClick={() => props.ctx.invokeMethod(method, label())}
    >
      {label()}
    </Button>
  );
}
