/**
 * Warm / cold conversion timings for a few public contexts, plus engine bundle gzip.
 *
 *   deno task bench:perf
 *
 * Numbers only — not a CI gate.
 */
import { gzipSync } from "node:zlib";
import { fromFileUrl, resolve } from "@std/path";
import { loadGoldenJobs } from "./corpus.ts";
import { createFhirconnectAdapter } from "./adapters/fhirconnect.ts";

const root = resolve(fromFileUrl(new URL("../../", import.meta.url)));

/** Contexts to time (label substring → display name). */
const CONTEXTS: { match: string; label: string; direction: "tofhir" | "toopenehr" }[] = [
  { match: "KDS_Vitalstatus.context", label: "vitalstatus", direction: "toopenehr" },
  { match: "KDS_Todesursache.context", label: "todesursache", direction: "toopenehr" },
  { match: "KDS_fall_einfach.context", label: "fall_einfach", direction: "tofhir" },
  { match: "eps-patient-summary.context", label: "eps", direction: "tofhir" },
];

const WARM_RUNS = 20;

async function bundleGzipBytes(): Promise<number> {
  const tmp = await Deno.makeTempFile({ suffix: ".js" });
  try {
    const cmd = new Deno.Command(Deno.execPath(), {
      args: [
        "bundle",
        "--minify",
        "--platform=browser",
        "--external=ehrtslib",
        "--external=fhirpath",
        "--external=fhirpath/*",
        "--external=yaml",
        "--external=fast-xml-parser",
        "--external=fflate",
        "--external=canonicalize",
        "--external=@std/*",
        "-o",
        tmp,
        resolve(root, "packages/engine/mod.ts"),
      ],
      stdout: "null",
      stderr: "piped",
    });
    const r = await cmd.output();
    if (!r.success) {
      console.error(new TextDecoder().decode(r.stderr));
      throw new Error("engine bundle failed");
    }
    return gzipSync(await Deno.readFile(tmp)).length;
  } finally {
    await Deno.remove(tmp).catch(() => {});
  }
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function round(n: number, digits = 2): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

async function main() {
  const { jobs } = await loadGoldenJobs(root, { withExpected: true });
  const adapter = createFhirconnectAdapter({ profile: "spec", root });

  console.log("fhirconnect-ts perf (spec profile)");
  console.log(`warm_runs=${WARM_RUNS}`);
  console.log("");

  for (const c of CONTEXTS) {
    const job = jobs.find((j) =>
      j.contextLabel.includes(c.match.replace(/\.context$/, "")) &&
      j.direction === c.direction &&
      j.corpus === "core"
    ) ?? jobs.find((j) => j.contextLabel.includes(c.label) && j.direction === c.direction);
    if (!job) {
      console.log(`${c.label}: SKIP (no golden job)`);
      continue;
    }
    // cold: first conversion after a fresh adapter path (program cache may still fill)
    const cold = await adapter.run(job);
    const warmMs: number[] = [];
    for (let i = 0; i < WARM_RUNS; i++) {
      const r = await adapter.run(job);
      warmMs.push(r.ms);
    }
    console.log(
      `${c.label} ${c.direction}: cold_ms=${round(cold.ms)} warm_ms=${round(mean(warmMs))} ` +
        `(min=${round(Math.min(...warmMs))} max=${round(Math.max(...warmMs))})`,
    );
  }

  console.log("");
  const gz = await bundleGzipBytes();
  console.log(`engine_bundle_gzip_bytes=${gz}`);
}

if (import.meta.main) {
  await main();
}
