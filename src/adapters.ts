import { NM_PER_KM, NM_PER_METRE, destinationPoint, isValidPosition, unwrapRing } from "./geo.js";
import type { Position } from "./geojson.js";
import { assembleNotam, domesticKeyword, emptyParts, formatNotamId, parseNotam, parseNotamId, type NotamParts } from "./parser.js";
import { parseNotamTime } from "./time.js";
import { allDigits, upperAligned } from "./text.js";
import { NotamParseError, type Notam, type NotamBatch, type NotamShape, type NotamType } from "./types.js";
import { attr, childText, findAll, findFirst, parseXml, type XmlElement, type XmlOptions } from "./xml.js";

/** Renders parts as a canonical ICAO NOTAM text (used as `raw` for structured feeds). */
export function renderIcaoText(p: NotamParts): string {
  const head = `${p.id ?? "?"} NOTAM${p.type}${p.references ? ` ${p.references}` : ""}`;
  const lines = [`(${head}`];
  if (p.q) lines.push(`Q) ${p.q}`);
  const abc = [p.a ? `A) ${p.a}` : "", p.b ? `B) ${p.b}` : "", p.c ? `C) ${p.c}` : ""].filter(Boolean).join(" ");
  if (abc) lines.push(abc);
  if (p.d) lines.push(`D) ${p.d}`);
  lines.push(`E) ${p.e ?? ""}`);
  const fg = [p.f ? `F) ${p.f}` : "", p.g ? `G) ${p.g}` : ""].filter(Boolean).join(" ");
  if (fg) lines.push(fg);
  return `${lines.join("\n")})`;
}

function typeLetter(v: string | null): NotamType {
  const s = upperAligned((v ?? "N").trim());
  const last = s.charAt(s.length - 1);
  return last === "R" || last === "C" ? last : "N";
}

