/**
 * The three fieldtypes that are not inputs: `HTML` (raw markup the server
 * authored), `Heading` (a section title) and `Button` (which runs the declared
 * `DocType Action` its `options` names).
 *
 * None of them holds a value, so none of them writes: the shell skips their
 * label/error chrome (`NO_CAPTION`) and the control is the whole row.
 */

import { Show } from "solid-js";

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
  // `options` is the `DocType Action` row name, never a bare method. A row the
  // metadata does not declare, or one the current document may not run right
  // now, paints nothing: a static "Button" row has no other purpose.
  const name = (props.field.options ?? "").trim();
  const available = () => name !== "" && props.ctx.canRunAction(name);
  const label = () => props.field.label || name || t("components.form.button.run");
  return (
    <Show when={available()}>
      <Button
        id={props.id}
        variant="default"
        size="sm"
        onClick={() => props.ctx.runAction(name)}
      >
        {label()}
      </Button>
    </Show>
  );
}
