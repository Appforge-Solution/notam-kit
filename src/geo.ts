import type { Position } from "./geojson.js";

/** Mean Earth radius in nautical miles (spherical WGS 84 approximation). */
export const EARTH_RADIUS_NM = 3440.065;
export const NM_PER_KM = 1 / 1.852;
export const NM_PER_METRE = 1 / 1852;

const RAD = Math.PI / 180;

/** Normalizes a longitude to [-180, 180] in O(1) (no loops, safe for huge values). */
export function normalizeLon(lon: number): number {
  let l = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (l === -180 && lon > 0) l = 180;
  return l;
}

/** Signed longitude difference `lon - ref` wrapped to [-180, 180). O(1). */
export function lonDelta(lon: number, ref: number): number {
  return ((((lon - ref + 180) % 360) + 360) % 360) - 180;
}

/** `lon` shifted by a multiple of 360° so it lies within 180° of `ref`. O(1). */
export function wrapLonNear(lon: number, ref: number): number {
  return ref + lonDelta(lon, ref);
}

/** True for a finite `[lon, lat]` with -180 ≤ lon ≤ 180 and -90 ≤ lat ≤ 90. */
export function isValidPosition(p: unknown): p is Position {
  if (!Array.isArray(p) || p.length < 2) return false;
  const lon: unknown = p[0];
  const lat: unknown = p[1];
  return typeof lon === "number" && typeof lat === "number" && Number.isFinite(lon) && Number.isFinite(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

/** Throws a RangeError naming `what` unless every position is a valid geographic coordinate. */
export function assertValidPositions(points: readonly unknown[], what: string): void {
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!isValidPosition(p)) {
      let shown = "";
      try {
        shown = JSON.stringify(p) ?? String(p);
      } catch {
        shown = String(p);
      }
      throw new RangeError(`${what} ${i} is not a valid [lon, lat] position (lon -180..180, lat -90..90): ${shown.slice(0, 80)}`);
    }
  }
}

/**
 * Widest longitude accepted by the ring helpers. Unwrapped rings (continuous
 * across the antimeridian) may leave [-180, 180] by up to one extra turn;
 * anything beyond is garbage and is rejected before any loop runs.
 */
export const MAX_UNWRAPPED_LON = 540;

/**
 * Throws a RangeError unless every position is finite with -90 ≤ lat ≤ 90
 * and |lon| ≤ {@link MAX_UNWRAPPED_LON} (unwrapped longitudes allowed).
 */
export function assertRingPositions(points: readonly unknown[], what: string): void {
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const ok =
      Array.isArray(p) &&
      p.length >= 2 &&
      typeof p[0] === "number" &&
      typeof p[1] === "number" &&
      Number.isFinite(p[0]) &&
      Number.isFinite(p[1]) &&
      Math.abs(p[0]) <= MAX_UNWRAPPED_LON &&
      p[1] >= -90 &&
      p[1] <= 90;
    if (!ok) {
      let shown = "";
      try {
        shown = JSON.stringify(p) ?? String(p);
      } catch {
        shown = String(p);
      }
      throw new RangeError(`${what} ${i} is not a valid [lon, lat] position (finite, |lon| <= ${MAX_UNWRAPPED_LON}, lat -90..90): ${shown.slice(0, 80)}`);
    }
  }
}

/** Great-circle distance in NM between two `[lon, lat]` positions (haversine). */
export function distanceNm(a: Position, b: Position): number {
  return angularDistance(a, b) * EARTH_RADIUS_NM;
}

function angularDistance(a: Position, b: Position): number {
  const φ1 = a[1] * RAD;
  const φ2 = b[1] * RAD;
  const dφ = φ2 - φ1;
  const dλ = (b[0] - a[0]) * RAD;
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/**
 * Destination point given start, true bearing (degrees) and distance (NM),
 * on a sphere. The longitude is *not* normalized: it stays continuous with
 * the start longitude so rings can be unwrapped across the antimeridian.
 */
export function destinationPoint(start: Position, bearingDeg: number, distanceNmValue: number): Position {
  const δ = distanceNmValue / EARTH_RADIUS_NM;
  const θ = bearingDeg * RAD;
  const φ1 = start[1] * RAD;
  const λ1 = start[0] * RAD;
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinφ2);
  return [λ2 / RAD, φ2 / RAD];
}

