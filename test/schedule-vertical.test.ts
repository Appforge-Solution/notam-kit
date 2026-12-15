import { describe, expect, it } from "vitest";
import { evaluateSchedule, findVerticalRange, parseSchedule, parseVerticalLimit, solarEventUtcMinutes } from "../src/index.js";

const at = (iso: string): Date => new Date(iso);

describe("parseSchedule / evaluateSchedule", () => {
  it("daily time span", () => {
    const s = parseSchedule("0600-1800");
    expect(s.clauses).toHaveLength(1);
    expect(evaluateSchedule(s, at("2026-12-01T05:59Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-01T06:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-01T18:00Z"))).toBe("inactive");
  });

  it("weekday range with times (Mon 7 Dec 2026 vs Sat 5 Dec 2026)", () => {
    const s = parseSchedule("MON-FRI 0700-1600");
    expect(evaluateSchedule(s, at("2026-12-07T08:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-05T08:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-07T16:30Z"))).toBe("inactive");
  });

  it("multiple clauses separated by commas", () => {
    const s = parseSchedule("MON-FRI 0700-1600, SAT 0800-1200");
    expect(s.clauses).toHaveLength(2);
    expect(evaluateSchedule(s, at("2026-12-05T09:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-06T09:00Z"))).toBe("inactive");
  });

  it("implicit clause boundaries and several spans", () => {
    const s = parseSchedule("MON 0800-1000 1400-1600 TUE 0900-1000");
    expect(s.clauses).toHaveLength(2);
    expect(evaluateSchedule(s, at("2026-12-07T15:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-01T09:30Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-01T15:00Z"))).toBe("inactive");
  });

  it("date ranges within a month", () => {
    const s = parseSchedule("MAY 01-15 0800-1200");
    expect(evaluateSchedule(s, at("2026-05-10T09:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-05-16T09:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-06-10T09:00Z"))).toBe("inactive");
  });

  it("discrete days and month switches", () => {
    const s = parseSchedule("MAR 01 03 05 0700-1300, MAR 10-12 0600-1000");
    expect(evaluateSchedule(s, at("2026-03-03T08:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-03-04T08:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-03-11T07:00Z"))).toBe("active");
  });

  it("cross-month date ranges and continuous periods across the year end", () => {
    const range = parseSchedule("JUN 20-JUL 10 0600-0900");
    expect(evaluateSchedule(range, at("2026-07-01T07:00Z"))).toBe("active");
    expect(evaluateSchedule(range, at("2026-07-11T07:00Z"))).toBe("inactive");
    const cont = parseSchedule("DEC 30 2200-JAN 02 0600");
    expect(cont.clauses[0]?.kind).toBe("continuous");
    expect(evaluateSchedule(cont, at("2026-12-31T12:00Z"))).toBe("active");
    expect(evaluateSchedule(cont, at("2027-01-02T05:59Z"))).toBe("active");
    expect(evaluateSchedule(cont, at("2027-01-02T06:00Z"))).toBe("inactive");
    expect(evaluateSchedule(cont, at("2026-12-30T21:00Z"))).toBe("inactive");
  });

  it("overnight spans belong to the starting day", () => {
    const s = parseSchedule("FRI 2200-0400");
    // Fri 4 Dec 2026 22:00 → Sat 5 Dec 04:00
    expect(evaluateSchedule(s, at("2026-12-04T23:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-05T03:00Z"))).toBe("active");
    expect(evaluateSchedule(s, at("2026-12-06T03:00Z"))).toBe("inactive");
  });

  it("H24 and weekday-only schedules", () => {
    expect(evaluateSchedule(parseSchedule("H24"), at("2026-12-01T03:00Z"))).toBe("active");
    const wk = parseSchedule("SAT SUN");
    expect(evaluateSchedule(wk, at("2026-12-05T03:00Z"))).toBe("active");
    expect(evaluateSchedule(wk, at("2026-12-07T03:00Z"))).toBe("inactive");
  });

  it("EXC weekdays and holiday dependence", () => {
    const s = parseSchedule("DAILY EXC SUN 0600-1400");
    expect(evaluateSchedule(s, at("2026-12-06T07:00Z"))).toBe("inactive");
    expect(evaluateSchedule(s, at("2026-12-07T07:00Z"))).toBe("active");
    const hol = parseSchedule("MON-FRI EXC HOL 0700-1600");
    expect(hol.holidayDependent).toBe(true);
    // Without a holiday calendar a weekday may be a holiday: undecidable.
    expect(evaluateSchedule(hol, at("2026-12-07T08:00Z"))).toBe("unknown");
    expect(evaluateSchedule(parseSchedule("HOL 0800-1200"), at("2026-12-07T09:00Z"))).toBe("unknown");
  });

  it("flags SR-SS and resolves it with a location", () => {
    const s = parseSchedule("SR MINUS30-SS PLUS30");
    expect(s.solar).toBe(true);
    expect(s.clauses[0]?.kind === "recurring" && s.clauses[0].spans[0]?.start).toEqual({ kind: "sunrise", offsetMinutes: -30 });
    expect(evaluateSchedule(s, at("2026-06-21T12:00Z"))).toBe("unknown");
    const budapest = { lat: 47.43, lon: 19.25 };
    expect(evaluateSchedule(s, at("2026-06-21T12:00Z"), { location: budapest })).toBe("active");
    expect(evaluateSchedule(s, at("2026-06-21T23:00Z"), { location: budapest })).toBe("inactive");
  });

  it("returns unknown for unparsed tokens", () => {
    const s = parseSchedule("EVERY SECOND FULL MOON");
    expect(s.unparsed.length).toBeGreaterThan(0);
    expect(evaluateSchedule(s, at("2026-12-01T00:00Z"))).toBe("unknown");
  });

  it("computes plausible sunrise for Budapest at the June solstice", () => {
    const sr = solarEventUtcMinutes(2026, 6, 21, 47.5, 19.05, "sunrise");
    // Around 02:45 UTC (04:45 CEST).
    expect(sr).not.toBeNull();
    expect(Math.abs((sr ?? 0) - 165)).toBeLessThan(10);
    expect(solarEventUtcMinutes(2026, 6, 21, 80, 0, "sunrise")).toBeNull();
  });
});

