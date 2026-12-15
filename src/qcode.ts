import { isUpperAlpha, upperAligned } from "./text.js";
import type { NotamCategory, QCodeInfo, Severity } from "./types.js";

/**
 * Q-code subjects (letters 2-3), grouped as in ICAO Doc 8126.
 * Descriptions are short plain-English labels.
 */
export const Q_SUBJECTS: Readonly<Record<string, string>> = Object.freeze({
  // A - Airspace organization
  AA: "Minimum altitude",
  AC: "Class B, C, D or E surface area / control zone",
  AD: "Air defence identification zone (ADIZ)",
  AE: "Control area (CTA)",
  AF: "Flight information region (FIR)",
  AH: "Upper control area (UTA)",
  AL: "Minimum usable flight level",
  AN: "Area navigation route",
  AO: "Oceanic control area (OCA)",
  AP: "Reporting point",
  AR: "ATS route",
  AT: "Terminal control area (TMA)",
  AU: "Upper flight information region (UIR)",
  AV: "Upper advisory area (UDA)",
  AX: "Significant point / intersection",
  AZ: "Aerodrome traffic zone (ATZ)",
  // C - Communications and surveillance
  CA: "Air/ground facility",
  CB: "Automatic dependent surveillance - broadcast (ADS-B)",
  CC: "Automatic dependent surveillance - contract (ADS-C)",
  CD: "Controller-pilot data link communications (CPDLC)",
  CE: "En-route surveillance radar",
  CG: "Ground controlled approach system (GCA)",
  CL: "Selective calling system (SELCAL)",
  CM: "Surface movement radar",
  CP: "Precision approach radar (PAR)",
  CR: "Surveillance radar element of PAR",
  CS: "Secondary surveillance radar (SSR)",
  CT: "Terminal area surveillance radar (TAR)",
  // F - Facilities and services
  FA: "Aerodrome",
  FB: "Friction measuring device",
  FC: "Ceiling measurement equipment",
  FD: "Docking system",
  FE: "Oxygen",
  FF: "Fire fighting and rescue",
  FG: "Ground movement control",
  FH: "Helicopter alighting area / platform",
  FI: "Aircraft de-icing",
  FJ: "Oils",
  FL: "Landing direction indicator",
  FM: "Meteorological service",
  FO: "Fog dispersal system",
  FP: "Heliport",
  FS: "Snow removal equipment",
  FT: "Transmissometer",
  FU: "Fuel availability",
  FW: "Wind direction indicator",
  FZ: "Customs / immigration",
  // G - GNSS services
  GA: "GNSS airfield-specific operations",
  GW: "GNSS area-wide operations",
  // I - ILS / MLS
  IC: "Instrument landing system (ILS)",
  ID: "DME associated with ILS",
  IG: "Glide path (ILS)",
  II: "Inner marker (ILS)",
  IL: "Localizer (ILS)",
  IM: "Middle marker (ILS)",
  IN: "Localizer (not associated with ILS)",
  IO: "Outer marker (ILS)",
  IS: "ILS category I",
  IT: "ILS category II",
  IU: "ILS category III",
  IW: "Microwave landing system (MLS)",
  IX: "Locator, outer (ILS)",
  IY: "Locator, middle (ILS)",
  // L - Lighting facilities
  LA: "Approach lighting system",
  LB: "Aerodrome beacon",
  LC: "Runway centre line lights",
  LD: "Landing direction indicator lights",
  LE: "Runway edge lights",
  LF: "Sequenced flashing lights",
  LG: "Pilot-controlled lighting",
  LH: "High intensity runway lights",
  LI: "Runway end identifier lights",
  LJ: "Runway alignment indicator lights",
  LK: "Category II components of approach lighting system",
  LL: "Low intensity runway lights",
  LM: "Medium intensity runway lights",
  LP: "Precision approach path indicator (PAPI)",
  LR: "All landing area lighting facilities",
  LS: "Stopway lights",
  LT: "Threshold lights",
  LU: "Helicopter approach path indicator",
  LV: "Visual approach slope indicator system (VASIS)",
  LW: "Heliport lighting",
  LX: "Taxiway centre line lights",
  LY: "Taxiway edge lights",
  LZ: "Runway touchdown zone lights",
  // M - Movement and landing area
  MA: "Movement area",
  MB: "Bearing strength",
  MC: "Clearway",
  MD: "Declared distances",
  MG: "Taxiing guidance system",
  MH: "Runway arresting gear",
  MK: "Parking area",
  MM: "Daylight markings",
  MN: "Apron",
  MO: "Stop bar",
  MP: "Aircraft stands",
  MR: "Runway",
  MS: "Stopway",
  MT: "Threshold",
  MU: "Runway turning bay",
  MW: "Strip / shoulder",
  MX: "Taxiway(s)",
  MY: "Rapid exit taxiway",
  // N - Terminal and en-route navigation facilities
  NA: "All radio navigation facilities",
  NB: "Non-directional radio beacon (NDB)",
  NC: "DECCA",
  ND: "Distance measuring equipment (DME)",
  NF: "Fan marker",
  NL: "Locator",
  NM: "VOR/DME",
  NN: "TACAN",
  NO: "OMEGA",
  NT: "VORTAC",
  NV: "VOR",
  NX: "Direction finding station",
  // O - Other information
  OA: "Aeronautical information service",
  OB: "Obstacle",
  OE: "Aircraft entry requirements",
  OL: "Obstacle lights",
  OR: "Rescue coordination centre",
  // P - Air traffic procedures
  PA: "Standard instrument arrival (STAR)",
  PB: "Standard VFR arrival",
  PC: "Contingency procedures",
  PD: "Standard instrument departure (SID)",
  PE: "Standard VFR departure",
  PF: "Flow control procedure",
  PH: "Holding procedure",
  PI: "Instrument approach procedure",
  PK: "VFR approach procedure",
  PL: "Flight plan processing",
  PM: "Aerodrome operating minima",
  PN: "Noise operating restriction",
  PO: "Obstacle clearance altitude and height",
  PR: "Radio failure procedure",
  PT: "Transition altitude or transition level",
  PU: "Missed approach procedure",
  PX: "Minimum holding altitude",
  PZ: "ADIZ procedure",
  // R - Airspace restrictions
  RA: "Airspace reservation",
  RD: "Danger area",
  RM: "Military operating area",
  RO: "Overflying of",
  RP: "Prohibited area",
  RR: "Restricted area",
  RT: "Temporary restricted area",
  // S - ATS and VOLMET services
  SA: "Automatic terminal information service (ATIS)",
  SB: "ATS reporting office",
  SC: "Area control centre (ACC)",
  SE: "Flight information service (FIS)",
  SF: "Aerodrome flight information service (AFIS)",
  SL: "Flow control centre",
  SO: "Oceanic area control centre (OAC)",
  SP: "Approach control service (APP)",
  SS: "Flight service station (FSS)",
  ST: "Aerodrome control tower (TWR)",
  SU: "Upper area control centre (UAC)",
  SV: "VOLMET broadcast",
  SY: "Upper advisory service",
  // W - Navigation warnings
  WA: "Air display",
  WB: "Aerobatics",
  WC: "Captive balloon or kite",
  WD: "Demolition of explosives",
  WE: "Exercises",
  WF: "Air refuelling",
  WG: "Glider flying",
  WH: "Blasting",
  WJ: "Banner / target towing",
  WL: "Ascent of free balloon",
  WM: "Missile, gun or rocket firing",
  WP: "Parachute jumping exercise, paragliding or hang gliding",
  WR: "Radioactive materials or toxic chemicals",
  WS: "Burning or blowing gas",
  WT: "Mass movement of aircraft",
  WU: "Unmanned aircraft",
  WV: "Formation flight",
  WW: "Significant volcanic activity",
  WY: "Aerial survey",
  WZ: "Model flying",
  // Special
  KK: "Checklist",
  XX: "Plain language (see item E)",
});

