import { describe, expect, it } from "vitest";
import {
  NotamStore,
  circleRings,
  distanceNm,
  evaluateNotamActivity,
  extractNotamGeometry,
  extractTextShapes,
  filterNotams,
  isNotamActive,
  notamAltitudeBand,
  notamIntersectsCorridor,
  parseNotam,
  resolveNotamSet,
  toGeoJSON,
  type Position,
} from "../src/index.js";
import {
  DOMESTIC_FDC_TFR,
  EDGG_TRA,
  EDGG_TRA_CANCEL,
  EDGG_TRA_ORIGINAL,
  EGLL_MULTI_LOCATION,
  LHBP_ILS_US,
  LHBP_RWY_CLOSED,
  LHCC_FIR_WIDE,
  LHCC_UAS_POLYGON,
} from "./fixtures.js";

function signedArea(ring: Position[]): number {
  let s = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i] as Position;
    const b = ring[i + 1] as Position;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function expectValidRing(ring: Position[]): void {
  expect(ring.length).toBeGreaterThanOrEqual(4);
  expect(ring[0]).toEqual(ring[ring.length - 1]);
  expect(signedArea(ring)).toBeGreaterThan(0);
  for (const [lon, lat] of ring) {
    expect(lon).toBeGreaterThanOrEqual(-180);
    expect(lon).toBeLessThanOrEqual(180);
    expect(lat).toBeGreaterThanOrEqual(-90);
    expect(lat).toBeLessThanOrEqual(90);
  }
}

describe("geometry extraction", () => {
  it("builds a closed CCW polygon from E) coordinates", () => {
    const g = extractNotamGeometry(parseNotam(LHCC_UAS_POLYGON));
    expect(g?.source).toBe("text");
    expect(g?.geometry.type).toBe("Polygon");
    if (g?.geometry.type !== "Polygon") throw new Error("expected polygon");
    const ring = g.geometry.coordinates[0] as Position[];
    expectValidRing(ring);
    expect(ring).toHaveLength(5);
    expect(ring).toContainEqual([19, 47.5]);
    expect(ring).toContainEqual([19.1, 47.516666667]);
  });

  it("builds a circle from 'RADIUS ... CENTRED ON' text", () => {
    const n = parseNotam(EDGG_TRA);
    const g = extractNotamGeometry(n, { vertices: 32 });
    expect(g?.source).toBe("text");
    expect(g?.shapes[0]).toMatchObject({ kind: "circle", radiusNm: 5 });
    if (g?.geometry.type !== "Polygon") throw new Error("expected polygon");
    const ring = g.geometry.coordinates[0] as Position[];
    expectValidRing(ring);
    expect(ring).toHaveLength(33);
    const center: Position = [8 + 34 / 60, 50 + 2 / 60];
    for (const p of ring) expect(distanceNm(center, p)).toBeCloseTo(5, 3);
  });

  it("parses varied coordinate notations", () => {
    const shapes = extractTextShapes(
      "OBST CRANE PSN 47°26'30\"N 019°15'00\"E HGT 150FT AGL. ALSO N47.5 E19.1 AND 4726.5N 01915.5E. RADIUS 2KM CENTERED ON 4726N01915E",
    );
    expect(shapes.filter((s) => s.kind === "circle")).toHaveLength(1);
    const circle = shapes.find((s) => s.kind === "circle");
    expect(circle?.kind === "circle" && circle.radiusNm).toBeCloseTo(2 / 1.852, 6);
    const points = shapes.filter((s) => s.kind === "point");
    expect(points).toHaveLength(3);
    expect(points[0]?.kind === "point" && points[0].position[1]).toBeCloseTo(47.441667, 5);
  });

  it("handles southern/western hemispheres and the FDC TFR radius", () => {
    const g = extractNotamGeometry(parseNotam(DOMESTIC_FDC_TFR));
    const circle = g?.shapes[0];
    expect(circle?.kind).toBe("circle");
    if (circle?.kind !== "circle") return;
    expect(circle.center[0]).toBeCloseTo(-77.033333, 5);
    expect(circle.center[1]).toBeCloseTo(38.883333, 5);
    expect(circle.radiusNm).toBe(3);
  });

  it("falls back to the Q) line circle", () => {
    const g = extractNotamGeometry(parseNotam(LHBP_RWY_CLOSED));
    expect(g?.source).toBe("qline");
    expect(g?.shapes[0]).toMatchObject({ kind: "circle", radiusNm: 5 });
  });

  it("returns null for FIR-wide NOTAMs without coordinates", () => {
    expect(extractNotamGeometry(parseNotam(LHCC_FIR_WIDE))).toBeNull();
  });

  it("splits circles across the antimeridian into a valid MultiPolygon", () => {
    const n = parseNotam(`(A0100/26 NOTAMN
Q) PAZA/QRTCA/IV/BO/W/000/100/6530N17955E050
A) PAZA B) 2612010000 C) 2612310000
E) TEMPORARY RESTRICTED AREA.)`);
    const g = extractNotamGeometry(n, { vertices: 72 });
    expect(g?.geometry.type).toBe("MultiPolygon");
    if (g?.geometry.type !== "MultiPolygon") return;
    expect(g.geometry.coordinates).toHaveLength(2);
    for (const poly of g.geometry.coordinates) expectValidRing(poly[0] as Position[]);
    const lons = g.geometry.coordinates.flatMap((p) => (p[0] as Position[]).map((q) => q[0]));
    expect(Math.max(...lons)).toBe(180);
    expect(Math.min(...lons)).toBe(-180);
  });

  it("produces a polar cap when a circle encloses a pole", () => {
    const rings = circleRings([0, 89.5], 60, 64);
    expect(rings.length).toBeGreaterThanOrEqual(1);
    for (const r of rings) expectValidRing(r);
    expect(rings.flat().some((p) => p[1] === 90)).toBe(true);
  });

  it("emits RFC 7946 features and collections", () => {
    const notams = [parseNotam(LHBP_RWY_CLOSED), parseNotam(LHCC_FIR_WIDE)];
    const fc = toGeoJSON(notams);
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(1);
    const f = fc.features[0];
    expect(f?.id).toBe("A2875/26");
    expect(f?.properties).toMatchObject({ qcode: "QMRLC", severity: "critical", category: "runway", lowerFt: 0, upperFt: 3500, geometrySource: "qline" });
    expect(toGeoJSON(notams, { includeWithoutGeometry: true }).features).toHaveLength(2);
    const single = toGeoJSON(notams[1] as never);
    expect(single.type).toBe("Feature");
    expect(single.geometry).toBeNull();
    expect(JSON.parse(JSON.stringify(fc))).toEqual(fc);
  });
});

