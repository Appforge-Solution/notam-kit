import { describe, expect, it } from "vitest";
import { XmlParseError, extractNotamGeometry, parseAixmBasicMessage, parseFaaGeoJson, parseXml, resolveNotamSet } from "../src/index.js";
import { AIXM_CIRCLE_MESSAGE, AIXM_MESSAGE, FAA_GEOJSON } from "./fixtures.js";

describe("parseFaaGeoJson", () => {
  it("normalizes an FAA NOTAM API page", () => {
    const batch = parseFaaGeoJson(FAA_GEOJSON);
    expect(batch.errors).toEqual([]);
    expect(batch.notams).toHaveLength(2);
    const [rwy, tfr] = batch.notams;
    expect(rwy).toMatchObject({
      id: "A0123/26",
      source: "faa-geojson",
      type: "N",
      start: "2026-12-01T12:00:00.000Z",
      end: "2026-12-02T12:00:00.000Z",
      issued: "2026-11-30T10:00:00.000Z",
      text: "RWY 01/19 CLSD",
    });
    expect(rwy?.qcode?.code).toBe("QMRLC");
    expect(rwy?.locations).toEqual(["KDCA", "DCA"]);
    expect(rwy?.qualifiers?.center?.lat).toBeCloseTo(38.85, 2);
    expect(rwy?.raw.startsWith("!DCA")).toBe(true);
    expect(rwy?.feedShapes).toEqual([{ kind: "point", position: [-77.0377, 38.8512] }]);
    // Point from the feed is less specific than the Q) circle.
    expect(extractNotamGeometry(rwy as never)?.source).toBe("qline");

    expect(tfr?.id).toBe("A0456/26");
    expect(tfr?.upper?.feet).toBe(3000);
    const g = extractNotamGeometry(tfr as never);
    expect(g?.source).toBe("feed");
    expect(g?.geometry.type).toBe("Polygon");
  });

  it("accepts FeatureCollections, NMS envelopes, strings and reports bad items", () => {
    const features = FAA_GEOJSON.items;
    expect(parseFaaGeoJson({ type: "FeatureCollection", features }).notams).toHaveLength(2);
    expect(parseFaaGeoJson({ status: "Success", data: { geojson: features } }).notams).toHaveLength(2);
    expect(parseFaaGeoJson(JSON.stringify(features[0])).notams).toHaveLength(1);
    const bad = parseFaaGeoJson({ items: [{ type: "Feature", properties: {} }, 42] });
    expect(bad.notams).toHaveLength(0);
    expect(bad.errors.map((e) => e.index)).toEqual([0, 1]);
    expect(parseFaaGeoJson("{not json").errors[0]?.message).toMatch(/Invalid JSON/u);
  });
});

describe("parseAixmBasicMessage", () => {
  it("extracts Event NOTAM fields and GML polygon geometry", () => {
    const batch = parseAixmBasicMessage(AIXM_MESSAGE);
    expect(batch.errors).toEqual([]);
    expect(batch.notams).toHaveLength(1);
    const n = batch.notams[0];
    expect(n).toMatchObject({
      id: "A2902/26",
      source: "aixm",
      type: "N",
      start: "2026-12-10T08:00:00.000Z",
      end: "2026-12-10T14:00:00.000Z",
      issued: "2026-12-09T09:30:00.000Z",
      locations: ["LHCC"],
      text: "UAS OPS & CAMERA FLIGHTS WILL TAKE PLACE <BVLOS>.",
    });
    expect(n?.qcode?.category).toBe("uas");
    expect(n?.upper).toMatchObject({ feet: 400, reference: "AGL" });
    expect(n?.raw).toContain("Q) LHCC/QWULW/IV/BO/W/000/004/4729N01904E001");
    const g = extractNotamGeometry(n as never);
    expect(g?.source).toBe("feed");
    if (g?.geometry.type !== "Polygon") throw new Error("expected polygon");
    // EPSG:4326 lat/lon axis order is swapped to GeoJSON lon/lat.
    expect(g.geometry.coordinates[0]).toContainEqual([19.05, 47.48]);
  });

  it("extracts cancellations, references and CRS84 circles", () => {
    const batch = parseAixmBasicMessage(AIXM_CIRCLE_MESSAGE);
    expect(batch.errors).toEqual([]);
    const n = batch.notams[0];
    expect(n).toMatchObject({ id: "B0017/26", type: "C", references: "B0016/26", start: "2026-12-05T12:00:00.000Z" });
    expect(n?.qcode?.code).toBe("QRDXX");
    expect(n?.feedShapes).toEqual([{ kind: "circle", center: [8.5, 50], radiusNm: 2 }]);
    expect(resolveNotamSet(batch.notams).cancellations).toHaveLength(1);
  });

  it("reports malformed XML as an error, not an exception", () => {
    expect(parseAixmBasicMessage("<a><b></a>").errors[0]?.message).toMatch(/Mismatched/u);
    expect(parseAixmBasicMessage("not xml at all").errors).toHaveLength(1);
  });
});

describe("parseXml security", () => {
  it("rejects DOCTYPE (no XXE / entity expansion)", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>`;
    expect(() => parseXml(xxe)).toThrow(XmlParseError);
  });

  it("decodes only predefined and numeric entities", () => {
    const r = parseXml("<r a='&lt;&#65;&#x42;'>&amp;&unknown;</r>");
    expect(r.attributes["a"]).toBe("<AB");
    expect(r.text).toBe("&&unknown;");
  });

  it("enforces depth and element caps", () => {
    expect(() => parseXml("<a>".repeat(300) + "</a>".repeat(300))).toThrow(/deeper/u);
    expect(() => parseXml(`<r>${"<x/>".repeat(20)}</r>`, { maxElements: 10 })).toThrow(/More than/u);
  });
});
