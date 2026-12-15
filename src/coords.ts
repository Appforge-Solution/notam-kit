import { boundaryBefore, isAlnum, isDigit, isSpace } from "./text.js";
import type { LatLon } from "./types.js";

export interface CoordinateMatch extends LatLon {
  /** Offset of the first character of the coordinate pair. */
  start: number;
  /** Offset just past the coordinate pair. */
  end: number;
}

interface Component {
  value: number;
  end: number;
}

const MAX_INT_DIGITS = 7;
const MAX_FRAC_DIGITS = 8;

function isDegreeSign(c: number): boolean {
  return c === 0xb0 || c === 0xba;
}

function isMinuteSign(c: number): boolean {
  return c === 39 || c === 0x2032 || c === 0x2019;
}

function isSecondSign(c: number): boolean {
  return c === 34 || c === 0x2033 || c === 0x201d;
}

function hemisphereSign(c: number, axis: "lat" | "lon"): number {
  if (axis === "lat") {
    if (c === 78) return 1; // N
    if (c === 83) return -1; // S
  } else {
    if (c === 69) return 1; // E
    if (c === 87) return -1; // W
  }
  return 0;
}

/** Reads a run of digits (bounded). Returns [end, digitCount]; digitCount > max means overflow. */
function readDigits(s: string, i: number, max: number): [number, number] {
  let j = i;
  while (j < s.length && isDigit(s.charCodeAt(j))) {
    j++;
    if (j - i > max) return [j, j - i];
  }
  return [j, j - i];
}

function fromCompact(intPart: string, frac: string, axis: "lat" | "lon"): number | null {
  const n = intPart.length;
  const fraction = frac.length > 0 ? Number(`0.${frac}`) : 0;
  let deg: number;
  let min = 0;
  let sec = 0;
  const degDigits = axis === "lat" ? 2 : 3;
  if (n <= degDigits) {
    deg = Number(intPart) + fraction;
  } else if (n === degDigits + 2 || (axis === "lon" && n === 4)) {
    const d = n - 2;
    deg = Number(intPart.slice(0, d));
    min = Number(intPart.slice(d)) + fraction;
  } else if (n === degDigits + 4 || (axis === "lon" && n === 6)) {
    const d = n - 4;
    deg = Number(intPart.slice(0, d));
    min = Number(intPart.slice(d, d + 2));
    sec = Number(intPart.slice(d + 2)) + fraction;
  } else {
    return null;
  }
  if (min >= 60 || sec >= 60) return null;
  return deg + min / 60 + sec / 3600;
}

/**
 * Parses one coordinate component (latitude or longitude) at `pos` in an
 * upper-cased string. Supported shapes (hemisphere letter as prefix or suffix):
 * `4726N`, `472630N`, `472630.5N`, `47.4417N`, `N47.4417`, `47°26'30"N`,
 * and `019°15'00"E`. Lookahead is bounded, so the scan is O(1) per position.
 */
