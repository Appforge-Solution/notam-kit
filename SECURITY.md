# Security policy

Security fixes go to the latest release. Report vulnerabilities through
[GitHub private vulnerability reporting](https://github.com/Appforge-Solution/notam-kit/security/advisories/new)
or the [maintainer's contact page](https://appforge.hu). Include:

- the package version and runtime
- the impact
- a minimal synthetic reproduction

Remove credentials, API keys, private feed URLs and personal data from reports.

## Design guarantees

- **No ReDoS.** Parsers scan character by character with bounded lookahead and
  use no backtracking regular expressions. CI fails if any parser takes 50 ms
  or more on 100 KB of adversarial input.
- **Safe XML.** The built-in AIXM reader rejects `DOCTYPE` declarations, so
  there are no external entities and no entity expansion. It decodes only the
  five predefined entities and numeric references, and it caps nesting depth
  (default 256), element count (default 500 000) and input length.
- **Input caps.** `parseNotam` (1 000 000 characters), `parseNotamFeed`
  (50 000 000) and the CLI (50 MiB) reject larger inputs. You can lower these
  limits through the options.
- **No I/O in the library.** Only the CLI reads files and stdin. The library
  never fetches URLs. Credentials for FAA or other NOTAM APIs stay in your own
  HTTP client, so keep them out of CLI arguments and logs.

## Operational use

This package produces analytical data. Parsed fields, severities, schedules
and geometries can be wrong or incomplete. It is not an approved source of
aeronautical information. Always brief from official AIS/NOTAM services
before flight.