/** Q-code conditions (letters 4-5). */
export const Q_CONDITIONS: Readonly<Record<string, string>> = Object.freeze({
  // A - Availability
  AC: "Withdrawn for maintenance",
  AD: "Available for daylight operation",
  AF: "Flight checked and found reliable",
  AG: "Operating but ground checked only, awaiting flight check",
  AH: "Hours of service are now",
  AK: "Resumed normal operation",
  AL: "Operative subject to previously published limitations",
  AM: "Military operations only",
  AN: "Available for night operation",
  AO: "Operational",
  AP: "Available, prior permission required",
  AR: "Available on request",
  AS: "Unserviceable",
  AU: "Not available",
  AW: "Completely withdrawn",
  AX: "Previously promulgated shutdown cancelled",
  // C - Changes
  CA: "Activated",
  CC: "Completed",
  CD: "Deactivated",
  CE: "Erected",
  CF: "Operating frequency changed",
  CG: "Downgraded",
  CH: "Changed",
  CI: "Identification or radio call sign changed",
  CL: "Realigned",
  CM: "Displaced",
  CN: "Cancelled",
  CO: "Operating",
  CP: "Operating on reduced power",
  CR: "Temporarily replaced",
  CS: "Installed",
  CT: "On test, do not use",
  // H - Hazard conditions
  HA: "Braking action is",
  HB: "Friction coefficient is",
  HC: "Covered by compacted snow",
  HD: "Covered by dry snow",
  HE: "Covered by water",
  HF: "Totally free of snow and ice",
  HG: "Grass cutting in progress",
  HH: "Hazard due to",
  HI: "Covered by ice",
  HJ: "Launch planned",
  HK: "Bird migration in progress",
  HL: "Snow clearance completed",
  HM: "Marked by",
  HN: "Covered by wet snow or slush",
  HO: "Obscured by snow",
  HP: "Snow clearance in progress",
  HQ: "Operation cancelled",
  HR: "Standing water",
  HS: "Sanding in progress",
  HT: "Approach according to signal area only",
  HU: "Launch in progress",
  HV: "Work completed",
  HW: "Work in progress",
  HX: "Concentration of birds",
  HY: "Snow banks exist",
  HZ: "Covered by frozen ruts and ridges",
  // L - Limitations
  LA: "Operating on auxiliary power supply",
  LB: "Reserved for aircraft based therein",
  LC: "Closed",
  LD: "Unsafe",
  LE: "Operating without auxiliary power supply",
  LF: "Interference from",
  LG: "Operating without identification",
  LH: "Unserviceable for aircraft heavier than",
  LI: "Closed to IFR operations",
  LK: "Operating as a fixed light",
  LL: "Usable for length and width",
  LN: "Closed to all night operations",
  LP: "Prohibited to",
  LR: "Aircraft restricted to runways and taxiways",
  LS: "Subject to interruption",
  LT: "Limited to",
  LV: "Closed to VFR operations",
  LW: "Will take place",
  LX: "Operating but caution advised",
  // Special
  KK: "Checklist",
  /** OPADD / Doc 8126: trigger NOTAM announcing an AIRAC AIP amendment or supplement. */
  TT: "Trigger NOTAM",
  XX: "Plain language (see item E)",
});

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { info: 0, advisory: 1, warning: 2, critical: 3 };

