import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import {
  NotamStore,
  decodeQCode,
  distanceNm,
  distanceToSegmentNm,
  evaluateSchedule,
  filterNotams,
  normalizeLon,
  notamDistanceNm,
  notamIntersectsCorridor,
  notamKey,
  parseAixmBasicMessage,
  parseFaaGeoJson,
  parseNotam,
  parseNotamTime,
  parseSchedule,
  parseVerticalLimit,
  parseXml,
  resolveNotamSet,
  toGeoJSON,
  type Notam,
  type NotamShape,
  type Position,
} from "../src/index.js";
import { unwrapRing } from "../src/geo.js";

const at = (iso: string): Date => new Date(iso);

function icao(id: string, fir: string, loc: string, text: string, header = "NOTAMN"): string {
  return `(${id} ${header}
Q) ${fir}/QMRLC/IV/NBO/A/000/999/4000N07300W005
A) ${loc} B) 2612010600 C) 2612151800
E) ${text})`;
}

/** A NOTAM whose only geometry is the given feed shape. */
function withShape(shape: NotamShape): Notam {
  const n = parseNotam(icao("A0001/26", "LHCC", "LHBP", "AREA."));
  n.feedShapes = [shape];
  return n;
}

describe("C1 - identifier namespaces never silently overwrite", () => {
  const jfk = parseNotam(icao("A1234/26", "KZNY", "KJFK", "RWY 04L/22R CLSD"));
  const lax = parseNotam(icao("A1234/26", "KZLA", "KLAX", "RWY 07L/25R CLSD"));

  it("keys by the full 4-letter FIR: KJFK (KZNY) and KLAX (KZLA) are both retained", () => {
    expect(notamKey(jfk)).toBe("KZNY:A1234/26");
    expect(notamKey(lax)).toBe("KZLA:A1234/26");
    const store = new NotamStore().add([jfk, lax]);
    expect(store.size).toBe(2);
    expect(store.current().map((n) => n.locations[0]).sort()).toEqual(["KJFK", "KLAX"]);
    expect(store.collisions()).toEqual([]);
  });

  it("surfaces collisions under a coarse namespace instead of overwriting", () => {
    const store = new NotamStore({ namespace: "nationality" }).add([jfk, lax]);
    expect(store.size).toBe(2);
    expect(store.current()).toHaveLength(2);
    const [c] = store.collisions();
    expect(c?.key).toBe("KZ:A1234/26");
    expect(c?.kept).toBe(jfk);
    expect(c?.other).toBe(lax);
    expect(resolveNotamSet([jfk, lax], { namespace: "nationality" }).collisions).toHaveLength(1);
  });

  it("a cancellation only removes the NOTAM at its own location", () => {
    const cancelLax = parseNotam(icao("A1300/26", "KZLA", "KLAX", "RWY 07L/25R OPEN", "NOTAMC A1234/26"));
    const r = resolveNotamSet([jfk, lax, cancelLax], { namespace: "nationality" });
    expect(r.cancelled.map((c) => c.notam.locations[0])).toEqual(["KLAX"]);
    expect(r.current.map((n) => n.locations[0])).toEqual(["KJFK"]);
  });

  it("re-deliveries still replace, feed namespaces and issuer keys are supported", () => {
    const store = new NotamStore().add([jfk, jfk, lax]);
    expect(store.size).toBe(2);
    expect(notamKey(jfk, { feed: "faa" })).toBe("faa/KZNY:A1234/26");
    const issued = { ...jfk, accountId: "JFK" };
    expect(notamKey(issued, { namespace: "issuer" })).toBe("JFK:A1234/26");
    expect(notamKey(jfk, { namespace: "issuer" })).toBe("KZNY:A1234/26");
  });

  it("FAA records keep their accountability id", () => {
    const batch = parseFaaGeoJson({
      items: [
        {
          type: "Feature",
          properties: {
            coreNOTAMData: {
              notam: { accountId: "JFK", classification: "INTL" },
              notamTranslation: [{ type: "ICAO", formattedText: icao("A1234/26", "KZNY", "KJFK", "RWY 04L/22R CLSD") }],
            },
          },
          geometry: null,
        },
      ],
    });
    expect(batch.notams[0]?.accountId).toBe("JFK");
    expect(batch.notams[0]?.classification).toBe("INTL");
  });
});

