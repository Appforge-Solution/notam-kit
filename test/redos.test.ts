import { describe, expect, it } from "vitest";
import {
  NotamParseError,
  XmlParseError,
  extractTextShapes,
  parseAixmBasicMessage,
  parseFaaGeoJson,
  parseNotam,
  parseNotamFeed,
  parseSchedule,
  parseVerticalLimit,
  parseXml,
} from "../src/index.js";

const KIB = 1024;
const SIZES = [25 * KIB, 50 * KIB, 100 * KIB] as const;
/**
 * Every 100 KiB adversarial input must finish well under this (median ms per
 * call over SCALING_ROUNDS batches). Shared CI runners (process.env.CI) get
 * 50 ms; the linear-scaling slope assertion is unchanged everywhere.
 */
const BUDGET_MS = process.env["CI"] ? 50 : 30;
const RUNS = 7;
/** Rounds of the round-robin scaling measurement (median taken). */
const SCALING_ROUNDS = 5;

function repeatTo(unit: string, size: number): string {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

type ErrorClass = abstract new (...args: never[]) => Error;

/**
 * Runs `fn` once to warm up and record its outcome, then RUNS more times and
 * returns the median duration. Only errors of the `expected` classes are
 * tolerated (they are part of the outcome); anything else fails the test.
 * Every run must produce the same outcome.
 */
function measure<T>(fn: () => T, expected: readonly ErrorClass[] = []): { ms: number; value: T | Error } {
  const once = (): T | Error => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof Error && expected.some((cls) => err instanceof cls)) return err;
      throw err;
    }
  };
  const first = once();
  const kind = (v: T | Error): string => (v instanceof Error ? `${v.name}: ${v.message}` : "value");
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    const v = once();
    times.push(performance.now() - t0);
    expect(kind(v)).toBe(kind(first));
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(RUNS / 2)] as number, value: first };
}

/**
 * Milliseconds per call: repeats `fn` until at least 10 ms have elapsed, so
 * timer resolution and single garbage-collection pauses average out.
 */
function perCall(fn: () => void): number {
  let calls = 0;
  const t0 = performance.now();
  let elapsed = 0;
  do {
    fn();
    calls++;
    elapsed = performance.now() - t0;
  } while (elapsed < 10 && calls < 10_000);
  return elapsed / calls;
}

const median = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;

/**
 * Checks the outcome (via {@link measure}) and asserts the median time per
 * call of `fn` on its 100 KiB input is under {@link BUDGET_MS}.
 */
function expectFast<T>(label: string, fn: () => T, expected: readonly ErrorClass[] = []): T | Error {
  const { value } = measure(fn, expected);
  const quiet = (): void => {
    try {
      fn();
    } catch (err) {
      if (!(err instanceof Error && expected.some((cls) => err instanceof cls))) throw err;
    }
  };
  const ms = median(Array.from({ length: SCALING_ROUNDS }, () => perCall(quiet)));
  expect(ms, `${label}: median ${ms.toFixed(2)} ms per call`).toBeLessThan(BUDGET_MS);
  return value;
}

/**
 * Times `make(size)()` at 25, 50 and 100 KiB and asserts linear growth.
 * Each round samples the sizes palindromically (25, 50, 100, 50, 25) so load
 * drift cancels, then fits the log-log slope of time against size: linear
 * code has slope ≈ 1, quadratic ≈ 2. The median slope over the rounds must
 * stay below 1.6 (25 → 100 KiB under ~9x). Unexpected exceptions propagate.
 */