/** Numeric rank for comparisons: info 0 < advisory 1 < warning 2 < critical 3. */
export function severityRank(s: Severity): number {
  return SEVERITY_RANK[s];
}

export const SEVERITIES: readonly Severity[] = ["critical", "warning", "advisory", "info"];

export function isSeverity(s: string): s is Severity {
  return s === "critical" || s === "warning" || s === "advisory" || s === "info";
}

export function categoryForSubject(subject: string): NotamCategory {
  if (subject === "KK") return "checklist";
  if (subject === "XX") return "plain-language";
  switch (subject) {
    case "MR":
    case "MT":
    case "MS":
    case "MC":
    case "MD":
    case "MU":
    case "MW":
    case "MH":
    case "MB":
      return "runway";
    case "MX":
    case "MY":
    case "MG":
      return "taxiway";
    case "MN":
    case "MK":
    case "MP":
      return "apron";
    case "FA":
    case "FP":
    case "FH":
    case "FZ":
      return "aerodrome";
    case "FU":
    case "FJ":
    case "FE":
      return "fuel";
    case "FF":
      return "rescue-firefighting";
    case "OB":
    case "OL":
      return "obstacle";
    case "WU":
    case "WZ":
      return "uas";
    case "OA":
    case "OE":
    case "OR":
      return "aeronautical-information";
    default:
      break;
  }
  switch (subject.charAt(0)) {
    case "A":
      return "airspace";
    case "C":
      return "communications";
    case "F":
      return "facilities";
    case "G":
      return "gnss";
    case "I":
      return "ils";
    case "L":
      return "lighting";
    case "M":
      return "movement-area";
    case "N":
      return "navaid";
    case "P":
      return "procedure";
    case "R":
      return "restricted-airspace";
    case "S":
      return "ats";
    case "W":
      return "warning";
    default:
      return "unknown";
  }
}

