# @appforge-solution/notam-kit

[![CI](https://github.com/Appforge-Solution/notam-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/Appforge-Solution/notam-kit/actions/workflows/ci.yml)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)](tsconfig.json)
[![Node 22+ | Bun | Workers](https://img.shields.io/badge/runtime-Node%2022%2B%20%7C%20Bun%20%7C%20Workers-287a50)](package.json)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Zero-dependency TypeScript toolkit and CLI for NOTAMs. It parses ICAO Annex 15 and US Domestic NOTAMs, decodes ICAO Doc 8126 Q-codes, evaluates `D)` schedules, resolves `NOTAMR`/`NOTAMC` chains, reads FAA NOTAM API GeoJSON and AIXM 5.1 Event messages, and turns NOTAM coordinates into RFC 7946 GeoJSON.

> **Not an approved source of aeronautical information.** notam-kit is for software analysis, visualization, simulation and decision support only. Always brief from official AIS/NOTAM services before flight; a parsed, filtered or "inactive" NOTAM here never replaces the official briefing.

It is meant for flight-planning tools, UAS/UTM services, dispatch dashboards and airspace-compliance checks that need structured NOTAM data without native GIS bindings or an XML library.

- **No runtime dependencies.** `dependencies: {}`. The library entry uses no Node.js APIs, so the same build runs in Node 22+, Bun, Deno, browsers and Cloudflare Workers.
- **Linear-time parsing.** The scanners work character by character with bounded lookahead and no backtracking regular expressions. The test suite feeds 100 KB of adversarial input to every parser and fails if any call takes 50 ms or more.
- **Strict TypeScript.** `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on, and every export ships with `.d.ts` declarations.
- **Safe XML.** The AIXM reader rejects DOCTYPE declarations (no XXE or entity expansion) and caps nesting depth and element count.

## Install

```sh
npm install @appforge-solution/notam-kit
npx skills add Appforge-Solution/notam-kit   # optional: agent skill for AI coding assistants
```

The package is ESM-only (`import`). Node 22+ can also `require()` it.

## Quickstart

```ts
import { parseNotam, toGeoJSON, isNotamActive } from "@appforge-solution/notam-kit";

const notam = parseNotam(`(A2875/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612151800 EST
D) MON-FRI 0700-1600
E) RWY 13R/31L CLSD DUE TO MAINT WIP.
F) SFC G) 3500FT AMSL)`);

notam.qcode;
// { code: "QMRLC", subjectCode: "MR", subject: "Runway", conditionCode: "LC",
//   condition: "Closed", category: "runway", severity: "critical", valid: true }

notam.start;         // "2026-12-01T06:00:00.000Z"
notam.end;           // "2026-12-15T18:00:00.000Z"
notam.endEstimated;  // true
notam.lower;         // { kind: "surface", feet: 0, reference: "SFC", ... }
notam.upper;         // { kind: "altitude", feet: 3500, reference: "AMSL", ... }

isNotamActive(notam, new Date("2026-12-07T08:00:00Z")); // true  (Monday, inside 0700-1600)
isNotamActive(notam, new Date("2026-12-05T08:00:00Z")); // false (Saturday)

toGeoJSON(notam); // Feature with a 64-vertex geodesic circle (Q) line: 5 NM radius)
```

The same NOTAM decoded by the CLI:

```text
$ npx notam-kit parse lhbp.notam
A2875/26  NOTAMN  LHBP
  QMRLC  Runway: Closed  [runway, critical]
  2026-12-01T06:00:00.000Z -> 2026-12-15T18:00:00.000Z EST  schedule: MON-FRI 0700-1600
  0 ft - 3500 ft (SFC / 3500FT AMSL)
  RWY 13R/31L CLSD DUE TO MAINT WIP.
```

## Feeds, chains and filters

```ts
import { NotamStore, parseNotamFeed } from "@appforge-solution/notam-kit";

const { notams, errors } = parseNotamFeed(rawFeedText); // ICAO (with or without AFTN lines) + US Domestic
const store = new NotamStore().add(notams);              // NOTAMR/NOTAMC resolved, in any order

const relevant = store.query({
  at: new Date(),                     // B) / C) / D) evaluated at this instant
  icao: ["LHBP", "LHCC"],             // item A) locations or Q) FIR
  minSeverity: "warning",             // or severities: ["critical"]
  categories: ["runway", "uas", "restricted-airspace"],
  minFt: 0,
  maxFt: 4000,                        // vertical band overlap
  corridor: {
    waypoints: [[19.26, 47.44], [20.15, 47.50]], // [lon, lat]
    bufferNm: 5,                                 // great-circle cross-track distance
  },
});
```

`resolveNotamSet(notams)` returns `{ current, replaced, cancelled, cancellations, unresolved, collisions }` if you need the chain details. ICAO NOTAM numbers are only unique per issuing office, so keys are namespaced by the full 4-letter Q) FIR by default (`KZNY:A1234/26` and `KZLA:A1234/26` are different NOTAMs), falling back to the first item A) location and the feed accountability id. Other options: `{ namespace: "issuer" }` (the FAA `accountId` / issuing office when present), `"nationality"` (first two FIR letters), `"none"`, `{ feed: "faa" }` to prefix every key with a feed name, or a `keyFn`.

A record with an existing key and the same item A) locations is a re-delivery and replaces the stored copy. A record with the same key but different locations is a different NOTAM: both are kept, cancellations resolve against the matching location, and the pair is reported in `collisions` (`store.collisions()`). Nothing is overwritten silently.

## GeoJSON

`extractNotamGeometry` uses explicit areas from item E) first: polygons from chained coordinates, circles from text such as `RADIUS 5NM CENTRED ON ...`. Next it uses feed geometry (FAA/AIXM), then the Q) line circle, then single positions. FIR-wide NOTAMs (radius `999`) with no coordinates return `null`.

Recognized coordinate notations: `472630N0191500E`, `4726N01915E`, `472630.5N 0191500.25E`, `47.4417N 19.25E`, `N47.4417 E19.25` and `47°26'30"N 019°15'00"E`.

```ts
import { toGeoJSON, parseNotam } from "@appforge-solution/notam-kit";

const uas = parseNotam(`(A2901/26 NOTAMN
Q) LHCC/QWULW/IV/BO/W/000/012/4730N01903E003
A) LHCC B) 2612100800 C) 2612101400
E) UAS OPS WILL TAKE PLACE WI AREA: 473000N0190000E - 473100N0190600E -
472800N0190700E - 472700N0190100E - 473000N0190000E.
F) SFC G) 1200FT AMSL)`);

toGeoJSON([uas]);
```

