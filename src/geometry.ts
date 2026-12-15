import { findCoordinates, type CoordinateMatch } from "./coords.js";
import { NM_PER_KM, NM_PER_METRE, circleRings, splitAtAntimeridian, splitPolygonAtAntimeridian, unwrapRing } from "./geo.js";
import type { Feature, FeatureCollection, Geometry, Position } from "./geojson.js";
import { isAlpha, isDigit, isSpace, parseUnsignedDecimal, upperAligned } from "./text.js";
import type { Notam, NotamCategory, NotamFormat, NotamShape, NotamType, Severity } from "./types.js";

export type GeometrySource = "text" | "feed" | "qline";

export interface GeometryOptions {
  /** Vertices used to approximate circles. Default 64, clamped to 8..1440. */
  vertices?: number;
  /**
   * Which source to use. `auto` (default) prefers areas in item E), then feed
   * geometry, then the Q) line circle, then points.
   */
  prefer?: "auto" | GeometrySource;
}

export interface NotamGeometry {
  source: GeometrySource;
  shapes: NotamShape[];
  /** RFC 7946 geometry (Polygon, MultiPolygon, Point or GeometryCollection). */
  geometry: Geometry;
}

const SEPARATOR_WORDS = new Set(["TO", "THEN", "THENCE", "AND", "VIA", "POINT", "PSN", "PT"]);
const RADIUS_WINDOW = 80;

interface Distance {
  nm: number;
  start: number;
  end: number;
}

/** Finds distances such as `5NM`, `5 NM`, `2.5KM`, `500M` (bounded lookahead, linear). */
function findDistances(up: string): Distance[] {
  const out: Distance[] = [];
  let i = 0;
  while (i < up.length) {
    const c = up.charCodeAt(i);
    if (isDigit(c) && (i === 0 || !isDigit(up.charCodeAt(i - 1))) && (i === 0 || up.charAt(i - 1) !== ".")) {
      let j = i;
      while (j < up.length && (isDigit(up.charCodeAt(j)) || up.charAt(j) === ".") && j - i < 12) j++;
      const value = parseUnsignedDecimal(up.slice(i, j));
      let k = j;
      if (k < up.length && isSpace(up.charCodeAt(k))) k++;
      let unitEnd = k;
      while (unitEnd < up.length && isAlpha(up.charCodeAt(unitEnd)) && unitEnd - k < 4) unitEnd++;
      const unit = up.slice(k, unitEnd);
      if (value !== null && (unitEnd >= up.length || !isAlpha(up.charCodeAt(unitEnd)))) {
        let nm: number | null = null;
        if (unit === "NM") nm = value;
        else if (unit === "KM") nm = value * NM_PER_KM;
        else if (unit === "M") nm = value * NM_PER_METRE;
        if (nm !== null && nm > 0) {
          out.push({ nm, start: i, end: unitEnd });
          i = unitEnd;
          continue;
        }
      }
      i = Math.max(j, i + 1);
      continue;
    }
    i++;
  }
  return out;
}

function findWord(up: string, word: string): number[] {
  const out: number[] = [];
  let i = up.indexOf(word);
  while (i >= 0) {
    const before = i === 0 || !isAlpha(up.charCodeAt(i - 1));
    const after = i + word.length >= up.length || !isAlpha(up.charCodeAt(i + word.length));
    if (before && after) out.push(i);
    i = up.indexOf(word, i + word.length);
  }
  return out;
}

/** True when the text between two coordinates only contains list separators. */
function onlySeparators(up: string, from: number, to: number): boolean {
  if (to - from > 40) return false;
  let word = "";
  for (let i = from; i <= to; i++) {
    const c = i < to ? up.charCodeAt(i) : 32;
    if (isAlpha(c)) {
      word += up.charAt(i);
      continue;
    }
    if (word.length > 0) {
      if (!SEPARATOR_WORDS.has(word)) return false;
      word = "";
    }
    if (i < to && !(isSpace(c) || c === 45 || c === 44 || c === 47 || c === 59 || c === 0x2013 || c === 58)) return false;
  }
  return true;
}

function toPosition(m: CoordinateMatch): Position {
  return [m.lon, m.lat];
}

/**
 * Extracts explicit shapes from NOTAM free text: circles (`RADIUS 5NM
 * CENTERED ON 472600N0191500E`, `5NM RADIUS OF ...`), polygons (three or more
 * chained coordinates) and single positions. Linear-time scan.
 */