type Vec3 = [number, number, number];

function toVec(p: Position): Vec3 {
  const φ = p[1] * RAD;
  const λ = p[0] * RAD;
  const c = Math.cos(φ);
  return [c * Math.cos(λ), c * Math.sin(λ), Math.sin(φ)];
}

function fromVec(v: Vec3): Position {
  const lat = Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD;
  const lon = Math.atan2(v[1], v[0]) / RAD;
  return [lon, lat];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Angle between two unit vectors, numerically stable for tiny and near-π angles. */
function angleBetween(a: Vec3, b: Vec3): number {
  return Math.atan2(Math.hypot(...cross(a, b)), dot(a, b));
}

/**
 * Shortest distance (NM) from point `p` to the great-circle segment `a`-`b`.
 * When the perpendicular foot falls on the segment this is the cross-track
 * distance; otherwise it is the distance to the nearer endpoint. Symmetric:
 * `(a, b)` and `(b, a)` always give the same result.
 */
export function distanceToSegmentNm(p: Position, a: Position, b: Position): number {
  const va = toVec(a);
  const vb = toVec(b);
  const vp = toVec(p);
  const endpoints = Math.min(angleBetween(vp, va), angleBetween(vp, vb));
  const n = cross(va, vb);
  const nLen = Math.hypot(...n);
  // Coincident or antipodal endpoints: the great circle is undefined.
  if (nLen < 1e-15) return endpoints * EARTH_RADIUS_NM;
  const nu: Vec3 = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
  const s = dot(vp, nu);
  // Foot of the perpendicular on the great circle.
  const foot: Vec3 = [vp[0] - s * nu[0], vp[1] - s * nu[1], vp[2] - s * nu[2]];
  const footLen = Math.hypot(...foot);
  if (footLen < 1e-15) return endpoints * EARTH_RADIUS_NM; // p is a pole of the great circle
  const f: Vec3 = [foot[0] / footLen, foot[1] / footLen, foot[2] / footLen];
  const onArc = dot(cross(va, f), nu) >= 0 && dot(cross(f, vb), nu) >= 0;
  if (!onArc) return endpoints * EARTH_RADIUS_NM;
  const xt = Math.asin(Math.max(-1, Math.min(1, Math.abs(s))));
  return Math.min(xt, endpoints) * EARTH_RADIUS_NM;
}

/** Longest sub-segment (NM) used to follow a straight lon/lat polygon edge on the sphere. */
const PLANAR_EDGE_STEP_NM = 2;
/** Most sub-segments one polygon edge is split into. */
const PLANAR_EDGE_MAX_STEPS = 2048;

/**
 * Shortest distance (NM) from `p` to the polygon edge `a`-`b` interpreted as
 * a straight line in lon/lat (RFC 7946 §3.1.1 and the same model used by
 * {@link pointInPolygon}), not as a great-circle arc. The edge is followed
 * by linear interpolation in lon/lat in ≤ 2 NM steps (the great circle
 * through each step deviates from the straight edge by well under 0.001 NM),
 * so a point can never fall between the planar edge used by point-in-polygon
 * and a great-circle arc used for distance. `a` and `b` must be in one
 * continuous (unwrapped) longitude frame.
 */
export function distanceToPlanarEdgeNm(p: Position, a: Position, b: Position): number {
  const dLon = b[0] - a[0];
  const dLat = b[1] - a[1];
  // Upper bound of the edge length: longitude degrees are widest at the lowest |lat| on the edge.
  const minAbsLat = a[1] * b[1] <= 0 ? 0 : Math.min(Math.abs(a[1]), Math.abs(b[1]));
  const approxNm = Math.hypot(dLat, dLon * Math.cos(minAbsLat * RAD)) * 60;
  const steps = Math.max(1, Math.min(PLANAR_EDGE_MAX_STEPS, Math.ceil(approxNm / PLANAR_EDGE_STEP_NM)));
  if (steps === 1) return distanceToSegmentNm(p, a, b);
  let best = Number.POSITIVE_INFINITY;
  let prev: Position = a;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const cur: Position = i === steps ? b : [a[0] + t * dLon, a[1] + t * dLat];
    const d = distanceToSegmentNm(p, prev, cur);
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

/**
 * Points along the great circle from `a` to `b` (spherical linear
 * interpolation) so that no step exceeds `maxStepNm`. The first point is `a`,
 * the last is `b`; longitudes are continuous with `a` (they may leave
 * [-180, 180] when the leg crosses the antimeridian). At most `maxSteps`
 * steps are produced.
 */
export function densifyGreatCircle(a: Position, b: Position, maxStepNm = 10, maxSteps = 4096): Position[] {
  const va = toVec(a);
  const vb = toVec(b);
  const ω = angleBetween(va, vb);
  const steps = Math.max(1, Math.min(maxSteps, Math.ceil((ω * EARTH_RADIUS_NM) / Math.max(maxStepNm, 1e-6))));
  const out: Position[] = [[a[0], a[1]]];
  const sinω = Math.sin(ω);
  let prevLon = a[0];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    let p: Position;
    if (sinω < 1e-12) {
      p = [a[0] + t * lonDelta(b[0], a[0]), a[1] + t * (b[1] - a[1])];
    } else {
      const k1 = Math.sin((1 - t) * ω) / sinω;
      const k2 = Math.sin(t * ω) / sinω;
      p = fromVec([k1 * va[0] + k2 * vb[0], k1 * va[1] + k2 * vb[1], k1 * va[2] + k2 * vb[2]]);
    }
    const lon = wrapLonNear(p[0], prevLon);
    out.push([lon, p[1]]);
    prevLon = lon;
  }
  out.push([wrapLonNear(b[0], prevLon), b[1]]);
  return out;
}

/** Shortest distance (NM) from `p` to a polyline of `[lon, lat]` waypoints. */
export function distanceToPolylineNm(p: Position, line: readonly Position[]): number {
  const first = line[0];
  if (first === undefined) return Number.POSITIVE_INFINITY;
  if (line.length === 1) return distanceNm(p, first);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;
    const d = distanceToSegmentNm(p, a, b);
    if (d < best) best = d;
  }
  return best;
}

