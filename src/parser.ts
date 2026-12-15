import { parseQLocation } from "./coords.js";
import { decodeQCode, inferDomesticQCode, normalizeQCode } from "./qcode.js";
import { parseSchedule, type Schedule } from "./schedule.js";
import {
  allAlnum,
  allDigits,
  boundaryAfter,
  boundaryBefore,
  collapseSpaces,
  digitsValue,
  isAlnum,
  isDigit,
  isSpace,
  isUpperAlpha,
  tokenize,
  upperAligned,
} from "./text.js";
import { parseDateTimeGroup, parseNotamTime, toEpoch, utcIso } from "./time.js";
import {
  NotamParseError,
  type Notam,
  type NotamBatch,
  type NotamFormat,
  type NotamShape,
  type NotamSource,
  type NotamType,
  type QualifierLine,
} from "./types.js";
import { findVerticalRange, parseVerticalLimit } from "./vertical.js";

export interface ParseOptions {
  /** Maximum accepted input length in characters. Default 1 000 000 per NOTAM. */
  maxLength?: number;
}

export interface FeedParseOptions {
  /** Maximum accepted feed length in characters. Default 50 000 000. */
  maxLength?: number;
}

const DEFAULT_MAX_NOTAM = 1_000_000;
const DEFAULT_MAX_FEED = 50_000_000;
const ITEM_ORDER = "QABCDEFG";

/** Raw item values and header fields, shared by the text parser and the feed adapters. */
export interface NotamParts {
  raw: string;
  format: NotamFormat;
  source: NotamSource;
  id: string | null;
  series: string | null;
  number: number | null;
  year: number | null;
  type: NotamType;
  references: string | null;
  q: string | null;
  a: string | null;
  b: string | null;
  c: string | null;
  d: string | null;
  e: string | null;
  f: string | null;
  g: string | null;
  issued: string | null;
  accountId: string | null;
  keyword: string | null;
  classification: string | null;
  feedShapes: NotamShape[];
  warnings: string[];
}

export function emptyParts(raw: string, source: NotamSource): NotamParts {
  return {
    raw,
    format: "icao",
    source,
    id: null,
    series: null,
    number: null,
    year: null,
    type: "N",
    references: null,
    q: null,
    a: null,
    b: null,
    c: null,
    d: null,
    e: null,
    f: null,
    g: null,
    issued: null,
    accountId: null,
    keyword: null,
    classification: null,
    feedShapes: [],
    warnings: [],
  };
}

export interface NotamId {
  id: string;
  series: string;
  number: number;
  /** Four-digit year. */
  year: number;
}

/** Parses an ICAO NOTAM identifier such as `A1234/26` (also `A1234/2026`). */
export function parseNotamId(input: string): NotamId | null {
  const s = upperAligned(input.trim());
  if (s.length < 4 || s.length > 12 || !isUpperAlpha(s.charCodeAt(0))) return null;
  const slash = s.indexOf("/");
  if (slash < 2 || slash > 6 || !allDigits(s, 1, slash)) return null;
  const yearText = s.slice(slash + 1);
  if (!(yearText.length === 2 || yearText.length === 4) || !allDigits(yearText)) return null;
  const number = digitsValue(s, 1, slash);
  const year = yearText.length === 2 ? 2000 + digitsValue(yearText) : digitsValue(yearText);
  const series = s.charAt(0);
  return { id: formatNotamId(series, number, year), series, number, year };
}

export function formatNotamId(series: string, number: number, year: number): string {
  return `${series}${String(number).padStart(4, "0")}/${String(year % 100).padStart(2, "0")}`;
}

interface Marker {
  letter: string;
  pos: number;
  contentStart: number;
}

function findCandidateMarkers(up: string, from: number, to: number): Marker[] {
  const out: Marker[] = [];
  let i = up.indexOf(")", from);
  while (i >= 0 && i < to) {
    const letterPos = i - 1;
    if (letterPos >= from) {
      const letter = up.charAt(letterPos);
      if (ITEM_ORDER.includes(letter) && letter.length === 1 && boundaryBefore(up, letterPos)) {
        out.push({ letter, pos: letterPos, contentStart: i + 1 });
      }
    }
    i = up.indexOf(")", i + 1);
  }
  return out;
}

