#!/usr/bin/env node
import { statSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseAixmBasicMessage, parseFaaGeoJson } from "./adapters.js";
import { toGeoJSON } from "./geometry.js";
import { parseNotamFeed } from "./parser.js";
import { decodeQCode, isSeverity } from "./qcode.js";
import { filterNotams, notamAltitudeBand, resolveNotamSet, type NotamFilter } from "./store.js";
import { parseIsoUtc } from "./time.js";
import type { Position } from "./geojson.js";
import type { Notam, NotamBatch, NotamCategory } from "./types.js";
import { VERSION } from "./version.js";

const MAX_INPUT = 50 * 1024 * 1024;

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  readFile: (path: string) => Promise<string>;
  readStdin: () => Promise<string>;
}

const USAGE = `notam-kit ${VERSION}

Usage: notam-kit <command> [input] [options]

Commands:
  parse [file]             Parse NOTAMs (ICAO text, US Domestic, FAA GeoJSON or AIXM 5.1)
  decode-qcode <code...>   Decode ICAO Doc 8126 Q-codes (e.g. QMRLC)
  geojson [file]           Print an RFC 7946 FeatureCollection
  filter [file]            Resolve NOTAMR/NOTAMC chains and filter current NOTAMs

Input is read from [file], or from stdin when the file is omitted or "-".

Options:
  --json                   Machine-readable JSON output
  --format <fmt>           auto | text | faa | aixm (default: auto)
  --at <iso>               filter: keep NOTAMs active at this UTC instant
  --icao <code...>         filter: ICAO locations or FIRs (space or comma separated)
  --severity <level>       filter: minimum severity (critical | warning | advisory | info)
  --category <name...>     filter: Q-code categories (runway, uas, restricted-airspace, ...)
  --min-ft <n>             filter: lowest altitude of interest in feet
  --max-ft <n>             filter: highest altitude of interest in feet
  --route <lon,lat;...>    filter: route waypoints, e.g. "19.0,47.4;20.1,47.5"
  --buffer-nm <n>          filter: corridor half-width in NM (default 5)
  --vertices <n>           geojson: vertices per circle (default 64)
  --include-empty          geojson: keep NOTAMs without geometry (geometry: null)
  -h, --help               Show this help
  -v, --version            Show the version
`;

interface Args {
  command: string | null;
  positional: string[];
  flags: Map<string, string[]>;
}

const VALUE_FLAGS = new Set(["format", "at", "severity", "min-ft", "max-ft", "route", "buffer-nm", "vertices"]);
const MULTI_FLAGS = new Set(["icao", "category"]);

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { command: null, positional: [], flags: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "-h") args.flags.set("help", []);
    else if (a === "-v") args.flags.set("version", []);
    else if (a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      const values: string[] = [];
      if (eq >= 0) values.push(a.slice(eq + 1));
      else if (VALUE_FLAGS.has(name)) {
        const next = argv[i + 1];
        if (next === undefined) throw new Error(`--${name} needs a value`);
        values.push(next);
        i++;
      } else if (MULTI_FLAGS.has(name)) {
        while (i + 1 < argv.length && !(argv[i + 1] ?? "").startsWith("-")) values.push(argv[++i] ?? "");
        if (values.length === 0) throw new Error(`--${name} needs at least one value`);
      }
      const prev = args.flags.get(name) ?? [];
      const split = MULTI_FLAGS.has(name) ? values.flatMap((v) => v.split(",")).filter((v) => v.length > 0) : values;
      args.flags.set(name, [...prev, ...split]);
    } else if (args.command === null) {
      args.command = a;
    } else {
      args.positional.push(a);
    }
  }
  return args;
}

function flag(args: Args, name: string): string | undefined {
  const v = args.flags.get(name);
  return v ? v[v.length - 1] : undefined;
}