describe("vertical limits", () => {
  it.each([
    ["SFC", "surface", 0, "SFC"],
    ["GND", "surface", 0, "SFC"],
    ["FL095", "flight-level", 9500, "STD"],
    ["FL 95", "flight-level", 9500, "STD"],
    ["3500FT AMSL", "altitude", 3500, "AMSL"],
    ["3500 FT MSL", "altitude", 3500, "AMSL"],
    ["1500FT AGL", "height", 1500, "AGL"],
    ["500M AGL", "height", 1640, "AGL"],
    ["2000FT", "altitude", 2000, "AMSL"],
  ] as const)("%s", (raw, kind, feet, reference) => {
    const v = parseVerticalLimit(raw);
    expect(v?.kind).toBe(kind);
    expect(v?.feet).toBe(feet);
    expect(v?.reference).toBe(reference);
  });

  it("handles unlimited, assumed reference and garbage", () => {
    expect(parseVerticalLimit("UNL")).toMatchObject({ kind: "unlimited", feet: null });
    expect(parseVerticalLimit("2000FT")?.referenceAssumed).toBe(true);
    expect(parseVerticalLimit("SOMEWHERE")).toBeNull();
    expect(parseVerticalLimit("FL1234")).toBeNull();
    expect(parseVerticalLimit("")).toBeNull();
  });

  it("finds ranges in free text but not schedules", () => {
    expect(findVerticalRange("TFR SFC-3000FT AGL")).toMatchObject({ lower: { kind: "surface" }, upper: { feet: 3000, reference: "AGL" } });
    expect(findVerticalRange("1000-3000FT AGL")?.lower).toMatchObject({ feet: 1000, reference: "AGL" });
    expect(findVerticalRange("DLY 0700-1600")).toBeNull();
    expect(findVerticalRange("2612151400-2612151800")).toBeNull();
  });
});
