/**
 * The remaining fieldtypes: colour, geolocation, signature, barcode, files,
 * the gallery, and the three that are not inputs at all (`HTML`, `Button`,
 * `Widget`) plus `Heading`.
 *
 * The pieces that need a vendor library in the Leptos build are honest
 * dependency-free slices: the geolocation field is a lat/long pair until
 * Leaflet arrives, the barcode is a value plus a clearly-labelled placeholder
 * strip until JsBarcode does, and the gallery/sidebar upload through the same
 * `/api/files` + `/api/engagement` endpoints with the binary helper from
 * `lib/files.ts`.
 */

import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { apiGet, apiRequest, errorText, type FetchOutcome } from "@/lib/effects";
import { displayFileUrl, fileUrl, splitFileUrl, uploadFile } from "@/lib/files";
import { formatLatLon, parseLatLon } from "@/lib/form-layout";

import { parseAttachments, type Attachment } from "../api-types";
import type { ControlProps } from "./types";

function okBody(outcome: FetchOutcome): unknown {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300 ? outcome.body : null;
}

/* -------------------------------------------------------------------------- */
/* Colour                                                                     */
/* -------------------------------------------------------------------------- */

export function ColorControl(props: ControlProps) {
  return (
    <div class="flex min-w-0 items-center gap-2">
      <input
        id={props.id}
        type="color"
        class="h-9 w-14 shrink-0 cursor-pointer rounded-md border bg-background p-1 disabled:cursor-not-allowed disabled:opacity-50"
        value={/^#[0-9a-fA-F]{6}$/.test(props.field.value.text) ? props.field.value.text : "#000000"}
        disabled={props.readOnly}
        aria-label={`${props.field.label || props.field.fieldname} colour picker`}
        onInput={(event) => props.onText(event.currentTarget.value)}
      />
      <Input
        type="text"
        class="font-mono text-xs"
        value={props.field.value.text}
        readonly={props.readOnly}
        placeholder="#rrggbb"
        aria-label={`${props.field.label || props.field.fieldname} value`}
        aria-invalid={props.field.error !== null}
        aria-required={props.required}
        onInput={(event) => props.onText(event.currentTarget.value)}
        onBlur={() => props.onBlur()}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Geolocation                                                               */
/* -------------------------------------------------------------------------- */

export function GeolocationControl(props: ControlProps) {
  const parsed = () => parseLatLon(props.field.value.text);
  const [lat, setLat] = createSignal("");
  const [lon, setLon] = createSignal("");

  // A stored value (a document load, a reload) seeds the pair. Unparseable
  // text — a GeoJSON FeatureCollection from the old Desk — stays visible in the
  // raw editor below instead of being silently discarded.
  createEffect(() => {
    const value = props.field.value.text;
    const point = parsed();
    if (point !== null) {
      setLat(String(point.lat));
      setLon(String(point.lon));
    } else if (value.trim() === "") {
      setLat("");
      setLon("");
    }
  });

  const raw = () => props.field.value.text.trim() !== "" && parsed() === null;
  const commit = () => props.onText(formatLatLon(lat(), lon()));

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__GeolocationField">
      <div class="flex h-32 items-center justify-center rounded-md border border-dashed bg-muted/40 px-4 text-center text-xs text-muted-foreground">
        Map widget pending: the Leaflet map arrives with the extension host. Edit the
        coordinate pair below.
      </div>
      <Show
        when={!raw()}
        fallback={
          <Textarea
            id={props.id}
            code
            rows={4}
            value={props.field.value.text}
            readonly={props.readOnly}
            aria-label={`${props.field.label || props.field.fieldname} GeoJSON`}
            aria-describedby={props.describedBy}
            onInput={(event) => props.onText(event.currentTarget.value)}
            onBlur={() => props.onBlur()}
          />
        }
      >
        <div class="flex min-w-0 flex-col gap-2 sm:flex-row">
          <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Latitude
            <Input
              id={props.id}
              type="text"
              inputmode="decimal"
              value={lat()}
              readonly={props.readOnly}
              placeholder="41.3874"
              aria-invalid={props.field.error !== null}
              aria-required={props.required}
              onInput={(event) => setLat(event.currentTarget.value)}
              onBlur={commit}
            />
          </label>
          <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Longitude
            <Input
              type="text"
              inputmode="decimal"
              value={lon()}
              readonly={props.readOnly}
              placeholder="2.1686"
              onInput={(event) => setLon(event.currentTarget.value)}
              onBlur={commit}
            />
          </label>
        </div>
      </Show>
      <Show when={!props.readOnly}>
        <div class="flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => {
            setLat("");
            setLon("");
            props.onText("");
          }}>
            Clear
          </Button>
        </div>
      </Show>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Signature                                                                  */
/* -------------------------------------------------------------------------- */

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

  createEffect(() => {
    const value = props.field.value.text;
    if (!drawing && value !== painted) {
      paint(value);
    }
  });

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
        class="h-40 w-full touch-none rounded-md border bg-background"
        class:pointer-events-none={props.readOnly}
        role="img"
        aria-label={`${props.field.label || props.field.fieldname} signature`}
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
            Clear
          </Button>
        </Show>
        <Show when={props.field.value.text.trim() !== ""}>
          <span class="text-xs text-muted-foreground">Signature saved</span>
        </Show>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Barcode                                                                    */
/* -------------------------------------------------------------------------- */

export function BarcodeControl(props: ControlProps) {
  const bars = () => {
    const out: number[] = [];
    for (const character of props.field.value.text.slice(0, 48)) {
      const code = character.codePointAt(0) ?? 0;
      for (let bit = 0; bit < 8; bit += 1) {
        out.push((code >> bit) & 1);
      }
      out.push(0);
    }
    return out;
  };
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
        aria-invalid={props.field.error !== null}
        aria-required={props.required}
        onInput={(event) => props.onText(event.currentTarget.value)}
        onBlur={() => props.onBlur()}
      />
      <Show when={props.field.value.text.trim() !== ""}>
        <div
          class="flex h-14 items-stretch justify-center gap-px overflow-hidden rounded-md border bg-card px-3 py-2"
          role="img"
          aria-label="Barcode preview (decorative until the barcode bundle is hosted)"
        >
          <For each={bars()}>
            {(bit) => (
              <span
                class={`${bit === 1 ? "w-0.5 bg-foreground" : "w-px bg-transparent"}`}
              />
            )}
          </For>
        </div>
        <p class="text-xs text-muted-foreground">
          Symbology rendering pending: JsBarcode arrives with the extension host. The value
          above is what the document stores.
        </p>
      </Show>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Attachments (field value)                                                  */
/* -------------------------------------------------------------------------- */

export function AttachControl(props: ControlProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [urlOpen, setUrlOpen] = createSignal(false);
  const [url, setUrl] = createSignal("");
  let picker: HTMLInputElement | undefined;

  const image = () => props.field.fieldtype === "Image" || props.field.fieldtype === "Attach Image";
  const parts = () => splitFileUrl(props.field.value.text);

  const choose = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const item = await uploadFile(file);
      props.onText(displayFileUrl(item));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const applyUrl = () => {
    const value = url().trim();
    if (value === "") {
      return;
    }
    props.onText(value);
    setUrl("");
    setUrlOpen(false);
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__AttachField">
      <Show when={props.field.value.text.trim() !== ""}>
        <div class="flex items-center gap-3 rounded-xl border bg-card p-2 text-card-foreground">
          <span class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
            <Show
              when={image()}
              fallback={<span aria-hidden="true">▤</span>}
            >
              <img src={parts().href} alt="" class="size-10 object-cover" />
            </Show>
          </span>
          <a
            href={parts().href}
            target="_blank"
            rel="noreferrer noopener"
            class="min-w-0 flex-1 truncate text-sm text-foreground underline-offset-2 hover:underline"
          >
            {parts().name}
          </a>
          <Show when={!props.readOnly}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Remove attachment"
              onClick={() => props.onText("")}
            >
              <span aria-hidden="true">×</span>
            </Button>
          </Show>
        </div>
      </Show>

      <Show when={props.field.value.text.trim() === "" && !props.readOnly}>
        <div class="flex flex-wrap items-center gap-2">
          <input
            ref={(node) => (picker = node)}
            type="file"
            class="hidden"
            accept={image() ? "image/*" : undefined}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              void choose(file);
              event.currentTarget.value = "";
            }}
          />
          <Button
            id={props.id}
            variant="outline"
            size="sm"
            disabled={busy()}
            onClick={() => picker?.click()}
          >
            {busy() ? "Uploading…" : image() ? "Choose image" : "Choose file"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
            Use URL
          </Button>
        </div>
      </Show>

      <Show when={urlOpen() && !props.readOnly}>
        <div class="flex min-w-0 items-center gap-2">
          <Input
            type="url"
            value={url()}
            placeholder="https://… or /api/files/…"
            aria-label={`${props.field.label || props.field.fieldname} URL`}
            onInput={(event) => setUrl(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyUrl();
              }
            }}
          />
          <Button variant="outline" size="sm" onClick={applyUrl}>
            Use
          </Button>
        </div>
      </Show>

      <Show when={error()}>
        {(message) => (
          <p class="text-xs text-destructive" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Attachment gallery                                                        */
/* -------------------------------------------------------------------------- */

export function AttachmentGalleryControl(props: ControlProps) {
  const [items, setItems] = createSignal<Attachment[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [urlOpen, setUrlOpen] = createSignal(false);
  const [url, setUrl] = createSignal("");
  let picker: HTMLInputElement | undefined;

  const load = async () => {
    if (props.ctx.isNew || props.ctx.name === "") {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const outcome = await apiGet(
      `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments`,
    );
    setLoading(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, "Could not load the attachments"));
      return;
    }
    setError(null);
    setItems(parseAttachments(okBody(outcome)));
  };

  // The document identity, not the whole view: an effect that read `ctx`
  // directly reloaded the attachment list on every keystroke, because the
  // context object is rebuilt whenever the form projects a new view.
  const identity = createMemo(
    () => `${props.ctx.doctype}\u0000${props.ctx.name}\u0000${props.ctx.isNew}`,
  );
  createEffect(
    on(identity, () => {
      void load();
    }),
  );

  const register = async (name: string, href: string, size: number) => {
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments`,
      body: { file_name: name, file_url: href, file_size: size },
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, "Could not attach the file"));
      return;
    }
    await load();
  };

  const choose = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const item = await uploadFile(file);
      await register(item.name || file.name, fileUrl(item), item.size);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments/${encodeURIComponent(id)}`,
      body: null,
    });
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, "Could not remove the attachment"));
      return;
    }
    await load();
  };

  return (
    <div
      id={props.id}
      class="flex min-w-0 flex-col gap-2"
      role="group"
      aria-label={props.field.label || props.field.fieldname}
      data-name="__AttachmentGalleryField"
    >
      <Show when={props.ctx.isNew}>
        <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          Save the document first to attach files.
        </p>
      </Show>

      <Show when={!props.ctx.isNew}>
        <Show when={error()}>
          {(message) => (
            <p class="text-xs text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>

        <Show when={loading()}>
          <p class="text-xs text-muted-foreground" role="status">
            Loading attachments…
          </p>
        </Show>

        <Show when={!loading() && items().length === 0}>
          <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            No attachments yet.
          </p>
        </Show>

        <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <For each={items()}>
            {(item) => (
              <figure class="flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-2">
                <a href={item.file_url} target="_blank" rel="noreferrer noopener" class="block">
                  <Show
                    when={/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(item.file_name) || item.file_url.startsWith("data:image/")}
                    fallback={
                      <span class="flex h-24 items-center justify-center rounded-md bg-muted text-2xl text-muted-foreground">
                        ▤
                      </span>
                    }
                  >
                    <img
                      src={item.file_url}
                      alt={item.file_name}
                      class="h-24 w-full rounded-md object-cover"
                    />
                  </Show>
                </a>
                <figcaption class="flex min-w-0 items-center justify-between gap-1">
                  <span class="truncate text-xs text-foreground">{item.file_name}</span>
                  <Show when={!props.readOnly}>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${item.file_name}`}
                      onClick={() => void remove(item.id)}
                    >
                      <span aria-hidden="true">×</span>
                    </Button>
                  </Show>
                </figcaption>
              </figure>
            )}
          </For>
        </div>

        <Show when={!props.readOnly}>
          <div class="flex flex-wrap items-center gap-2">
            <input
              ref={(node) => (picker = node)}
              type="file"
              class="hidden"
              accept="image/*"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                void choose(file);
                event.currentTarget.value = "";
              }}
            />
            <Button variant="outline" size="sm" disabled={busy()} onClick={() => picker?.click()}>
              {busy() ? "Uploading…" : "Upload image"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
              Attach by URL
            </Button>
          </div>
          <Show when={urlOpen()}>
            <div class="flex min-w-0 items-center gap-2">
              <Input
                type="url"
                value={url()}
                placeholder="https://…"
                aria-label="Attachment URL"
                onInput={(event) => setUrl(event.currentTarget.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={url().trim() === "" || busy()}
                onClick={() => {
                  const value = url().trim();
                  if (value === "") {
                    return;
                  }
                  const name = value.split("/").pop() ?? "attachment";
                  void register(name, value, 0);
                  setUrl("");
                  setUrlOpen(false);
                }}
              >
                Attach
              </Button>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Non-inputs                                                                 */
/* -------------------------------------------------------------------------- */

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
  const label = () => props.field.label || method || "Run action";
  const disabled = () => props.ctx.isNew || props.ctx.name === "" || method === "";
  return (
    <Button
      id={props.id}
      variant="default"
      size="sm"
      disabled={disabled()}
      title={disabled() ? "Save the document first" : undefined}
      onClick={() => props.ctx.invokeMethod(method, label())}
    >
      {label()}
    </Button>
  );
}

export function WidgetControl(props: ControlProps) {
  const reference = () => (props.field.options ?? "").trim();
  return (
    <div
      id={props.id}
      class="flex min-h-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-muted/40 px-3 py-4 text-center"
      role="note"
      aria-label="Widget placeholder"
    >
      <p class="text-sm font-medium text-foreground">
        {props.field.label || "Widget"}
        <Show when={reference() !== ""}>
          <span class="text-muted-foreground"> · {reference()}</span>
        </Show>
      </p>
      <p class="text-xs text-muted-foreground">
        This widget needs the extension host (M7) to mount its custom element.
      </p>
    </div>
  );
}