/** Signed planar area of a ring (positive = counter-clockwise). */
export function signedArea(ring: readonly Position[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (a === undefined || b === undefined) continue;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/** Closes a ring if needed and orients it counter-clockwise (RFC 7946 §3.1.6). */
export function closeAndOrient(ring: Position[]): Position[] {
  const out = ring.map((p) => [p[0], p[1]] as Position);
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) out.push([first[0], first[1]]);
  if (signedArea(out) < 0) out.reverse();
  return out;
}

/** Ray-casting point-in-ring test in planar lon/lat. Open and closed rings behave the same. */
export function pointInRing(p: Position, ring: readonly Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a === undefined || b === undefined) continue;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function orientation(a: Position, b: Position, c: Position): number {
  const v = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  return v === 0 ? 0 : v > 0 ? 1 : 2;
}

function onSegment(a: Position, b: Position, c: Position): boolean {
  return b[0] <= Math.max(a[0], c[0]) && b[0] >= Math.min(a[0], c[0]) && b[1] <= Math.max(a[1], c[1]) && b[1] >= Math.min(a[1], c[1]);
}

/** Planar segment intersection test. */
export function segmentsIntersect(p1: Position, q1: Position, p2: Position, q2: Position): boolean {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

/** Point-in-polygon with holes: inside the outer ring and outside every hole. */
export function pointInPolygon(p: Position, outer: readonly Position[], holes: readonly (readonly Position[])[] = []): boolean {
  if (!pointInRing(p, outer)) return false;
  for (const h of holes) if (pointInRing(p, h)) return false;
  return true;
}

/** Returns a copy of the ring with the first position repeated at the end (no-op when already closed). */
export function closeRing(ring: readonly Position[]): Position[] {
  const out = ring.map((p) => [p[0], p[1]] as Position);
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && (first[0] !== last[0] || first[1] !== last[1])) out.push([first[0], first[1]]);
  return out;
}

/** Makes each successive longitude continuous with the previous (|Δlon| ≤ 180). O(1) per vertex. */
export function unwrapRing(ring: readonly Position[]): Position[] {
  assertRingPositions(ring, "Ring position");
  const out: Position[] = [];
  let prev: number | null = null;
  for (const p of ring) {
    const lon: number = prev === null ? p[0] : wrapLonNear(p[0], prev);
    out.push([lon, p[1]]);
    prev = lon;
  }
  return out;
}

function clipHalfPlane(poly: Position[], boundary: number, keepGreater: boolean): Position[] {
  const out: Position[] = [];
  const inside = (p: Position): boolean => (keepGreater ? p[0] >= boundary : p[0] <= boundary);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    if (cur === undefined || prev === undefined) continue;
    const curIn = inside(cur);
    const prevIn = inside(prev);
    if (curIn !== prevIn) {
      const t = (boundary - prev[0]) / (cur[0] - prev[0]);
      out.push([boundary, prev[1] + t * (cur[1] - prev[1])]);
    }
    if (curIn) out.push(cur);
  }
  return out;
}