describe("C2 - F)/G) only as complete trailing vertical fields", () => {
  it("keeps mid-sentence G) inside E) (exact audit input)", () => {
    const n = parseNotam(`(A0004/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612011800
E) REF ITEM G) 1500FT AGL REMAINS IN FORCE. RWY CLSD.
F) SFC G) UNL)`);
    expect(n.text).toBe("REF ITEM G) 1500FT AGL REMAINS IN FORCE. RWY CLSD.");
    expect(n.lower?.kind).toBe("surface");
    expect(n.upper?.kind).toBe("unlimited");
    expect(n.upper?.feet).toBeNull();
    expect(n.warnings).toEqual([]);
  });

  it("does not take an inline F) followed by prose", () => {
    const n = parseNotam(`(A0005/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612011800
E) CRANE. SEE F) 3000FT AGL LIMIT IN AIP)`);
    expect(n.text).toBe("CRANE. SEE F) 3000FT AGL LIMIT IN AIP");
    expect(n.lower).toBeNull();
  });

  it("accepts a lone trailing G) on its own line", () => {
    const n = parseNotam(`(A0006/26 NOTAMN
Q) LHCC/QRTCA/IV/BO/W/000/100/4726N01915E005
A) LHCC B) 2612010600 C) 2612011800
E) TRA ACTIVE.
G) FL100)`);
    expect(n.text).toBe("TRA ACTIVE.");
    expect(n.upper?.feet).toBe(10000);
  });

  it("parseVerticalLimit rejects trailing prose", () => {
    expect(parseVerticalLimit("1500FT AGL REMAINS IN FORCE")).toBeNull();
    expect(parseVerticalLimit("SFC G) UNL")).toBeNull();
    expect(parseVerticalLimit("UNL PLUS")).toBeNull();
    expect(parseVerticalLimit("FL 95")?.feet).toBe(9500);
    expect(parseVerticalLimit("1500 FT AGL")?.feet).toBe(1500);
  });
});