function str(v: unknown): string | null {
  if (typeof v === "string") return v.trim().length > 0 ? v.trim() : null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function qLineFrom(fields: {
  fir: string | null;
  code: string | null;
  traffic: string | null;
  purpose: string | null;
  scope: string | null;
  lower: string | null;
  upper: string | null;
  coordinates: string | null;
  radius: string | null;
}): string | null {
  if (!fields.code && !fields.fir) return null;
  const pad3 = (v: string | null): string => (v && allDigits(v) ? v.padStart(3, "0") : (v ?? ""));
  const loc = fields.coordinates ? `${fields.coordinates}${pad3(fields.radius)}` : "";
  return [fields.fir ?? "", fields.code ?? "", fields.traffic ?? "", fields.purpose ?? "", fields.scope ?? "", pad3(fields.lower), pad3(fields.upper), loc].join("/");
}

/** Converts a time from a structured feed to a value item B)/C) accepts. */
function feedTime(v: string | null): string | null {
  if (v === null) return null;
  const t = parseNotamTime(v);
  if (t.permanent) return "PERM";
  if (t.untilFurtherNotice) return "UFN";
  if (t.iso) return `${t.iso}${t.estimated ? " EST" : ""}`;
  return v;
}

/** Most coordinates accepted in one feed geometry; larger geometries are dropped with a warning. */
export const MAX_GEOMETRY_COORDINATES = 50_000;

interface ShapeBudget {
  remaining: number;
  overflow: boolean;
}

// ---------------------------------------------------------------------------
// GeoJSON geometry → shapes
// ---------------------------------------------------------------------------

/**
 * Converts a GeoJSON geometry into NOTAM shapes, keeping polygon interior
 * rings as holes. Coordinates must be finite with -180 ≤ lon ≤ 180 and
 * -90 ≤ lat ≤ 90: an outer ring or point with an out-of-range coordinate is
 * rejected (an invalid hole is dropped, which only enlarges the area).
 * Geometries above {@link MAX_GEOMETRY_COORDINATES} positions are dropped.
 * Problems are appended to `issues`.
 */
export function geometryToShapes(g: unknown, issues: string[] = []): NotamShape[] {
  const out: NotamShape[] = [];
  const budget: ShapeBudget = { remaining: MAX_GEOMETRY_COORDINATES, overflow: false };
  let invalid = 0;
  const readRing = (r: unknown): Position[] | null => {
    if (!Array.isArray(r)) return null;
    if (r.length > budget.remaining) {
      budget.overflow = true;
      return null;
    }
    const pts: Position[] = [];
    for (let i = 0; i < r.length; i++) {
      const p: unknown = r[i];
      if (!isValidPosition(p)) {
        invalid++;
        return null;
      }
      pts.push([p[0], p[1]]);
    }
    budget.remaining -= pts.length;
    return pts;
  };
  const polygon = (rings: unknown): void => {
    if (!Array.isArray(rings)) return;
    const outer = readRing(rings[0]);
    if (outer === null || outer.length < 3) return;
    const holes: Position[][] = [];
    for (let k = 1; k < rings.length; k++) {
      const h = readRing(rings[k]);
      if (h !== null && h.length >= 3) holes.push(h);
      else issues.push(`GeoJSON polygon interior ring ${k} is invalid and was ignored`);
    }
    out.push(holes.length > 0 ? { kind: "polygon", ring: outer, holes } : { kind: "polygon", ring: outer });
  };
  const point = (p: unknown): void => {
    if (budget.remaining <= 0) {
      budget.overflow = true;
      return;
    }
    if (!isValidPosition(p)) {
      invalid++;
      return;
    }
    budget.remaining--;
    out.push({ kind: "point", position: [p[0], p[1]] });
  };
  const stack: Array<{ g: unknown; depth: number }> = [{ g, depth: 0 }];
  while (stack.length > 0 && !budget.overflow) {
    const item = stack.pop() as { g: unknown; depth: number };
    if (!item.g || typeof item.g !== "object" || item.depth > 8) continue;
    const geom = item.g as { type?: unknown; coordinates?: unknown; geometries?: unknown };
    const coords = geom.coordinates;
    switch (geom.type) {
      case "Point":
        point(coords);
        break;
      case "MultiPoint":
        if (Array.isArray(coords)) for (let i = 0; i < coords.length && !budget.overflow; i++) point(coords[i]);
        break;
      case "Polygon":
        polygon(coords);
        break;
      case "MultiPolygon":
        if (Array.isArray(coords)) for (let i = 0; i < coords.length && !budget.overflow; i++) polygon(coords[i]);
        break;
      case "GeometryCollection":
        if (Array.isArray(geom.geometries)) {
          for (let i = geom.geometries.length - 1; i >= 0; i--) stack.push({ g: geom.geometries[i] as unknown, depth: item.depth + 1 });
        }
        break;
      default:
        break;
    }
  }
  if (invalid > 0) issues.push(`Feed geometry has ${invalid} position(s) outside lon -180..180 / lat -90..90 or not finite; affected shapes were rejected`);
  if (budget.overflow) {
    issues.push(`Feed geometry exceeds ${MAX_GEOMETRY_COORDINATES} coordinates and was dropped`);
    return [];
  }
  return out;
}

// ---------------------------------------------------------------------------
// FAA NOTAM API / NMS GeoJSON
// ---------------------------------------------------------------------------

function collectFeatures(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== "object") return [];
  const o = input as Record<string, unknown>;
  if (o["type"] === "Feature") return [o];
  if (Array.isArray(o["features"])) return o["features"];
  if (Array.isArray(o["items"])) return o["items"];
  const data = o["data"];
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d["geojson"])) return d["geojson"];
    if (Array.isArray(d["features"])) return d["features"];
    if (Array.isArray(d["items"])) return d["items"];
  }
  return [];
}

function translationText(core: Record<string, unknown>, kind: string): string | null {
  const list = core["notamTranslation"];
  if (!Array.isArray(list)) return null;
  for (const t of list) {
    if (!t || typeof t !== "object") continue;
    const tr = t as Record<string, unknown>;
    if (str(tr["type"])?.toUpperCase() === kind) return str(tr["formattedText"]) ?? str(tr["simpleText"]);
  }
  return null;
}

/** Field names FAA / NMS payloads use for the NOTAM a NOTAMR/NOTAMC refers to. */
const REFERENCE_FIELDS = [
  "referredNotam",
  "referencedNotam",
  "referredNotamId",
  "references",
  "replacedId",
  "replacedNotam",
  "replacesNotam",
  "cancelledId",
  "cancelledNotam",
  "canceledId",
  "canceledNotam",
  "cancelsNotam",
] as const;
const CANCEL_FIELDS = new Set<string>(["cancelledId", "cancelledNotam", "canceledId", "canceledNotam", "cancelsNotam"]);
const REPLACE_FIELDS = new Set<string>(["replacedId", "replacedNotam", "replacesNotam"]);

/** Normalizes a referenced identifier: ICAO `A1234/26`, or US Domestic `12/045` qualified by the account id. */
function normalizeReference(value: string, accountId: string | null): string {
  const icao = parseNotamId(value);
  if (icao) return icao.id;
  const up = upperAligned(value.trim());
  if (up.includes(" ")) return up.replace(/\s+/gu, " ");
  return accountId ? `${accountId.toUpperCase()} ${up}` : up;
}