describe("chain resolution", () => {
  const original = parseNotam(EDGG_TRA_ORIGINAL);
  const replacement = parseNotam(EDGG_TRA);
  const cancel = parseNotam(EDGG_TRA_CANCEL);
  const runway = parseNotam(LHBP_RWY_CLOSED);

  it("resolves NOTAMR then NOTAMC", () => {
    const r = resolveNotamSet([original, replacement, runway]);
    expect(r.current.map((n) => n.id).sort()).toEqual(["A2875/26", "B0456/26"]);
    expect(r.replaced[0]?.notam.id).toBe("B0300/26");
    expect(r.replaced[0]?.by.id).toBe("B0456/26");
    const r2 = resolveNotamSet([original, replacement, cancel, runway]);
    expect(r2.current.map((n) => n.id)).toEqual(["A2875/26"]);
    expect(r2.cancelled.map((c) => c.notam.id)).toEqual(["B0456/26"]);
    expect(r2.cancellations.map((c) => c.id)).toEqual(["B0500/26"]);
  });

  it("is order-independent (cancellation before the original)", () => {
    const r = resolveNotamSet([cancel, runway, replacement, original]);
    expect(r.current.map((n) => n.id)).toEqual(["A2875/26"]);
    expect(r.unresolved).toEqual([]);
  });

  it("reports unresolved references", () => {
    const r = resolveNotamSet([replacement]);
    expect(r.current.map((n) => n.id)).toEqual(["B0456/26"]);
    expect(r.unresolved).toEqual([{ notam: replacement, reference: "B0300/26" }]);
  });

  it("namespaces identifiers by nationality", () => {
    const hu = parseNotam(LHBP_RWY_CLOSED);
    const de = parseNotam(LHBP_RWY_CLOSED.replace("LHCC/", "EDGG/"));
    expect(resolveNotamSet([hu, de]).current).toHaveLength(2);
    expect(resolveNotamSet([hu, de], { namespace: "none" }).current).toHaveLength(1);
  });

  it("NotamStore adds, resolves, queries", () => {
    const store = new NotamStore();
    store.add([cancel, original]).add(replacement).add(runway).add(parseNotam(LHBP_ILS_US));
    expect(store.size).toBe(5);
    expect(store.get("A2875/26")?.id).toBe("A2875/26");
    expect(store.current().map((n) => n.id).sort()).toEqual(["A2875/26", "A2950/26"]);
    expect(store.active(new Date("2026-12-07T08:00Z")).map((n) => n.id).sort()).toEqual(["A2875/26", "A2950/26"]);
    expect(store.active(new Date("2026-12-05T08:00Z")).map((n) => n.id)).toEqual(["A2950/26"]);
    expect(store.query({ minSeverity: "critical", icao: ["LHBP"] })).toHaveLength(2);
    store.clear();
    expect(store.size).toBe(0);
  });
});