describe("C3 - polygon corridor predicates", () => {
  it("(a) closes implicit rings: 0.06 NM outside the closing edge with a 1 NM buffer matches", () => {
    const open: Position[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const n = withShape({ kind: "polygon", ring: open });
    const route: Position[] = [
      [-0.001, 0.4],
      [-0.001, 0.6],
    ];
    expect(notamIntersectsCorridor(n, { waypoints: route, bufferNm: 1 }, { prefer: "feed" })).toBe(true);
    expect(notamIntersectsCorridor(n, { waypoints: route, bufferNm: 0.01 }, { prefer: "feed" })).toBe(false);
    expect(notamDistanceNm(n, [-0.001, 0.5], { prefer: "feed" })).toBeCloseTo(0.06, 2);
  });

  it("(b) follows the great circle: [-10,60] -> [10,60] crosses a polygon at 60.378N", () => {
    const n = withShape({
      kind: "polygon",
      ring: [
        [-0.2, 60.37],
        [0.2, 60.37],
        [0.2, 60.39],
        [-0.2, 60.39],
      ],
    });
    const route: Position[] = [
      [-10, 60],
      [10, 60],
    ];
    expect(notamIntersectsCorridor(n, { waypoints: route, bufferNm: 0 }, { prefer: "feed" })).toBe(true);
    // The same box 0.3 degrees further north is missed.
    const north = withShape({
      kind: "polygon",
      ring: [
        [-0.2, 60.7],
        [0.2, 60.7],
        [0.2, 60.72],
        [-0.2, 60.72],
      ],
    });
    expect(notamIntersectsCorridor(north, { waypoints: route, bufferNm: 0 }, { prefer: "feed" })).toBe(false);
  });

  it("(c) a dateline route near 180 never matches a Greenwich polygon", () => {
    const greenwich = withShape({
      kind: "polygon",
      ring: [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ],
    });
    const dateline: Position[] = [
      [170, 0],
      [-170, 0],
    ];
    expect(notamIntersectsCorridor(greenwich, { waypoints: dateline, bufferNm: 1 }, { prefer: "feed" })).toBe(false);
    expect(notamIntersectsCorridor(greenwich, { waypoints: [[-5, 0], [5, 0]], bufferNm: 0 }, { prefer: "feed" })).toBe(true);
    const pacific = withShape({
      kind: "polygon",
      ring: [
        [179, -1],
        [-179, -1],
        [-179, 1],
        [179, 1],
      ],
    });
    expect(notamIntersectsCorridor(pacific, { waypoints: dateline, bufferNm: 0 }, { prefer: "feed" })).toBe(true);
  });
});

describe("C5 - coordinate validation and O(1) longitude wrapping", () => {
  const n = withShape({ kind: "point", position: [19, 47] });

  it("rejects out-of-range corridor waypoints and points cleanly", () => {
    expect(() => notamIntersectsCorridor(n, { waypoints: [[200, 101]], bufferNm: 1 })).toThrow(RangeError);
    expect(() => filterNotams([n], { corridor: { waypoints: [[19, 47], [200, 101]], bufferNm: 1 } })).toThrow(RangeError);
    expect(() => filterNotams([n], { corridor: { waypoints: [[19, 47]], bufferNm: Number.NaN } })).toThrow(RangeError);
    expect(() => notamDistanceNm(n, [Number.POSITIVE_INFINITY, 0])).toThrow(RangeError);
  });

  it("rejects out-of-range FAA GeoJSON coordinates at ingestion", () => {
    const batch = parseFaaGeoJson({
      items: [
        {
          type: "Feature",
          properties: { coreNOTAMData: { notam: { text: "AREA", selectionCode: "QRTCA", series: "A", number: "1", year: "26" } } },
          geometry: {
            type: "GeometryCollection",
            geometries: [
              { type: "Point", coordinates: [200, 101] },
              { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1e400], [0, 1], [0, 0]]] },
              { type: "Point", coordinates: [19, 47] },
            ],
          },
        },
      ],
    });
    const notam = batch.notams[0];
    expect(notam?.feedShapes).toEqual([{ kind: "point", position: [19, 47] }]);
    expect(notam?.warnings.some((w) => w.includes("outside lon -180..180"))).toBe(true);
  });

  it("wraps huge longitudes in constant time", () => {
    const t0 = performance.now();
    expect(Number.isFinite(normalizeLon(1e300))).toBe(true);
    // Out-of-range longitudes are rejected up front (Round 2, defect 4), never looped over.
    expect(() =>
      unwrapRing([
        [0, 0],
        [1e300, 0],
        [-1e300, 1],
      ]),
    ).toThrow(RangeError);
    expect(unwrapRing([[179, 0], [-179, 0], [-179, 1]])).toEqual([[179, 0], [181, 0], [181, 1]]);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe("C6 - huge AIXM coordinate lists", () => {
  it("a 160,000-position posList never throws RangeError", () => {
    const pos: string[] = [];
    for (let i = 0; i < 160_000; i++) pos.push(`${(47 + (i % 1000) / 10_000).toFixed(4)} ${(19 + (i % 997) / 10_000).toFixed(4)}`);
    const xml = `<m:AIXMBasicMessage xmlns:m="m" xmlns:gml="g" xmlns:event="e"><m:hasMember><event:Event gml:id="E1"><event:timeSlice><event:EventTimeSlice>
<event:textNOTAM><event:NOTAM><event:series>A</event:series><event:number>1</event:number><event:year>2026</event:year><event:type>N</event:type>
<event:selectionCode>QRTCA</event:selectionCode><event:location>LHCC</event:location><event:effectiveStart>2612010000</event:effectiveStart><event:text>TRA</event:text></event:NOTAM></event:textNOTAM>
<event:geometry><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>${pos.join(" ")}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></event:geometry>
</event:EventTimeSlice></event:timeSlice></event:Event></m:hasMember></m:AIXMBasicMessage>`;
    let batch: ReturnType<typeof parseAixmBasicMessage> | null = null;
    expect(() => {
      batch = parseAixmBasicMessage(xml);
    }).not.toThrow();
    const b = batch as unknown as ReturnType<typeof parseAixmBasicMessage>;
    expect(b.errors).toEqual([]);
    expect(b.notams).toHaveLength(1);
    expect(b.notams[0]?.feedShapes).toEqual([]);
    expect(b.notams[0]?.warnings.some((w) => w.includes("exceeds 50000 coordinates"))).toBe(true);
  });

  it("a 200,000-point FAA MultiPoint is capped without spreading arguments", () => {
    const coordinates: Position[] = [];
    for (let i = 0; i < 200_000; i++) coordinates.push([19 + (i % 100) / 1000, 47]);
    const batch = parseFaaGeoJson({
      items: [
        {
          type: "Feature",
          properties: { coreNOTAMData: { notam: { text: "OBST", selectionCode: "QOBCE", series: "A", number: "2", year: "26" } } },
          geometry: { type: "GeometryCollection", geometries: [{ type: "MultiPoint", coordinates }] },
        },
      ],
    });
    expect(batch.errors).toEqual([]);
    expect(batch.notams[0]?.feedShapes).toEqual([]);
    expect(batch.notams[0]?.warnings.some((w) => w.includes("exceeds 50000"))).toBe(true);
  });
});

describe("C7 - structured FAA cancellations and domestic severity", () => {
  const base = {
    affectedFIR: "KZDC",
    selectionCode: "QMRLC",
    location: "DCA",
    icaoLocation: "KDCA",
    effectiveStart: "2026-12-01T12:00:00Z",
    effectiveEnd: "2026-12-02T12:00:00Z",
    classification: "INTL",
    accountId: "DCA",
  };
  const feature = (notam: Record<string, unknown>): unknown => ({ type: "Feature", properties: { coreNOTAMData: { notam } }, geometry: null });

  it("preserves referredNotam / cancelledId / replacedId and resolves the chain", () => {
    const batch = parseFaaGeoJson({
      items: [
        feature({ ...base, series: "A", number: "0123", year: "2026", type: "N", text: "RWY 01/19 CLSD" }),
        feature({ ...base, series: "A", number: "0124", year: "2026", type: "C", referredNotam: "A0123/26", text: "RWY 01/19 OPEN" }),
        feature({ ...base, series: "A", number: "0200", year: "2026", type: "N", text: "TWY B CLSD", selectionCode: "QMXLC" }),
        feature({ ...base, series: "A", number: "0201", year: "2026", replacedId: "A0200/26", text: "TWY B CLSD 2200-0600", selectionCode: "QMXLC" }),
        feature({ ...base, series: "A", number: "0300", year: "2026", cancelledId: "A9999/26", text: "OBSOLETE" }),
      ],
    });
    expect(batch.errors).toEqual([]);
    const [orig, cancel, twy, repl, orphan] = batch.notams;
    expect(orig?.classification).toBe("INTL");
    expect(cancel).toMatchObject({ type: "C", references: "A0123/26" });
    expect(repl).toMatchObject({ type: "R", references: "A0200/26" });
    expect(orphan).toMatchObject({ type: "C", references: "A9999/26" });
    const r = resolveNotamSet(batch.notams);
    expect(r.cancelled.map((c) => c.notam.id)).toEqual(["A0123/26"]);
    expect(r.replaced.map((c) => c.notam.id)).toEqual(["A0200/26"]);
    expect(r.current.map((n) => n.id)).toEqual(["A0201/26"]);
    expect(r.unresolved.map((u) => u.reference)).toEqual(["A9999/26"]);
    expect(twy).toBeDefined();
  });

  it("warns when a structured NOTAMC has no reference", () => {
    const batch = parseFaaGeoJson({ items: [feature({ ...base, series: "A", number: "0400", year: "2026", type: "C", text: "CANCELLED" })] });
    expect(batch.notams[0]?.type).toBe("C");
    expect(batch.notams[0]?.warnings.some((w) => w.includes("no resolvable reference"))).toBe(true);
  });

  it("infers keyword and Q-code for domestic records without a selection code", () => {
    const batch = parseFaaGeoJson({
      items: [
        feature({
          classification: "DOM",
          accountId: "DFW",
          number: "12/045",
          location: "DFW",
          icaoLocation: "KDFW",
          effectiveStart: "2026-12-01T12:00:00Z",
          effectiveEnd: "2026-12-02T12:00:00Z",
          text: "RWY 17L/35R CLSD",
        }),
      ],
    });
    const n = batch.notams[0] as Notam;
    expect(n.format).toBe("us-domestic");
    expect(n.id).toBe("DFW 12/045");
    expect(n.keyword).toBe("RWY");
    expect(n.qcode?.code).toBe("QMRLC");
    expect(n.qcodeInferred).toBe(true);
    expect(n.qcode?.severity).toBe("critical");
    expect(filterNotams([n], { minSeverity: "critical" })).toHaveLength(1);
  });
});

describe("M8/M9 - schedule exclusions and holiday uncertainty", () => {
  it("DAILY 0700-1600 EXC SUN never activates on Sunday", () => {
    const s = parseSchedule("DAILY 0700-1600 EXC SUN");
    expect(s.clauses).toHaveLength(1);
    // Sunday 6 Dec 2026.
    expect(evaluateSchedule(s, at("2026-12-06T10:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-06T18:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-07T10:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-07T18:00Z"))).toBe("inactive");
  });

  it("MON-FRI EXC HOL 0700-1600 is unknown on weekdays without a calendar", () => {
    const s = parseSchedule("MON-FRI EXC HOL 0700-1600");
    expect(evaluateSchedule(s, at("2026-12-07T08:00Z"))).toBe("unknown");
    expect(evaluateSchedule(s, at("2026-12-07T17:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-06T08:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-07T08:00Z"), { holidays: ["2026-12-07"] })).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-07T08:00Z"), { holidays: [] })).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-25T08:00Z"), { holidays: (d) => d.month === 12 && d.day === 25 })).toBe("inactive");
    const holOnly = parseSchedule("HOL 0800-1200");
    expect(evaluateSchedule(holOnly, at("2026-12-25T09:00Z"), { holidays: new Set(["2026-12-25"]) })).toBe("active");
    expect(evaluateSchedule(holOnly, at("2026-12-24T09:00Z"), { holidays: new Set(["2026-12-25"]) })).toBe("inactive");
  });

  it("holiday calendars flow through filters", () => {
    const n = parseNotam(`(A0007/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612311800
D) MON-FRI EXC HOL 0700-1600
E) RWY CLSD)`);
    expect(filterNotams([n], { at: "2026-12-07T08:00Z", unknownScheduleAsActive: false })).toHaveLength(0);
    expect(filterNotams([n], { at: "2026-12-07T08:00Z", unknownScheduleAsActive: false, holidays: [] })).toHaveLength(1);
  });
});