/**
 * Splits an unwrapped ring at the antimeridian (and at any further ±180°
 * multiple) into normalized, closed, counter-clockwise rings. Rings that do
 * not cross are returned as a single normalized ring (RFC 7946 §3.1.9).
 */
export function splitAtAntimeridian(ring: readonly Position[]): Position[][] {
  assertRingPositions(ring, "Ring position");
  const open = ring.slice();
  const first = open[0];
  const last = open[open.length - 1];
  if (first && last && open.length > 1 && first[0] === last[0] && first[1] === last[1]) open.pop();
  if (open.length < 3) return [];
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  for (const p of open) {
    if (p[0] < minLon) minLon = p[0];
    if (p[0] > maxLon) maxLon = p[0];
  }
  const kMin = Math.floor((minLon + 180) / 360);
  const kMax = Math.ceil((maxLon + 180) / 360) - 1;
  if (kMin >= kMax) {
    const shift = -360 * kMin;
    return [closeAndOrient(open.map((p) => [clampLon(p[0] + shift), clampLat(p[1])] as Position))];
  }
  const out: Position[][] = [];
  for (let k = kMin; k <= kMax; k++) {
    const west = -180 + 360 * k;
    const east = 180 + 360 * k;
    let piece = clipHalfPlane(open, west, true);
    piece = clipHalfPlane(piece, east, false);
    if (piece.length < 3) continue;
    const shifted = piece.map((p) => [clampLon(p[0] - 360 * k), clampLat(p[1])] as Position);
    const closed = closeAndOrient(shifted);
    if (Math.abs(signedArea(closed)) > 1e-12) out.push(closed);
  }
  return out;
}

/** Closes a ring and orients it clockwise (RFC 7946 interior ring). */
function closeAndOrientHole(ring: Position[]): Position[] {
  const out = closeAndOrient(ring);
  out.reverse();
  return out;
}

/**
 * Splits a polygon with holes at the antimeridian into RFC 7946 polygons:
 * `[outer (CCW), ...holes (CW)]`, normalized longitudes. Holes are clipped
 * with the same halves as the outer ring and attached to the matching piece.
 */