describe("temporal, spatial and vertical filtering", () => {
  const runway = parseNotam(LHBP_RWY_CLOSED);
  const uas = parseNotam(LHCC_UAS_POLYGON);
  const proc = parseNotam(EGLL_MULTI_LOCATION);
  const tra = parseNotam(EDGG_TRA);
  const fir = parseNotam(LHCC_FIR_WIDE);
  const all = [runway, uas, proc, tra, fir];

  it("evaluates B/C/D validity", () => {
    expect(evaluateNotamActivity(runway, new Date("2026-11-30T08:00Z"))).toBe("inactive");
    expect(evaluateNotamActivity(runway, new Date("2026-12-07T08:00Z"))).toBe("active");
    expect(evaluateNotamActivity(runway, new Date("2026-12-07T17:00Z"))).toBe("inactive");
    expect(evaluateNotamActivity(runway, new Date("2026-12-15T18:00Z"))).toBe("inactive");
    expect(evaluateNotamActivity(parseNotam(LHBP_ILS_US), new Date("2035-01-01T00:00Z"))).toBe("active");
    const solar = parseNotam(LHBP_RWY_CLOSED.replace("D) MON-FRI 0700-1600", "D) SR-SS"));
    expect(evaluateNotamActivity(solar, new Date("2026-12-07T12:00Z"))).toBe("active");
    expect(evaluateNotamActivity(solar, new Date("2026-12-07T22:00Z"))).toBe("inactive");
    const hol = parseNotam(LHBP_RWY_CLOSED.replace("D) MON-FRI 0700-1600", "D) HOL 0700-1600"));
    expect(isNotamActive(hol, new Date("2026-12-07T08:00Z"))).toBe(true);
    expect(isNotamActive(hol, new Date("2026-12-07T08:00Z"), { unknownAsActive: false })).toBe(false);
  });

  it("filters by time, location, category and severity", () => {
    const at = new Date("2026-12-10T09:00Z");
    expect(filterNotams(all, { at }).map((n) => n.id)).toEqual(["A2875/26", "A2901/26", "C1001/26", "A3000/26"]);
    expect(filterNotams(all, { icao: ["lhcc"] }).map((n) => n.id)).toEqual(["A2875/26", "A2901/26", "A3000/26"]);
    expect(filterNotams(all, { icao: ["EGKK"] }).map((n) => n.id)).toEqual(["C1001/26"]);
    expect(filterNotams(all, { categories: ["uas"] }).map((n) => n.id)).toEqual(["A2901/26"]);
    expect(filterNotams(all, { severities: ["advisory"] }).map((n) => n.id)).toEqual(["C1001/26", "A3000/26"]);
    expect(filterNotams(all, { minSeverity: "critical" }).map((n) => n.id)).toEqual(["A2875/26", "A2901/26", "B0456/26"]);
    expect(() => filterNotams(all, { at: "not a date" })).toThrow(RangeError);
  });

  it("matches US 3-letter identifiers with a K prefix", () => {
    const dom = parseNotam("!DEN 12/045 DEN RWY 16L/34R CLSD 2612011200-2612022300");
    expect(filterNotams([dom], { icao: ["KDEN"] })).toHaveLength(1);
  });

  it("filters by altitude band", () => {
    expect(notamAltitudeBand(uas)).toEqual({ lowerFt: 0, upperFt: 1200 });
    expect(notamAltitudeBand(fir)).toEqual({ lowerFt: 0, upperFt: Number.POSITIVE_INFINITY });
    expect(filterNotams(all, { minFt: 2000, maxFt: 4000 }).map((n) => n.id)).toEqual(["A2875/26", "C1001/26", "B0456/26", "A3000/26"]);
    expect(filterNotams(all, { minFt: 6000 }).map((n) => n.id)).toEqual(["C1001/26", "A3000/26"]);
  });

  it("filters by route corridor with cross-track distance", () => {
    // East-west leg passing ~3 NM south of the UAS polygon (47.45..47.517N, 19.0..19.117E).
    const leg: Position[] = [
      [18.8, 47.4],
      [19.4, 47.4],
    ];
    expect(notamIntersectsCorridor(uas, { waypoints: leg, bufferNm: 1 })).toBe(false);
    expect(notamIntersectsCorridor(uas, { waypoints: leg, bufferNm: 4 })).toBe(true);
    // Route crossing the polygon with no vertex inside.
    const crossing: Position[] = [
      [19.05, 47.3],
      [19.05, 47.7],
    ];
    expect(notamIntersectsCorridor(uas, { waypoints: crossing, bufferNm: 0 })).toBe(true);
    // Runway NOTAM: Q) circle 5 NM around 47.4333N 19.25E. The leg runs ~2 NM south of the centre.
    expect(notamIntersectsCorridor(runway, { waypoints: leg, bufferNm: 0 })).toBe(true);
    // A far-away route.
    const far: Position[] = [
      [2.3, 48.8],
      [8.6, 50.0],
    ];
    expect(notamIntersectsCorridor(runway, { waypoints: far, bufferNm: 10 })).toBe(false);
    expect(notamIntersectsCorridor(tra, { waypoints: far, bufferNm: 10 })).toBe(true);
    expect(notamIntersectsCorridor(fir, { waypoints: far, bufferNm: 10 })).toBeNull();
    expect(filterNotams(all, { corridor: { waypoints: leg, bufferNm: 4 } }).map((n) => n.id)).toEqual(["A2875/26", "A2901/26"]);
    expect(filterNotams(all, { corridor: { waypoints: leg, bufferNm: 4 }, includeUnlocated: true }).map((n) => n.id)).toContain("A3000/26");
  });
});
