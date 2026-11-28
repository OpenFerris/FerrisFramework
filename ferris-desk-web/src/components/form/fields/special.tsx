/**
 * The remaining fieldtypes: colour, geolocation, signature, barcode, files,
 * the gallery, and the three that are not inputs at all (`HTML`, `Button`,
 * `Widget`) plus `Heading`.
 *
 * `Geolocation` uses the vendored Leaflet map and `Barcode` the vendored
 * JsBarcode renderer, both through `lib/form-vendors.ts` so the chunk is only
 * fetched when the field appears. Files and the gallery upload through the same
 * `/api/files` + `/api/engagement` endpoints with the binary helper from
 * `lib/files.ts`.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, createEffect } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiRequest, errorText, type FetchOutcome } from "@/lib/effects";
import { displayFileUrl, fileUrl, splitFileUrl, uploadFile } from "@/lib/files";
import { barcodeFormat } from "@/lib/form-barcode";
import { parseGeoValue } from "@/lib/form-geo";
import { loadJsBarcode, loadLeafletDraw, type LeafletNamespace } from "@/lib/form-vendors";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

import { t } from "@/app/text";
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

/* -------------------------------------------------------------------------- */
/* Geolocation                                                               */
/* -------------------------------------------------------------------------- */

export function GeolocationControl(props: ControlProps) {
  const [ready, setReady] = createSignal(false);
  const [unavailable, setUnavailable] = createSignal(false);
  let mapNode: HTMLDivElement | undefined;
  let leaflet: LeafletNamespace | null = null;
  let map: any = null;
  let group: any = null;
  let disposed = false;

  const mapId = () => `${props.id}-map`;
  const label = () => props.field.label || props.field.fieldname;

  const write = () => {
    if (group === null) {
      return;
    }
    const geojson = group.toGeoJSON();
    props.onText(JSON.stringify(geojson));
  };

  const paint = (raw: string) => {
    if (leaflet === null || group === null || map === null) {
      return;
    }
    group.clearLayers();
    const value = parseGeoValue(raw);
    if (value.kind === "latlon") {
      group.addLayer(leaflet.marker([value.lat, value.lon]));
    } else if (value.kind === "geojson") {
      try {
        group.addLayer(leaflet.geoJSON(value.value));
      } catch (error) {
        // Invalid GeoJSON is data from the document, not a UI failure: the
        // raw input below still shows it and the map simply stays empty.
        console.error("ferris: Leaflet refused the stored GeoJSON", error);
      }
    }
    const bounds = group.getBounds();
    if (bounds?.isValid()) {
      map.fitBounds(bounds, { padding: [16, 16] });
    }
  };

  onSettled(() => {
    void (async () => {
      // `leaflet-draw` is loaded with Leaflet: the toolbar and the base map
      // are one feature of this field.
      leaflet = await loadLeafletDraw();
      if (disposed || mapNode === undefined) {
        return;
      }
      if (leaflet === null) {
        setUnavailable(true);
        return;
      }
      try {
        // The default marker's URLs are resolved by the bundler; Leaflet's own
        // auto-detection looks for a layout the bundle does not have.
        leaflet.Icon.Default.mergeOptions({
          iconUrl: markerIcon,
          iconRetinaUrl: markerIcon2x,
          shadowUrl: markerShadow,
        });
        map = leaflet.map(mapNode);
        leaflet
          .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution:
              '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            maxZoom: 19,
          })
          .addTo(map);
        group = leaflet.featureGroup().addTo(map);
        if (!props.readOnly && leaflet.Control?.Draw !== undefined) {
          // The GeoJSON dialect Frappe stores has no circle: the two circle
          // tools stay off, exactly like the reference.
          const draw = {
            marker: true,
            polyline: true,
            polygon: true,
            rectangle: true,
            circle: false,
            circlemarker: false,
          };
          const edit = { featureGroup: group, remove: true };
          map.addControl(new leaflet.Control.Draw({ draw, edit }));
          // Every mutation funnels into one write: `draw:created` carries the
          // new layer, edited/deleted just confirm what Leaflet already did.
          map.on("draw:created", (event: { layer: unknown }) => {
            group.addLayer(event.layer);
            write();
          });
          map.on("draw:edited", () => write());
          map.on("draw:deleted", () => write());
        }
        map.invalidateSize();
        setReady(true);
        paint(props.field.value.text);
      } catch (error) {
        console.error("ferris: Leaflet could not mount the map", error);
        setUnavailable(true);
      }
    })();
  });

  createEffect(
    () => [props.readOnly, props.field.value.text, ready()] as const,
    ([, raw]) => {
      if (ready()) {
        paint(raw);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
    if (map !== null) {
      // `remove()` detaches Leaflet's window and DOM listeners; dropping the
      // reference alone would leave them pointing at a dead container.
      map.remove();
      map = null;
      group = null;
    }
  });

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__GeolocationField">
      <div
        ref={(node) => (mapNode = node)}
        id={mapId()}
        class="ferris-geo-map h-64 w-full overflow-hidden rounded-md border bg-card"
        role="region"
        aria-label={t("components.form.field.map_aria", [["label", label()]])}
        aria-busy={ariaBool(!ready() && !unavailable())}
      >
        <Show when={unavailable()}>
          <p class="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {t("components.form.field.geo_unavailable")}
          </p>
        </Show>
      </div>
      <div class="flex min-w-0 items-center gap-2">
        <Input
          id={props.id}
          type="text"
          value={props.field.value.text}
          readonly={props.readOnly}
          placeholder={props.field.placeholder ?? "40.4168, -3.7038 or GeoJSON"}
          aria-label={label()}
          aria-invalid={ariaBool(props.field.error !== null)}
          aria-required={ariaBool(props.required)}
          aria-describedby={props.describedBy}
          onInput={(event) => props.onText(event.currentTarget.value)}
          onBlur={() => props.onBlur()}
        />
        <Show when={!props.readOnly}>
          <Button variant="ghost" size="sm" onClick={() => props.onText("")}>
            {t("components.form.field.clear")}
          </Button>
        </Show>
      </div>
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

/* -------------------------------------------------------------------------- */
/* Barcode                                                                    */
/* -------------------------------------------------------------------------- */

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
        class={["flex justify-center rounded-md border bg-card p-3", { hidden: props.field.value.text.trim() === "" }]}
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
              aria-label={t("components.form.gallery.remove")}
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
            {busy()
              ? t("components.form.attach.uploading")
              : image()
                ? t("components.form.attach.choose_image")
                : t("components.form.attach.choose_file")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
            {t("components.form.attach.use_url")}
          </Button>
        </div>
      </Show>

      <Show when={urlOpen() && !props.readOnly}>
        <div class="flex min-w-0 items-center gap-2">
          <Input
            type="url"
            value={url()}
            placeholder={t("components.form.attach.url_placeholder")}
            aria-label={t("components.form.field.url_aria", [
              ["label", props.field.label || props.field.fieldname],
            ])}
            onInput={(event) => setUrl(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyUrl();
              }
            }}
          />
          <Button variant="outline" size="sm" onClick={applyUrl}>
            {t("components.form.attach.use")}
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
      setError(errorText(outcome, t("components.form.attach.load_failed")));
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
  createTrackedEffect(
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
      setError(errorText(outcome, t("components.form.attach.attach_failed")));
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
      setError(errorText(outcome, t("components.form.attach.remove_failed")));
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
          {t("components.form.gallery.save_first")}
        </p>
      </Show>

      <Show when={!props.ctx.isNew}>
        <Show when={error()}>
          {(message) => (
            <div class="flex flex-wrap items-center gap-2" role="alert">
              <p class="min-w-0 break-words text-xs text-destructive">{message()}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                {t("views.common.retry")}
              </Button>
            </div>
          )}
        </Show>

        <Show when={loading()}>
          <p class="text-xs text-muted-foreground" role="status">
            {t("components.form.gallery.loading")}
          </p>
        </Show>

        <Show when={!loading() && items().length === 0}>
          <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("components.form.gallery.empty")}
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
                      aria-label={t("components.form.gallery.remove_named", [
                        ["name", item.file_name],
                      ])}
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
              {busy()
                ? t("components.form.attach.uploading")
                : t("components.form.gallery.upload_image")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
              {t("components.form.gallery.attach_url")}
            </Button>
          </div>
          <Show when={urlOpen()}>
            <div class="flex min-w-0 items-center gap-2">
              <Input
                type="url"
                value={url()}
                placeholder={t("components.form.gallery.url_placeholder")}
                aria-label={t("components.form.gallery.url_aria")}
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
                {t("components.form.gallery.attach")}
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
