import { describe, expect, it } from "vitest";
import { NotamParseError, parseNotam, parseNotamFeed, parseNotamId, parseNotamTime, parseQLocation } from "../src/index.js";
import {
  AFTN_FEED,
  DOMESTIC_FDC_TFR,
  DOMESTIC_ILS,
  DOMESTIC_RWY,
  DOMESTIC_SCHEDULED,
  EDGG_TRA,
  EDGG_TRA_CANCEL,
  EGLL_MULTI_LOCATION,
  LHBP_ILS_US,
  LHBP_RWY_CLOSED,
  LHCC_FIR_WIDE,
} from "./fixtures.js";

describe("parseNotam - ICAO Annex 15", () => {
  it("parses a Hungarian runway closure end to end", () => {
    const n = parseNotam(LHBP_RWY_CLOSED);
    expect(n.format).toBe("icao");
    expect(n.id).toBe("A2875/26");
    expect(n.series).toBe("A");
    expect(n.number).toBe(2875);
    expect(n.year).toBe(2026);
    expect(n.type).toBe("N");
    expect(n.references).toBeNull();
    expect(n.qualifiers).toMatchObject({
      fir: "LHCC",
      code: "QMRLC",
      traffic: "IV",
      purpose: "NBO",
      scope: "A",
      lowerFl: 0,
      upperFl: 999,
      radiusNm: 5,
      firWide: false,
    });
    expect(n.qualifiers?.center?.lat).toBeCloseTo(47 + 26 / 60, 6);
    expect(n.qualifiers?.center?.lon).toBeCloseTo(19.25, 6);
    expect(n.qcode).toMatchObject({ subject: "Runway", condition: "Closed", category: "runway", severity: "critical", valid: true });
    expect(n.locations).toEqual(["LHBP"]);
    expect(n.start).toBe("2026-12-01T06:00:00.000Z");
    expect(n.end).toBe("2026-12-15T18:00:00.000Z");
    expect(n.endEstimated).toBe(true);
    expect(n.permanent).toBe(false);
    expect(n.schedule?.raw).toBe("MON-FRI 0700-1600");
    expect(n.text).toBe("RWY 13R/31L CLSD DUE TO MAINT WIP.");
    expect(n.lower).toMatchObject({ kind: "surface", feet: 0 });
    expect(n.upper).toMatchObject({ kind: "altitude", feet: 3500, reference: "AMSL" });
    expect(n.warnings).toEqual([]);
  });

  it("parses NOTAMR with its reference and FL limits", () => {
    const n = parseNotam(EDGG_TRA);
    expect(n.id).toBe("B0456/26");
    expect(n.type).toBe("R");
    expect(n.references).toBe("B0300/26");
    expect(n.qcode?.category).toBe("restricted-airspace");
    expect(n.qcode?.severity).toBe("critical");
    expect(n.lower?.kind).toBe("surface");
    expect(n.upper).toMatchObject({ kind: "flight-level", value: 55, feet: 5500, reference: "STD" });
  });

  it("parses NOTAMC without a C) item", () => {
    const n = parseNotam(EDGG_TRA_CANCEL);
    expect(n.type).toBe("C");
    expect(n.references).toBe("B0456/26");
    expect(n.end).toBeNull();
    expect(n.qcode?.severity).toBe("info");
    expect(n.warnings).toEqual([]);
  });

  it("parses multiple A) locations and PERM", () => {
    expect(parseNotam(EGLL_MULTI_LOCATION).locations).toEqual(["EGLL", "EGKK"]);
    const perm = parseNotam(LHBP_ILS_US);
    expect(perm.permanent).toBe(true);
    expect(perm.end).toBeNull();
    expect(perm.qcode?.severity).toBe("critical");
    expect(perm.qcode?.category).toBe("ils");
  });

  it("flags FIR-wide Q) radius 999", () => {
    const n = parseNotam(LHCC_FIR_WIDE);
    expect(n.qualifiers?.firWide).toBe(true);
    expect(n.qualifiers?.radiusNm).toBe(999);
  });

  it("is case-insensitive and tolerates single-line layout", () => {
    const n = parseNotam("(a0001/26 notamn q) lhcc/qmxlc/iv/bo/a/000/999/4726n01915e005 a) lhbp b) 2612010600 c) 2612011800 e) twy a closed.)");
    expect(n.id).toBe("A0001/26");
    expect(n.qcode?.code).toBe("QMXLC");
    expect(n.qcode?.category).toBe("taxiway");
    expect(n.text).toBe("twy a closed.");
  });

  it("keeps item markers inside E) text as text", () => {
    const n = parseNotam(`(A0002/26 NOTAMN
Q) LHCC/QMXLC/IV/BO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612011800
E) TWY A) AND B) CLSD. SEE ITEM F) IN AIP.
F) SFC G) UNL)`);
    expect(n.text).toBe("TWY A) AND B) CLSD. SEE ITEM F) IN AIP.");
    expect(n.lower?.kind).toBe("surface");
    expect(n.upper?.kind).toBe("unlimited");
  });

  it("reports malformed items as warnings instead of throwing", () => {
    const n = parseNotam(`(A0003/26 NOTAMN
Q) LHCC/QZZZZ/XX/NBO/A/000/999/BADCOORD
A) LHBP B) 2613320600 C) 2612011800
E) BROKEN.
F) SOMEWHERE)`);
    expect(n.warnings.some((w) => w.includes("traffic"))).toBe(true);
    expect(n.warnings.some((w) => w.includes("coordinates"))).toBe(true);
    expect(n.warnings.some((w) => w.startsWith("B)"))).toBe(true);
    expect(n.warnings.some((w) => w.includes("Doc 8126"))).toBe(true);
    expect(n.start).toBeNull();
  });

  it("throws NotamParseError when there is no NOTAM structure", () => {
    expect(() => parseNotam("hello world")).toThrow(NotamParseError);
    expect(() => parseNotam("   ")).toThrow(NotamParseError);
    expect(() => parseNotam("x".repeat(20), { maxLength: 10 })).toThrow(/exceeds/u);
  });

  it("ignores trailing junk after the closing parenthesis", () => {
    const n = parseNotam(`${LHBP_RWY_CLOSED}\nNNNN\nGG LHZZNAXX`);
    expect(n.upper?.raw).toBe("3500FT AMSL");
    expect(n.raw.endsWith(")")).toBe(true);
  });
});