interface FeedReference {
  id: string | null;
  field: string | null;
}

function feedReference(n: Record<string, unknown>, accountId: string | null): FeedReference {
  for (const field of REFERENCE_FIELDS) {
    const v = n[field];
    let text = str(v);
    if (text === null && v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      text = str(o["id"]) ?? str(o["notamId"]) ?? str(o["number"]);
    }
    if (text !== null) return { id: normalizeReference(text, accountId), field };
  }
  const rs = str(n["referredSeries"]);
  const rn = str(n["referredNumber"]);
  const ry = str(n["referredYear"]);
  if (rs && rn && ry && allDigits(rn) && allDigits(ry)) {
    return { id: formatNotamId(rs.toUpperCase(), Number(rn), ry.length === 2 ? 2000 + Number(ry) : Number(ry)), field: "referredSeries" };
  }
  return { id: null, field: null };
}

function faaFeatureToNotam(feature: unknown): Notam {
  if (!feature || typeof feature !== "object") throw new NotamParseError("Feature is not an object");
  const f = feature as Record<string, unknown>;
  const props = (f["properties"] && typeof f["properties"] === "object" ? f["properties"] : f) as Record<string, unknown>;
  const core = (props["coreNOTAMData"] && typeof props["coreNOTAMData"] === "object" ? props["coreNOTAMData"] : props) as Record<string, unknown>;
  const n = (core["notam"] && typeof core["notam"] === "object" ? core["notam"] : core) as Record<string, unknown>;
  const geometryIssues: string[] = [];
  const shapes = geometryToShapes(f["geometry"], geometryIssues);
  const accountId = str(n["accountId"]);
  const classification = str(n["classification"])?.toUpperCase() ?? null;
  // US Domestic ids are `<accountId or location> <nn/nnn>`: qualify bare references the same way.
  const reference = feedReference(n, accountId ?? str(n["location"]));
  const structuredType = ((): NotamType => {
    const t = typeLetter(str(n["type"]));
    if (t !== "N" || reference.field === null) return t;
    if (CANCEL_FIELDS.has(reference.field)) return "C";
    if (REPLACE_FIELDS.has(reference.field)) return "R";
    return t;
  })();

  const icaoText = translationText(core, "ICAO");
  const localText = translationText(core, "LOCAL_FORMAT");
  let notam: Notam;
  if (icaoText) {
    notam = parseNotam(icaoText);
    notam.source = "faa-geojson";
  } else if (str(n["text"]) !== null || str(n["selectionCode"]) !== null) {
    const parts = emptyParts("", "faa-geojson");
    const series = str(n["series"]);
    const numberText = str(n["number"]);
    const yearText = str(n["year"]);
    parts.accountId = accountId;
    parts.classification = classification;
    if (series && numberText && yearText && allDigits(numberText) && allDigits(yearText)) {
      const year = Number(yearText.length === 2 ? `20${yearText}` : yearText);
      parts.series = series.toUpperCase();
      parts.number = Number(numberText);
      parts.year = year;
      parts.id = formatNotamId(parts.series, parts.number, year);
    } else if (numberText) {
      const parsed = parseNotamId(`${series ?? ""}${numberText}`);
      if (parsed) {
        parts.id = parsed.id;
        parts.series = parsed.series;
        parts.number = parsed.number;
        parts.year = parsed.year;
      } else {
        parts.id = `${parts.accountId ?? str(n["location"]) ?? ""} ${numberText}`.trim();
      }
    } else {
      parts.id = str(n["id"]);
    }
    if (classification === "DOM" || classification === "FDC" || (!series && parts.id?.includes(" "))) parts.format = "us-domestic";
    parts.type = structuredType;
    parts.references = reference.id;
    parts.q = qLineFrom({
      fir: str(n["affectedFIR"]),
      code: str(n["selectionCode"]),
      traffic: str(n["traffic"]),
      purpose: str(n["purpose"]),
      scope: str(n["scope"]),
      lower: str(n["minimumFL"]),
      upper: str(n["maximumFL"]),
      coordinates: str(n["coordinates"]),
      radius: str(n["radius"]),
    });
    const icaoLoc = str(n["icaoLocation"]);
    const loc = str(n["location"]);
    parts.a = [icaoLoc, loc && loc !== icaoLoc ? loc : null].filter(Boolean).join(" ") || null;
    parts.b = feedTime(str(n["effectiveStart"]));
    let end = str(n["effectiveEnd"]);
    if (end && str(n["estimatedExpiration"])?.toUpperCase() === "Y" && !end.toUpperCase().endsWith("EST")) end = `${end} EST`;
    parts.c = feedTime(end);
    parts.d = str(n["schedule"]);
    parts.e = str(n["text"]) ?? "";
    parts.f = str(n["lowerLimit"]);
    parts.g = str(n["upperLimit"]);
    // Domestic records often carry no selection code: keep the keyword so the Q-code can be inferred.
    if (str(n["selectionCode"]) === null) {
      const kw = str(n["keyword"])?.toUpperCase() ?? null;
      parts.keyword = (kw !== null ? domesticKeyword(kw) : null) ?? domesticKeyword(parts.e);
    }
    parts.issued = str(n["issued"]) ? parseNotamTime(str(n["issued"]) ?? "").iso : null;
    parts.raw = localText ?? renderIcaoText(parts);
    notam = assembleNotam(parts);
  } else if (localText) {
    notam = parseNotam(localText);
    notam.source = "faa-geojson";
    // The local text rarely spells out NOTAMC/NOTAMR: keep the structured type.
    if (notam.type === "N" && structuredType !== "N") notam.type = structuredType;
  } else {
    throw new NotamParseError("Feature has no NOTAM text or core fields");
  }
  notam.feedShapes = shapes;
  for (const w of geometryIssues) notam.warnings.push(w);
  if (notam.accountId === null && accountId !== null) notam.accountId = accountId;
  if (notam.classification === null && classification !== null) notam.classification = classification;
  if (notam.references === null && reference.id !== null && notam.type !== "N") notam.references = reference.id;
  if ((notam.type === "R" || notam.type === "C") && notam.references === null && !notam.warnings.some((w) => w.includes("referenced NOTAM"))) {
    notam.warnings.push(`NOTAM${notam.type} has no resolvable reference to the NOTAM it ${notam.type === "C" ? "cancels" : "replaces"}; the chain cannot be resolved`);
  }
  const icaoLocation = str(n["icaoLocation"]);
  if (icaoLocation && !notam.locations.includes(icaoLocation.toUpperCase())) notam.locations.push(icaoLocation.toUpperCase());
  if (notam.issued === null && str(n["issued"])) notam.issued = parseNotamTime(str(n["issued"]) ?? "").iso;
  return notam;
}