describe("M10/M11/M12 - Q-code tables", () => {
  it("knows the trigger condition TT", () => {
    expect(decodeQCode("QFATT")).toMatchObject({ valid: true, condition: "Trigger NOTAM" });
  });

  it("only accepts the checklist code as QKKKK", () => {
    expect(decodeQCode("QKKKK").valid).toBe(true);
    expect(decodeQCode("QMRKK").valid).toBe(false);
    expect(decodeQCode("QKKLC").valid).toBe(false);
  });

  it.each(["QLCAS", "QLAAS", "QLRAS", "QLCAU", "QLIAS", "QLLAS", "QLTAS", "QLYAS", "QLEAS", "QLHAS", "QLCLC"])("%s is critical", (code) => {
    expect(decodeQCode(code).severity).toBe("critical");
  });
});

describe("M13 - AIXM event-to-feature associations", () => {
  const event = (id: string, uuid: string, number: number): string => `<m:hasMember><event:Event gml:id="${id}"><gml:identifier codeSpace="urn:uuid:">${uuid}</gml:identifier>
<event:timeSlice><event:EventTimeSlice><event:textNOTAM><event:NOTAM><event:series>A</event:series><event:number>${number}</event:number><event:year>2026</event:year>
<event:type>N</event:type><event:selectionCode>QRTCA</event:selectionCode><event:affectedFIR>LHCC</event:affectedFIR><event:location>LHCC</event:location>
<event:effectiveStart>2612010000</event:effectiveStart><event:text>TRA ${number}</event:text></event:NOTAM></event:textNOTAM></event:EventTimeSlice></event:timeSlice></event:Event></m:hasMember>`;
  const airspace = (id: string, href: string, lat: number): string => `<m:hasMember><aixm:Airspace gml:id="${id}"><aixm:timeSlice><aixm:AirspaceTimeSlice>
<aixm:extension><event:AirspaceExtension><event:theEvent xlink:href="${href}"/></event:AirspaceExtension></aixm:extension>
<aixm:geometryComponent><gml:Polygon srsName="urn:ogc:def:crs:EPSG::4326"><gml:exterior><gml:LinearRing><gml:posList>${lat} 19 ${lat} 20 ${lat + 1} 20 ${lat + 1} 19 ${lat} 19</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></aixm:geometryComponent>
</aixm:AirspaceTimeSlice></aixm:timeSlice></aixm:Airspace></m:hasMember>`;

  it("maps each event only to the features that reference it", () => {
    const xml = `<m:AIXMBasicMessage xmlns:m="m" xmlns:gml="g" xmlns:event="e" xmlns:aixm="a" xmlns:xlink="x">
${event("EV1", "a1b2c3d4-0000-0000-0000-000000000001", 1)}
${event("EV2", "a1b2c3d4-0000-0000-0000-000000000002", 2)}
${airspace("AS2", "urn:uuid:A1B2C3D4-0000-0000-0000-000000000002", 40)}
${airspace("AS1", "#EV1", 47)}
</m:AIXMBasicMessage>`;
    const batch = parseAixmBasicMessage(xml);
    expect(batch.errors).toEqual([]);
    const [one, two] = batch.notams;
    expect(one?.text).toBe("TRA 1");
    expect(one?.feedShapes).toHaveLength(1);
    expect(one?.feedShapes[0]?.kind === "polygon" && one.feedShapes[0].ring[0]).toEqual([19, 47]);
    expect(two?.feedShapes).toHaveLength(1);
    expect(two?.feedShapes[0]?.kind === "polygon" && two.feedShapes[0].ring[0]).toEqual([19, 40]);
  });

  it("unlinked geometry is never shared between several events", () => {
    const xml = `<m:AIXMBasicMessage xmlns:m="m" xmlns:gml="g" xmlns:event="e" xmlns:aixm="a">
${event("EV1", "u1", 1)}${event("EV2", "u2", 2)}
<m:hasMember><aixm:Airspace gml:id="AS9"><aixm:geometryComponent><gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>47 19 47 20 48 20 47 19</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></aixm:geometryComponent></aixm:Airspace></m:hasMember>
</m:AIXMBasicMessage>`;
    const batch = parseAixmBasicMessage(xml);
    expect(batch.notams.map((n) => n.feedShapes)).toEqual([[], []]);
  });
});

