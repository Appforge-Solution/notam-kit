import {
  assertValidPositions,
  closeRing,
  densifyGreatCircle,
  distanceNm,
  distanceToPlanarEdgeNm,
  distanceToPolylineNm,
  lonDelta,
  pointInPolygon,
  segmentsIntersect,
  unwrapRing,
  wrapLonNear,
} from "./geo.js";
import type { Position } from "./geojson.js";
import { selectShapes, type GeometryOptions } from "./geometry.js";
import { severityRank } from "./qcode.js";
import { evaluateSchedule, type Activity, type HolidayCalendar } from "./schedule.js";
import { parseIsoUtc, toEpoch } from "./time.js";
import type { Notam, NotamCategory, NotamShape, Severity } from "./types.js";

/**
 * Namespace used to make NOTAM identifiers unique:
 * - `fir` (default): the full 4-letter Q) FIR, falling back to the first
 *   item A) location and then the feed accountability id (`KZNY:A1234/26`).
 * - `issuer`: the issuing office / accountability id supplied by the feed
 *   (FAA `accountId`), falling back to `fir`.
 * - `nationality`: the first two letters of the FIR (`LH:A1234/26`). Coarse:
 *   distinct offices can collide; collisions are reported, never overwritten.
 * - `none`: the bare identifier (single-office feeds).
 */
export type KeyNamespace = "fir" | "issuer" | "nationality" | "none";

export interface KeyOptions {
  /** How NOTAM identifiers are namespaced. Default `fir`. */
  namespace?: KeyNamespace;
  /**
   * Explicit feed namespace prepended to every key (`faa/KZNY:A1234/26`).
   * Use it when merging feeds whose numbering schemes are independent.
   */
  feed?: string;
  /** Custom key function. Receives the identifier and the NOTAM providing context. */
  keyFn?: (id: string, context: Notam) => string;
}

function firOf(n: Notam): string {
  return n.qualifiers?.fir ?? n.locations[0] ?? n.accountId ?? "";
}

function namespaceOf(n: Notam, mode: KeyNamespace): string {
  if (n.format === "us-domestic") return "US";
  if (mode === "issuer") return n.accountId ?? firOf(n);
  if (mode === "nationality") return firOf(n).slice(0, 2);
  return firOf(n);
}

function keyFor(id: string, context: Notam, options: KeyOptions): string {
  if (options.keyFn) return options.keyFn(id, context);
  const mode = options.namespace ?? "fir";
  const base = mode === "none" ? id : `${namespaceOf(context, mode)}:${id}`;
  return options.feed ? `${options.feed}/${base}` : base;
}

/** Storage key of a NOTAM (null when it has no identifier). */
export function notamKey(n: Notam, options: KeyOptions = {}): string | null {
  return n.id === null ? null : keyFor(n.id, n, options);
}

/** Item A) locations as a stable signature, used to tell re-deliveries from distinct NOTAMs. */
function locationSignature(n: Notam): string {
  return n.locations.join(",");
}

/**
 * Two distinct NOTAMs that produced the same key (e.g. two offices reusing a
 * number under a coarse namespace). Both are kept; nothing is overwritten.
 */
export interface KeyCollision {
  key: string;
  /** The record stored under `key`. */
  kept: Notam;
  /** The distinct record with the same key, stored under `storedAs`. */
  other: Notam;
  storedAs: string;
}

interface NotamIndex {
  byKey: Map<string, Notam>;
  /** Base key → every stored key derived from it (the base and its `@locations` variants). */
  variants: Map<string, string[]>;
  anonymous: Notam[];
  collisions: KeyCollision[];
}

function emptyIndex(): NotamIndex {
  return { byKey: new Map(), variants: new Map(), anonymous: [], collisions: [] };
}

function store(index: NotamIndex, base: string, key: string, n: Notam): void {
  if (!index.byKey.has(key)) {
    const list = index.variants.get(base);
    if (list) list.push(key);
    else index.variants.set(base, [key]);
  }
  index.byKey.set(key, n);
}