export function extractTextShapes(text: string): NotamShape[] {
  const up = upperAligned(text);
  const coords = findCoordinates(up);
  if (coords.length === 0) return [];
  const used = new Array<boolean>(coords.length).fill(false);
  const shapes: NotamShape[] = [];

  // Circles: a RADIUS keyword with a nearby distance and a nearby coordinate.
  const radii = findWord(up, "RADIUS");
  if (radii.length > 0) {
    const distances = findDistances(up);
    let dPtr = 0;
    let cPtr = 0;
    for (const r of radii) {
      while (dPtr < distances.length && (distances[dPtr]?.end ?? 0) < r - RADIUS_WINDOW) dPtr++;
      let best: Distance | null = null;
      for (let k = dPtr; k < distances.length; k++) {
        const d = distances[k];
        if (!d || d.start > r + RADIUS_WINDOW) break;
        if (!best || Math.abs(d.start - r) < Math.abs(best.start - r)) best = d;
      }
      if (!best) continue;
      while (cPtr < coords.length && (coords[cPtr]?.end ?? 0) < r - RADIUS_WINDOW) cPtr++;
      // Prefer the first unused coordinate after the keyword, else the closest one before it.
      let after = -1;
      let before = -1;
      for (let k = cPtr; k < coords.length; k++) {
        const c = coords[k];
        if (!c || c.start > r + RADIUS_WINDOW * 2) break;
        if (used[k]) continue;
        if (c.start >= r) {
          after = k;
          break;
        }
        before = k;
      }
      const centerIdx = after >= 0 ? after : before;
      const center = coords[centerIdx];
      if (!center) continue;
      used[centerIdx] = true;
      shapes.push({ kind: "circle", center: toPosition(center), radiusNm: best.nm });
    }
  }

  // Chains of coordinates joined only by separators form polygons.
  let chain: number[] = [];
  const flushChain = (): void => {
    if (chain.length >= 3) {
      const ring = chain.map((k) => toPosition(coords[k] as CoordinateMatch));
      const distinct = new Set(ring.map((p) => `${p[0]},${p[1]}`));
      if (distinct.size >= 3) shapes.push({ kind: "polygon", ring });
      else for (const k of chain) shapes.push({ kind: "point", position: toPosition(coords[k] as CoordinateMatch) });
    } else {
      for (const k of chain) shapes.push({ kind: "point", position: toPosition(coords[k] as CoordinateMatch) });
    }
    chain = [];
  };
  for (let k = 0; k < coords.length; k++) {
    if (used[k]) {
      flushChain();
      continue;
    }
    const prevIdx = chain[chain.length - 1];
    const prev = prevIdx === undefined ? undefined : coords[prevIdx];
    const cur = coords[k];
    if (!cur) continue;
    if (prev && !onlySeparators(up, prev.end, cur.start)) flushChain();
    chain.push(k);
  }
  flushChain();
  return shapes;
}

/** Shapes from the Q) line: a circle, or nothing for FIR-wide NOTAMs. */
export function qLineShapes(notam: Notam): NotamShape[] {
  const q = notam.qualifiers;
  if (!q || !q.center || q.firWide || q.radiusNm === null) return [];
  const center: Position = [q.center.lon, q.center.lat];
  if (q.radiusNm <= 0) return [{ kind: "point", position: center }];
  return [{ kind: "circle", center, radiusNm: q.radiusNm }];
}

const isArea = (s: NotamShape): boolean => s.kind !== "point";

/** Converts shapes to a single RFC 7946 geometry. */
export function shapesToGeometry(shapes: readonly NotamShape[], vertices = 64): Geometry | null {
  const polygons: Position[][][] = [];
  const points: Position[] = [];
  for (const s of shapes) {
    if (s.kind === "point") {
      points.push(s.position);
    } else if (s.kind === "circle") {
      for (const ring of circleRings(s.center, s.radiusNm, vertices)) polygons.push([ring]);
    } else if (s.holes && s.holes.length > 0) {
      for (const poly of splitPolygonAtAntimeridian(s.ring, s.holes)) polygons.push(poly);
    } else {
      for (const ring of splitAtAntimeridian(unwrapRing(s.ring))) polygons.push([ring]);
    }
  }
  const polyGeom: Geometry | null =
    polygons.length === 0 ? null : polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] as Position[][] } : { type: "MultiPolygon", coordinates: polygons };
  const pointGeom: Geometry | null =
    points.length === 0 ? null : points.length === 1 ? { type: "Point", coordinates: points[0] as Position } : { type: "MultiPoint", coordinates: points };
  if (polyGeom && pointGeom) return { type: "GeometryCollection", geometries: [polyGeom, pointGeom] };
  return polyGeom ?? pointGeom;
}