function expectLinear(label: string, make: (size: number) => () => unknown, expected: readonly ErrorClass[] = []): void {
  const fns = SIZES.map((size) => {
    const fn = make(size);
    return (): void => {
      try {
        fn();
      } catch (err) {
        if (!(err instanceof Error && expected.some((cls) => err instanceof cls))) throw err;
      }
    };
  });
  const [f25, f50, f100] = fns as [() => void, () => void, () => void];
  for (const fn of fns) fn();
  const xs = SIZES.map((n) => Math.log(n));
  const mx = (xs[0]! + xs[1]! + xs[2]!) / 3;
  const slopes: number[] = [];
  const rows: string[] = [];
  for (let round = 0; round < SCALING_ROUNDS; round++) {
    const a25 = perCall(f25);
    const a50 = perCall(f50);
    const t100 = perCall(f100);
    const b50 = perCall(f50);
    const b25 = perCall(f25);
    const ts = [(a25 + b25) / 2, (a50 + b50) / 2, t100];
    const ys = ts.map((t) => Math.log(t));
    const my = (ys[0]! + ys[1]! + ys[2]!) / 3;
    let num = 0;
    let den = 0;
    for (let i = 0; i < 3; i++) {
      num += (xs[i]! - mx) * (ys[i]! - my);
      den += (xs[i]! - mx) ** 2;
    }
    slopes.push(num / den);
    rows.push(ts.map((t) => t.toFixed(3)).join("/"));
  }
  const slope = median(slopes);
  expect(slope, `${label}: slope ${slope.toFixed(2)}, 25/50/100 KiB ms per round: ${rows.join(", ")}`).toBeLessThan(1.6);
}

interface Case {
  make: (size: number) => string;
  /** null = parseNotam returns a NOTAM; otherwise the expected NotamParseError message prefix. */
  notamError: string | null;
  /** parseNotamFeed result at 100 KiB. */
  feed: { notams: number; errors: number };
}

const NO_HEADER = "No NOTAM header";
const F_FLOOD_PREFIX = "(A0001/26 NOTAMN\nQ) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005\nA) LHBP B) 2612010600\nE) ";

