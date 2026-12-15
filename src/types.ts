import type { Position } from "./geojson.js";
import type { Schedule } from "./schedule.js";

export type NotamFormat = "icao" | "us-domestic";

/** `N` = new, `R` = replacement, `C` = cancellation. */
export type NotamType = "N" | "R" | "C";

/** Where the NOTAM record came from. */
export type NotamSource = "text" | "faa-geojson" | "aixm";

export type Severity = "critical" | "warning" | "advisory" | "info";

export type NotamCategory =
  | "runway"
  | "taxiway"
  | "apron"
  | "movement-area"
  | "lighting"
  | "ils"
  | "navaid"
  | "gnss"
  | "communications"
  | "ats"
  | "airspace"
  | "restricted-airspace"
  | "uas"
  | "warning"
  | "obstacle"
  | "procedure"
  | "aerodrome"
  | "fuel"
  | "rescue-firefighting"
  | "facilities"
  | "aeronautical-information"
  | "checklist"
  | "plain-language"
  | "unknown";

export interface QCodeInfo {
  /** Normalized five-letter code, e.g. `QMRLC`. */
  code: string;
  /** Letters 2-3, e.g. `MR`. */
  subjectCode: string;
  subject: string | null;
  /** Letters 4-5, e.g. `LC`. */
  conditionCode: string;
  condition: string | null;
  category: NotamCategory;
  severity: Severity;
  /** True when the code is well-formed and both halves are found in the tables. */
  valid: boolean;
}

export interface LatLon {
  lat: number;
  lon: number;
}

export interface QualifierLine {
  raw: string;
  fir: string | null;
  code: string | null;
  /** `I`, `V`, `IV` or `K`. */
  traffic: string | null;
  /** Combination of `N`, `B`, `O`, `M` or `K`. */
  purpose: string | null;
  /** Combination of `A`, `E`, `W` or `K`. */
  scope: string | null;
  /** Lower limit as a flight level (hundreds of feet). */
  lowerFl: number | null;
  /** Upper limit as a flight level. `999` means unlimited. */
  upperFl: number | null;
  center: LatLon | null;
  radiusNm: number | null;
  /** Radius `999`: the NOTAM applies to the whole FIR. */
  firWide: boolean;
}

export type VerticalKind = "surface" | "unlimited" | "flight-level" | "altitude" | "height";
export type VerticalReference = "SFC" | "AMSL" | "AGL" | "AAL" | "STD";

export interface VerticalLimit {
  raw: string;
  kind: VerticalKind;
  /** Numeric value in `unit`, or null for surface/unlimited. */
  value: number | null;
  unit: "FT" | "M" | "FL" | null;
  reference: VerticalReference | null;
  /** Normalized feet (flight levels multiplied by 100). Null when unlimited. */
  feet: number | null;
  /** True when no AMSL/AGL reference was written and AMSL was assumed. */
  referenceAssumed: boolean;
}

/** A geometric primitive extracted from a NOTAM. Positions are `[lon, lat]`. */
export type NotamShape =
  | { kind: "circle"; center: Position; radiusNm: number }
  | {
      kind: "polygon";
      /** Outer boundary. */
      ring: Position[];
      /** Interior rings (holes, RFC 7946 §3.1.6). Points inside a hole are outside the polygon. */
      holes?: Position[][];
    }
  | { kind: "point"; position: Position };

export interface Notam {
  /** The text the record was parsed from (or a synthesized ICAO rendering for structured feeds). */
  raw: string;
  format: NotamFormat;
  source: NotamSource;
  /** `A1234/26` (ICAO) or `DEN 12/045` (US Domestic). */
  id: string | null;
  series: string | null;
  number: number | null;
  /** Four-digit year when known. */
  year: number | null;
  type: NotamType;
  /** Referenced NOTAM for `NOTAMR`/`NOTAMC`. */
  references: string | null;
  qualifiers: QualifierLine | null;
  qcode: QCodeInfo | null;
  /** True when the Q-code was inferred from US Domestic keywords instead of a Q) line. */
  qcodeInferred: boolean;
  /** Item A) locations (ICAO) or the US Domestic location identifier. */
  locations: string[];
  /** Item B) as ISO-8601 UTC, or null when unknown (`WIE` without issue time). */
  start: string | null;
  /** Item C) as ISO-8601 UTC, or null for `PERM`/`UFN`/missing. */
  end: string | null;
  endEstimated: boolean;
  permanent: boolean;
  issued: string | null;
  schedule: Schedule | null;
  /** Item E) free text. */
  text: string;
  lower: VerticalLimit | null;
  upper: VerticalLimit | null;
  /** US Domestic accountability identifier (e.g. `DEN`, `FDC`). */
  accountId: string | null;
  /** US Domestic keyword (`RWY`, `TWY`, `NAV`, `AIRSPACE`, ...). */
  keyword: string | null;
  /** Feed classification when supplied (FAA `INTL`, `DOM`, `FDC`, `MIL`, `LMIL`, ...). */
  classification: string | null;
  /** Shapes supplied by a structured feed (FAA GeoJSON / AIXM). */
  feedShapes: NotamShape[];
  /** Non-fatal parse diagnostics. */
  warnings: string[];
}

export interface NotamIssue {
  /** Position of the record in the input (chunk or feature index). */
  index: number;
  message: string;
  raw: string;
}

export interface NotamBatch {
  notams: Notam[];
  errors: NotamIssue[];
}

export class NotamParseError extends Error {
  override readonly name = "NotamParseError";
}