/** True when the text between `start` and `stop` is exactly one vertical limit (no trailing prose). */
function isCompleteVertical(input: string, start: number, stop: number): boolean {
  // A limit is short; anything longer is prose. Bounded slice keeps this O(1).
  if (stop - start > 80) {
    let k = start;
    while (k < stop && isSpace(input.charCodeAt(k))) k++;
    let e = stop;
    while (e > k && isSpace(input.charCodeAt(e - 1))) e--;
    if (e - k > 64) return false;
    return parseVerticalLimit(input.slice(k, e)) !== null;
  }
  return parseVerticalLimit(input.slice(start, stop)) !== null;
}

/** True when only spaces/tabs separate `pos` from the previous line break (or the item start). */
function atLineStart(up: string, pos: number, floor: number): boolean {
  let k = pos - 1;
  while (k >= floor) {
    const c = up.charCodeAt(k);
    if (c === 10 || c === 13) return true;
    if (c !== 32 && c !== 9) return false;
    k--;
  }
  return true;
}

/**
 * Picks item markers. Q) to E) are taken in order. F) and G) are accepted only
 * as complete trailing vertical fields: the final `F) <limit> G) <limit>`
 * pair (or a lone `F)`/`G)` at the start of a line) with nothing but the limit
 * after each marker. `F)`/`G)` followed by prose stay part of item E).
 */
function selectMarkers(up: string, candidates: Marker[], end: number): Marker[] {
  const accepted: Marker[] = [];
  let lastIdx = -1;
  for (const m of candidates) {
    if (m.letter === "F" || m.letter === "G") continue;
    const idx = ITEM_ORDER.indexOf(m.letter);
    if (idx <= lastIdx) continue;
    accepted.push(m);
    lastIdx = idx;
  }
  const last = accepted[accepted.length - 1];
  const floor = last ? last.contentStart : 0;
  // Trailing F)/G): only the last candidates of each letter can be complete fields.
  let lastG: Marker | null = null;
  let lastF: Marker | null = null;
  for (let k = candidates.length - 1; k >= 0; k--) {
    const m = candidates[k];
    if (m === undefined || m.pos < floor) break;
    if (m.letter === "G" && lastG === null && lastF === null) lastG = m;
    else if (m.letter === "F" && lastF === null) lastF = m;
    if (lastF !== null) break;
  }
  if (lastG && isCompleteVertical(up, lastG.contentStart, end)) {
    if (lastF && lastF.pos < lastG.pos && isCompleteVertical(up, lastF.contentStart, lastG.pos)) {
      // A coherent F) <limit> G) <limit> pair closes the NOTAM.
      accepted.push(lastF, lastG);
      return accepted;
    }
    if (atLineStart(up, lastG.pos, floor)) accepted.push(lastG);
    return accepted;
  }
  if (lastF && (lastG === null || lastG.pos < lastF.pos) && atLineStart(up, lastF.pos, floor) && isCompleteVertical(up, lastF.contentStart, end)) {
    accepted.push(lastF);
  }
  return accepted;
}

interface IcaoHeader {
  start: number;
  hasParen: boolean;
  id: ReturnType<typeof parseNotamId>;
  idText: string | null;
  type: NotamType;
  reference: string | null;
}

function findIcaoHeader(up: string, from: number, to: number): IcaoHeader | null {
  let i = up.indexOf("NOTAM", from);
  while (i >= 0 && i + 6 <= to) {
    const t = up.charAt(i + 5);
    if ((t === "N" || t === "R" || t === "C") && boundaryBefore(up, i) && boundaryAfter(up, i + 6)) {
      // ID token directly before.
      let j = i - 1;
      while (j >= from && isSpace(up.charCodeAt(j))) j--;
      const idEnd = j + 1;
      while (j >= from && !isSpace(up.charCodeAt(j)) && up.charAt(j) !== "(" && idEnd - j <= 16) j--;
      const idStart = j + 1;
      const idText = idEnd > idStart ? up.slice(idStart, idEnd) : null;
      const id = idText ? parseNotamId(idText) : null;
      let start = id ? idStart : i;
      let k = start - 1;
      while (k >= from && isSpace(up.charCodeAt(k)) && start - k < 8) k--;
      const hasParen = k >= from && up.charAt(k) === "(";
      if (hasParen) start = k;
      let reference: string | null = null;
      if (t === "R" || t === "C") {
        let r = i + 6;
        while (r < to && isSpace(up.charCodeAt(r)) && r - i < 16) r++;
        let re = r;
        while (re < to && !isSpace(up.charCodeAt(re)) && re - r < 16) re++;
        const ref = parseNotamId(up.slice(r, re));
        reference = ref ? ref.id : null;
      }
      return { start, hasParen, id, idText, type: t, reference };
    }
    i = up.indexOf("NOTAM", i + 1);
  }
  return null;
}