describe("M14 - polygon holes", () => {
  const outer: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const hole: Position[] = [
    [4, 4],
    [6, 4],
    [6, 6],
    [4, 6],
    [4, 4],
  ];

  it("keeps FAA GeoJSON interior rings and respects them in predicates and output", () => {
    const batch = parseFaaGeoJson({
      items: [
        {
          type: "Feature",
          properties: { coreNOTAMData: { notam: { text: "TRA", selectionCode: "QRTCA", series: "A", number: "3", year: "26" } } },
          geometry: { type: "Polygon", coordinates: [outer, hole] },
        },
      ],
    });
    const n = batch.notams[0] as Notam;
    expect(n.feedShapes).toEqual([{ kind: "polygon", ring: outer, holes: [hole] }]);
    expect(notamIntersectsCorridor(n, { waypoints: [[5, 5]], bufferNm: 0 }, { prefer: "feed" })).toBe(false);
    expect(notamDistanceNm(n, [5, 5], { prefer: "feed" })).toBeGreaterThan(50);
    expect(notamIntersectsCorridor(n, { waypoints: [[2, 2]], bufferNm: 0 }, { prefer: "feed" })).toBe(true);
    const f = toGeoJSON(n, { prefer: "feed" });
    expect(f.geometry?.type).toBe("Polygon");
    if (f.geometry?.type !== "Polygon") return;
    expect(f.geometry.coordinates).toHaveLength(2);
    // Exterior counter-clockwise, hole clockwise (RFC 7946).
    const area = (r: Position[]): number => r.slice(0, -1).reduce((s, p, i) => s + p[0] * (r[i + 1] as Position)[1] - (r[i + 1] as Position)[0] * p[1], 0);
    expect(area(f.geometry.coordinates[0] as Position[])).toBeGreaterThan(0);
    expect(area(f.geometry.coordinates[1] as Position[])).toBeLessThan(0);
  });

  it("keeps AIXM gml:interior rings as holes, not positive polygons", () => {
    const xml = `<m:AIXMBasicMessage xmlns:m="m" xmlns:gml="g" xmlns:event="e"><m:hasMember><event:Event gml:id="E1"><event:timeSlice><event:EventTimeSlice>
<event:textNOTAM><event:NOTAM><event:series>A</event:series><event:number>4</event:number><event:year>2026</event:year><event:type>N</event:type>
<event:selectionCode>QRTCA</event:selectionCode><event:location>LHCC</event:location><event:effectiveStart>2612010000</event:effectiveStart><event:text>TRA</event:text></event:NOTAM></event:textNOTAM>
<event:geometry><gml:Surface srsName="urn:ogc:def:crs:OGC:1.3:CRS84"><gml:patches><gml:PolygonPatch>
<gml:exterior><gml:LinearRing><gml:posList>0 0 10 0 10 10 0 10 0 0</gml:posList></gml:LinearRing></gml:exterior>
<gml:interior><gml:LinearRing><gml:posList>4 4 6 4 6 6 4 6 4 4</gml:posList></gml:LinearRing></gml:interior>
</gml:PolygonPatch></gml:patches></gml:Surface></event:geometry>
</event:EventTimeSlice></event:timeSlice></event:Event></m:hasMember></m:AIXMBasicMessage>`;
    const n = parseAixmBasicMessage(xml).notams[0] as Notam;
    expect(n.feedShapes).toEqual([{ kind: "polygon", ring: outer, holes: [hole] }]);
    expect(notamIntersectsCorridor(n, { waypoints: [[5, 5]], bufferNm: 0 })).toBe(false);
  });
});

