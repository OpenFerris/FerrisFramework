/**
 * The `Barcode` fieldtype: the value in a text input and its rendering by the
 * vendored JsBarcode through `lib/form-vendors.ts`.
 *
 * The SVG stays in the DOM while the value is empty (and is hidden) so the
 * effect finds the node the moment a value appears. A value the chosen
 * symbology cannot express empties the SVG and reports it; the input keeps the
 * text.
 */

import { ariaBool } from "@/lib/aria";

import { createEffect, createSignal, onCleanup, Show } from "solid-js";

import { Input } from "@/components/ui/input";
import { barcodeFormat } from "@/lib/form-barcode";
import { loadJsBarcode } from "@/lib/form-vendors";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

export function BarcodeControl(props: ControlProps) {
  const format = () => barcodeFormat(props.field.options);
  let svg: SVGSVGElement | undefined;
  let disposed = false;
  let renderToken = 0;
  const [failed, setFailed] = createSignal(false);

  createEffect(
    () => [props.field.value.text, format()] as const,
    ([value]) => {
      const token = ++renderToken;
      const symbology = format();
      const node = svg;
      if (node === undefined) {
        return;
      }
      // A stale barcode must not survive a value the format cannot express.
      node.innerHTML = "";
      if (value.trim() === "") {
        return;
      }
      void (async () => {
        const render = await loadJsBarcode();
        if (disposed || node !== svg || token !== renderToken) {
          return;
        }
        if (render === null) {
          setFailed(true);
          return;
        }
        setFailed(false);
        try {
          render(node, value, {
            format: symbology,
            displayValue: true,
            lineColor: "currentColor",
            background: "transparent",
            height: 64,
            margin: 4,
            fontSize: 12,
          });
        } catch (error) {
          // Wrong characters for the chosen format (letters in an EAN, say) make
          // JsBarcode throw: the input above still holds the value.
          console.error("ferris: the barcode value does not fit the chosen format", error);
        }
      })();
    },
  );

  onCleanup(() => {
    disposed = true;
  });

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__BarcodeField">
      <Input
        id={props.id}
        type="text"
        autocomplete="off"
        spellcheck={false}
        readonly={props.readOnly}
        value={props.field.value.text}
        placeholder={props.field.placeholder ?? ""}
        aria-invalid={ariaBool(props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        onInput={(event) => props.onText(event.currentTarget.value)}
        onBlur={() => props.onBlur()}
      />
      {/* Always in the DOM (hidden while empty) so the effect finds the SVG
          the moment a value appears, exactly like the reference. */}
      <div
        class={["flex justify-center rounded-md border bg-background p-3", { hidden: props.field.value.text.trim() === "" }]}
      >
        <svg
          ref={(node) => (svg = node)}
          id={`${props.id}-barcode`}
          class="h-16 w-full max-w-sm text-foreground"
          aria-hidden="true"
        />
      </div>
      <Show when={failed() && props.field.value.text.trim() !== ""}>
        <p class="text-xs text-muted-foreground">
          {t("components.form.field.barcode_unavailable")}
        </p>
      </Show>
    </div>
  );
}