/** Parses the Q) qualifier line. */
export function parseQualifierLine(raw: string, warnings: string[]): QualifierLine {
  const fields: string[] = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (ch === "/") {
      fields.push(cur);
      cur = "";
    } else if (!isSpace(raw.charCodeAt(i))) {
      cur += ch;
      if (cur.length > 64) cur = cur.slice(0, 64);
    }
  }
  fields.push(cur);
  const up = fields.map((f) => upperAligned(f));
  const q: QualifierLine = {
    raw: collapseSpaces(raw),
    fir: null,
    code: null,
    traffic: null,
    purpose: null,
    scope: null,
    lowerFl: null,
    upperFl: null,
    center: null,
    radiusNm: null,
    firWide: false,
  };
  const [fir, code, traffic, purpose, scope, lower, upper, loc] = up;
  if (fir !== undefined && fir.length === 4 && allAlnum(fir)) q.fir = fir;
  else if (fir) warnings.push(`Q) FIR "${fir}" is not a 4-letter ICAO location`);
  if (code !== undefined && code.length > 0) {
    const n = normalizeQCode(code);
    if (n.length === 5 && n.charAt(0) === "Q") q.code = n;
    else warnings.push(`Q) code "${code}" is malformed`);
  }
  const only = (v: string | undefined, allowed: string): string | null => {
    if (v === undefined || v.length === 0 || v.length > allowed.length) return null;
    for (let i = 0; i < v.length; i++) if (!allowed.includes(v.charAt(i))) return null;
    return v;
  };
  q.traffic = only(traffic, "IVK");
  if (traffic && q.traffic === null) warnings.push(`Q) traffic "${traffic}" is not I, V, IV or K`);
  q.purpose = only(purpose, "NBOMK");
  if (purpose && q.purpose === null) warnings.push(`Q) purpose "${purpose}" is not a combination of N, B, O, M or K`);
  q.scope = only(scope, "AEWK");
  if (scope && q.scope === null) warnings.push(`Q) scope "${scope}" is not a combination of A, E, W or K`);
  if (lower !== undefined && lower.length === 3 && allDigits(lower)) q.lowerFl = digitsValue(lower);
  else if (lower) warnings.push(`Q) lower limit "${lower}" is not a 3-digit flight level`);
  if (upper !== undefined && upper.length === 3 && allDigits(upper)) q.upperFl = digitsValue(upper);
  else if (upper) warnings.push(`Q) upper limit "${upper}" is not a 3-digit flight level`);
  if (loc !== undefined && loc.length > 0) {
    const parsed = parseQLocation(loc);
    q.center = parsed.center;
    q.radiusNm = parsed.radiusNm;
    q.firWide = parsed.radiusNm === 999;
    if (!parsed.center) warnings.push(`Q) coordinates "${loc}" are not recognized`);
  }
  return q;
}

function parseLocations(a: string | null): string[] {
  if (a === null) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokenize(upperAligned(a))) {
    for (const part of tok.text.split(",")) {
      if (part.length >= 3 && part.length <= 5 && allAlnum(part) && !seen.has(part)) {
        seen.add(part);
        out.push(part);
      }
    }
  }
  return out;
}