/**
 * Inserts a NOTAM. A record with the same key and the same item A)
 * locations is a re-delivery and replaces the stored copy. A record with the
 * same key but different locations is a distinct NOTAM: it is stored under a
 * location-qualified key and reported as a collision.
 */
function insert(index: NotamIndex, n: Notam, options: KeyOptions): void {
  const k = notamKey(n, options);
  if (k === null) {
    index.anonymous.push(n);
    return;
  }
  const existing = index.byKey.get(k);
  const sig = locationSignature(n);
  if (existing === undefined || existing.locations.length === 0 || n.locations.length === 0 || locationSignature(existing) === sig) {
    store(index, k, k, n);
    return;
  }
  const storedAs = `${k}@${sig}`;
  if (!index.byKey.has(storedAs)) index.collisions.push({ key: k, kept: existing, other: n, storedAs });
  store(index, k, storedAs, n);
}

function buildIndex(notams: readonly Notam[], options: KeyOptions): NotamIndex {
  const index = emptyIndex();
  for (const n of notams) insert(index, n, options);
  return index;
}

/** Same aerodrome, treating a US 3-letter id and its `K` ICAO form as equal (`JFK` = `KJFK`). */
function sameLocation(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length === 3 && b.length === 4) return b === `K${a}`;
  if (a.length === 4 && b.length === 3) return a === `K${b}`;
  return false;
}

function locationsOverlap(a: readonly string[], b: readonly string[]): boolean {
  for (const x of a) for (const y of b) if (sameLocation(x, y)) return true;
  return false;
}

/**
 * Finds the stored key a NOTAMR/NOTAMC reference points at. Series/number
 * and namespace (FIR) are not enough: when both records name item A)
 * locations they must overlap, so a KLGA cancellation never removes a KJFK
 * NOTAM that reuses the number under the same FIR. Exact location matches
 * win over partial overlaps. Returns null when no stored record matches.
 */
function referenceKey(index: NotamIndex, n: Notam, reference: string, options: KeyOptions): string | null {
  const base = keyFor(reference, n, options);
  const candidates = index.variants.get(base);
  if (!candidates) return null;
  const sig = locationSignature(n);
  let overlap: string | null = null;
  for (const key of candidates) {
    const stored = index.byKey.get(key);
    if (!stored || stored === n) continue;
    if (n.locations.length === 0 || stored.locations.length === 0) {
      if (overlap === null) overlap = key;
      continue;
    }
    if (locationSignature(stored) === sig) return key;
    if (overlap === null && locationsOverlap(stored.locations, n.locations)) overlap = key;
  }
  return overlap;
}

export interface SupersededNotam {
  notam: Notam;
  /** The NOTAMR or NOTAMC that superseded it. */
  by: Notam;
}

export interface ResolvedNotamSet {
  /** NOTAMN/NOTAMR records that are not replaced or cancelled. */
  current: Notam[];
  replaced: SupersededNotam[];
  cancelled: SupersededNotam[];
  /** The NOTAMC records themselves (never "current"). */
  cancellations: Notam[];
  /** NOTAMR/NOTAMC whose referenced NOTAM is not in the set. */
  unresolved: Array<{ notam: Notam; reference: string }>;
  /** Distinct NOTAMs that share a key. Both records are kept and resolved separately. */
  collisions: KeyCollision[];
}

/**
 * Resolves NOTAMR/NOTAMC chains. Order-independent: a cancellation that
 * arrives before the NOTAM it cancels still removes it. Re-deliveries of the
 * same NOTAM (same key and locations) keep the last record; distinct NOTAMs
 * sharing a key are both kept and listed in `collisions`.
 */
export function resolveNotamSet(notams: readonly Notam[], options: KeyOptions = {}): ResolvedNotamSet {
  return resolveIndex(buildIndex(notams, options), options);
}