```json
{
  "type": "FeatureCollection",
  "features": [{
    "type": "Feature",
    "id": "A2901/26",
    "geometry": {
      "type": "Polygon",
      "coordinates": [[[19, 47.5], [19.016666667, 47.45], [19.116666667, 47.466666667], [19.1, 47.516666667], [19, 47.5]]]
    },
    "properties": {
      "id": "A2901/26", "type": "N", "qcode": "QWULW", "subject": "Unmanned aircraft",
      "condition": "Will take place", "category": "uas", "severity": "critical",
      "locations": ["LHCC"], "start": "2026-12-10T08:00:00.000Z", "end": "2026-12-10T14:00:00.000Z",
      "lowerFt": 0, "upperFt": 1200, "geometrySource": "text", "...": "..."
    }
  }]
}
```

The output follows RFC 7946: positions are `[lon, lat]`, exterior rings are closed and counter-clockwise, and shapes that cross the antimeridian are split into a `MultiPolygon` (§3.1.9). Circles are built with the spherical destination formula. A circle that encloses a pole becomes a polar cap. Set `vertices` (8 to 1440, default 64) to change circle resolution.

## FAA and AIXM 5.1 inputs

```ts
import { parseFaaGeoJson, parseAixmBasicMessage } from "@appforge-solution/notam-kit";

parseFaaGeoJson(await response.json()); // FeatureCollection, { items }, { data: { geojson } }, Feature or array
parseAixmBasicMessage(xmlText);         // event:Event / event:NOTAM + GML polygons, circles and points
```

Both return `{ notams, errors }`. A bad record lands in `errors` and does not abort the batch. AIXM `EPSG:4326` positions (lat/lon axis order) are converted to GeoJSON `[lon, lat]`. `CRS84` positions are kept as they are.

## API

