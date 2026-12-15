import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  NotamStore,
  decodeQCode,
  filterNotams,
  notamDistanceNm,
  notamIntersectsCorridor,
  parseAixmBasicMessage,
  parseFaaGeoJson,
  parseNotam,
  resolveNotamSet,
  splitAtAntimeridian,
  splitPolygonAtAntimeridian,
  type Notam,
  type Position,
} from "../src/index.js";
import { unwrapRing } from "../src/geo.js";

// ---------------------------------------------------------------------------
// 1. NOTAMC/NOTAMR must match item A) locations, not just FIR + number
// ---------------------------------------------------------------------------

const icao = (id: string, type: string, loc: string, e: string, ref = ""): Notam =>
  parseNotam(`(${id} NOTAM${type}${ref ? ` ${ref}` : ""}
Q) KZNY/QMRLC/IV/NBO/A/000/999/4038N07347W005
A) ${loc} B) 2612010000 C) 2612310000
E) ${e})`);

describe("R2-1 - cancellations never cross airports under one FIR", () => {
  const jfk = icao("A1234/26", "N", "KJFK", "RWY 04L/22R CLSD");
  const ewr = icao("A1234/26", "N", "KEWR", "RWY 04R/22L CLSD");
  const lgaCancel = icao("A1300/26", "C", "KLGA", "RWY 13/31 CLSD CANCELLED", "A1234/26");

  it.each([
    ["KJFK, KEWR, KLGA-C", [jfk, ewr, lgaCancel]],
    ["KEWR, KJFK, KLGA-C", [ewr, jfk, lgaCancel]],
    ["KLGA-C, KJFK, KEWR", [lgaCancel, jfk, ewr]],
    ["KLGA-C, KEWR, KJFK", [lgaCancel, ewr, jfk]],
  ])("KLGA NOTAMC A1234/26 leaves KJFK and KEWR current (%s)", (_label, list) => {
    const r = resolveNotamSet(list);
    expect(r.cancelled).toEqual([]);
    expect(r.current.map((n) => n.locations[0]).sort()).toEqual(["KEWR", "KJFK"]);
    expect(r.unresolved).toEqual([{ notam: lgaCancel, reference: "A1234/26" }]);
    const store = new NotamStore().add(list);
    expect(store.current().map((n) => n.locations[0]).sort()).toEqual(["KEWR", "KJFK"]);
  });

  it("still cancels the NOTAM at the matching airport, in any order", () => {
    const lga = icao("A1234/26", "N", "KLGA", "RWY 13/31 CLSD");
    for (const list of [
      [jfk, ewr, lga, lgaCancel],
      [lgaCancel, lga, ewr, jfk],
      [ewr, lgaCancel, jfk, lga],
    ]) {
      const r = resolveNotamSet(list);
      expect(r.cancelled.map((c) => c.notam.locations[0])).toEqual(["KLGA"]);
      expect(r.current.map((n) => n.locations[0]).sort()).toEqual(["KEWR", "KJFK"]);
      expect(r.unresolved).toEqual([]);
    }
  });

  it("a KLGA NOTAMR does not replace KJFK either", () => {
    const lgaReplace = icao("A1301/26", "R", "KLGA", "RWY 13/31 CLSD", "A1234/26");
    const r = resolveNotamSet([jfk, lgaReplace]);
    expect(r.replaced).toEqual([]);
    expect(r.current.map((n) => n.id).sort()).toEqual(["A1234/26", "A1301/26"]);
    expect(r.unresolved).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 2 + 3. AIXM time slice → event association, deduplication and caps
// ---------------------------------------------------------------------------

const NS = `xmlns:m="m" xmlns:gml="g" xmlns:event="e" xmlns:aixm="a" xmlns:xlink="x"`;
const aixmEvent = (id: string, number: number): string => `<m:hasMember><event:Event gml:id="${id}"><event:timeSlice><event:EventTimeSlice><event:textNOTAM><event:NOTAM>
<event:series>A</event:series><event:number>${number}</event:number><event:year>2026</event:year><event:type>N</event:type><event:selectionCode>QRTCA</event:selectionCode>
<event:affectedFIR>LHCC</event:affectedFIR><event:location>LHCC</event:location><event:effectiveStart>2612010000</event:effectiveStart><event:text>TRA ${number}</event:text>
</event:NOTAM></event:textNOTAM></event:EventTimeSlice></event:timeSlice></event:Event></m:hasMember>`;
const slice = (href: string, lat: number): string => `<aixm:timeSlice><aixm:AirspaceTimeSlice>
<aixm:extension><event:AirspaceExtension><event:theEvent xlink:href="${href}"/></event:AirspaceExtension></aixm:extension>
<aixm:geometryComponent><gml:Polygon srsName="urn:ogc:def:crs:EPSG::4326"><gml:exterior><gml:LinearRing><gml:posList>${lat} 19 ${lat} 20 ${lat + 1} 20 ${lat + 1} 19 ${lat} 19</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></aixm:geometryComponent>
</aixm:AirspaceTimeSlice></aixm:timeSlice>`;
const firstLat = (n: Notam | undefined): number[] => (n?.feedShapes ?? []).map((s) => (s.kind === "polygon" ? (s.ring[0]?.[1] ?? Number.NaN) : Number.NaN));

describe("R2-2 - each AIXM time slice feeds only the event it references", () => {
  it("one feature, two time slices → event A gets slice A, event B gets slice B", () => {
    const xml = `<m:AIXMBasicMessage ${NS}>${aixmEvent("EVA", 1)}${aixmEvent("EVB", 2)}
<m:hasMember><aixm:Airspace gml:id="AS1">${slice("#EVA", 40)}${slice("#EVB", 47)}</aixm:Airspace></m:hasMember></m:AIXMBasicMessage>`;
    const batch = parseAixmBasicMessage(xml);
    expect(batch.errors).toEqual([]);
    const [a, b] = batch.notams;
    expect(a?.text).toBe("TRA 1");
    expect(firstLat(a)).toEqual([40]);
    expect(b?.text).toBe("TRA 2");
    expect(firstLat(b)).toEqual([47]);
  });

  it("a time slice linked to an absent event is never attached to the only event", () => {
    const xml = `<m:AIXMBasicMessage ${NS}>${aixmEvent("EVA", 1)}
<m:hasMember><aixm:Airspace gml:id="AS1">${slice("#MISSING", 40)}</aixm:Airspace></m:hasMember></m:AIXMBasicMessage>`;
    const batch = parseAixmBasicMessage(xml);
    expect(batch.errors).toEqual([]);
    expect(batch.notams).toHaveLength(1);
    expect(batch.notams[0]?.feedShapes).toEqual([]);
  });

  it("a feature with a slice for event A and a slice for an absent event gives A only its own slice", () => {
    const xml = `<m:AIXMBasicMessage ${NS}>${aixmEvent("EVA", 1)}
<m:hasMember><aixm:Airspace gml:id="AS1">${slice("#EVA", 40)}${slice("#MISSING", 47)}</aixm:Airspace></m:hasMember></m:AIXMBasicMessage>`;
    expect(firstLat(parseAixmBasicMessage(xml).notams[0])).toEqual([40]);
  });
});

describe("R2-3 - repeated xlink:href references never multiply geometry", () => {
  const POINTS = 1277;
  const pts = Array.from({ length: POINTS }, (_, i) => `<gml:Point><gml:pos>${(i % 80) - 40} ${(i % 170) - 85}</gml:pos></gml:Point>`).join("");
  const refs = Array.from({ length: POINTS }, () => `<event:theEvent xlink:href="#EV1"/>`).join("");
  const xml = `<m:AIXMBasicMessage ${NS}>${aixmEvent("EV1", 1)}<m:hasMember><aixm:Airspace gml:id="AS1"><aixm:timeSlice><aixm:AirspaceTimeSlice>${refs}${pts}</aixm:AirspaceTimeSlice></aixm:timeSlice></aixm:Airspace></m:hasMember></m:AIXMBasicMessage>`;

  it("1,277 points × 1,277 identical references → 1,277 shapes in < 10 ms (100 KiB)", () => {
    expect(xml.length).toBeGreaterThan(100 * 1024);
    const first = parseAixmBasicMessage(xml);
    expect(first.errors).toEqual([]);
    expect(first.notams[0]?.feedShapes).toHaveLength(POINTS);
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      parseAixmBasicMessage(xml);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    const median = times[3] as number;
    expect(median, `median ${median.toFixed(2)} ms`).toBeLessThan(process.env["CI"] ? 20 : 10);
  });

  it("caps total linked geometry per event and reports the drop", () => {
    // 30 distinct features × 2,000 vertices = 60,000 > 50,000 per-event cap.
    const ring = (k: number): string => {
      const coords: string[] = [];
      for (let i = 0; i < 1999; i++) coords.push(`${(k % 80) + (i % 50) / 100} ${19 + i / 2000}`);
      coords.push(coords[0] as string);
      return coords.join(" ");
    };
    const features = Array.from(
      { length: 30 },
      (_, k) => `<m:hasMember><aixm:Airspace gml:id="AS${k}"><aixm:timeSlice><aixm:AirspaceTimeSlice><event:theEvent xlink:href="#EV1"/>
<gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>${ring(k)}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></aixm:AirspaceTimeSlice></aixm:timeSlice></aixm:Airspace></m:hasMember>`,
    ).join("");
    const batch = parseAixmBasicMessage(`<m:AIXMBasicMessage ${NS}>${aixmEvent("EV1", 1)}${features}</m:AIXMBasicMessage>`);
    const n = batch.notams[0];
    let vertices = 0;
    for (const s of n?.feedShapes ?? []) vertices += s.kind === "polygon" ? s.ring.length : 1;
    expect(vertices).toBeLessThanOrEqual(50_000);
    expect(n?.feedShapes).toHaveLength(25);
    expect(n?.warnings.some((w) => w.includes("linked feature(s) were dropped"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4 + 9. Antimeridian splitters
// ---------------------------------------------------------------------------

describe("R2-4 - antimeridian splitters reject out-of-range coordinates before looping", () => {
  const bad: Position[][] = [
    [
      [-1e300, 0],
      [0, 0],
      [0, 1],
    ],
    [
      [1e300, 0],
      [0, 0],
      [0, 1],
    ],
    [
      [Number.NaN, 0],
      [0, 0],
      [0, 1],
    ],
    [
      [0, 0],
      [1, 95],
      [0, 1],
    ],
  ];
  it.each(bad.map((r) => [JSON.stringify(r), r] as const))("splitAtAntimeridian(%s) throws RangeError", (_label, ring) => {
    const t0 = performance.now();
    expect(() => splitAtAntimeridian(ring)).toThrow(RangeError);
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it.each(bad.map((r) => [JSON.stringify(r), r] as const))("splitPolygonAtAntimeridian(%s) throws RangeError", (_label, ring) => {
    const t0 = performance.now();
    expect(() => splitPolygonAtAntimeridian(ring)).toThrow(RangeError);
    expect(() => splitPolygonAtAntimeridian([[0, 0], [1, 0], [1, 1]], [ring])).toThrow(RangeError);
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it("unwrapRing rejects them too", () => {
    expect(() => unwrapRing([[-1e300, 0], [0, 0], [0, 1]])).toThrow(RangeError);
  });
  it("still accepts unwrapped rings slightly past ±180", () => {
    expect(splitAtAntimeridian([[179, 0], [181, 0], [181, 1], [179, 1]])).toHaveLength(2);
  });
});

describe("R2-9 - splitPolygonAtAntimeridian splits normalized rings crossing ±180", () => {
  const ring: Position[] = [
    [179, 0],
    [-179, 0],
    [-179, 1],
    [179, 1],
    [179, 0],
  ];
  const bounds = (poly: Position[][]): [number, number] => {
    const lons = (poly[0] ?? []).map((p) => p[0]);
    return [Math.min(...lons), Math.max(...lons)];
  };

  it("without holes: two RFC 7946 polygons on either side", () => {
    const out = splitPolygonAtAntimeridian(ring);
    expect(out).toHaveLength(2);
    expect(out.map(bounds).sort((a, b) => a[0] - b[0])).toEqual([
      [-180, -179],
      [179, 180],
    ]);
    for (const poly of out) {
      expect(poly).toHaveLength(1);
      const outer = poly[0] as Position[];
      expect(outer[0]).toEqual(outer[outer.length - 1]);
    }
  });

  it("with holes: holes go to the matching half", () => {
    const hole: Position[] = [
      [179.4, 0.4],
      [179.6, 0.4],
      [179.6, 0.6],
      [179.4, 0.6],
      [179.4, 0.4],
    ];
    const out = splitPolygonAtAntimeridian(ring, [hole]);
    expect(out).toHaveLength(2);
    const east = out.find((p) => bounds(p)[0] >= 179);
    const west = out.find((p) => bounds(p)[1] <= -179);
    expect(east).toHaveLength(2);
    expect(west).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 5. Polygon edges: point-in-polygon and distance use the same edge model
// ---------------------------------------------------------------------------

describe("R2-5 - no dead zone between planar polygon edges and great-circle arcs", () => {
  const base = parseNotam(`(A0001/26 NOTAMN
Q) LHCC/QRTCA/IV/BO/W/000/100/
A) LHCC B) 2612010000 C) 2612310000
E) TRA)`);
  const withRing = (ring: Position[]): Notam => ({ ...base, feedShapes: [{ kind: "polygon", ring }] });
  const box = withRing([
    [-3, 59],
    [3, 59],
    [3, 60],
    [-3, 60],
  ]);

  it("[0, 60.001] is ≈ 0.060 NM from the northern edge and inside a 1 NM corridor", () => {
    const d = notamDistanceNm(box, [0, 60.001], { prefer: "feed" }) as number;
    expect(d).toBeGreaterThan(0.055);
    expect(d).toBeLessThan(0.065);
    expect(notamIntersectsCorridor(box, { waypoints: [[0, 60.001]], bufferNm: 1 }, { prefer: "feed" })).toBe(true);
  });

  it("points just inside the planar edge are inside (distance 0)", () => {
    expect(notamDistanceNm(box, [0, 59.999], { prefer: "feed" })).toBe(0);
  });

  it("distance is continuous across the edge: 1.2 NM north is outside a 1 NM corridor", () => {
    const p: Position = [0, 60.02];
    const d = notamDistanceNm(box, p, { prefer: "feed" }) as number;
    expect(d).toBeGreaterThan(1.15);
    expect(d).toBeLessThan(1.25);
    expect(notamIntersectsCorridor(box, { waypoints: [p], bufferNm: 1 }, { prefer: "feed" })).toBe(false);
  });

  it("works across the antimeridian frame", () => {
    const am = withRing([
      [177, 59],
      [-177, 59],
      [-177, 60],
      [177, 60],
    ]);
    const d = notamDistanceNm(am, [180, 60.001], { prefer: "feed" }) as number;
    expect(d).toBeGreaterThan(0.055);
    expect(d).toBeLessThan(0.065);
  });
});

// ---------------------------------------------------------------------------
// 6. FAA domestic references and LOCAL_FORMAT fallback
// ---------------------------------------------------------------------------

const faaFeature = (notam: Record<string, unknown>, local?: string): unknown => ({
  type: "Feature",
  geometry: null,
  properties: { coreNOTAMData: { notam, notamTranslation: local ? [{ type: "LOCAL_FORMAT", formattedText: local }] : [] } },
});

describe("R2-6 - FAA domestic cancellations", () => {
  it("location-only DFW 12/045 is cancelled by a reference to 12/045", () => {
    const batch = parseFaaGeoJson({
      type: "FeatureCollection",
      features: [
        faaFeature({ number: "12/045", location: "DFW", classification: "DOM", type: "N", text: "RWY 17C/35C CLSD", effectiveStart: "2026-12-01T00:00:00Z", effectiveEnd: "2026-12-31T00:00:00Z" }),
        faaFeature({ number: "12/046", location: "DFW", classification: "DOM", type: "C", cancelledId: "12/045", text: "RWY 17C/35C CLSD", effectiveStart: "2026-12-05T00:00:00Z" }),
      ],
    });
    expect(batch.errors).toEqual([]);
    expect(batch.notams.map((n) => n.id)).toEqual(["DFW 12/045", "DFW 12/046"]);
    expect(batch.notams[1]?.references).toBe("DFW 12/045");
    const r = resolveNotamSet(batch.notams);
    expect(r.current).toEqual([]);
    expect(r.cancelled.map((c) => c.notam.id)).toEqual(["DFW 12/045"]);
    expect(r.unresolved).toEqual([]);
  });

  it("LOCAL_FORMAT fallback keeps the structured NOTAMC type and reference", () => {
    const batch = parseFaaGeoJson({
      type: "FeatureCollection",
      features: [
        faaFeature({ location: "DFW", type: "N" }, "!DFW 12/045 DFW RWY 17C/35C CLSD 2612010000-2612310000"),
        faaFeature({ location: "DFW", cancelledId: "12/045" }, "!DFW 12/046 DFW RWY 17C/35C CLSD 2612050000-2612310000"),
      ],
    });
    expect(batch.errors).toEqual([]);
    const cancel = batch.notams[1];
    expect(cancel?.type).toBe("C");
    expect(cancel?.references).toBe("DFW 12/045");
    const r = resolveNotamSet(batch.notams);
    expect(r.cancelled.map((c) => c.notam.id)).toEqual(["DFW 12/045"]);
    expect(r.current).toEqual([]);
  });

  it("LOCAL_FORMAT fallback keeps a structured NOTAMR (type field + referredNotam)", () => {
    const batch = parseFaaGeoJson([
      faaFeature({ location: "DFW", type: "N" }, "!DFW 12/045 DFW RWY 17C/35C CLSD 2612010000-2612310000"),
      faaFeature({ location: "DFW", type: "R", referredNotam: "12/045" }, "!DFW 12/047 DFW RWY 17C/35C CLSD 2612050000-2612310000"),
    ]);
    const replace = batch.notams[1];
    expect(replace?.type).toBe("R");
    expect(replace?.references).toBe("DFW 12/045");
    const r = resolveNotamSet(batch.notams);
    expect(r.replaced.map((c) => c.notam.id)).toEqual(["DFW 12/045"]);
    expect(r.current.map((n) => n.id)).toEqual(["DFW 12/047"]);
  });
});

// ---------------------------------------------------------------------------
// 7. Strict filter dates (store + CLI)
// ---------------------------------------------------------------------------

describe("R2-7 - strict UTC filter dates", () => {
  const originalTz = process.env["TZ"];
  afterEach(() => {
    if (originalTz === undefined) delete process.env["TZ"];
    else process.env["TZ"] = originalTz;
  });
  const notam = parseNotam(`(A2001/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612101200 C) 2612101300
E) RWY 13R/31L CLSD)`);
  const text = `(A2001/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612101200 C) 2612101300
E) RWY 13R/31L CLSD)`;

  it("rejects impossible calendar dates", () => {
    expect(() => filterNotams([notam], { at: "2026-02-30" })).toThrow(RangeError);
    expect(() => filterNotams([notam], { at: "2026-02-30T12:00:00Z" })).toThrow(RangeError);
    expect(() => filterNotams([notam], { at: "2026-13-01" })).toThrow(RangeError);
    expect(() => filterNotams([notam], { at: "tomorrow" })).toThrow(RangeError);
    expect(() => new NotamStore().add(notam).query({ at: "2026-02-30" })).toThrow(RangeError);
  });

  it.each(["America/New_York", "Asia/Tokyo", "UTC"])("zone-less timestamps are UTC regardless of host TZ (%s)", (tz) => {
    process.env["TZ"] = tz;
    expect(filterNotams([notam], { at: "2026-12-10T12:00" })).toHaveLength(1);
    expect(filterNotams([notam], { at: "2026-12-10T11:59" })).toHaveLength(0);
    expect(filterNotams([notam], { at: "2026-12-10 12:30:00" })).toHaveLength(1);
    expect(filterNotams([notam], { at: "2026-12-10T13:00" })).toHaveLength(0);
    expect(filterNotams([notam], { at: "2026-12-10T13:30+01:00" })).toHaveLength(1);
  });

  const cli = async (argv: string[], stdin: string): Promise<{ code: number; out: string; err: string }> => {
    let out = "";
    let err = "";
    const code = await runCli(argv, {
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
      readStdin: async () => stdin,
    });
    return { code, out, err };
  };

  it("CLI --at rejects 2026-02-30", async () => {
    const r = await cli(["filter", "--at", "2026-02-30"], text);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Invalid --at "2026-02-30"');
  });

  it.each(["America/Los_Angeles", "Asia/Kolkata"])("CLI --at zone-less is UTC (%s)", async (tz) => {
    process.env["TZ"] = tz;
    const inside = await cli(["filter", "--json", "--at", "2026-12-10T12:15"], text);
    expect(inside.code).toBe(0);
    expect((JSON.parse(inside.out) as unknown[]).length).toBe(1);
    const outside = await cli(["filter", "--json", "--at", "2026-12-10T11:45"], text);
    expect((JSON.parse(outside.out) as unknown[]).length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 8. Runway alignment indicator lights
// ---------------------------------------------------------------------------

describe("R2-8 - runway alignment indicator lights", () => {
  it.each(["QLJAS", "QLJAU", "QLJAC"])("%s is critical", (code) => {
    const q = decodeQCode(code);
    expect(q.subject).toBe("Runway alignment indicator lights");
    expect(q.severity).toBe("critical");
  });
});