function resolveIndex(index: NotamIndex, options: KeyOptions): ResolvedNotamSet {
  const { byKey, anonymous } = index;
  const supersededBy = new Map<string, Notam>();
  const unresolved: ResolvedNotamSet["unresolved"] = [];
  for (const n of byKey.values()) {
    if ((n.type === "R" || n.type === "C") && n.references !== null) {
      const ref = referenceKey(index, n, n.references, options);
      if (ref === null) unresolved.push({ notam: n, reference: n.references });
      else if (!supersededBy.has(ref)) supersededBy.set(ref, n);
    }
  }
  const result: ResolvedNotamSet = { current: [], replaced: [], cancelled: [], cancellations: [], unresolved, collisions: [...index.collisions] };
  for (const [k, n] of byKey) {
    const by = supersededBy.get(k);
    if (n.type === "C") result.cancellations.push(n);
    if (by) {
      if (by.type === "C") result.cancelled.push({ notam: n, by });
      else result.replaced.push({ notam: n, by });
      continue;
    }
    if (n.type !== "C") result.current.push(n);
  }
  for (const n of anonymous) if (n.type !== "C") result.current.push(n);
  return result;
}

export interface ActivityOptions {
  /** Treat schedule results that cannot be decided offline (HOL, SR/SS without location) as active. Default true. */
  unknownAsActive?: boolean;
  /** Public holiday calendar used to decide `HOL` / `EXC HOL` schedules. */
  holidays?: HolidayCalendar | null;
}

/**
 * Evaluates B)/C)/D) at a moment: `inactive` outside the validity window,
 * otherwise the D) schedule result. SR/SS use the Q) line center.
 * Validity is half-open: start ≤ at < end. `PERM`/missing C) never expire.
 */
export function evaluateNotamActivity(notam: Notam, at: Date, options: { holidays?: HolidayCalendar | null } = {}): Activity {
  const t = at.getTime();
  if (!Number.isFinite(t)) return "unknown";
  if (notam.type === "C") return "inactive";
  const s = toEpoch(notam.start);
  const e = toEpoch(notam.end);
  if (s !== null && t < s) return "inactive";
  if (e !== null && t >= e) return "inactive";
  if (!notam.schedule) return "active";
  return evaluateSchedule(notam.schedule, at, { location: notam.qualifiers?.center ?? null, holidays: options.holidays ?? null });
}

export function isNotamActive(notam: Notam, at: Date, options: ActivityOptions = {}): boolean {
  const r = evaluateNotamActivity(notam, at, { holidays: options.holidays ?? null });
  return r === "active" || (r === "unknown" && options.unknownAsActive !== false);
}

export interface AltitudeBand {
  lowerFt: number;
  /** `Infinity` when unlimited. */
  upperFt: number;
}

/**
 * Vertical extent in feet: items F)/G) when present, otherwise the Q) line
 * flight levels (999 = unlimited). AMSL, AGL and flight levels are compared
 * as plain feet; this is a coarse screening filter, not a terrain model.
 */
export function notamAltitudeBand(notam: Notam): AltitudeBand {
  const q = notam.qualifiers;
  let lowerFt = 0;
  let upperFt = Number.POSITIVE_INFINITY;
  if (notam.lower && notam.lower.feet !== null) lowerFt = notam.lower.feet;
  else if (q?.lowerFl != null) lowerFt = q.lowerFl * 100;
  if (notam.upper) upperFt = notam.upper.feet ?? Number.POSITIVE_INFINITY;
  else if (q?.upperFl != null && q.upperFl !== 999) upperFt = q.upperFl * 100;
  return { lowerFt, upperFt };
}

export interface RouteCorridor {
  /** Route as `[lon, lat]` waypoints. */
  waypoints: Position[];
  /** Half-width of the corridor in nautical miles. */
  bufferNm: number;
}

/** Maximum length (NM) of one great-circle step when testing route legs against polygons. */
const ROUTE_STEP_NM = 10;

interface PlanarBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boxOf(points: readonly Position[]): PlanarBox {
  const b: PlanarBox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const p of points) {
    if (p[0] < b.minX) b.minX = p[0];
    if (p[0] > b.maxX) b.maxX = p[0];
    if (p[1] < b.minY) b.minY = p[1];
    if (p[1] > b.maxY) b.maxY = p[1];
  }
  return b;
}