describe("M15 - US Domestic variants", () => {
  it("parses the explicit-location format without a number", () => {
    const n = parseNotam("!BNA BNA RWY 18/36 CLSD 2612011200-2612022300");
    expect(n.accountId).toBe("BNA");
    expect(n.locations).toEqual(["BNA"]);
    expect(n.keyword).toBe("RWY");
    expect(n.text).toBe("RWY 18/36 CLSD");
    expect(n.qcode?.code).toBe("QMRLC");
    expect(n.start).toBe("2026-12-01T12:00:00.000Z");
    expect(n.end).toBe("2026-12-02T23:00:00.000Z");
  });

  it("strips '=' and CREATED:/SOURCE: trailers without losing the validity", () => {
    const eq = parseNotam("!BNA 12/045 BNA RWY 18/36 CLSD 2612011200-2612022300=");
    expect(eq.end).toBe("2026-12-02T23:00:00.000Z");
    expect(eq.text).toBe("RWY 18/36 CLSD");
    const meta = parseNotam("!BNA 12/045 BNA RWY 18/36 CLSD 2612011200-2612022300EST CREATED: 01 Dec 2026 11:00:00 SOURCE: BNA");
    expect(meta.start).toBe("2026-12-01T12:00:00.000Z");
    expect(meta.end).toBe("2026-12-02T23:00:00.000Z");
    expect(meta.endEstimated).toBe(true);
    expect(meta.issued).toBe("2026-12-01T11:00:00.000Z");
    expect(meta.text).toBe("RWY 18/36 CLSD");
    expect(meta.warnings).toEqual([]);
  });
});