/** Builds a {@link Notam} from raw item values. Used by every input format. */
export function assembleNotam(parts: NotamParts): Notam {
  const warnings = [...parts.warnings];
  const qualifiers = parts.q !== null ? parseQualifierLine(parts.q, warnings) : null;
  let qcode = qualifiers?.code ? decodeQCode(qualifiers.code) : null;
  let qcodeInferred = false;
  if (qcode === null && (parts.format === "us-domestic" || parts.keyword !== null)) {
    const inferred = inferDomesticQCode(parts.keyword, upperAligned(parts.e ?? ""));
    if (inferred) {
      qcode = decodeQCode(inferred);
      qcodeInferred = true;
    }
  }
  if (qcode && !qcode.valid && !qcodeInferred) warnings.push(`Q-code ${qcode.code} is not in the ICAO Doc 8126 tables`);
  // A cancellation only removes another NOTAM; it carries no hazard of its own.
  if (qcode && parts.type === "C") qcode = { ...qcode, severity: "info" };

  let start: string | null = null;
  if (parts.b !== null) {
    const b = parseNotamTime(parts.b);
    if (b.immediate) start = parts.issued;
    else if (b.iso) start = b.iso;
    else warnings.push(`B) "${parts.b.trim()}" is not a valid date-time group`);
  } else if (parts.type !== "C") {
    warnings.push("Missing item B) (start of validity)");
  }
  let end: string | null = null;
  let endEstimated = false;
  let permanent = false;
  if (parts.c !== null) {
    const c = parseNotamTime(parts.c);
    end = c.iso;
    endEstimated = c.estimated;
    permanent = c.permanent;
    if (!c.valid) warnings.push(`C) "${parts.c.trim()}" is not a valid date-time group`);
  }
  const s = toEpoch(start);
  const e = toEpoch(end);
  if (s !== null && e !== null && e < s) warnings.push("C) end of validity is before B) start");

  let schedule: Schedule | null = null;
  if (parts.d !== null && parts.d.trim().length > 0) {
    schedule = parseSchedule(parts.d);
    if (schedule.unparsed.length > 0) warnings.push(`D) schedule has unrecognized tokens: ${schedule.unparsed.slice(0, 8).join(" ")}`);
  }

  let lower = parts.f !== null ? parseVerticalLimit(parts.f) : null;
  let upper = parts.g !== null ? parseVerticalLimit(parts.g) : null;
  if (parts.f !== null && lower === null) warnings.push(`F) "${parts.f.trim()}" is not a recognized vertical limit`);
  if (parts.g !== null && upper === null) warnings.push(`G) "${parts.g.trim()}" is not a recognized vertical limit`);
  if (parts.format === "us-domestic" && lower === null && upper === null && parts.e) {
    const range = findVerticalRange(parts.e);
    if (range) {
      lower = range.lower;
      upper = range.upper;
    }
  }

  const text = (parts.e ?? "").replace(/\r\n?/gu, "\n").trim();
  return {
    raw: parts.raw,
    format: parts.format,
    source: parts.source,
    id: parts.id,
    series: parts.series,
    number: parts.number,
    year: parts.year,
    type: parts.type,
    references: parts.references,
    qualifiers,
    qcode,
    qcodeInferred,
    locations: parseLocations(parts.a),
    start,
    end,
    endEstimated,
    permanent,
    issued: parts.issued,
    schedule,
    text,
    lower,
    upper,
    accountId: parts.accountId,
    keyword: parts.keyword,
    classification: parts.classification,
    feedShapes: parts.feedShapes,
    warnings,
  };
}

const DOMESTIC_KEYWORDS = new Set([
  "RWY", "TWY", "APRON", "RAMP", "AD", "OBST", "NAV", "COM", "SVC", "AIRSPACE", "ODP", "SID", "STAR",
  "CHART", "DATA", "IAP", "VFP", "ROUTE", "SPECIAL", "SECURITY",
]);
const SCHEDULE_STARTERS = new Set(["DLY", "DAILY", "MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN", "H24", "SR"]);

function parseDomesticValidity(tok: string): { b: string; c: string } | null {
  const dash = tok.indexOf("-");
  if (dash !== 10 && dash !== 12) return null;
  const b = tok.slice(0, dash);
  const c = tok.slice(dash + 1);
  if (parseDateTimeGroup(b) === null) return null;
  if (c === "PERM" || c === "UFN") return { b, c };
  const core = c.endsWith("EST") ? c.slice(0, -3) : c;
  if (parseDateTimeGroup(core) === null) return null;
  return { b, c };
}