const ADVERSARIAL: Record<string, Case> = {
  "nested parens": { make: (n) => repeatTo("(", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "marker flood": { make: (n) => repeatTo("Q) A) B) C) D) E) F) G) ", n), notamError: null, feed: { notams: 1, errors: 0 } },
  "F) flood inside E)": { make: (n) => `${F_FLOOD_PREFIX}${repeatTo("F) X ", n)}`, notamError: null, feed: { notams: 1, errors: 0 } },
  "header lookalikes": { make: (n) => repeatTo("A1234/26 NOTAM A1/2 NOTAMX ", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  digits: { make: (n) => repeatTo("4726", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "coordinate fragments": { make: (n) => repeatTo("4726N 0191", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "coordinates without separators": { make: (n) => repeatTo("4726N01915E", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "decimal storm": { make: (n) => repeatTo("47.4.4.4N ", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "RADIUS spam": { make: (n) => repeatTo("RADIUS 5NM RADIUS ", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "radius + coordinate grid": { make: (n) => repeatTo("RADIUS 5NM CENTRED ON 4726N01915E - ", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "schedule tokens": { make: (n) => repeatTo("MON-FRI 0700- SR MINUS PLUS EXC HOL JAN 01-", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
  "domestic bangs": { make: (n) => repeatTo("!DEN 12/045 DEN RWY CLSD\n", n), notamError: null, feed: { notams: 4096, errors: 0 } },
  whitespace: { make: (n) => repeatTo(" \t\n", n), notamError: "Empty NOTAM input", feed: { notams: 0, errors: 0 } },
  "unicode dms": { make: (n) => repeatTo("47°26'30\"N 019°", n), notamError: NO_HEADER, feed: { notams: 0, errors: 1 } },
};

describe("ReDoS / linear-time guarantees (25-100 KiB adversarial input, 100 KiB < 30 ms locally, 50 ms on CI)", () => {
  for (const [name, c] of Object.entries(ADVERSARIAL)) {
    it(`text parsers: ${name}`, () => {
      const input = c.make(100 * KIB);
      expect(input.length).toBeGreaterThanOrEqual(100 * KIB);

      const notam = expectFast(`parseNotam ${name}`, () => parseNotam(input), [NotamParseError]);
      if (c.notamError === null) expect(notam).not.toBeInstanceOf(Error);
      else expect(notam instanceof NotamParseError && notam.message.startsWith(c.notamError)).toBe(true);

      const feed = expectFast(`parseNotamFeed ${name}`, () => parseNotamFeed(input));
      if (feed instanceof Error) throw feed;
      expect({ notams: feed.notams.length, errors: feed.errors.length }).toEqual(c.feed);

      const shapes = expectFast(`extractTextShapes ${name}`, () => extractTextShapes(input));
      expect(Array.isArray(shapes)).toBe(true);

      const schedule = expectFast(`parseSchedule ${name}`, () => parseSchedule(input));
      if (schedule instanceof Error) throw schedule;
      expect(schedule.unparsed.length).toBeLessThanOrEqual(32);

      expectLinear(name, (n) => {
        const text = c.make(n);
        return () => {
          try {
            parseNotam(text);
          } catch (err) {
            if (!(err instanceof NotamParseError)) throw err;
          }
          parseNotamFeed(text);
          extractTextShapes(text);
          parseSchedule(text);
        };
      });
    });
  }

  it("vertical limit parser is bounded", () => {
    expect(expectFast("parseVerticalLimit", () => parseVerticalLimit(repeatTo("9", 100 * KIB)))).toBeNull();
  });

  it.each([
    ["unclosed tags", (n: number) => repeatTo("<", n), "Invalid tag at offset 0"],
    ["unterminated attribute", (n: number) => `<a b="${repeatTo("x", n)}`, "Unterminated attribute b"],
    ["comment openers", (n: number) => repeatTo("<!--", n), "Unterminated comment"],
    ["deep nesting", (n: number) => repeatTo("<a>", n), "Nesting deeper than 256"],
    ["many siblings", (n: number) => `<r>${repeatTo("<x/>", n)}</r>`, null],
    ["entity soup", (n: number) => `<r>${repeatTo("&amp;&#;&", n)}</r>`, null],
  ] as const)("XML: %s", (name, make, error) => {
    const input = make(100 * KIB);
    const xml = expectFast(`parseXml ${name}`, () => parseXml(input), [XmlParseError]);
    if (error === null) expect(xml).not.toBeInstanceOf(Error);
    else expect(xml instanceof XmlParseError && xml.message).toBe(error);
    const aixm = expectFast(`parseAixmBasicMessage ${name}`, () => parseAixmBasicMessage(input));
    if (aixm instanceof Error) throw aixm;
    expect(aixm.notams).toEqual([]);
    expect(aixm.errors.map((e) => e.message)).toEqual(error === null ? [] : [error]);
    expectLinear(`XML ${name}`, (n) => {
      const text = make(n);
      return () => parseAixmBasicMessage(text);
    });
  });

  it("FAA adapter on a large malformed string", () => {
    const input = repeatTo("{[", 100 * KIB);
    const value = expectFast("parseFaaGeoJson", () => parseFaaGeoJson(input));
    if (value instanceof Error) throw value;
    expect(value.notams).toEqual([]);
    expect(value.errors[0]?.message).toMatch(/^Invalid JSON/u);
    expectLinear("FAA malformed", (n) => {
      const input = repeatTo("{[", n);
      return () => parseFaaGeoJson(input);
    });
  });

  it("a 1 MB feed of 2 000 valid NOTAMs parses in linear time", () => {
    const one = `(A1234/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612151800 EST
D) MON-FRI 0700-1600
E) RWY 13R/31L CLSD WI AREA 473000N0190000E - 473100N0190600E - 472800N0190700E.
F) SFC G) 3500FT AMSL)
`;
    const big = one.repeat(2000);
    const small = one.repeat(500);
    const { value, ms } = measure(() => parseNotamFeed(big));
    if (value instanceof Error) throw value;
    expect(value.notams).toHaveLength(2000);
    expect(value.errors).toHaveLength(0);
    expect(ms).toBeLessThan(2000);
    // Paired per-round ratios: 4x the NOTAMs must stay well below 16x (quadratic) the time.
    const ratios: number[] = [];
    for (let r = 0; r < SCALING_ROUNDS; r++) {
      const a = perCall(() => parseNotamFeed(small));
      const t = perCall(() => parseNotamFeed(big));
      const b = perCall(() => parseNotamFeed(small));
      ratios.push(t / ((a + b) / 2));
    }
    expect(median(ratios), `500 → 2000 NOTAMs time ratios: ${ratios.map((x) => x.toFixed(2)).join(", ")}`).toBeLessThan(9);
  });
});

describe("C4 - formerly quadratic paths scale linearly (25 / 50 / 100 KiB, 100 KiB < 30 ms locally, 50 ms on CI)", () => {
  it("XML entity lookahead is bounded: '&' floods without ';'", () => {
    for (const unit of ["&", "&abcdefghijklmnopqrstuvwxyz0123456789 ", "&#x41 &#65 &lt "]) {
      const make = (n: number): string => `<r>${repeatTo(unit, n)}</r>`;
      const body = repeatTo(unit, 100 * KIB);
      const input = make(100 * KIB);
      const value = expectFast(`entities ${JSON.stringify(unit.slice(0, 8))}`, () => parseXml(input));
      if (value instanceof Error) throw value;
      // Nothing is a complete reference, so the text stays literal.
      expect(value.text).toBe(body);
      expectLinear(`entities ${JSON.stringify(unit.slice(0, 8))}`, (n) => {
        const input = make(n);
        return () => parseXml(input);
      });
    }
  });

  it("distinct A) locations are deduplicated with a Set", () => {
    const codes = (n: number): string[] => {
      const out: string[] = [];
      for (let i = 0; out.length * 5 < n; i++) {
        let v = i;
        let code = "";
        for (let k = 0; k < 4; k++) {
          code = String.fromCharCode(65 + (v % 26)) + code;
          v = Math.floor(v / 26);
        }
        out.push(code);
      }
      return out;
    };
    const make = (n: number): string => `(A0001/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) ${codes(n).join(" ")} B) 2612010600 C) 2612011800
E) RWY CLSD)`;
    const input = make(100 * KIB);
    const value = expectFast("A) locations", () => parseNotam(input));
    if (value instanceof Error) throw value;
    expect(value.locations).toHaveLength(codes(100 * KIB).length);
    expect(new Set(value.locations).size).toBe(value.locations.length);
    expectLinear("A) locations", (n) => {
      const input = make(n);
      return () => parseNotam(input);
    });
  });

  it("sibling AIXM NOTAMs share one cached EventTimeSlice", () => {
    const notam = (i: number): string =>
      `<event:NOTAM><event:series>A</event:series><event:number>${i}</event:number><event:year>2026</event:year><event:location>LHCC</event:location><event:text>X</event:text></event:NOTAM>`;
    const make = (n: number): { xml: string; count: number } => {
      const parts: string[] = [];
      let size = 0;
      for (let i = 1; size < n; i++) {
        const p = notam(i);
        parts.push(p);
        size += p.length;
      }
      const xml = `<m:AIXMBasicMessage xmlns:m="m" xmlns:gml="g" xmlns:event="e"><m:hasMember><event:Event gml:id="E1"><event:timeSlice><event:EventTimeSlice>
<event:textNOTAM>${parts.join("")}</event:textNOTAM>
<gml:validTime><gml:TimePeriod><gml:beginPosition>2026-12-01T00:00:00Z</gml:beginPosition><gml:endPosition>2026-12-02T00:00:00Z</gml:endPosition></gml:TimePeriod></gml:validTime>
</event:EventTimeSlice></event:timeSlice></event:Event></m:hasMember></m:AIXMBasicMessage>`;
      return { xml, count: parts.length };
    };
    const big = make(100 * KIB);
    const value = expectFast("AIXM siblings", () => parseAixmBasicMessage(big.xml));
    if (value instanceof Error) throw value;
    expect(value.errors).toEqual([]);
    expect(value.notams).toHaveLength(big.count);
    expect(value.notams[big.count - 1]?.start).toBe("2026-12-01T00:00:00.000Z");
    expect(value.notams[big.count - 1]?.end).toBe("2026-12-02T00:00:00.000Z");
    expectLinear("AIXM siblings", (n) => {
      const { xml } = make(n);
      return () => parseAixmBasicMessage(xml);
    });
  });
});
