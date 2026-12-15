# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- NOTAM keys use the full 4-letter FIR (`KZNY:A1234/26`) instead of two letters, so
  KJFK and KLAX NOTAMs with the same number no longer overwrite each other.
  Distinct NOTAMs that still share a key are kept and reported as `collisions`.
  New `namespace: "issuer"` and `feed` key options.
- `F)`/`G)` markers are only taken as complete trailing vertical fields; prose such
  as `G) 1500FT AGL REMAINS IN FORCE` stays in item E). `parseVerticalLimit`
  rejects trailing words.
- Corridor tests close polygon rings, follow great-circle legs (≤ 10 NM steps) and
  project per polygon, fixing missed implicit closing edges, missed high-latitude
  crossings and antimeridian routes matching Greenwich polygons.
- Linear-time XML entity decoding (bounded lookahead, `Object.hasOwn`, strict numeric
  references), `Set`-based A) location deduplication and cached AIXM time slices.
- Coordinates are validated at ingestion and for corridor waypoints; longitude
  wrapping is O(1) and can no longer loop on huge values.
- AIXM coordinate lists are read iteratively with a 50 000 position cap per geometry;
  geometry failures become warnings instead of uncaught `RangeError`s.
- FAA structured records keep cancellation/replacement references, classification and
  accountability id; domestic records without a selection code get an inferred Q-code.
- `DAILY 0700-1600 EXC SUN` excludes Sundays; `EXC HOL` is `unknown` without a holiday
  calendar (new `holidays` option).
- Q-code tables: trigger condition `TT`, `KK` only valid as `QKKKK`, runway lighting
  unserviceable is `critical`.
- AIXM events map only to features that reference them; polygon holes are kept
  (FAA GeoJSON and GML `interior`) and respected by predicates and GeoJSON output.
- US Domestic `!BNA BNA RWY ...` format, trailing `=` and `CREATED:`/`SOURCE:` metadata.
- ISO timestamps without a zone are UTC; impossible dates are rejected.
- `distanceToSegmentNm` is symmetric in its segment endpoints.
- CLI `filter`/`geojson` exit 1 on unreadable input; files are size-checked before reading.

## [0.1.0] - 2026-12-15

### Added

- `parseNotam` and `parseNotamFeed` for ICAO Annex 15 NOTAMs (header,
  Q) A) B) C) D) E) F) G) items, AFTN wrapping) and US Domestic / FDC NOTAMs,
  with a Q-code inferred from domestic keywords.
- `decodeQCode` with ICAO Doc 8126 subject and condition tables, categories
  and a four-level severity model.
- A `D)` schedule parser and evaluator: weekdays, dates, continuous periods,
  overnight spans, `EXC`, `HOL`, `H24`, and `SR`/`SS` with offsets resolved
  by a built-in solar calculation.
- `F)`/`G)` vertical limit normalization to feet (`SFC`, `GND`, `UNL`, `FL`,
  `FT`/`M`, `AMSL`/`AGL`).
- `NotamStore` and `resolveNotamSet` for order-independent `NOTAMR`/`NOTAMC`
  resolution; filters for time, ICAO/FIR, altitude band, category, severity
  and great-circle route corridor.
- `extractNotamGeometry` and `toGeoJSON` for RFC 7946 output: E) polygons and
  circles, Q) line circles, antimeridian splitting, polar caps and
  counter-clockwise rings.
- `parseFaaGeoJson` (FAA NOTAM API / NMS) and `parseAixmBasicMessage`
  (AIXM 5.1 Event NOTAM + GML) on a built-in XML reader that rejects DOCTYPE.
- The `notam-kit` CLI with the `parse`, `decode-qcode`, `geojson` and
  `filter` commands.
- Linear-time ReDoS regression tests.