/**
 * Polygon (with holes) to route distance. Rings are explicitly closed before
 * every predicate. Route legs are great circles, subdivided into ≤ 10 NM
 * steps by spherical interpolation, and each step is projected into the
 * polygon's local longitude frame (relative to its first vertex), so curved
 * high-latitude legs are followed and antimeridian legs never wrap onto the
 * opposite side of the globe.
 */
function polygonDistanceToRoute(shape: Extract<NotamShape, { kind: "polygon" }>, route: readonly Position[]): number {
  const outer = closeRing(unwrapRing(shape.ring));
  const ref = outer[0]?.[0] ?? 0;
  const local = (ring: readonly Position[]): Position[] => {
    const first = ring[0];
    if (!first) return [];
    return closeRing(unwrapRing([[wrapLonNear(first[0], ref), first[1]], ...ring.slice(1)]));
  };
  const holes = (shape.holes ?? []).map(local).filter((h) => h.length >= 4);
  if (outer.length < 4) return Number.POSITIVE_INFINITY;
  const rings = [outer, ...holes];
  const box = boxOf(outer);

  // Inside / crossing tests on the densified great-circle route.
  if (route.length === 1) {
    const only = route[0] as Position;
    if (pointInPolygon([wrapLonNear(only[0], ref), only[1]], outer, holes)) return 0;
  }
  for (let j = 0; j + 1 < route.length; j++) {
    const leg = densifyGreatCircle(route[j] as Position, route[j + 1] as Position, ROUTE_STEP_NM);
    for (let k = 0; k + 1 < leg.length; k++) {
      const c0 = leg[k] as Position;
      const d0 = leg[k + 1] as Position;
      const c: Position = [wrapLonNear(c0[0], ref), c0[1]];
      const d: Position = [c[0] + lonDelta(d0[0], c0[0]), d0[1]];
      if (Math.max(c[0], d[0]) < box.minX || Math.min(c[0], d[0]) > box.maxX || Math.max(c[1], d[1]) < box.minY || Math.min(c[1], d[1]) > box.maxY) continue;
      if (pointInPolygon(c, outer, holes) || pointInPolygon(d, outer, holes)) return 0;
      for (const ring of rings) {
        for (let i = 0; i + 1 < ring.length; i++) {
          if (segmentsIntersect(ring[i] as Position, ring[i + 1] as Position, c, d)) return 0;
        }
      }
    }
  }

  // Closest approach: ring vertices to route legs and route waypoints to ring edges.
  let best = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    for (const v of ring) best = Math.min(best, distanceToPolylineNm(v, route));
    for (const w of route) {
      // Edges are straight in lon/lat (as in pointInPolygon), never great-circle arcs.
      const lw: Position = [wrapLonNear(w[0], ref), w[1]];
      for (let i = 0; i + 1 < ring.length; i++) best = Math.min(best, distanceToPlanarEdgeNm(lw, ring[i] as Position, ring[i + 1] as Position));
    }
  }
  return best;
}

function shapeDistanceToRoute(shape: NotamShape, route: readonly Position[]): number {
  if (shape.kind === "point") return distanceToPolylineNm(shape.position, route);
  if (shape.kind === "circle") return Math.max(0, distanceToPolylineNm(shape.center, route) - shape.radiusNm);
  return polygonDistanceToRoute(shape, route);
}

function assertCorridor(corridor: RouteCorridor): void {
  if (!Array.isArray(corridor.waypoints)) throw new RangeError("Corridor waypoints must be an array of [lon, lat] positions");
  assertValidPositions(corridor.waypoints, "Corridor waypoint");
  if (typeof corridor.bufferNm !== "number" || !Number.isFinite(corridor.bufferNm) || corridor.bufferNm < 0) {
    throw new RangeError(`Corridor bufferNm must be a finite number >= 0, got ${String(corridor.bufferNm)}`);
  }
}