| Export | Purpose |
| --- | --- |
| `parseNotam(text, opts?)` | One ICAO or US Domestic NOTAM → `Notam`. Malformed items become `warnings`. It throws `NotamParseError` only when no NOTAM structure is found. |
| `parseNotamFeed(text, opts?)` | Splits a text feed (parentheses, AFTN header lines, `!` domestic lines) → `{ notams, errors }`. |
| `decodeQCode(code)` | ICAO Doc 8126 Q-code → `{ code, subjectCode, subject, conditionCode, condition, category, severity, valid }`. |
| `Q_SUBJECTS`, `Q_CONDITIONS` | The built-in lookup tables. |
| `parseSchedule(text)` / `evaluateSchedule(s, at, { location })` | `D)` schedules → `"active" \| "inactive" \| "unknown"`. |
| `parseVerticalLimit(text)` | `SFC`, `GND`, `UNL`, `FL095`, `3500FT AMSL`, `1500FT AGL`, `500M AGL` → normalized feet. |
| `evaluateNotamActivity(n, at)` / `isNotamActive(n, at, opts?)` | B) ≤ at < C), plus the schedule. |
| `resolveNotamSet(notams, opts?)` | Resolves `NOTAMR`/`NOTAMC` chains in any order. |
| `NotamStore` | `add`, `get`, `current`, `active`, `query`, `resolve`, `clear`. |
| `filterNotams(notams, filter)` | Filters by time, ICAO/FIR, altitude band, category, severity and route corridor. |
| `notamIntersectsCorridor(n, { waypoints, bufferNm })` | Great-circle cross-track corridor test. |
| `extractNotamGeometry(n, opts?)` | Shapes + RFC 7946 geometry with its source (`text`, `feed` or `qline`). |
| `toGeoJSON(notam \| notams, opts?)` | `Feature` or `FeatureCollection` with typed properties. |
| `parseFaaGeoJson(input)` | FAA NOTAM API / NMS GeoJSON → `{ notams, errors }`. |
| `parseAixmBasicMessage(xml)` | AIXM 5.1 BasicMessage → `{ notams, errors }`. |
| `parseXml(xml, opts?)` | The underlying safe XML reader. |
| `destinationPoint`, `distanceNm`, `distanceToSegmentNm`, `densifyGreatCircle`, `pointInPolygon`, `circleRings`, `splitAtAntimeridian`, `splitPolygonAtAntimeridian` | Spherical geodesy helpers (NM, `[lon, lat]`). `distanceToSegmentNm` is symmetric: beyond the segment it returns the nearer endpoint distance. |

### Schedules (`D)`)

The schedule parser understands:

- daily spans: `0600-1800`, `DAILY 0600-1800`, `H24`
- weekdays: `MON-FRI 0700-1600`, `MON WED FRI 0800-1200`, `MON 0800-1000 1400-1600 TUE 0900-1000`, and comma-separated clauses
- dates: `MAY 01-15 0800-1200`, `MAR 01 03 05 0700-1300`, `JUN 20-JUL 10 0600-0900`, `01-15 0800-1200`
- continuous periods: `DEC 30 2200-JAN 02 0600`
- overnight spans (`2200-0400`, which belong to the day they start on)
- exclusions: `EXC SUN`, `EXC HOL`, before or after the time span (`DAILY 0700-1600 EXC SUN`)

`SR`/`SS` (sunrise/sunset, including `SR MINUS30-SS PLUS30`) are flagged with `schedule.solar`. They are resolved with an approximate solar calculation (about ±2 minutes at mid latitudes) at the Q) line center, or at an explicit `location`. Public holidays cannot be known offline: without a calendar, `HOL` clauses and `EXC HOL` clauses evaluate to `unknown` on any day they could apply to (`MON-FRI EXC HOL 0700-1600` is `unknown` on a weekday at 08:00). Pass `holidays` (ISO dates such as `["2026-12-25"]`, a `Set`, or a `(day) => boolean` predicate) to `evaluateSchedule`, `isNotamActive` or the filter to decide them. Schedules with unrecognized tokens are also `unknown`. Filters treat `unknown` as active by default (`unknownScheduleAsActive: false` to change).

### Severity model

| Severity | Typical Q-codes |
| --- | --- |
| `critical` | closures (`LC`), prohibitions, unsafe (`LD`), withdrawn; runway, ILS, RFFS and runway lighting (`LA`, `LR`, `LC`, `LE`, `LH`, `LI`, `LL`, `LM`, `LT`, `LY`, `LZ`) unserviceable or not available (`AS`, `AU`, `AC`); restricted/danger/prohibited areas and UAS, firing, explosives activity being active |
| `warning` | other unserviceable or limited facilities, hazards (`H*`), obstacles erected, other navigation warnings |
| `advisory` | changes (`CH`), new frequencies, procedures amended, plain language, trigger NOTAMs (`TT`) |
| `info` | resumed normal operation, deactivated, cancelled, work completed, checklists, every `NOTAMC` |