/** Returns the US Domestic keyword of a token (`RWY`, `DC..AIRSPACE` → `AIRSPACE`), or null. */
function keywordOf(token: string | undefined): string | null {
  if (token === undefined) return null;
  const dots = token.lastIndexOf("..");
  const kw = dots >= 0 ? token.slice(dots + 2) : token;
  return DOMESTIC_KEYWORDS.has(kw) ? kw : null;
}

/**
 * Detects the US Domestic keyword at the start of a NOTAM text such as
 * `RWY 17L/35R CLSD` (used for structured FAA records without a Q-code).
 */
export function domesticKeyword(text: string): string | null {
  const toks = tokenize(upperAligned(text.length > 256 ? text.slice(0, 256) : text));
  return keywordOf(toks[0]?.text) ?? (isLocationToken(toks[0]?.text) ? keywordOf(toks[1]?.text) : null);
}

function isLocationToken(t: string | undefined): t is string {
  return t !== undefined && t.length >= 3 && t.length <= 5 && allAlnum(t);
}

const MONTH_INDEX: Readonly<Record<string, number>> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

/** Parses the FAA `CREATED: 01 Dec 2026 11:00:00` trailer to ISO-8601 UTC. */
function parseCreated(toks: readonly string[]): string | null {
  const [dd, mon, yyyy, hms] = toks;
  if (dd === undefined || mon === undefined || yyyy === undefined) return null;
  if (!allDigits(dd) || dd.length > 2 || !allDigits(yyyy) || yyyy.length !== 4) return null;
  const month = Object.hasOwn(MONTH_INDEX, mon) ? MONTH_INDEX[mon] : undefined;
  if (month === undefined) return null;
  let hour = 0;
  let minute = 0;
  if (hms !== undefined && hms.length >= 5 && hms.charAt(2) === ":" && allDigits(hms, 0, 2) && allDigits(hms, 3, 5)) {
    hour = digitsValue(hms, 0, 2);
    minute = digitsValue(hms, 3, 5);
  }
  return utcIso(digitsValue(yyyy), month, digitsValue(dd), hour, minute);
}

function parseDomestic(text: string, up: string, from: number): NotamParts {
  const parts = emptyParts(text.slice(from).trim(), "text");
  parts.format = "us-domestic";
  const toks = tokenize(up, from);
  // Trailing metadata: "CREATED: ..." / "SOURCE: ..." and AFTN end-of-message "=".
  let metaAt = toks.length;
  for (let k = 1; k < toks.length; k++) {
    const t = toks[k]?.text;
    if (t === "CREATED:" || t === "SOURCE:") {
      metaAt = k;
      break;
    }
  }
  const createdIdx = toks.findIndex((t, k) => k >= metaAt && t.text === "CREATED:");
  if (createdIdx >= 0) {
    const created = parseCreated(toks.slice(createdIdx + 1, createdIdx + 5).map((t) => t.text));
    if (created) parts.issued = created;
  }
  const body: Array<{ text: string; start: number; end: number }> = [];
  for (let k = 0; k < metaAt; k++) {
    const t = toks[k];
    if (!t) continue;
    let e = t.end;
    while (e > t.start && up.charAt(e - 1) === "=") e--;
    if (e > t.start) body.push({ text: up.slice(t.start, e), start: t.start, end: e });
  }
  const t0 = body[0];
  const t1 = body[1];
  if (!t0 || t0.text.length < 2) throw new NotamParseError("US Domestic NOTAM is missing its accountability identifier");
  parts.accountId = t0.text.slice(1);
  let next = 1;
  if (t1 && t1.text.includes("/") && isDigit(t1.text.charCodeAt(0))) {
    parts.id = `${parts.accountId} ${t1.text}`;
    const [num, sub] = t1.text.split("/");
    if (num !== undefined && sub !== undefined && allDigits(num) && allDigits(sub)) {
      parts.number = digitsValue(sub);
    }
    next = 2;
  } else {
    parts.warnings.push("US Domestic NOTAM number is missing");
  }
  // Location: "!DEN 12/045 DEN RWY ..." or, without a number, "!BNA BNA RWY ...".
  const locTok = body[next];
  if (locTok && isLocationToken(locTok.text) && !(keywordOf(locTok.text) !== null && keywordOf(body[next + 1]?.text) === null)) {
    parts.a = locTok.text;
    next++;
  }
  // Keyword (also "DC..AIRSPACE" in FDC NOTAMs).
  let textStart = body[next]?.start ?? up.length;
  parts.keyword = keywordOf(body[next]?.text);
  // Validity at the end: YYMMDDHHMM-YYMMDDHHMM[EST] | -PERM, optionally followed by "EST".
  let textEnd = body.length > 0 ? (body[body.length - 1]?.end ?? text.length) : text.length;
  for (let k = body.length - 1; k >= Math.max(next, body.length - 4); k--) {
    const tok = body[k];
    if (!tok) continue;
    const v = parseDomesticValidity(tok.text);
    if (v) {
      parts.b = v.b;
      parts.c = v.c;
      if (body[k + 1]?.text === "EST" && !v.c.endsWith("EST")) parts.c = `${v.c} EST`;
      textEnd = tok.start;
      break;
    }
  }
  if (parts.b === null) parts.warnings.push("US Domestic NOTAM has no effective/expiration time group");
  textStart = Math.min(textStart, textEnd);
  const bodyText = text.slice(textStart, textEnd).trim();
  parts.e = bodyText;
  // Embedded schedule ("DLY 1200-2200", "MON-FRI 0700-1600").
  const bodyUp = upperAligned(bodyText);
  const bodyToks = tokenize(bodyUp);
  let tries = 0;
  for (const bt of bodyToks) {
    const head = bt.text.split("-")[0] ?? "";
    if (!SCHEDULE_STARTERS.has(head)) continue;
    if (++tries > 3) break;
    const candidate = bodyText.slice(bt.start);
    const sched = parseSchedule(candidate);
    if (sched.clauses.length > 0 && sched.unparsed.length === 0) {
      parts.d = candidate;
      break;
    }
  }
  return parts;
}