/** Selects the shapes that best describe where a NOTAM applies. */
export function selectShapes(notam: Notam, prefer: GeometryOptions["prefer"] = "auto"): { source: GeometrySource; shapes: NotamShape[] } | null {
  const text = extractTextShapes(notam.text);
  const feed = notam.feedShapes;
  const q = qLineShapes(notam);
  if (prefer === "text") return text.length ? { source: "text", shapes: text } : null;
  if (prefer === "feed") return feed.length ? { source: "feed", shapes: feed } : null;
  if (prefer === "qline") return q.length ? { source: "qline", shapes: q } : null;
  if (text.some(isArea)) return { source: "text", shapes: text.filter(isArea) };
  if (feed.some(isArea)) return { source: "feed", shapes: feed.filter(isArea) };
  if (q.length) return { source: "qline", shapes: q };
  if (text.length) return { source: "text", shapes: text };
  if (feed.length) return { source: "feed", shapes: feed };
  return null;
}

/**
 * Builds the NOTAM geometry: explicit areas from item E) or the feed first,
 * falling back to the Q) line circle. Returns null when nothing is known
 * (e.g. FIR-wide NOTAMs with radius 999 and no coordinates in the text).
 */
export function extractNotamGeometry(notam: Notam, options: GeometryOptions = {}): NotamGeometry | null {
  const picked = selectShapes(notam, options.prefer ?? "auto");
  if (!picked) return null;
  const geometry = shapesToGeometry(picked.shapes, options.vertices ?? 64);
  if (!geometry) return null;
  return { source: picked.source, shapes: picked.shapes, geometry };
}

export interface NotamFeatureProperties {
  id: string | null;
  type: NotamType;
  format: NotamFormat;
  references: string | null;
  fir: string | null;
  qcode: string | null;
  subject: string | null;
  condition: string | null;
  category: NotamCategory | null;
  severity: Severity | null;
  locations: string[];
  start: string | null;
  end: string | null;
  endEstimated: boolean;
  permanent: boolean;
  schedule: string | null;
  lowerFt: number | null;
  upperFt: number | null;
  lowerLimit: string | null;
  upperLimit: string | null;
  firWide: boolean;
  classification: string | null;
  text: string;
  geometrySource: GeometrySource | null;
}

export interface ToGeoJsonOptions extends GeometryOptions {
  /** Include NOTAMs without geometry as features with `geometry: null`. Default false for collections. */
  includeWithoutGeometry?: boolean;
}

export type NotamFeature = Feature<Geometry | null, NotamFeatureProperties>;
export type NotamFeatureCollection = FeatureCollection<Geometry | null, NotamFeatureProperties>;

function featureProperties(n: Notam, source: GeometrySource | null): NotamFeatureProperties {
  const q = n.qualifiers;
  return {
    id: n.id,
    type: n.type,
    format: n.format,
    references: n.references,
    fir: q?.fir ?? null,
    qcode: n.qcode?.code ?? null,
    subject: n.qcode?.subject ?? null,
    condition: n.qcode?.condition ?? null,
    category: n.qcode?.category ?? null,
    severity: n.qcode?.severity ?? null,
    locations: [...n.locations],
    start: n.start,
    end: n.end,
    endEstimated: n.endEstimated,
    permanent: n.permanent,
    schedule: n.schedule?.raw ?? null,
    lowerFt: n.lower?.feet ?? (q?.lowerFl != null ? q.lowerFl * 100 : null),
    upperFt: n.upper ? n.upper.feet : q?.upperFl != null && q.upperFl !== 999 ? q.upperFl * 100 : null,
    lowerLimit: n.lower?.raw ?? null,
    upperLimit: n.upper?.raw ?? null,
    firWide: q?.firWide ?? false,
    classification: n.classification,
    text: n.text,
    geometrySource: source,
  };
}

/** Builds one RFC 7946 Feature (geometry may be null). */
export function toFeature(notam: Notam, options: GeometryOptions = {}): NotamFeature {
  const g = extractNotamGeometry(notam, options);
  return {
    type: "Feature",
    ...(notam.id !== null ? { id: notam.id } : {}),
    geometry: g ? g.geometry : null,
    properties: featureProperties(notam, g ? g.source : null),
  };
}

/**
 * Converts NOTAMs to RFC 7946 GeoJSON. A single NOTAM yields a Feature; an
 * array yields a FeatureCollection (features without geometry are skipped
 * unless `includeWithoutGeometry` is set).
 */
export function toGeoJSON(notam: Notam, options?: ToGeoJsonOptions): NotamFeature;
export function toGeoJSON(notams: readonly Notam[], options?: ToGeoJsonOptions): NotamFeatureCollection;
export function toGeoJSON(input: Notam | readonly Notam[], options: ToGeoJsonOptions = {}): NotamFeature | NotamFeatureCollection {
  if (!Array.isArray(input)) return toFeature(input as Notam, options);
  const features: NotamFeature[] = [];
  for (const n of input as readonly Notam[]) {
    const f = toFeature(n, options);
    if (f.geometry !== null || options.includeWithoutGeometry === true) features.push(f);
  }
  return { type: "FeatureCollection", features };
}
