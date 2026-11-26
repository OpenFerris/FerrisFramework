import { describe, expect, it } from "vitest";

import { firstPoint, parseGeoValue, pointCollection } from "./form-geo";

describe("parseGeoValue", () => {
  it("parses the historical lat,lon pair", () => {
    expect(parseGeoValue("40.4168, -3.7038")).toEqual({
      kind: "latlon",
      lat: 40.4168,
      lon: -3.7038,
    });
  });

  it("rejects out-of-range and partial coordinates", () => {
    expect(parseGeoValue("91,0").kind).toBe("none");
    expect(parseGeoValue("0,181").kind).toBe("none");
    expect(parseGeoValue("40.4").kind).toBe("none");
    expect(parseGeoValue("a,b").kind).toBe("none");
    expect(parseGeoValue("1,2,3").kind).toBe("none");
    expect(parseGeoValue("  ").kind).toBe("none");
  });

  it("passes a GeoJSON object through verbatim", () => {
    const raw = '{"type":"Point","coordinates":[-3.7038,40.4168]}';
    const value = parseGeoValue(`  ${raw}  `);
    expect(value.kind).toBe("geojson");
    if (value.kind === "geojson") {
      expect(value.text).toBe(raw);
    }
  });

  it("does not treat broken JSON or a bare array as GeoJSON", () => {
    expect(parseGeoValue("{not json").kind).toBe("none");
    expect(parseGeoValue("[1,2]").kind).toBe("none");
  });
});

describe("pointCollection", () => {
  it("writes a one-point FeatureCollection in lon,lat order", () => {
    const parsed = JSON.parse(pointCollection(40.4, -3.7)) as {
      features: Array<{ geometry: { coordinates: number[] } }>;
    };
    expect(parsed.features[0]?.geometry.coordinates).toEqual([-3.7, 40.4]);
  });

  it("round-trips through firstPoint", () => {
    expect(firstPoint(parseGeoValue(pointCollection(1.5, 2.5)))).toEqual({
      lat: 1.5,
      lon: 2.5,
    });
  });
});

describe("firstPoint", () => {
  it("reads the first point of a Feature", () => {
    expect(
      firstPoint(
        parseGeoValue(
          '{"type":"Feature","geometry":{"type":"Point","coordinates":[10,20]}}',
        ),
      ),
    ).toEqual({ lat: 20, lon: 10 });
  });

  it("returns null for a value with no point", () => {
    expect(firstPoint(parseGeoValue(""))).toBeNull();
    expect(firstPoint(parseGeoValue('{"type":"FeatureCollection","features":[]}'))).toBeNull();
  });
});
