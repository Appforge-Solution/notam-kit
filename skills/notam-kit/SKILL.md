---
name: notam-kit
description: Use @appforge-solution/notam-kit to parse ICAO Annex 15 and US Domestic NOTAMs, decode ICAO Doc 8126 Q-codes, evaluate D) schedules, resolve NOTAMR/NOTAMC chains, ingest FAA GeoJSON or AIXM 5.1, filter by time, location, altitude, severity or route corridor, and export RFC 7946 GeoJSON.
---

# NOTAM workflow

Start by identifying the input, then pick the parser:

- One raw NOTAM string → `parseNotam(text)`.
- Text with several NOTAMs, AFTN header lines or US Domestic `!` lines → `parseNotamFeed(text)`.
- FAA NOTAM API or NMS JSON → `parseFaaGeoJson(json)`.
- AIXM 5.1 XML → `parseAixmBasicMessage(xml)`.

The batch parsers return `{ notams, errors }`. Report `errors` to the user and do not drop them silently. Check `notam.warnings` for malformed items. The parser stays lenient on purpose.

Load records into `new NotamStore().add(notams)` before filtering. The store resolves `NOTAMR` and `NOTAMC` in any arrival order. `store.query(filter)` and `filterNotams(store.current(), filter)` take:

- `at`: a `Date` or ISO string. It checks B) ≤ at < C) and the D) schedule.
- `icao`: item A) locations or the Q) FIR. US three-letter identifiers also match with a `K` prefix.
- `minFt` / `maxFt`: altitude overlap in feet. AMSL, AGL and FL are compared as plain feet.
- `minSeverity` or `severities`, and `categories` (from `decodeQCode`).
- `corridor: { waypoints: [[lon, lat], ...], bufferNm }`: great-circle cross-track test. NOTAMs without geometry are excluded unless `includeUnlocated: true`.

Pass coordinates as `[lon, lat]` and distances in nautical miles; out-of-range waypoints throw `RangeError`. Schedules can come back `unknown` (`HOL`/`EXC HOL` without a `holidays` calendar, SR/SS without a location, unparsed tokens). Filters count those as active unless `unknownScheduleAsActive: false`. Keep that conservative default for safety-related screening.

For maps, call `toGeoJSON(notams)`. Each feature records `geometrySource`: `text` (E) polygons or circles), `feed`, or `qline` (the Q) center and radius). Treat `qline` circles as coarse. FIR-wide NOTAMs (radius 999) have no geometry, so pass `includeWithoutGeometry: true` to keep them.

Severity and geometry are screening aids. Never present the output as an official briefing. Tell users to check official AIS sources before flight.

See the [package guide](https://github.com/Appforge-Solution/notam-kit/blob/main/README.md) for CLI usage and limitations.