function numberFlag(args: Args, name: string): number | undefined {
  const v = flag(args, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
}

async function readInput(args: Args, io: CliIo): Promise<string> {
  const file = args.positional[0];
  const text = file === undefined || file === "-" ? await io.readStdin() : await io.readFile(file);
  if (text.length > MAX_INPUT) throw new Error(`Input exceeds ${MAX_INPUT} bytes`);
  return text;
}

function loadBatch(text: string, format: string): NotamBatch {
  let fmt = format;
  if (fmt === "auto") {
    const first = text.trimStart().charAt(0);
    fmt = first === "{" || first === "[" ? "faa" : first === "<" ? "aixm" : "text";
  }
  switch (fmt) {
    case "faa":
      return parseFaaGeoJson(text);
    case "aixm":
      return parseAixmBasicMessage(text);
    case "text":
      return parseNotamFeed(text);
    default:
      throw new Error(`Unknown --format "${format}" (use auto, text, faa or aixm)`);
  }
}

function formatFeet(n: number): string {
  return Number.isFinite(n) ? `${n} ft` : "UNL";
}

function describe(n: Notam): string {
  const head = [n.id ?? "(no id)", `NOTAM${n.type}${n.references ? ` ${n.references}` : ""}`, n.locations.join(" ")].filter(Boolean).join("  ");
  const lines = [head];
  if (n.qcode) {
    lines.push(`  ${n.qcode.code}  ${n.qcode.subject ?? "?"}: ${n.qcode.condition ?? "?"}  [${n.qcode.category}, ${n.qcode.severity}]${n.qcodeInferred ? " (inferred)" : ""}`);
  }
  const validity = `${n.start ?? "?"} -> ${n.permanent ? "PERM" : (n.end ?? "?")}${n.endEstimated ? " EST" : ""}`;
  lines.push(`  ${validity}${n.schedule ? `  schedule: ${n.schedule.raw}` : ""}`);
  const band = notamAltitudeBand(n);
  lines.push(`  ${formatFeet(band.lowerFt)} - ${formatFeet(band.upperFt)}${n.lower || n.upper ? ` (${n.lower?.raw ?? "?"} / ${n.upper?.raw ?? "?"})` : ""}`);
  if (n.text) lines.push(`  ${n.text.replace(/\s+/gu, " ")}`);
  for (const w of n.warnings) lines.push(`  ! ${w}`);
  return lines.join("\n");
}

function parseRoute(v: string): Position[] {
  const out: Position[] = [];
  for (const pair of v.split(";")) {
    const [lon, lat] = pair.split(",").map((x) => Number(x.trim()));
    if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error(`Invalid --route waypoint "${pair}" (expected lon,lat)`);
    }
    out.push([lon, lat]);
  }
  return out;
}

function reportErrors(batch: NotamBatch, io: CliIo): void {
  for (const e of batch.errors) io.stderr(`notam-kit: record ${e.index}: ${e.message}\n`);
}

/**
 * Ingestion gate for `filter` and `geojson`: input that yields no NOTAM at
 * all (malformed XML/JSON/text, or nothing recognizable) is an error, never
 * an empty result with exit code 0.
 */
function ingestionFailed(batch: NotamBatch, io: CliIo): boolean {
  if (batch.notams.length > 0) return false;
  io.stderr(
    batch.errors.length > 0
      ? `notam-kit: input could not be parsed (${batch.errors.length} error${batch.errors.length === 1 ? "" : "s"}); no NOTAMs read\n`
      : "notam-kit: no NOTAMs found in input\n",
  );
  return true;
}

/** Reads a file after checking its size on disk, so oversized files are never loaded into memory. */
function readFileBounded(path: string): Promise<string> {
  const size = statSync(path).size;
  if (size > MAX_INPUT) throw new Error(`Input file exceeds ${MAX_INPUT} bytes (${size} bytes)`);
  return readFile(path, "utf8");
}