describe("M16 - deterministic, strict ISO timestamps", () => {
  it("treats zone-less ISO values as UTC regardless of the host time zone", () => {
    const saved = process.env["TZ"];
    process.env["TZ"] = "America/New_York";
    try {
      expect(parseNotamTime("2026-12-01T12:00:00").iso).toBe("2026-12-01T12:00:00.000Z");
      expect(parseNotamTime("2026-12-01T12:00").iso).toBe("2026-12-01T12:00:00.000Z");
      expect(parseNotamTime("2026-12-01").iso).toBe("2026-12-01T00:00:00.000Z");
    } finally {
      if (saved === undefined) delete process.env["TZ"];
      else process.env["TZ"] = saved;
    }
  });

  it("rejects impossible dates and honours offsets", () => {
    expect(parseNotamTime("2026-02-30").valid).toBe(false);
    expect(parseNotamTime("2026-02-30T12:00:00Z").iso).toBeNull();
    expect(parseNotamTime("2026-13-01T00:00Z").iso).toBeNull();
    expect(parseNotamTime("2026-12-01T25:00Z").iso).toBeNull();
    expect(parseNotamTime("2026-12-01Tjunk").iso).toBeNull();
    expect(parseNotamTime("2028-02-29T00:00Z").iso).toBe("2028-02-29T00:00:00.000Z");
    expect(parseNotamTime("2026-12-01T12:00:00+02:00").iso).toBe("2026-12-01T10:00:00.000Z");
    expect(parseNotamTime("2026-12-01T12:00:00.250-0130").iso).toBe("2026-12-01T13:30:00.250Z");
  });
});