describe("parseNotam - US Domestic", () => {
  it("parses a classic domestic runway closure and infers the Q-code", () => {
    const n = parseNotam(DOMESTIC_RWY);
    expect(n.format).toBe("us-domestic");
    expect(n.id).toBe("DEN 12/045");
    expect(n.accountId).toBe("DEN");
    expect(n.locations).toEqual(["DEN"]);
    expect(n.keyword).toBe("RWY");
    expect(n.text).toBe("RWY 16L/34R CLSD");
    expect(n.qcode?.code).toBe("QMRLC");
    expect(n.qcodeInferred).toBe(true);
    expect(n.start).toBe("2026-12-01T12:00:00.000Z");
    expect(n.end).toBe("2026-12-02T23:00:00.000Z");
  });

  it("parses NAV ILS with EST expiry", () => {
    const n = parseNotam(DOMESTIC_ILS);
    expect(n.qcode?.code).toBe("QICAS");
    expect(n.endEstimated).toBe(true);
    expect(n.qcode?.severity).toBe("critical");
  });

  it("parses FDC TFR with altitude range", () => {
    const n = parseNotam(DOMESTIC_FDC_TFR);
    expect(n.id).toBe("FDC 6/4821");
    expect(n.keyword).toBe("AIRSPACE");
    expect(n.locations).toEqual(["ZDC"]);
    expect(n.lower?.kind).toBe("surface");
    expect(n.upper).toMatchObject({ feet: 3000, reference: "AGL" });
  });

  it("detects an embedded daily schedule", () => {
    const n = parseNotam(DOMESTIC_SCHEDULED);
    expect(n.schedule?.raw).toBe("DLY 0400-1000");
    expect(n.qcode?.code).toBe("QMXLC");
  });
});

describe("parseNotamFeed", () => {
  it("splits AFTN-wrapped ICAO and US Domestic NOTAMs", () => {
    const batch = parseNotamFeed(AFTN_FEED);
    expect(batch.errors).toEqual([]);
    expect(batch.notams.map((n) => n.id)).toEqual(["A2875/26", "B0456/26", "DEN 12/045", "JFK 12/101"]);
    expect(batch.notams[0]?.upper?.raw).toBe("3500FT AMSL");
    expect(batch.notams[1]?.upper?.raw).toBe("FL055");
  });

  it("parses headerless input as a single NOTAM and reports garbage", () => {
    expect(parseNotamFeed("").notams).toEqual([]);
    const bad = parseNotamFeed("nothing to see here");
    expect(bad.notams).toEqual([]);
    expect(bad.errors).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("parses NOTAM identifiers", () => {
    expect(parseNotamId("A1234/26")).toEqual({ id: "A1234/26", series: "A", number: 1234, year: 2026 });
    expect(parseNotamId("b12/2026")?.id).toBe("B0012/26");
    expect(parseNotamId("1234/26")).toBeNull();
    expect(parseNotamId("A/26")).toBeNull();
  });

  it("parses times", () => {
    expect(parseNotamTime("2612151800 EST")).toMatchObject({ iso: "2026-12-15T18:00:00.000Z", estimated: true });
    expect(parseNotamTime("2612151800EST").estimated).toBe(true);
    expect(parseNotamTime("202612151800").iso).toBe("2026-12-15T18:00:00.000Z");
    expect(parseNotamTime("PERM").permanent).toBe(true);
    expect(parseNotamTime("UFN").untilFurtherNotice).toBe(true);
    expect(parseNotamTime("2602301200").valid).toBe(false);
    expect(parseNotamTime("2612312400").iso).toBe("2027-01-01T00:00:00.000Z");
  });

  it("parses Q) location fields", () => {
    expect(parseQLocation("4726N01915E005")).toMatchObject({ radiusNm: 5 });
    const dms = parseQLocation("472630N0191530E010");
    expect(dms.center?.lat).toBeCloseTo(47.441667, 5);
    expect(dms.center?.lon).toBeCloseTo(19.258333, 5);
    expect(parseQLocation("3851S07702W999")).toMatchObject({ radiusNm: 999 });
    expect(parseQLocation("3851S07702W999").center?.lat).toBeLessThan(0);
  });
});
