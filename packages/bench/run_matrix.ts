/**
 * CLI: `deno task bench:matrix`
 *
 * Discovers available adapters (fhirconnect-ts always; openFHIR when a JDK and
 * the local oracle are present; dotnet when the CLI and project are present),
 * runs them on the same golden inputs, and writes matrix.md + matrix.json.
 *
 *   deno run -A packages/bench/run_matrix.ts [--root DIR] [--out DIR] [--limit N]
 *     [--only a,b] [--engine-profile spec|openfhir-compat]
 */
import { fromFileUrl, join, resolve } from "@std/path";
import { createDotnetAdapter } from "./adapters/dotnet.ts";
import { createFhirconnectAdapter } from "./adapters/fhirconnect.ts";
import { runOpenfhirBatch } from "./adapters/openfhir_batch.ts";
import { loadGoldenJobs } from "./corpus.ts";
import {
  type AdapterRun,
  buildMatrixDocument,
  runAdapterOnJobs,
  writeMatrixReports,
} from "./matrix.ts";
import { probeAdapters, resolveDotnetProject, resolveFcWork } from "./probe.ts";
import type { EngineAdapter } from "./types.ts";

function arg(args: string[], flag: string, fallback?: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
}

function defaultRoot(): string {
  return resolve(fromFileUrl(new URL("../../", import.meta.url)));
}

export async function main(args = Deno.args): Promise<number> {
  const root = resolve(arg(args, "--root", defaultRoot())!);
  const outDir = resolve(arg(args, "--out", join(root, "bench-out/matrix"))!);
  const limitRaw = arg(args, "--limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;
  if (limitRaw && (!Number.isInteger(limit) || limit! < 1)) {
    throw new Error(`--limit must be a positive integer, got ${limitRaw}`);
  }
  const only = arg(args, "--only")?.split(",").map((s) => s.trim()).filter(Boolean);
  const engineProfile = arg(args, "--engine-profile", "spec")!;
  if (engineProfile !== "spec" && engineProfile !== "openfhir-compat") {
    throw new Error(`--engine-profile must be spec or openfhir-compat, got ${engineProfile}`);
  }

  const { jobs: allJobs, problems } = await loadGoldenJobs(root, { withExpected: true });
  if (problems.length) {
    throw new Error(
      `golden corpus problems (${problems.length}): ${problems.slice(0, 5).join("; ")}`,
    );
  }
  const jobs = limit ? allJobs.slice(0, limit) : allJobs;
  if (jobs.length !== (limit ?? allJobs.length)) {
    throw new Error(`job count mismatch: loaded ${jobs.length}`);
  }

  const probed = await probeAdapters(root);
  const skipped: Array<{ name: string; reason: string }> = [];
  const runs: AdapterRun[] = [];

  for (const p of probed) {
    if (only && !only.includes(p.name)) {
      skipped.push({
        name: p.name,
        reason: p.available ? "not selected (--only)" : (p.reason ?? "unavailable"),
      });
      console.log(`skip ${p.name}: ${skipped[skipped.length - 1].reason}`);
      continue;
    }
    if (!p.available) {
      skipped.push({ name: p.name, reason: p.reason ?? "unavailable" });
      console.log(`skip ${p.name}: ${p.reason}`);
      continue;
    }
    console.log(`run  ${p.name} (${jobs.length} jobs)${p.detail ? ` — ${p.detail}` : ""}`);
    const t0 = performance.now();
    let run: AdapterRun;
    if (p.name === "fhirconnect-ts") {
      const adapter: EngineAdapter = createFhirconnectAdapter({ profile: engineProfile, root });
      run = await runAdapterOnJobs(adapter, jobs);
    } else if (p.name === "openfhir") {
      const env: Record<string, string> = {};
      const work = resolveFcWork();
      env.FC_WORK = work;
      run = await runOpenfhirBatch(jobs, { root, env, runScript: p.detail });
    } else if (p.name === "dotnet") {
      const adapter = createDotnetAdapter({
        root,
        project: resolveDotnetProject(root),
      });
      run = await runAdapterOnJobs(adapter, jobs);
    } else {
      skipped.push({ name: p.name, reason: `unknown adapter ${p.name}` });
      continue;
    }
    console.log(
      `     ${run.name}: ok=${run.nOk} error=${run.nError} crashed=${run.crashed} ` +
        `cold=${run.coldMs.toFixed(0)}ms warm=${run.warmMeanMs.toFixed(1)}ms ` +
        `rss=${Math.round(run.memoryHighWaterBytes / 1024)}KiB ` +
        `(${((performance.now() - t0) / 1000).toFixed(1)}s)`,
    );
    if (run.nError) {
      const first = [...run.results.values()].find((r) => r.error);
      if (first?.error) console.log(`     first error: ${first.error}`);
    }
    runs.push(run);
  }

  if (!runs.length) throw new Error("no adapter produced a run (fhirconnect-ts should always run)");

  const doc = buildMatrixDocument(jobs, runs, skipped);
  const paths = await writeMatrixReports(outDir, doc);
  console.log(`wrote ${paths.markdown}`);
  console.log(`wrote ${paths.json}`);
  for (const v of doc.vsSpec) {
    console.log(
      `vs oracle / ${v.adapter}: F1=${v.meanF1.toFixed(3)} ok=${v.nOk}/${v.n} ` +
        `tags=${v.tags.map((t) => t.id).join(",") || "—"}`,
    );
  }
  const crashed = runs.reduce((n, r) => n + r.crashed, 0);
  if (crashed > 0) {
    console.error(`harness recorded ${crashed} adapter throw(s)`);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