/**
 * Tests whether a NOTAM's geometry comes within `bufferNm` of a route,
 * using great-circle cross-track distances. Returns null when the NOTAM has
 * no geometry (e.g. FIR-wide).
 */
export function notamIntersectsCorridor(notam: Notam, corridor: RouteCorridor, options: GeometryOptions = {}): boolean | null {
  assertCorridor(corridor);
  return intersectsCorridor(notam, corridor, options);
}

function intersectsCorridor(notam: Notam, corridor: RouteCorridor, options: GeometryOptions): boolean | null {
  const picked = selectShapes(notam, options.prefer ?? "auto");
  if (!picked || picked.shapes.length === 0) return null;
  if (corridor.waypoints.length === 0) return false;
  return picked.shapes.some((s) => shapeDistanceToRoute(s, corridor.waypoints) <= corridor.bufferNm);
}

/** Minimum distance (NM) between a NOTAM geometry and a point; null without geometry. */
export function notamDistanceNm(notam: Notam, point: Position, options: GeometryOptions = {}): number | null {
  assertValidPositions([point], "Point");
  const picked = selectShapes(notam, options.prefer ?? "auto");
  if (!picked) return null;
  let best = Number.POSITIVE_INFINITY;
  for (const s of picked.shapes) {
    const d = s.kind === "point" ? distanceNm(s.position, point) : shapeDistanceToRoute(s, [point]);
    if (d < best) best = d;
  }
  return best;
}

export interface NotamFilter {
  /** Keep NOTAMs active at this moment (B/C/D). */
  at?: Date | string;
  /** Treat undecidable schedules as active. Default true (conservative). */
  unknownScheduleAsActive?: boolean;
  /** ICAO location or FIR codes; matches item A), the Q) FIR and US 3-letter IDs with a `K` prefix. */
  icao?: readonly string[];
  /** Keep NOTAMs whose vertical band overlaps `minFt..maxFt`. */
  minFt?: number;
  maxFt?: number;
  categories?: readonly NotamCategory[];
  /** Exact severities to keep. */
  severities?: readonly Severity[];
  /** Keep this severity and anything more severe. */
  minSeverity?: Severity;
  corridor?: RouteCorridor;
  /** Keep NOTAMs without geometry when filtering by corridor. Default false. */
  includeUnlocated?: boolean;
  geometry?: GeometryOptions;
  /** Public holiday calendar used to decide `HOL` / `EXC HOL` schedules. */
  holidays?: HolidayCalendar | null;
}

function matchesLocation(n: Notam, wanted: ReadonlySet<string>): boolean {
  const fir = n.qualifiers?.fir;
  if (fir && wanted.has(fir)) return true;
  for (const loc of n.locations) {
    if (wanted.has(loc)) return true;
    if (loc.length === 3 && wanted.has(`K${loc}`)) return true;
  }
  if (n.accountId && wanted.has(n.accountId)) return true;
  return false;
}

/**
 * Strict filter instant: a valid `Date`, or an ISO-8601 string parsed by the
 * NOTAM time parser (impossible calendar dates such as `2026-02-30` are
 * rejected; zone-less values are UTC, never host local time).
 */
export function parseFilterDate(value: Date | string): Date {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new RangeError("Invalid filter date: Invalid Date");
    return value;
  }
  const iso = typeof value === "string" ? parseIsoUtc(value.trim()) : null;
  if (iso === null) throw new RangeError(`Invalid filter date: ${String(value)}`);
  return new Date(iso);
}

