/**
 * CLI: `deno task bench` — golden replay + round trip for fhirconnect-ts
 * (default). Optional `--adapter openfhir|dotnet` runs an external engine.
 *
 *   deno run -A packages/bench/run.ts [--root DIR] [--out DIR]
 *     [--adapter fhirconnect-ts|slice|openfhir|dotnet]
 *     [--direction tofhir|toopenehr] [--context SUBSTRING]  (golden replay filter)
 *     [--profile spec|openfhir-compat|roundtrip]
 *     [--corpus golden|experimental|all] [--experimental]
 *     [--golden-only] [--roundtrip-only]
 */
import { fromFileUrl, join, resolve } from "@std/path";
import { createDotnetAdapter } from "./adapters/dotnet.ts";
import { createFhirconnectAdapter } from "./adapters/fhirconnect.ts";
import { createOpenfhirAdapter } from "./adapters/openfhir.ts";
import { createSliceAdapter } from "./adapters/slice.ts";
import { runGoldenReplay } from "./golden.ts";
import { type BenchReport, writeReports } from "./report.ts";
import { runRoundTrip } from "./roundtrip.ts";
import { OPENFHIR_ROUNDTRIP_BAR } from "./thresholds.ts";
import type { IgnoreProfile } from "./semdiff.ts";
import type { EngineAdapter } from "./types.ts";

function arg(args: string[], flag: string, fallback?: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
}

function has(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function defaultRoot(): string {
  return resolve(fromFileUrl(new URL("../../", import.meta.url)));
}

function makeAdapter(name: string, root: string, args: string[]): EngineAdapter {
  switch (name) {
    case "fhirconnect-ts":
    case "fhirconnect":
      return createFhirconnectAdapter({
        profile: arg(args, "--engine-profile", "spec") as "spec" | "openfhir-compat",
        root,
      });
    case "slice":
      return createSliceAdapter({
        root,
        profile: arg(args, "--engine-profile", "openfhir-compat") as "spec" | "openfhir-compat",
      });
    case "openfhir":
    case "openfhir-inproc":
      return createOpenfhirAdapter({ root });
    case "dotnet":
    case "dotnet-cli":
      return createDotnetAdapter({ root });
    default:
      throw new Error(
        `unknown adapter '${name}' (expected fhirconnect-ts, openfhir, or dotnet)`,
      );
  }
}

export async function main(args = Deno.args): Promise<number> {
  const root = resolve(arg(args, "--root", defaultRoot())!);
  const outDir = resolve(arg(args, "--out", join(root, "bench-out"))!);
  const adapterName = arg(args, "--adapter", "fhirconnect-ts")!;
  const corpus =
    (has(args, "--experimental") ? "experimental" : arg(args, "--corpus", "golden")!) as
      | "golden"
      | "experimental"
      | "all";
  const profile = (arg(args, "--profile") ??
    (has(args, "--roundtrip-only") ? "roundtrip" : "openfhir-compat")) as IgnoreProfile;
  const adapter = makeAdapter(adapterName, root, args);
  const report: BenchReport = {
    generatedAt: new Date().toISOString(),
    adapter: adapter.name,
    openfhirRoundtripBar: OPENFHIR_ROUNDTRIP_BAR,
  };
  if (!has(args, "--roundtrip-only")) {
    const dir = arg(args, "--direction");
    const only = arg(args, "--context");
    report.golden = await runGoldenReplay(
      root,
      adapter,
      profile,
      dir || only
        ? (j) => (!dir || j.direction === dir) && (!only || j.context.includes(only))
        : undefined,
      corpus,
    );
  }
  if (!has(args, "--golden-only")) {
    report.roundtrip = await runRoundTrip(root, adapter, "roundtrip", corpus);
  }
  const paths = await writeReports(outDir, report);
  const g = report.golden;
  const rt = report.roundtrip;
  console.log(`adapter: ${adapter.name}`);
  if (g) {
    console.log(
      `golden:    n=${g.n} failed=${g.failed} crashed=${g.crashed} ` +
        `mean F1=${g.meanF1.toFixed(3)} recall=${g.meanRecall.toFixed(3)} ` +
        `precision=${g.meanPrecision.toFixed(3)} (${g.byContext.length} contexts)`,
    );
  }
  if (rt) {
    console.log(
      `roundtrip: n=${rt.n} failed=${rt.failed} crashed=${rt.crashed} ` +
        `mean F1=${rt.meanF1.toFixed(3)} recall=${rt.meanRecall.toFixed(3)} ` +
        `precision=${rt.meanPrecision.toFixed(3)}`,
    );
  }
  console.log(`wrote ${paths.markdown}`);
  console.log(`wrote ${paths.json}`);
  if ((g?.crashed ?? 0) + (rt?.crashed ?? 0) > 0) {
    console.error("harness recorded adapter throws; see bench-report.json");
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