export function parseComponent(s: string, pos: number, axis: "lat" | "lon"): Component | null {
  let i = pos;
  let sign = hemisphereSign(s.charCodeAt(i), axis);
  const prefixed = sign !== 0;
  if (prefixed) {
    i++;
    if (i < s.length && isSpace(s.charCodeAt(i))) i++;
  }
  if (i >= s.length || !isDigit(s.charCodeAt(i))) return null;
  const [intEnd, intCount] = readDigits(s, i, MAX_INT_DIGITS);
  if (intCount > MAX_INT_DIGITS) return null;
  const intPart = s.slice(i, intEnd);
  i = intEnd;
  let value: number | null;

  if (i < s.length && isDegreeSign(s.charCodeAt(i))) {
    // Symbolic DMS: 47°26'30.5"
    const deg = Number(intPart);
    i++;
    let min = 0;
    let sec = 0;
    if (i < s.length && isSpace(s.charCodeAt(i))) i++;
    if (i < s.length && isDigit(s.charCodeAt(i))) {
      const [mEnd, mCount] = readDigits(s, i, 2);
      if (mCount > 2) return null;
      let mStr = s.slice(i, mEnd);
      i = mEnd;
      if (s.charCodeAt(i) === 46 && isDigit(s.charCodeAt(i + 1))) {
        const [fEnd, fCount] = readDigits(s, i + 1, MAX_FRAC_DIGITS);
        if (fCount > MAX_FRAC_DIGITS) return null;
        mStr += s.slice(i, fEnd);
        i = fEnd;
      }
      min = Number(mStr);
      if (i < s.length && isMinuteSign(s.charCodeAt(i))) i++;
      if (i < s.length && isSpace(s.charCodeAt(i))) i++;
      if (i < s.length && isDigit(s.charCodeAt(i))) {
        const [sEnd, sCount] = readDigits(s, i, 2);
        if (sCount > 2) return null;
        let sStr = s.slice(i, sEnd);
        i = sEnd;
        if (s.charCodeAt(i) === 46 && isDigit(s.charCodeAt(i + 1))) {
          const [fEnd, fCount] = readDigits(s, i + 1, MAX_FRAC_DIGITS);
          if (fCount > MAX_FRAC_DIGITS) return null;
          sStr += s.slice(i, fEnd);
          i = fEnd;
        }
        sec = Number(sStr);
        if (i < s.length && isSecondSign(s.charCodeAt(i))) i++;
        else if (isMinuteSign(s.charCodeAt(i)) && isMinuteSign(s.charCodeAt(i + 1))) i += 2;
      }
    }
    if (min >= 60 || sec >= 60) return null;
    value = deg + min / 60 + sec / 3600;
  } else {
    let frac = "";
    if (s.charCodeAt(i) === 46 && isDigit(s.charCodeAt(i + 1))) {
      const [fEnd, fCount] = readDigits(s, i + 1, MAX_FRAC_DIGITS);
      if (fCount > MAX_FRAC_DIGITS) return null;
      frac = s.slice(i + 1, fEnd);
      i = fEnd;
    }
    value = fromCompact(intPart, frac, axis);
  }
  if (value === null) return null;

  if (!prefixed) {
    let j = i;
    if (j < s.length && isSpace(s.charCodeAt(j))) j++;
    sign = hemisphereSign(s.charCodeAt(j), axis);
    if (sign === 0) return null;
    // The suffix letter must not start a longer word ("12 NM"), but digits may
    // follow directly ("4726N01915E" or the Q) line radius in "01915E005").
    if (j + 1 < s.length && isAlnum(s.charCodeAt(j + 1)) && !isDigit(s.charCodeAt(j + 1))) {
      return null;
    }
    i = j + 1;
  }
  const limit = axis === "lat" ? 90 : 180;
  if (value > limit) return null;
  return { value: sign * value, end: i };
}

/**
 * Parses a latitude/longitude pair at `pos` of an upper-cased string.
 * Separators between the halves may be nothing, whitespace, `/` or `,`.
 */
export function parseCoordinatePairAt(s: string, pos: number): CoordinateMatch | null {
  const lat = parseComponent(s, pos, "lat");
  if (!lat) return null;
  let i = lat.end;
  let skipped = 0;
  while (i < s.length && skipped < 3) {
    const c = s.charCodeAt(i);
    if (isSpace(c) || c === 47 || c === 44) {
      i++;
      skipped++;
    } else break;
  }
  const lon = parseComponent(s, i, "lon");
  if (!lon) return null;
  return { lat: lat.value, lon: lon.value, start: pos, end: lon.end };
}

/**
 * Finds every coordinate pair in an upper-cased text. Each position is tried
 * at most once with bounded lookahead, so the scan is linear in text length.
 */
export function findCoordinates(s: string): CoordinateMatch[] {
  const out: CoordinateMatch[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if ((isDigit(c) || c === 78 || c === 83) && boundaryBefore(s, i)) {
      const m = parseCoordinatePairAt(s, i);
      if (m) {
        out.push(m);
        i = m.end;
        continue;
      }
    }
    i++;
  }
  return out;
}

/**
 * Parses the Q) line location field, e.g. `4726N01915E005` → center + radius 5 NM.
 */
export function parseQLocation(field: string): { center: LatLon | null; radiusNm: number | null } {
  const s = field.trim();
  const pair = parseCoordinatePairAt(s, 0);
  if (!pair) {
    return { center: null, radiusNm: null };
  }
  let i = pair.end;
  while (i < s.length && isSpace(s.charCodeAt(i))) i++;
  const [end, count] = readDigits(s, i, 3);
  const radiusNm = count > 0 && count <= 3 && end === s.length ? Number(s.slice(i, end)) : null;
  return { center: { lat: pair.lat, lon: pair.lon }, radiusNm };
}
