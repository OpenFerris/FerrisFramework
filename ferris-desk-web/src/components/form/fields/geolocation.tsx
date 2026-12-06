/**
 * The `Geolocation` fieldtype: the vendored Leaflet map with `leaflet-draw`,
 * beside the raw GeoJSON input that is the actual value.
 *
 * Everything is written back through `onText` as the GeoJSON dialect Frappe
 * stores (no circles). The map is only a view of that text: a value it cannot
 * parse leaves the map empty and the input untouched.
 */

import { ariaBool } from "@/lib/aria";

import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseGeoValue } from "@/lib/form-geo";
import { loadLeafletDraw, type LeafletNamespace } from "@/lib/form-vendors";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

import { t } from "@/app/text";
import type { ControlProps } from "./types";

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
        class="ferris-geo-map h-64 w-full overflow-hidden rounded-md border bg-background"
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