Severity is a screening aid for sorting and filtering. It does not replace reading the NOTAM.

## CLI

```sh
notam-kit parse feed.txt                       # human-readable
notam-kit parse feed.txt --json                # Notam[] as JSON
cat faa.json | notam-kit parse --format faa    # auto-detected by default (text, FAA GeoJSON, AIXM)
notam-kit decode-qcode QMRLC QWULW --json
notam-kit geojson feed.txt --vertices 32 > notams.geojson
notam-kit filter feed.txt --at 2026-12-10T09:00:00Z --icao LHBP LHCC --severity warning
notam-kit filter feed.txt --route "19.26,47.44;20.15,47.50" --buffer-nm 5 --min-ft 0 --max-ft 4000
```

`filter` resolves replacement and cancellation chains before it filters. `--severity` sets a minimum level. `filter` and `geojson` exit with code 1 and a message on stderr when the input yields no NOTAM (malformed XML/JSON/text); they never print an empty result for unreadable input. Files above 50 MiB are refused before they are read.

## Limitations

- Altitude filtering compares AMSL, AGL and flight-level values as plain feet. There is no terrain or QNH model.
- Polygon-corridor tests close every ring, follow route legs as great circles (subdivided into steps of at most 10 NM) and test containment and edge crossings in a local longitude frame per polygon, so antimeridian routes never wrap onto the other side of the globe. Polygon edges themselves are straight lines in lon/lat (as in RFC 7946); buffers use great-circle distances. Interior rings (holes) are respected. This is accurate for NOTAM-sized areas but not for continent-sized polygons.
- Feed coordinates must be finite with lon -180..180 and lat -90..90. Out-of-range positions are rejected with a warning; corridor waypoints out of range throw `RangeError`. A single feed geometry may hold at most 50 000 positions; larger ones are dropped with a warning.
- AIXM support covers the Event/NOTAM text fields and common GML primitives (`posList`, `pos`, `Polygon`/`PolygonPatch` with `exterior`/`interior`, `LinearRing`, `Ring`, `CircleByCenterPoint`, `Point`, `ElevatedPoint`). Features are attached to an event through `event:theEvent xlink:href` (`#gml-id` or `urn:uuid:`); a message with several events never shares unlinked geometry between them. Arcs inside rings are not densified.
- ISO-8601 timestamps without a zone designator are read as UTC, and impossible calendar dates (`2026-02-30`) are rejected.
- Free-text geometry extraction is heuristic. Check `geometrySource` and fall back to official charts when it matters.

**This library is not an approved source of aeronautical information.** Always brief from official AIS/NOTAM services before flight.

## Companion packages

Other open-source aviation packages from AppForge:

- [osm-runway-kit](https://github.com/Appforge-Solution/osm-runway-kit): runway centerlines, pavement outlines and displaced thresholds from OpenStreetMap, gap-filled from OurAirports or openAIP.
- [aviation-weather-kit](https://github.com/Appforge-Solution/aviation-weather-kit): offline METAR/TAF decoding, runway wind components, density altitude and civil twilight, with provider failover.
- [grib2-winds-ts](https://github.com/Appforge-Solution/grib2-winds-ts): GRIB2 decoding, NOAA GFS byte-range requests and winds aloft sampling with a wind-triangle solver.
- [czib-route-guard](https://github.com/Appforge-Solution/czib-route-guard): screens a route against EASA Conflict Zone Information Bulletins and custom advisories.

Need this built into a production system? See AppForge's [aviation software development](https://appforge.hu/en/aviation-software-development/).

## Development

```sh
npm ci
npm run typecheck   # strict TS, plus a portable-core check without Node types
npm run build
npm test            # Vitest, including ReDoS timing tests and CLI smoke tests
```

All test fixtures are synthetic and written in real ICAO and US Domestic formats. See [llms.txt](llms.txt), the [agent skill](skills/notam-kit/SKILL.md), the [security policy](SECURITY.md) and the [changelog](CHANGELOG.md). Licensed under [MIT](LICENSE).

---

<sub>Maintained by [AppForge Solution Kft.](https://appforge.hu) — custom enterprise ERP, aviation software, and production AI engineering in Budapest & the EU.</sub>
