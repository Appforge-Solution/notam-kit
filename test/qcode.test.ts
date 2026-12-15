import { describe, expect, it } from "vitest";
import { Q_CONDITIONS, Q_SUBJECTS, decodeQCode, inferDomesticQCode } from "../src/index.js";

describe("decodeQCode", () => {
  it("decodes a runway closure", () => {
    expect(decodeQCode("QMRLC")).toEqual({
      code: "QMRLC",
      subjectCode: "MR",
      subject: "Runway",
      conditionCode: "LC",
      condition: "Closed",
      category: "runway",
      severity: "critical",
      valid: true,
    });
  });

  it.each([
    ["QMXLC", "taxiway", "critical"],
    ["QLAAS", "lighting", "critical"],
    ["QLRAS", "lighting", "critical"],
    ["QICAS", "ils", "critical"],
    ["QIDAS", "ils", "warning"],
    ["QNVAS", "navaid", "warning"],
    ["QNBAU", "navaid", "warning"],
    ["QNDCT", "navaid", "critical"],
    ["QRTCA", "restricted-airspace", "critical"],
    ["QRDCA", "restricted-airspace", "critical"],
    ["QRDCD", "restricted-airspace", "info"],
    ["QRPXX", "restricted-airspace", "critical"],
    ["QWULW", "uas", "critical"],
    ["QWELW", "warning", "warning"],
    ["QWACH", "warning", "warning"],
    ["QOBCE", "obstacle", "warning"],
    ["QOLAS", "obstacle", "warning"],
    ["QFAXX", "aerodrome", "advisory"],
    ["QFFAU", "rescue-firefighting", "critical"],
    ["QFUAU", "fuel", "warning"],
    ["QPICH", "procedure", "advisory"],
    ["QPDCH", "procedure", "advisory"],
    ["QPACH", "procedure", "advisory"],
    ["QMRHW", "runway", "warning"],
    ["QMRAK", "runway", "info"],
    ["QKKKK", "checklist", "info"],
  ] as const)("%s → %s / %s", (code, category, severity) => {
    const d = decodeQCode(code);
    expect(d.valid).toBe(true);
    expect(d.category).toBe(category);
    expect(d.severity).toBe(severity);
  });

  it("normalizes input and handles plain-language codes", () => {
    expect(decodeQCode(" mrlc ").code).toBe("QMRLC");
    const xx = decodeQCode("QXXXX");
    expect(xx.subject).toMatch(/Plain language/u);
    expect(xx.category).toBe("plain-language");
  });

  it("rejects malformed and unknown codes without throwing", () => {
    expect(decodeQCode("QM1LC").valid).toBe(false);
    expect(decodeQCode("XMRLC").valid).toBe(false);
    const unknown = decodeQCode("QQQZZ");
    expect(unknown.valid).toBe(false);
    expect(unknown.subject).toBeNull();
    expect(unknown.category).toBe("unknown");
  });

  it("has comprehensive tables", () => {
    expect(Object.keys(Q_SUBJECTS).length).toBeGreaterThan(180);
    expect(Object.keys(Q_CONDITIONS).length).toBeGreaterThanOrEqual(75);
    for (const k of ["MR", "MX", "LA", "LI", "LR", "IC", "ID", "IL", "NV", "NB", "ND", "RA", "RD", "RP", "RT", "WU", "WE", "WA", "OB", "OL", "FA", "FF", "FU", "PA", "PD", "PI"]) {
      expect(Q_SUBJECTS[k], k).toBeTypeOf("string");
    }
    for (const k of ["LC", "LT", "AS", "AU", "CA", "CE", "CH", "CS", "LW", "XX"]) expect(Q_CONDITIONS[k], k).toBeTypeOf("string");
  });
});

describe("inferDomesticQCode", () => {
  it("maps keywords and conditions", () => {
    expect(inferDomesticQCode("RWY", "RWY 16L/34R CLSD")).toBe("QMRLC");
    expect(inferDomesticQCode("NAV", "NAV VOR U/S")).toBe("QNVAS");
    expect(inferDomesticQCode("OBST", "OBST TOWER LGT OTS")).toBe("QOLAS");
    expect(inferDomesticQCode("AIRSPACE", "AIRSPACE UAS ACT")).toBe("QWUCA");
    expect(inferDomesticQCode(null, "X")).toBeNull();
    expect(inferDomesticQCode("UNKNOWN", "X")).toBeNull();
  });
});
