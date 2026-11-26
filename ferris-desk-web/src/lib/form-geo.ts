/**
 * Pure parsing for the `Geolocation` field.
 *
 * The stored value has two shapes in the wild: the historical Frappe-era
 * `"lat,lon"` pair and GeoJSON. The map plots the first as a marker and hands
 * the second to `L.geoJSON` verbatim; the next time the user touches the map
 * the value is upgraded to a GeoJSON `FeatureCollection`, exactly like the
 * reference (`field_types/geo.rs`).
 *
 * Parsing lives here, away from Leaflet, so the range rules and the
 * "unparseable means nothing on the map, never an error banner" rule are
 * testable without a browser.
 */

export type GeoValue =
  | { kind: "none" }
  | { kind: "latlon"; lat: number; lon: number }
  | { kind: "geojson"; value: Record<string, unknown>; text: string };

/** Parse the raw field value: GeoJSON object first, then the legacy pair. */
export function parseGeoValue(raw: string): GeoValue {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { kind: "none" };
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { kind: "geojson", value: parsed as Record<string, unknown>, text: trimmed };
      }
    } catch {
      // Fall through to the pair parser: a half-typed object is not a point.
    }
  }
  const parts = trimmed.split(",");
  if (parts.length === 2) {
    const lat = Number(parts[0]?.trim());
    const lon = Number(parts[1]?.trim());
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180
    ) {
      return { kind: "latlon", lat, lon };
    }
  }
  return { kind: "none" };
}

/**
 * A GeoJSON `FeatureCollection` holding one point, the shape Leaflet's
 * `featureGroup.toGeoJSON()` produces for a single marker.
 */
export function pointCollection(lat: number, lon: number): string {
  return JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [lon, lat] },
      },
    ],
  });
}

/** The first point in a GeoJSON value, for framing and legacy upgrades. */
export function firstPoint(value: GeoValue): { lat: number; lon: number } | null {
  if (value.kind === "latlon") {
    return { lat: value.lat, lon: value.lon };
  }
  if (value.kind !== "geojson") {
    return null;
  }
  const geometry = value.value["geometry"];
  const record =
    geometry !== null && typeof geometry === "object" && !Array.isArray(geometry)
      ? (geometry as Record<string, unknown>)
      : value.value;
  if (record["type"] === "Point" && Array.isArray(record["coordinates"])) {
    const [lon, lat] = record["coordinates"] as unknown[];
    if (typeof lat === "number" && typeof lon === "number") {
      return { lat, lon };
    }
  }
  const features = value.value["features"];
  if (Array.isArray(features)) {
    for (const feature of features) {
      if (feature !== null && typeof feature === "object" && !Array.isArray(feature)) {
        const point = firstPoint({
          kind: "geojson",
          value: feature as Record<string, unknown>,
          text: "",
        });
        if (point !== null) {
          return point;
        }
      }
    }
  }
  return null;
}