describe("M17 - cross-track distance is direction independent", () => {
  it("[-170,0] against [0,0]-[90,0] and [90,0]-[0,0]", () => {
    const p: Position = [-170, 0];
    const ab = distanceToSegmentNm(p, [0, 0], [90, 0]);
    const ba = distanceToSegmentNm(p, [90, 0], [0, 0]);
    expect(ab).toBe(ba);
    expect(ab).toBeCloseTo(distanceNm(p, [90, 0]), 6);
    expect(ab).toBeCloseTo(Math.min(distanceNm(p, [0, 0]), distanceNm(p, [90, 0])), 6);
  });

  it("stays symmetric and exact for on-segment and beyond-end points", () => {
    const a: Position = [19, 47];
    const b: Position = [20, 48];
    for (const p of [[19.5, 47.2], [18, 46], [21, 49], [19.5, 47.5]] as Position[]) {
      expect(distanceToSegmentNm(p, a, b)).toBeCloseTo(distanceToSegmentNm(p, b, a), 9);
    }
    expect(distanceToSegmentNm([19.5, 47.5], [19, 47.5], [20, 47.5])).toBeLessThan(0.2);
    expect(distanceToSegmentNm([0, 1], [-1, 0], [1, 0])).toBeCloseTo(60.04, 1);
  });
});

describe("M18/m22 - CLI ingestion failures and file size limit", () => {
  async function run(argv: string[], stdin = "", readFile?: (p: string) => Promise<string>): Promise<{ code: number; out: string; err: string }> {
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
      ...(readFile ? { readFile } : {}),
    });
    return { code, out, err };
  }

  it.each([
    ["filter", "<a><b></a>"],
    ["geojson", "<a><b></a>"],
    ["filter", "{not json"],
    ["geojson", "{not json"],
    ["geojson", "nothing to see here"],
    ["filter", "<a/>"],
  ])("%s exits 1 on malformed input %j", async (command, input) => {
    const r = await run([command], input);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/notam-kit: /u);
  });

  it("checks the file size before reading it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notam-kit-"));
    const big = join(dir, "big.notam");
    try {
      writeFileSync(big, "");
      truncateSync(big, 50 * 1024 * 1024 + 1);
      let read = false;
      const r = await runCli(["parse", big], {
        stdout: () => undefined,
        stderr: (s) => {
          if (s.includes("exceeds")) read = true;
        },
      });
      expect(r).toBe(1);
      expect(read).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("m20 - XML entity decoding", () => {
  it("keeps prototype names literal and validates numeric references", () => {
    expect(parseXml("<r>&constructor;</r>").text).toBe("&constructor;");
    expect(parseXml("<r>&toString;&__proto__;&hasOwnProperty;</r>").text).toBe("&toString;&__proto__;&hasOwnProperty;");
    expect(parseXml("<r>&#12abc;&#x4G;&#;&#x;</r>").text).toBe("&#12abc;&#x4G;&#;&#x;");
    expect(parseXml("<r>&#65;&#x42;&lt;&amp;</r>").text).toBe("AB<&");
    expect(parseXml("<r>&#xD800;&#1114112;</r>").text).toBe("&#xD800;&#1114112;");
    const r = parseXml(`<r __proto__="x" constructor="y"/>`);
    expect(r.attributes["__proto__"]).toBe("x");
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});
