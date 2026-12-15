import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { VERSION } from "../src/index.js";
import { AFTN_FEED, AIXM_MESSAGE, EDGG_TRA, EDGG_TRA_CANCEL, EDGG_TRA_ORIGINAL, FAA_GEOJSON, LHBP_RWY_CLOSED, LHCC_UAS_POLYGON } from "./fixtures.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function run(argv: string[], stdin = ""): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
    readStdin: async () => stdin,
    readFile: async (p) => readFileSync(p, "utf8"),
  });
  return { code, out, err };
}

describe("CLI (in-process)", () => {
  it("prints help and version", async () => {
    expect((await run(["--help"])).out).toContain("Usage: notam-kit");
    expect((await run(["--version"])).out.trim()).toBe(VERSION);
    expect((await run([])).code).toBe(2);
    expect((await run(["bogus"])).code).toBe(2);
  });

  it("parse --json from stdin", async () => {
    const r = await run(["parse", "--json"], LHBP_RWY_CLOSED);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.out) as Array<{ id: string; qcode: { severity: string } }>;
    expect(parsed[0]?.id).toBe("A2875/26");
    expect(parsed[0]?.qcode.severity).toBe("critical");
  });

  it("parse (human) auto-detects FAA GeoJSON and AIXM", async () => {
    const faa = await run(["parse"], JSON.stringify(FAA_GEOJSON));
    expect(faa.out).toContain("A0123/26");
    const aixm = await run(["parse"], AIXM_MESSAGE);
    expect(aixm.out).toContain("A2902/26");
    expect(aixm.out).toContain("Unmanned aircraft");
  });

  it("decode-qcode", async () => {
    const r = await run(["decode-qcode", "QMRLC", "--json"]);
    expect(JSON.parse(r.out)).toMatchObject({ subject: "Runway", condition: "Closed", severity: "critical" });
    const bad = await run(["decode-qcode", "QZZZZ"]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("not in tables");
  });

  it("geojson", async () => {
    const r = await run(["geojson", "--vertices", "16"], LHCC_UAS_POLYGON);
    const fc = JSON.parse(r.out) as { type: string; features: Array<{ geometry: { type: string } }> };
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features[0]?.geometry.type).toBe("Polygon");
  });

  it("filter resolves chains and applies --at/--icao/--severity/--route", async () => {
    const feed = [EDGG_TRA_ORIGINAL, EDGG_TRA, LHBP_RWY_CLOSED, LHCC_UAS_POLYGON].join("\n");
    const r = await run(["filter", "--json", "--at", "2026-12-10T09:00:00Z", "--icao", "LHBP", "LHCC", "--severity", "critical"], feed);
    expect(r.code).toBe(0);
    expect((JSON.parse(r.out) as Array<{ id: string }>).map((n) => n.id)).toEqual(["A2875/26", "A2901/26"]);
    const chain = await run(["filter", "--json"], [EDGG_TRA_ORIGINAL, EDGG_TRA, EDGG_TRA_CANCEL].join("\n"));
    expect(JSON.parse(chain.out)).toEqual([]);
    const route = await run(["filter", "--json", "--route", "18.8,47.4;19.4,47.4", "--buffer-nm", "4", "--icao=LHCC"], feed);
    expect((JSON.parse(route.out) as Array<{ id: string }>).map((n) => n.id)).toEqual(["A2875/26", "A2901/26"]);
    expect((await run(["filter", "--severity", "extreme"], feed)).code).toBe(1);
    expect((await run(["filter", "--at", "yesterday"], feed)).code).toBe(1);
    expect((await run(["filter", "--route", "abc"], feed)).code).toBe(1);
  });

  it("reports unparseable records on stderr", async () => {
    const r = await run(["parse"], `${AFTN_FEED}\n!X`);
    expect(r.out).toContain("DEN 12/045");
  });
});

describe("CLI (built binary)", () => {
  const cli = join(root, "dist", "cli.js");
  it.skipIf(!existsSync(cli))("node dist/cli.js parse + geojson on a file", () => {
    const fixture = join(root, "test", "data", "lhbp.notam");
    const out = execFileSync(process.execPath, [cli, "parse", fixture], { encoding: "utf8" });
    expect(out).toContain("A2875/26");
    expect(out).toContain("QMRLC");
    const geo = JSON.parse(execFileSync(process.execPath, [cli, "geojson", fixture], { encoding: "utf8" })) as { features: unknown[] };
    expect(geo.features).toHaveLength(1);
    const stdin = execFileSync(process.execPath, [cli, "decode-qcode", "QWULW"], { encoding: "utf8" });
    expect(stdin).toContain("Unmanned aircraft");
  });
});

describe("packaging and portability", () => {
  it("version matches package.json and there are no runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string; dependencies?: Record<string, string> };
    expect(pkg.version).toBe(VERSION);
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
  });

  it("core sources use no Node.js-only APIs", () => {
    const dir = join(root, "src");
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".ts") || f === "cli.ts") continue;
      const src = readFileSync(join(dir, f), "utf8");
      expect(src, f).not.toMatch(/from "node:|require\(|\bprocess\.|\bBuffer\b|__dirname/u);
    }
  });
});