/**
 * Normalizes FAA NOTAM API / NMS GeoJSON responses: FeatureCollections,
 * `{ items: [...] }` pages, `{ data: { geojson: [...] } }` envelopes, a
 * single Feature or a plain array. Accepts the decoded object or a JSON string.
 */
export function parseFaaGeoJson(input: unknown): NotamBatch {
  let data = input;
  if (typeof input === "string") {
    try {
      data = JSON.parse(input) as unknown;
    } catch (err) {
      return { notams: [], errors: [{ index: 0, message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`, raw: input.slice(0, 200) }] };
    }
  }
  const batch: NotamBatch = { notams: [], errors: [] };
  const features = collectFeatures(data);
  features.forEach((feature, index) => {
    try {
      batch.notams.push(faaFeatureToNotam(feature));
    } catch (err) {
      let raw = "";
      try {
        raw = JSON.stringify(feature).slice(0, 500);
      } catch {
        raw = "";
      }
      batch.errors.push({ index, message: err instanceof Error ? err.message : String(err), raw });
    }
  });
  return batch;
}

// ---------------------------------------------------------------------------
// AIXM 5.1 (Event / digital NOTAM) BasicMessage
// ---------------------------------------------------------------------------

function srsOf(el: XmlElement): string {
  let cur: XmlElement | null = el;
  while (cur) {
    const s = attr(cur, "srsName");
    if (s) return s.toUpperCase();
    cur = cur.parent;
  }
  return "";
}

function dimensionOf(el: XmlElement): number {
  let cur: XmlElement | null = el;
  while (cur) {
    const d = attr(cur, "srsDimension");
    if (d === "3") return 3;
    if (d === "2") return 2;
    cur = cur.parent;
  }
  return 2;
}

/**
 * Reads `gml:pos` / `gml:posList` coordinates (axis order from `srsName`).
 * Bounded by the shared budget: once it is exhausted the geometry is marked
 * as overflowing and reading stops (no unbounded allocation). Returns null
 * when a coordinate is not a number or lies outside lon/lat bounds.
 */
function readPositions(el: XmlElement, budget: ShapeBudget): Position[] | null {
  const lonFirst = srsOf(el).includes("CRS84");
  const dim = dimensionOf(el);
  const text = el.text;
  const out: Position[] = [];
  let pending: number[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && isSpaceCode(text.charCodeAt(i))) i++;
    if (i >= n) break;
    const st = i;
    while (i < n && !isSpaceCode(text.charCodeAt(i))) i++;
    if (i - st > 40) return null;
    const v = Number(text.slice(st, i));
    if (!Number.isFinite(v)) return null;
    pending.push(v);
    if (pending.length === dim) {
      if (budget.remaining <= 0) {
        budget.overflow = true;
        return null;
      }
      const a = pending[0] as number;
      const b = pending[1] as number;
      const p: Position = lonFirst ? [a, b] : [b, a];
      if (!isValidPosition(p)) return null;
      out.push(p);
      budget.remaining--;
      pending = [];
    }
  }
  return out;
}

function isSpaceCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function radiusToNm(value: number, uom: string): number | null {
  const u = uom.toUpperCase();
  if (u.includes("NMI") || u === "NM") return value;
  if (u === "KM") return value * NM_PER_KM;
  if (u === "M") return value * NM_PER_METRE;
  if (u.includes("FT")) return (value * 0.3048) * NM_PER_METRE;
  return null;
}

function readCircle(el: XmlElement, budget: ShapeBudget): { center: Position; radiusNm: number } | null {
  const posEl = findFirst(el, "pos") ?? findFirst(el, "posList");
  const radiusEl = findFirst(el, "radius");
  const center = posEl ? readPositions(posEl, budget)?.[0] : undefined;
  const value = radiusEl ? Number(radiusEl.text.trim()) : Number.NaN;
  const nm = radiusEl && Number.isFinite(value) ? radiusToNm(value, attr(radiusEl, "uom") ?? "") : null;
  if (!center || nm === null || !(nm > 0)) return null;
  return { center, radiusNm: nm };
}

/** Collects the positions of a ring boundary in document order (iterative, no argument spreading). */
function readRing(el: XmlElement, budget: ShapeBudget): Position[] | null {
  const ring: Position[] = [];
  const inner: XmlElement[] = [el];
  while (inner.length > 0) {
    const cur = inner.pop() as XmlElement;
    if (cur.local === "posList" || cur.local === "pos") {
      const pts = readPositions(cur, budget);
      if (pts === null) return null;
      for (let k = 0; k < pts.length; k++) ring.push(pts[k] as Position);
      continue;
    }
    for (let k = cur.children.length - 1; k >= 0; k--) {
      const c = cur.children[k];
      if (c) inner.push(c);
    }
  }
  return ring;
}

/** Approximates a circle as an (unwrapped) ring, used when a circular boundary has holes. */
function circleAsRing(center: Position, radiusNm: number): Position[] {
  const pts: Position[] = [];
  for (let i = 0; i < 64; i++) pts.push(destinationPoint(center, 360 - (360 * i) / 64, radiusNm));
  return unwrapRing(pts);
}

const BOUNDARY_OUTER = new Set(["exterior", "outerBoundaryIs"]);
const BOUNDARY_INNER = new Set(["interior", "innerBoundaryIs"]);

/**
 * Extracts circles, polygons (with `gml:interior` holes), standalone rings
 * and points from a GML subtree. At most {@link MAX_GEOMETRY_COORDINATES}
 * positions are read; larger geometries are dropped and reported in `issues`.
 */
export function gmlShapes(root: XmlElement, issues: string[] = []): NotamShape[] {
  const budget: ShapeBudget = { remaining: MAX_GEOMETRY_COORDINATES, overflow: false };
  const out: NotamShape[] = [];
  let invalid = 0;
  const stack: XmlElement[] = [root];
  while (stack.length > 0 && !budget.overflow) {
    const el = stack.pop() as XmlElement;
    if (el.local === "Polygon" || el.local === "PolygonPatch") {
      let outerEl: XmlElement | null = null;
      const innerEls: XmlElement[] = [];
      for (const c of el.children) {
        if (BOUNDARY_OUTER.has(c.local)) outerEl = c;
        else if (BOUNDARY_INNER.has(c.local)) innerEls.push(c);
      }
      if (outerEl === null) continue;
      const holes: Position[][] = [];
      for (const h of innerEls) {
        const ring = readRing(h, budget);
        if (ring !== null && ring.length >= 3) holes.push(ring);
        else if (!budget.overflow) issues.push("AIXM interior ring is invalid and was ignored");
      }
      const circleEl = findFirst(outerEl, "CircleByCenterPoint");
      if (circleEl) {
        const circle = readCircle(circleEl, budget);
        if (circle === null) invalid++;
        else if (holes.length === 0) out.push({ kind: "circle", center: circle.center, radiusNm: circle.radiusNm });
        else out.push({ kind: "polygon", ring: circleAsRing(circle.center, circle.radiusNm), holes });
        continue;
      }
      const outer = readRing(outerEl, budget);
      if (outer === null || outer.length < 3) {
        if (!budget.overflow) invalid++;
        continue;
      }
      out.push(holes.length > 0 ? { kind: "polygon", ring: outer, holes } : { kind: "polygon", ring: outer });
      continue;
    }
    if (el.local === "CircleByCenterPoint") {
      const circle = readCircle(el, budget);
      if (circle) out.push({ kind: "circle", center: circle.center, radiusNm: circle.radiusNm });
      else if (!budget.overflow) invalid++;
      continue;
    }
    if (el.local === "LinearRing" || el.local === "Ring") {
      if (findFirst(el, "CircleByCenterPoint")) {
        for (let k = el.children.length - 1; k >= 0; k--) {
          const c = el.children[k];
          if (c) stack.push(c);
        }
        continue;
      }
      const ring = readRing(el, budget);
      if (ring !== null && ring.length >= 3) out.push({ kind: "polygon", ring });
      else if (!budget.overflow) invalid++;
      continue;
    }
    if (el.local === "Point" || el.local === "ElevatedPoint") {
      const posEl = findFirst(el, "pos");
      const p = posEl ? readPositions(posEl, budget)?.[0] : undefined;
      if (p) out.push({ kind: "point", position: p });
      else if (!budget.overflow) invalid++;
      continue;
    }
    for (let k = el.children.length - 1; k >= 0; k--) {
      const c = el.children[k];
      if (c) stack.push(c);
    }
  }
  if (budget.overflow) {
    issues.push(`AIXM geometry exceeds ${MAX_GEOMETRY_COORDINATES} coordinates and was dropped`);
    return [];
  }
  if (invalid > 0) issues.push(`AIXM geometry has ${invalid} element(s) with malformed or out-of-range coordinates; they were rejected`);
  return out;
}

function enclosing(el: XmlElement, local: string): XmlElement | null {
  let cur = el.parent;
  while (cur) {
    if (cur.local === local) return cur;
    cur = cur.parent;
  }
  return null;
}

interface SliceTimes {
  begin: string | null;
  end: string | null;
}

/** Reads the validity period of an `EventTimeSlice` once (cached per slice: O(n) overall). */
function sliceTimes(slice: XmlElement, cache: Map<XmlElement, SliceTimes>): SliceTimes {
  const hit = cache.get(slice);
  if (hit) return hit;
  let tp: XmlElement | null = null;
  for (const c of slice.children) {
    if (c.local === "validTime") {
      tp = findFirst(c, "TimePeriod");
      break;
    }
    if (c.local === "TimePeriod") {
      tp = c;
      break;
    }
  }
  const times: SliceTimes = { begin: tp ? childText(tp, "beginPosition") : null, end: tp ? childText(tp, "endPosition") : null };
  cache.set(slice, times);
  return times;
}

function aixmNotamToNotam(el: XmlElement, shapes: NotamShape[], issues: readonly string[], cache: Map<XmlElement, SliceTimes>): Notam {
  const get = (name: string): string | null => {
    const v = childText(el, name);
    return v && v.length > 0 ? v : null;
  };
  const parts = emptyParts("", "aixm");
  for (const w of issues) parts.warnings.push(w);
  const series = get("series");
  const number = get("number");
  const year = get("year");
  if (series && number && year && allDigits(number) && allDigits(year)) {
    parts.series = series.toUpperCase();
    parts.number = Number(number);
    parts.year = year.length === 2 ? 2000 + Number(year) : Number(year);
    parts.id = formatNotamId(parts.series, parts.number, parts.year);
  } else {
    parts.warnings.push("AIXM NOTAM is missing series/number/year");
  }
  parts.type = typeLetter(get("type"));
  parts.accountId = get("accountId") ?? get("issuingOffice");
  parts.classification = get("classification")?.toUpperCase() ?? null;
  const rs = get("referredSeries");
  const rn = get("referredNumber");
  const ry = get("referredYear");
  if (rs && rn && ry && allDigits(rn) && allDigits(ry)) {
    parts.references = formatNotamId(rs.toUpperCase(), Number(rn), ry.length === 2 ? 2000 + Number(ry) : Number(ry));
  } else if (parts.type !== "N") {
    parts.warnings.push(`NOTAM${parts.type} is missing the referenced NOTAM identifier (referredSeries/referredNumber/referredYear)`);
  }
  parts.q = qLineFrom({
    fir: get("affectedFIR"),
    code: get("selectionCode"),
    traffic: get("traffic"),
    purpose: get("purpose"),
    scope: get("scope"),
    lower: get("minimumFL"),
    upper: get("maximumFL"),
    coordinates: get("coordinates"),
    radius: get("radius"),
  });
  parts.a = get("location");
  let start = get("effectiveStart");
  let end = get("effectiveEnd");
  if (start === null || end === null) {
    const slice = enclosing(el, "EventTimeSlice") ?? enclosing(el, "timeSlice");
    if (slice) {
      const t = sliceTimes(slice, cache);
      if (start === null && t.begin) start = t.begin;
      if (end === null && t.end) end = t.end;
    }
  }
  parts.b = feedTime(start);
  parts.c = feedTime(end);
  parts.d = get("schedule");
  parts.e = get("text") ?? "";
  parts.f = get("lowerLimit");
  parts.g = get("upperLimit");
  const issued = get("issued");
  parts.issued = issued ? parseNotamTime(issued).iso : null;
  parts.feedShapes = shapes;
  parts.raw = renderIcaoText(parts);
  return assembleNotam(parts);
}

/** Normalizes a `gml:id`, `gml:identifier` or `xlink:href` value for matching (`#id`, `urn:uuid:...`). */
function refKey(v: string): string {
  let k = v.trim();
  if (k.startsWith("#")) k = k.slice(1);
  const lower = k.toLowerCase();
  if (lower.startsWith("urn:uuid:")) return lower.slice(9);
  return k;
}

/** The top-level feature an element belongs to: the child of `hasMember` (or of the root). */
function featureOf(el: XmlElement, root: XmlElement): XmlElement | null {
  let cur: XmlElement | null = el;
  while (cur && cur.parent) {
    if (cur.parent.local === "hasMember" || cur.parent === root) return cur;
    cur = cur.parent;
  }
  return null;
}

interface AixmUnit {
  notamEl: XmlElement;
  shapes: NotamShape[];
  issues: string[];
}

/**
 * Extracts NOTAMs from an AIXM 5.1 BasicMessage carrying `event:Event`
 * features with `event:NOTAM` text, plus GML geometry (polygons with holes,
 * circles, points). Geometry is associated with its own event: shapes inside
 * the `Event`, plus features (Airspace, Runway, AirportHeliport, ...) that
 * point at it with `event:theEvent xlink:href="#gml-id"` or
 * `urn:uuid:<identifier>`. Events never receive another event's geometry.
 * Uses the built-in XML reader: no native bindings, no DTDs. Never throws;
 * problems become batch errors or NOTAM warnings.
 */
export function parseAixmBasicMessage(xml: string, options: XmlOptions = {}): NotamBatch {
  const batch: NotamBatch = { notams: [], errors: [] };
  let root: XmlElement;
  try {
    root = parseXml(xml, options);
  } catch (err) {
    batch.errors.push({ index: 0, message: err instanceof Error ? err.message : String(err), raw: xml.slice(0, 200) });
    return batch;
  }
  let units: AixmUnit[];
  try {
    units = collectAixmUnits(root);
  } catch (err) {
    batch.errors.push({ index: 0, message: `AIXM structure could not be read: ${err instanceof Error ? err.message : String(err)}`, raw: xml.slice(0, 200) });
    return batch;
  }
  const cache = new Map<XmlElement, SliceTimes>();
  units.forEach((u, index) => {
    try {
      batch.notams.push(aixmNotamToNotam(u.notamEl, u.shapes, u.issues, cache));
    } catch (err) {
      batch.errors.push({ index, message: err instanceof Error ? err.message : String(err), raw: u.notamEl.text.slice(0, 200) });
    }
  });
  return batch;
}

/** Geometry extraction that never throws: failures become issues. */
function safeGmlShapes(el: XmlElement, issues: string[]): NotamShape[] {
  try {
    return gmlShapes(el, issues);
  } catch (err) {
    issues.push(`AIXM geometry could not be read and was dropped: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** Most coordinates attached to one AIXM event (own + linked geometry); further links are dropped. */
export const MAX_EVENT_COORDINATES = MAX_GEOMETRY_COORDINATES;
/** Most coordinates attached across every event of one AIXM message (shared geometry counts per event). */
export const MAX_FEED_COORDINATES = 10 * MAX_GEOMETRY_COORDINATES;

function shapeCoordinates(shapes: readonly NotamShape[]): number {
  let n = 0;
  for (const s of shapes) {
    if (s.kind === "polygon") {
      n += s.ring.length;
      for (const h of s.holes ?? []) n += h.length;
    } else n += 1;
  }
  return n;
}

/**
 * The geometry unit an `event:theEvent` reference belongs to: the nearest
 * enclosing `*TimeSlice` inside the feature (each time slice links its own
 * geometry to its own event), or the whole feature when the reference sits
 * outside any time slice.
 */
function linkUnitOf(ref: XmlElement, feature: XmlElement): XmlElement {
  let cur = ref.parent;
  while (cur && cur !== feature) {
    if (cur.local.endsWith("TimeSlice")) return cur;
    cur = cur.parent;
  }
  return feature;
}

function collectAixmUnits(root: XmlElement): AixmUnit[] {
  const events = findAll(root, "Event");
  const units: AixmUnit[] = [];
  if (events.length === 0) {
    const notams = findAll(root, "NOTAM");
    const issues: string[] = [];
    const shapes = notams.length === 1 ? safeGmlShapes(root, issues) : [];
    for (const notamEl of notams) units.push({ notamEl, shapes, issues });
    return units;
  }
  // Index events by gml:id and gml:identifier.
  const byRef = new Map<string, XmlElement>();
  for (const ev of events) {
    const id = attr(ev, "id");
    if (id) byRef.set(refKey(id), ev);
    const ident = childText(ev, "identifier");
    if (ident) byRef.set(refKey(ident), ev);
  }
  // Time slices / features pointing at an event through event:theEvent xlink:href.
  // Each (event, unit) pair is recorded once, however often the reference repeats.
  const linked = new Map<XmlElement, XmlElement[]>();
  const seen = new Map<XmlElement, Set<XmlElement>>();
  let links = 0;
  for (const ref of findAll(root, "theEvent")) {
    const href = attr(ref, "href");
    if (!href) continue;
    const feature = featureOf(ref, root);
    if (!feature || feature.local === "Event") continue;
    // Any explicit association (even to an event missing from this message)
    // disables the legacy "whole message geometry" fallback.
    links++;
    const ev = byRef.get(refKey(href));
    if (!ev) continue;
    const unit = linkUnitOf(ref, feature);
    let set = seen.get(ev);
    if (!set) {
      set = new Set();
      seen.set(ev, set);
    }
    if (set.has(unit)) continue;
    set.add(unit);
    const list = linked.get(ev) ?? [];
    list.push(unit);
    linked.set(ev, list);
  }
  const unitShapes = new Map<XmlElement, { shapes: NotamShape[]; issues: string[]; coords: number }>();
  let feedCoords = 0;
  for (const ev of events) {
    const issues: string[] = [];
    const shapes = safeGmlShapes(ev, issues);
    let coords = shapeCoordinates(shapes);
    let dropped = 0;
    for (const unit of linked.get(ev) ?? []) {
      let us = unitShapes.get(unit);
      if (!us) {
        const ui: string[] = [];
        const sh = safeGmlShapes(unit, ui);
        us = { shapes: sh, issues: ui, coords: shapeCoordinates(sh) };
        unitShapes.set(unit, us);
      }
      if (coords + us.coords > MAX_EVENT_COORDINATES || feedCoords + coords + us.coords > MAX_FEED_COORDINATES) {
        dropped++;
        continue;
      }
      coords += us.coords;
      for (const sh of us.shapes) shapes.push(sh);
      for (const w of us.issues) if (!issues.includes(w)) issues.push(w);
    }
    if (dropped > 0) {
      issues.push(`AIXM event links to more geometry than allowed (${MAX_EVENT_COORDINATES} coordinates per event, ${MAX_FEED_COORDINATES} per message); ${dropped} linked feature(s) were dropped`);
    }
    // Legacy single-event messages without xlink associations: use the whole message geometry.
    if (shapes.length === 0 && events.length === 1 && links === 0) {
      for (const sh of safeGmlShapes(root, issues)) shapes.push(sh);
      coords = shapeCoordinates(shapes);
    }
    feedCoords += coords;
    for (const notamEl of findAll(ev, "NOTAM")) units.push({ notamEl, shapes, issues });
  }
  return units;
}