/**
 * Parses a single ICAO Annex 15 or US Domestic NOTAM.
 *
 * ```ts
 * const n = parseNotam(`(A1234/26 NOTAMN
 * Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
 * A) LHBP B) 2612010600 C) 2612151800 EST
 * E) RWY 13R/31L CLSD)`);
 * n.qcode?.severity; // "critical"
 * ```
 *
 * Never throws on malformed items (they become `warnings`); throws
 * {@link NotamParseError} only when no NOTAM structure is present at all.
 */
export function parseNotam(input: string, options: ParseOptions = {}): Notam {
  const max = options.maxLength ?? DEFAULT_MAX_NOTAM;
  if (typeof input !== "string") throw new NotamParseError("NOTAM input must be a string");
  if (input.length > max) throw new NotamParseError(`NOTAM input exceeds ${max} characters`);
  const up = upperAligned(input);
  let from = 0;
  while (from < up.length && isSpace(up.charCodeAt(from))) from++;
  if (from >= up.length) throw new NotamParseError("Empty NOTAM input");
  if (up.charAt(from) === "!") return assembleNotam(parseDomestic(input, up, from));

  const header = findIcaoHeader(up, from, up.length);
  let to = up.length;
  if (header?.hasParen) {
    const close = up.lastIndexOf(")");
    if (close > header.start) to = close;
  }
  const searchFrom = header ? header.start : from;
  const markers = selectMarkers(up, findCandidateMarkers(up, searchFrom, to), to);
  if (!header && markers.length === 0) {
    throw new NotamParseError("No NOTAM header (e.g. A1234/26 NOTAMN) or items (Q), A), E)...) found");
  }
  const parts = emptyParts(input.slice(header ? header.start : from, header?.hasParen ? to + 1 : input.length).trim(), "text");
  if (header) {
    parts.type = header.type;
    parts.references = header.reference;
    if (header.id) {
      parts.id = header.id.id;
      parts.series = header.id.series;
      parts.number = header.id.number;
      parts.year = header.id.year;
    } else {
      parts.warnings.push(`NOTAM identifier "${header.idText ?? ""}" is not in the form A1234/26`);
    }
    if ((header.type === "R" || header.type === "C") && header.reference === null) {
      parts.warnings.push(`NOTAM${header.type} is missing the referenced NOTAM identifier`);
    }
  } else {
    parts.warnings.push("Missing NOTAM header (series/number/year and NOTAMN/R/C)");
  }
  for (let k = 0; k < markers.length; k++) {
    const m = markers[k];
    if (!m) continue;
    const stop = markers[k + 1]?.pos ?? to;
    const value = input.slice(m.contentStart, stop).trim();
    switch (m.letter) {
      case "Q": parts.q = value; break;
      case "A": parts.a = value; break;
      case "B": parts.b = value; break;
      case "C": parts.c = value; break;
      case "D": parts.d = value; break;
      case "E": parts.e = value; break;
      case "F": parts.f = value; break;
      case "G": parts.g = value; break;
      default: break;
    }
  }
  if (parts.q === null) parts.warnings.push("Missing item Q) (qualifier line)");
  if (parts.a === null) parts.warnings.push("Missing item A) (location)");
  if (parts.e === null) parts.warnings.push("Missing item E) (NOTAM text)");
  return assembleNotam(parts);
}