export function splitPolygonAtAntimeridian(outer: readonly Position[], holes: readonly (readonly Position[])[] = []): Position[][][] {
  assertRingPositions(outer, "Outer ring position");
  for (const h of holes) assertRingPositions(h, "Hole position");
  // Always unwrap: a normalized ring whose edges cross ±180° (179 → -179)
  // must be made continuous before it can be split (idempotent otherwise).
  const out0 = unwrapRing(outer);
  if (holes.length === 0) return splitAtAntimeridian(out0).map((r) => [r]);
  const ref = out0[0]?.[0] ?? 0;
  const openOf = (r: readonly Position[]): Position[] => {
    const o = r.slice();
    const f = o[0];
    const l = o[o.length - 1];
    if (f && l && o.length > 1 && f[0] === l[0] && f[1] === l[1]) o.pop();
    return o;
  };
  const open = openOf(out0);
  if (open.length < 3) return [];
  const openHoles = holes
    .map((h) => {
      const first = h[0];
      if (!first) return [];
      const shifted = unwrapRing([[wrapLonNear(first[0], ref), first[1]], ...h.slice(1)]);
      return openOf(shifted);
    })
    .filter((h) => h.length >= 3);
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  for (const p of open) {
    if (p[0] < minLon) minLon = p[0];
    if (p[0] > maxLon) maxLon = p[0];
  }
  const kMin = Math.floor((minLon + 180) / 360);
  const kMax = Math.ceil((maxLon + 180) / 360) - 1;
  const norm = (r: Position[], k: number): Position[] => r.map((p) => [clampLon(p[0] - 360 * k), clampLat(p[1])] as Position);
  if (kMin >= kMax) {
    return [[closeAndOrient(norm(open, kMin)), ...openHoles.map((h) => closeAndOrientHole(norm(h, kMin)))]];
  }
  const result: Position[][][] = [];
  for (let k = kMin; k <= kMax; k++) {
    const west = -180 + 360 * k;
    const east = 180 + 360 * k;
    const clip = (r: Position[]): Position[] => clipHalfPlane(clipHalfPlane(r, west, true), east, false);
    const piece = clip(open);
    if (piece.length < 3) continue;
    const closed = closeAndOrient(norm(piece, k));
    if (Math.abs(signedArea(closed)) <= 1e-12) continue;
    const poly: Position[][] = [closed];
    for (const h of openHoles) {
      const hp = clip(h);
      if (hp.length < 3) continue;
      const hc = closeAndOrientHole(norm(hp, k));
      if (Math.abs(signedArea(hc)) > 1e-12) poly.push(hc);
    }
    result.push(poly);
  }
  return result;
}

function clampLon(lon: number): number {
  const r = Math.round(lon * 1e9) / 1e9;
  return Math.max(-180, Math.min(180, r));
}

function clampLat(lat: number): number {
  const r = Math.round(lat * 1e9) / 1e9;
  return Math.max(-90, Math.min(90, r));
}

/**
 * Geodesic circle approximated by `vertices` points, returned as one or more
 * closed counter-clockwise rings in normalized longitudes. Circles crossing
 * the antimeridian are split; circles enclosing a pole become a polar cap.
 */
export function circleRings(center: Position, radiusNm: number, vertices = 64): Position[][] {
  const n = Math.max(8, Math.min(1440, Math.floor(vertices)));
  const pts: Position[] = [];
  // Decreasing bearings trace the circle counter-clockwise in lon/lat.
  for (let i = 0; i < n; i++) pts.push(destinationPoint(center, 360 - (360 * i) / n, radiusNm));
  const unwrapped = unwrapRing(pts);
  const firstPt = unwrapped[0];
  const lastPt = unwrapped[unwrapped.length - 1];
  if (!firstPt || !lastPt) return [];
  const closing = destinationPoint(center, 0, radiusNm);
  const closeLon = wrapLonNear(closing[0], lastPt[0]);
  const wind = closeLon - firstPt[0];
  if (Math.abs(wind) > 180) {
    // Encloses a pole: close the ring along the pole.
    const poleLat = center[1] >= 0 ? 90 : -90;
    const cap: Position[] = [...unwrapped, [closeLon, closing[1]], [closeLon, poleLat], [firstPt[0], poleLat]];
    return splitAtAntimeridian(cap);
  }
  return splitAtAntimeridian(unwrapped);
}