const CRITICAL_CONDITIONS = new Set(["LC", "LD", "LP", "AW", "LI", "LN", "LV", "CT"]);
const INFO_CONDITIONS = new Set(["AK", "AO", "AL", "AF", "AX", "CC", "CD", "CN", "HV", "HL", "HF", "HQ", "KK"]);
const ADVISORY_CONDITIONS = new Set(["AD", "AN", "AG", "AH", "CF", "CH", "CI", "CL", "CM", "CO", "CS", "HG", "HM", "XX"]);
const ACTIVATION_CONDITIONS = new Set(["CA", "LW", "HU", "HJ", "CE", "CS", "XX", "LT", "LP", "AH"]);
/** Subjects whose unavailability stops normal operations. */
const OPERATIONALLY_CRITICAL_SUBJECTS = new Set([
  "MR", "MT", "FA", "FF", "IC", "IG", "IL", "IS", "IT", "IU", "IW",
  // Runway lighting: approach, all landing area, centre line, edge, high/low/medium
  // intensity, runway end identifier, runway alignment indicator, threshold,
  // touchdown zone, taxiway edge.
  "LA", "LR", "LC", "LE", "LH", "LI", "LJ", "LL", "LM", "LT", "LY", "LZ",
]);
const HAZARDOUS_WARNING_SUBJECTS = new Set(["WU", "WM", "WD", "WH", "WR", "WW"]);

/** Derives an operational severity from subject + condition. */
export function severityFor(subject: string, condition: string): Severity {
  if (subject === "KK" || condition === "KK") return "info";
  // Trigger NOTAMs point at an AIRAC publication; the publication carries the hazard.
  if (condition === "TT") return "advisory";
  const group = subject.charAt(0);

  // Deactivation / cancellation / resumption always downgrades.
  if (INFO_CONDITIONS.has(condition)) return "info";

  // Restricted, danger and prohibited areas.
  if (group === "R") {
    if (subject === "RP") return "critical";
    if (ACTIVATION_CONDITIONS.has(condition) || CRITICAL_CONDITIONS.has(condition)) return "critical";
    return "warning";
  }
  // Navigation warnings (UAS, firing, explosives, volcanic activity...).
  if (group === "W") {
    if (HAZARDOUS_WARNING_SUBJECTS.has(subject) && (ACTIVATION_CONDITIONS.has(condition) || CRITICAL_CONDITIONS.has(condition))) {
      return "critical";
    }
    return "warning";
  }
  if (CRITICAL_CONDITIONS.has(condition)) return "critical";
  if (condition === "AS" || condition === "AU" || condition === "AC") {
    return OPERATIONALLY_CRITICAL_SUBJECTS.has(subject) ? "critical" : "warning";
  }
  if (group === "O" && (subject === "OB" || subject === "OL")) {
    return condition === "XX" || ADVISORY_CONDITIONS.has(condition) || condition === "CE" || condition === "LW" ? "warning" : "advisory";
  }
  if (condition.charAt(0) === "H") return condition === "HG" || condition === "HM" ? "advisory" : "warning";
  if (condition.charAt(0) === "L") return "warning";
  if (condition === "AM" || condition === "AP" || condition === "AR") return "warning";
  if (condition === "CA" || condition === "CG" || condition === "CP" || condition === "CR" || condition === "CE") return "warning";
  return "advisory";
}

/**
 * Normalizes a Q-code input: trims, upper-cases, and adds the leading `Q`
 * when four letters are given.
 */
export function normalizeQCode(input: string): string {
  let code = upperAligned(input.trim());
  if (code.length === 4) code = `Q${code}`;
  return code;
}

/**
 * Decodes an ICAO Doc 8126 Q-code such as `QMRLC`.
 *
 * ```ts
 * decodeQCode("QMRLC");
 * // { code: "QMRLC", subject: "Runway", condition: "Closed", category: "runway", severity: "critical", ... }
 * ```
 */