/** Returns the start offset (including an opening parenthesis) if an ICAO header begins at `i`. */
function icaoStartAt(up: string, i: number): number {
  if (!isUpperAlpha(up.charCodeAt(i)) || (i > 0 && (isAlnum(up.charCodeAt(i - 1)) || up.charAt(i - 1) === "/"))) return -1;
  let j = i + 1;
  const digitsStart = j;
  while (j < up.length && isDigit(up.charCodeAt(j)) && j - digitsStart <= 5) j++;
  if (j - digitsStart < 1 || j - digitsStart > 5 || up.charAt(j) !== "/") return -1;
  j++;
  const yStart = j;
  while (j < up.length && isDigit(up.charCodeAt(j)) && j - yStart <= 4) j++;
  const yl = j - yStart;
  if (yl !== 2 && yl !== 4) return -1;
  let w = j;
  while (w < up.length && isSpace(up.charCodeAt(w)) && w - j < 8) w++;
  if (w === j) return -1;
  if (!up.startsWith("NOTAM", w)) return -1;
  const t = up.charAt(w + 5);
  if (!(t === "N" || t === "R" || t === "C") || !boundaryAfter(up, w + 6)) return -1;
  let k = i - 1;
  while (k >= 0 && isSpace(up.charCodeAt(k)) && i - k < 8) k--;
  return k >= 0 && up.charAt(k) === "(" ? k : i;
}

/**
 * Splits a text feed into NOTAMs and parses each one. Accepts ICAO NOTAMs
 * (with or without parentheses and AFTN header lines) and US Domestic NOTAMs
 * (one per line, starting with `!`). One linear pass finds the boundaries.
 */
export function parseNotamFeed(input: string, options: FeedParseOptions = {}): NotamBatch {
  const max = options.maxLength ?? DEFAULT_MAX_FEED;
  if (typeof input !== "string") throw new NotamParseError("Feed input must be a string");
  if (input.length > max) throw new NotamParseError(`Feed input exceeds ${max} characters`);
  const up = upperAligned(input);
  const starts: number[] = [];
  let atLineStart = true;
  for (let i = 0; i < up.length; i++) {
    const c = up.charCodeAt(i);
    if (c === 10 || c === 13) {
      atLineStart = true;
      continue;
    }
    if (c === 32 || c === 9) continue;
    if (c === 33 /* ! */ && atLineStart && i + 1 < up.length && isAlnum(up.charCodeAt(i + 1))) {
      starts.push(i);
    } else if (isUpperAlpha(c)) {
      const s = icaoStartAt(up, i);
      if (s >= 0 && (starts.length === 0 || s > (starts[starts.length - 1] ?? -1))) starts.push(s);
    }
    atLineStart = false;
  }
  const batch: NotamBatch = { notams: [], errors: [] };
  if (starts.length === 0) {
    if (input.trim().length === 0) return batch;
    try {
      batch.notams.push(parseNotam(input, { maxLength: max }));
    } catch (err) {
      batch.errors.push({ index: 0, message: err instanceof Error ? err.message : String(err), raw: input.slice(0, 500) });
    }
    return batch;
  }
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k] ?? 0;
    const e = starts[k + 1] ?? input.length;
    const chunk = input.slice(s, e);
    try {
      batch.notams.push(parseNotam(chunk, { maxLength: max }));
    } catch (err) {
      batch.errors.push({ index: k, message: err instanceof Error ? err.message : String(err), raw: chunk.slice(0, 500) });
    }
  }
  return batch;
}