/** Applies temporal, location, altitude, category, severity and corridor filters. */
export function filterNotams(notams: readonly Notam[], filter: NotamFilter): Notam[] {
  const at = filter.at === undefined ? null : parseFilterDate(filter.at);
  const icao = filter.icao && filter.icao.length > 0 ? new Set(filter.icao.map((c) => c.trim().toUpperCase())) : null;
  const categories = filter.categories && filter.categories.length > 0 ? new Set(filter.categories) : null;
  const severities = filter.severities && filter.severities.length > 0 ? new Set(filter.severities) : null;
  const minRank = filter.minSeverity ? severityRank(filter.minSeverity) : null;
  const unknownAsActive = filter.unknownScheduleAsActive !== false;
  if (filter.corridor) assertCorridor(filter.corridor);
  const holidays = filter.holidays ?? null;
  return notams.filter((n) => {
    if (at && !isNotamActive(n, at, { unknownAsActive, holidays })) return false;
    if (icao && !matchesLocation(n, icao)) return false;
    if (filter.minFt !== undefined || filter.maxFt !== undefined) {
      const band = notamAltitudeBand(n);
      const lo = filter.minFt ?? Number.NEGATIVE_INFINITY;
      const hi = filter.maxFt ?? Number.POSITIVE_INFINITY;
      if (band.upperFt < lo || band.lowerFt > hi) return false;
    }
    if (categories && (!n.qcode || !categories.has(n.qcode.category))) return false;
    if (severities && (!n.qcode || !severities.has(n.qcode.severity))) return false;
    if (minRank !== null && (!n.qcode || severityRank(n.qcode.severity) < minRank)) return false;
    if (filter.corridor) {
      const hit = intersectsCorridor(n, filter.corridor, filter.geometry ?? {});
      if (hit === null) return filter.includeUnlocated === true;
      if (!hit) return false;
    }
    return true;
  });
}

/**
 * In-memory NOTAM store with chain resolution and filtering. Accepts
 * records in any order.
 *
 * ```ts
 * const store = new NotamStore();
 * store.add(parseNotamFeed(text).notams);
 * store.query({ at: new Date(), icao: ["LHBP"], minSeverity: "warning" });
 * ```
 */
export class NotamStore {
  readonly #index: NotamIndex = emptyIndex();
  readonly #options: KeyOptions;

  constructor(options: KeyOptions = {}) {
    this.#options = options;
  }

  /**
   * Adds one or many NOTAMs. A re-delivery (same key, same item A) locations)
   * replaces the stored copy; a distinct NOTAM with the same key is kept as
   * well and reported by {@link NotamStore.collisions}.
   */
  add(input: Notam | readonly Notam[]): this {
    const list: readonly Notam[] = Array.isArray(input) ? input : [input as Notam];
    for (const n of list) insert(this.#index, n, this.#options);
    return this;
  }

  /** Looks up by identifier (e.g. `A1234/26`), optionally with a namespace context NOTAM. */
  get(id: string, context?: Notam): Notam | undefined {
    if (context) {
      const k = keyFor(id, context, this.#options);
      return this.#index.byKey.get(`${k}@${locationSignature(context)}`) ?? this.#index.byKey.get(k);
    }
    for (const [k, n] of this.#index.byKey) if (n.id === id || k === id) return n;
    return undefined;
  }

  get size(): number {
    return this.#index.byKey.size + this.#index.anonymous.length;
  }

  /** Distinct NOTAMs that share a key (both are stored). */
  collisions(): KeyCollision[] {
    return [...this.#index.collisions];
  }

  /** Every stored record, including superseded ones and cancellations. */
  all(): Notam[] {
    return [...this.#index.byKey.values(), ...this.#index.anonymous];
  }

  clear(): void {
    this.#index.byKey.clear();
    this.#index.variants.clear();
    this.#index.anonymous.length = 0;
    this.#index.collisions.length = 0;
  }

  resolve(): ResolvedNotamSet {
    return resolveIndex(this.#index, this.#options);
  }

  /** Current (not replaced/cancelled) NOTAMs. */
  current(): Notam[] {
    return this.resolve().current;
  }

  /** Current NOTAMs active at `at` (default: now). */
  active(at: Date = new Date(), options: ActivityOptions = {}): Notam[] {
    return this.current().filter((n) => isNotamActive(n, at, options));
  }

  /** Current NOTAMs matching a filter. */
  query(filter: NotamFilter = {}): Notam[] {
    return filterNotams(this.current(), filter);
  }
}