export function decodeQCode(input: string): QCodeInfo {
  const code = normalizeQCode(input);
  let wellFormed = code.length === 5 && code.charAt(0) === "Q";
  for (let i = 1; i < code.length && wellFormed; i++) if (!isUpperAlpha(code.charCodeAt(i))) wellFormed = false;
  const subjectCode = wellFormed ? code.slice(1, 3) : "";
  const conditionCode = wellFormed ? code.slice(3, 5) : "";
  const subject = wellFormed ? (Q_SUBJECTS[subjectCode] ?? null) : null;
  // QXXXX / QKKKK: both halves share one code.
  const condition = wellFormed ? (Q_CONDITIONS[conditionCode] ?? null) : null;
  const category: NotamCategory = subject ? categoryForSubject(subjectCode) : "unknown";
  const severity: Severity = wellFormed ? severityFor(subjectCode, conditionCode) : "advisory";
  // The checklist code is only valid as QKKKK (Doc 8126): QMRKK or QKKLC are not codes.
  const checklistOk = (subjectCode === "KK") === (conditionCode === "KK");
  return {
    code,
    subjectCode,
    subject,
    conditionCode,
    condition,
    category,
    severity: subject || condition ? severity : "advisory",
    valid: wellFormed && subject !== null && condition !== null && checklistOk,
  };
}

const DOMESTIC_KEYWORD_SUBJECT: Readonly<Record<string, string>> = {
  RWY: "MR",
  TWY: "MX",
  APRON: "MN",
  RAMP: "MN",
  AD: "FA",
  OBST: "OB",
  NAV: "NA",
  COM: "CA",
  SVC: "FA",
  AIRSPACE: "RT",
  ODP: "PD",
  SID: "PD",
  STAR: "PA",
  IAP: "PI",
  VFP: "PK",
  ROUTE: "AR",
  CHART: "OA",
  DATA: "OA",
  SPECIAL: "XX",
  SECURITY: "RT",
};

const NAV_SUBJECT_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["ILS", "IC"],
  ["LOC", "IL"],
  ["GS", "IG"],
  ["GP", "IG"],
  ["VORTAC", "NT"],
  ["VOR/DME", "NM"],
  ["TACAN", "NN"],
  ["VOR", "NV"],
  ["NDB", "NB"],
  ["DME", "ND"],
];

/**
 * Infers a Q-code for a US Domestic NOTAM from its keyword and text.
 * Returns null when no reasonable mapping exists.
 */
export function inferDomesticQCode(keyword: string | null, textUpper: string): string | null {
  if (keyword === null) return null;
  if (!Object.hasOwn(DOMESTIC_KEYWORD_SUBJECT, keyword)) return null;
  let subject = DOMESTIC_KEYWORD_SUBJECT[keyword];
  if (subject === undefined) return null;
  const words = new Set<string>();
  let cur = "";
  for (let i = 0; i <= textUpper.length; i++) {
    const ch = i < textUpper.length ? textUpper.charAt(i) : " ";
    if (ch === " " || ch === "\n" || ch === "\t" || ch === "," || ch === ".") {
      if (cur) words.add(cur);
      cur = "";
    } else {
      cur += ch;
      if (cur.length > 24) cur = cur.slice(0, 24);
    }
  }
  if (keyword === "NAV") {
    for (const [hint, code] of NAV_SUBJECT_HINTS) {
      if (words.has(hint)) {
        subject = code;
        break;
      }
    }
  }
  if (keyword === "OBST" && (words.has("LGT") || words.has("LIGHT") || words.has("LGTD"))) subject = "OL";
  if (keyword === "AIRSPACE" && (words.has("UAS") || words.has("DRONE") || words.has("UNMANNED"))) subject = "WU";
  let condition = "XX";
  if (words.has("CLSD") || words.has("CLOSED")) condition = "LC";
  else if (words.has("U/S") || words.has("UNUSABLE") || words.has("OTS") || words.has("UNSERVICEABLE")) condition = "AS";
  else if (words.has("UNAVBL") || words.has("UNAVAILABLE")) condition = "AU";
  else if (words.has("ACT") || words.has("ACTIVE") || words.has("ACTIVATED")) condition = "CA";
  else if (words.has("ERECTED")) condition = "CE";
  else if (words.has("WIP")) condition = "HW";
  return `Q${subject}${condition}`;
}
