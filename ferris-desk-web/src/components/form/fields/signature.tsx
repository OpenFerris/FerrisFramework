/**
 * The `Signature` fieldtype: a canvas the value round-trips through as a
 * `data:image/png` URL.
 *
 * The canvas is the view; the document keeps the PNG. A stored value is painted
 * back unless the pointer is mid-stroke, and releasing the pointer writes the
 * full canvas so the parent never sees a half-drawn image.
 */

import { createEffect, Show } from "solid-js";

import { Button } from "@/components/ui/button";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

const CANVAS_WIDTH = 600;
const CANVAS_HEIGHT = 240;

export function SignatureControl(props: ControlProps) {
  let canvas: HTMLCanvasElement | undefined;
  let drawing = false;
  let lastPoint: { x: number; y: number } | null = null;
  let painted = "";

  const context = (): CanvasRenderingContext2D | null => {
    if (canvas === undefined) {
      return null;
    }
    return canvas.getContext("2d");
  };

  const paint = (data: string) => {
    const node = canvas;
    const ctx = context();
    if (node === undefined || ctx === null) {
      return;
    }
    ctx.clearRect(0, 0, node.width, node.height);
    if (data.trim() === "") {
      painted = "";
      return;
    }
    const image = new Image();
    image.onload = () => {
      ctx.clearRect(0, 0, node.width, node.height);
      ctx.drawImage(image, 0, 0, node.width, node.height);
    };
    image.src = data;
    painted = data;
  };

  createEffect(
    () => props.field.value.text,
    (value) => {
      if (!drawing && value !== painted) {
        paint(value);
      }
    },
  );

  const point = (event: PointerEvent) => {
    const node = canvas;
    if (node === undefined) {
      return { x: 0, y: 0 };
    }
    const box = node.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / Math.max(1, box.width)) * node.width,
      y: ((event.clientY - box.top) / Math.max(1, box.height)) * node.height,
    };
  };

  const begin = (event: PointerEvent) => {
    if (props.readOnly) {
      return;
    }
    drawing = true;
    lastPoint = point(event);
    canvas?.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent) => {
    if (!drawing || lastPoint === null) {
      return;
    }
    const ctx = context();
    if (ctx === null || canvas === undefined) {
      return;
    }
    const next = point(event);
    ctx.strokeStyle = getComputedStyle(canvas).color;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lastPoint.x, lastPoint.y);
    ctx.lineTo(next.x, next.y);
    ctx.stroke();
    lastPoint = next;
  };

  const end = () => {
    if (!drawing) {
      return;
    }
    drawing = false;
    lastPoint = null;
    const data = canvas?.toDataURL("image/png") ?? "";
    painted = data;
    props.onText(data);
    props.onBlur();
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__SignatureField">
      <canvas
        ref={(node) => (canvas = node)}
        id={props.id}
        width={CANVAS_WIDTH}
        height={CANVAS_HEIGHT}
        class={[
          "h-40 w-full touch-none rounded-md border bg-background",
          { "pointer-events-none": props.readOnly },
        ]}
        role="img"
        aria-label={t("components.form.field.signature_aria", [
          ["label", props.field.label || props.field.fieldname],
        ])}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
      <div class="flex items-center gap-2">
        <Show when={!props.readOnly}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const ctx = context();
              if (canvas !== undefined) {
                ctx?.clearRect(0, 0, canvas.width, canvas.height);
              }
              painted = "";
              props.onText("");
            }}
          >
            {t("components.form.field.clear")}
          </Button>
        </Show>
        <Show when={props.field.value.text.trim() !== ""}>
          <span class="text-xs text-muted-foreground">{t("components.form.field.signature_saved")}</span>
        </Show>
      </div>
    </div>
  );
}
