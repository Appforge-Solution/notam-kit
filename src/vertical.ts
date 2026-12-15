import { allDigits, collapseSpaces, digitsValue, isDigit, parseUnsignedDecimal, tokenize, upperAligned } from "./text.js";
import type { VerticalLimit, VerticalReference } from "./types.js";

export const FEET_PER_METRE = 3.280839895;

const REFERENCES: Readonly<Record<string, VerticalReference>> = {
  AMSL: "AMSL",
  MSL: "AMSL",
  ALT: "AMSL",
  AGL: "AGL",
  SFC: "AGL",
  GND: "AGL",
  AAL: "AAL",
  STD: "STD",
};

function base(raw: string): Omit<VerticalLimit, "kind"> {
  return { raw, value: null, unit: null, reference: null, feet: null, referenceAssumed: false };
}

/**
 * Normalizes an item F)/G) vertical limit: `SFC`, `GND`, `UNL`, `FL095`,
 * `FL 95`, `3500FT AMSL`, `3500 FT MSL`, `1500FT AGL`, `500M AGL`, `2000FT`.
 * Returns null when the value is not a recognizable limit. The whole value
 * must be the limit: trailing words (`1500FT AGL REMAINS IN FORCE`) make it
 * prose, not a vertical limit.
 */
export function parseVerticalLimit(input: string): VerticalLimit | null {
  const raw = collapseSpaces(input);
  if (raw.length === 0 || raw.length > 64) return null;
  const s = upperAligned(raw);
  const toks = tokenize(s).map((t) => t.text);
  const first = toks[0];
  if (first === undefined) return null;

  if (first === "SFC" || first === "GND") {
    if (toks.length !== 1) return null;
    return { ...base(raw), kind: "surface", value: 0, unit: "FT", reference: "SFC", feet: 0 };
  }
  if (first === "UNL" || first === "UNLTD" || first === "UNLIMITED") {
    if (toks.length !== 1) return null;
    return { ...base(raw), kind: "unlimited", reference: null };
  }
  if (first.startsWith("FL")) {
    const rest = first.length > 2 ? first.slice(2) : (toks[1] ?? "");
    if (toks.length !== (first.length > 2 ? 1 : 2)) return null;
    if (rest.length === 0 || !allDigits(rest) || rest.length > 3) return null;
    const fl = digitsValue(rest);
    return { ...base(raw), kind: "flight-level", value: fl, unit: "FL", reference: "STD", feet: fl * 100 };
  }

  // Numeric: <number>[unit] [reference]
  let i = 0;
  while (i < first.length && (isDigit(first.charCodeAt(i)) || first.charAt(i) === ".")) i++;
  if (i === 0 || i > 7) return null;
  const value = parseUnsignedDecimal(first.slice(0, i));
  if (value === null) return null;
  let unitText = first.slice(i);
  let next = 1;
  if (unitText === "" && (toks[1] === "FT" || toks[1] === "M" || toks[1] === "F")) {
    unitText = toks[1];
    next = 2;
  }
  let unit: "FT" | "M";
  if (unitText === "" || unitText === "FT" || unitText === "F") unit = "FT";
  else if (unitText === "M") unit = "M";
  else return null;
  const refToken = toks[next];
  let reference: VerticalReference | null = null;
  let referenceAssumed = false;
  if (refToken !== undefined) {
    reference = REFERENCES[refToken] ?? null;
    if (reference === null) return null;
    // Nothing may follow the reference: anything else is prose.
    if (toks.length !== next + 1) return null;
  } else {
    reference = "AMSL";
    referenceAssumed = true;
  }
  const feet = unit === "M" ? Math.round(value * FEET_PER_METRE) : value;
  return {
    raw,
    kind: reference === "AMSL" || reference === "STD" ? "altitude" : "height",
    value,
    unit,
    reference,
    feet,
    referenceAssumed,
  };
}

/**
 * Finds a vertical range such as `SFC-3000FT AGL` or `1500FT-FL180` in
 * free text (US Domestic / FDC NOTAMs). Linear scan over whitespace tokens.
 */
export function findVerticalRange(text: string): { lower: VerticalLimit; upper: VerticalLimit } | null {
  const up = upperAligned(text);
  const toks = tokenize(up);
  for (let t = 0; t < toks.length; t++) {
    const tok = toks[t];
    if (tok === undefined) continue;
    const dash = tok.text.indexOf("-");
    if (dash <= 0 || dash === tok.text.length - 1 || tok.text.length > 24) continue;
    const left = tok.text.slice(0, dash);
    const right = tok.text.slice(dash + 1);
    const firstChar = right.charCodeAt(0);
    if (!(isDigit(firstChar) || right.startsWith("FL") || right.startsWith("UNL"))) continue;
    // Bare digit pairs ("0700-1600") are schedules, not altitudes.
    if (allDigits(right)) continue;
    const lower = parseVerticalLimit(left);
    if (!lower) continue;
    const nextTok = toks[t + 1]?.text;
    const withRef = nextTok !== undefined && REFERENCES[nextTok] !== undefined ? `${right} ${nextTok}` : right;
    const upper = parseVerticalLimit(withRef) ?? parseVerticalLimit(right);
    if (!upper) continue;
    // When only the upper bound carries a reference ("1000-3000FT AGL"), share it.
    if (lower.referenceAssumed && upper.reference !== null && lower.kind !== "surface" && lower.kind !== "flight-level") {
      lower.reference = upper.reference;
      lower.referenceAssumed = false;
      lower.kind = upper.kind;
    }
    return { lower, upper };
  }
  return null;
}