/** Runs the CLI. Returns the process exit code. */
export async function runCli(argv: readonly string[], ioOverrides: Partial<CliIo> = {}): Promise<number> {
  const io: CliIo = {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    readFile: (p) => readFileBounded(p),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        const b = chunk as Buffer;
        size += b.length;
        if (size > MAX_INPUT) throw new Error(`Input exceeds ${MAX_INPUT} bytes`);
        chunks.push(b);
      }
      return Buffer.concat(chunks).toString("utf8");
    },
    ...ioOverrides,
  };
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    io.stderr(`notam-kit: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (args.flags.has("version")) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (args.flags.has("help") || args.command === null || args.command === "help") {
    io.stdout(USAGE);
    return args.command === null && !args.flags.has("help") ? 2 : 0;
  }
  const json = args.flags.has("json");
  try {
    switch (args.command) {
      case "decode-qcode": {
        if (args.positional.length === 0) throw new Error("decode-qcode needs at least one code");
        const decoded = args.positional.map((c) => decodeQCode(c));
        if (json) io.stdout(`${JSON.stringify(decoded.length === 1 ? decoded[0] : decoded, null, 2)}\n`);
        else for (const d of decoded) io.stdout(`${d.code}  ${d.subject ?? "unknown subject"}: ${d.condition ?? "unknown condition"}  [${d.category}, ${d.severity}]${d.valid ? "" : "  (not in tables)"}\n`);
        return decoded.every((d) => d.valid) ? 0 : 1;
      }
      case "parse": {
        const batch = loadBatch(await readInput(args, io), flag(args, "format") ?? "auto");
        reportErrors(batch, io);
        if (json) io.stdout(`${JSON.stringify(batch.notams, null, 2)}\n`);
        else io.stdout(`${batch.notams.map(describe).join("\n\n")}\n`);
        return batch.notams.length > 0 ? 0 : 1;
      }
      case "geojson": {
        const batch = loadBatch(await readInput(args, io), flag(args, "format") ?? "auto");
        reportErrors(batch, io);
        if (ingestionFailed(batch, io)) return 1;
        const vertices = numberFlag(args, "vertices");
        const fc = toGeoJSON(batch.notams, { ...(vertices !== undefined ? { vertices } : {}), includeWithoutGeometry: args.flags.has("include-empty") });
        io.stdout(`${JSON.stringify(fc, null, 2)}\n`);
        return 0;
      }
      case "filter": {
        const batch = loadBatch(await readInput(args, io), flag(args, "format") ?? "auto");
        reportErrors(batch, io);
        if (ingestionFailed(batch, io)) return 1;
        const filter: NotamFilter = {};
        const at = flag(args, "at");
        if (at !== undefined) {
          // Strict ISO-8601: impossible dates are rejected, zone-less values are UTC.
          const iso = parseIsoUtc(at.trim());
          if (iso === null) throw new Error(`Invalid --at "${at}" (expected ISO-8601, e.g. 2026-12-10T12:00Z)`);
          filter.at = new Date(iso);
        }
        const icao = args.flags.get("icao");
        if (icao) filter.icao = icao;
        const severity = flag(args, "severity");
        if (severity !== undefined) {
          if (!isSeverity(severity)) throw new Error(`Invalid --severity "${severity}"`);
          filter.minSeverity = severity;
        }
        const categories = args.flags.get("category");
        if (categories) filter.categories = categories as NotamCategory[];
        const minFt = numberFlag(args, "min-ft");
        const maxFt = numberFlag(args, "max-ft");
        if (minFt !== undefined) filter.minFt = minFt;
        if (maxFt !== undefined) filter.maxFt = maxFt;
        const route = flag(args, "route");
        if (route !== undefined) filter.corridor = { waypoints: parseRoute(route), bufferNm: numberFlag(args, "buffer-nm") ?? 5 };
        const resolved = resolveNotamSet(batch.notams);
        const kept = filterNotams(resolved.current, filter);
        if (json) io.stdout(`${JSON.stringify(kept, null, 2)}\n`);
        else io.stdout(kept.length > 0 ? `${kept.map(describe).join("\n\n")}\n` : "No matching NOTAMs.\n");
        return 0;
      }
      default:
        io.stderr(`notam-kit: unknown command "${args.command}"\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    io.stderr(`notam-kit: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function isMain(): Promise<boolean> {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (await realpath(entry)) === (await realpath(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
}

if (await isMain()) {
  process.exitCode = await runCli(process.argv.slice(2));
}
