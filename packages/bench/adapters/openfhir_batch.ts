/** Batch runner for the openFHIR oracle: one JVM for many jobs. */
import { join } from "@std/path";
import { readJsonFile } from "../corpus.ts";
import type { AdapterRun } from "../matrix.ts";
import { runChildMeasured } from "../measure.ts";
import type { AdapterResult, BenchJob } from "../types.ts";
import { resolveOpenfhirScript } from "../probe.ts";
import type { OpenfhirAdapterOptions } from "./openfhir.ts";

function abs(root: string, p: string): string {
  if (p.startsWith("/")) return p;
  return join(root, p);
}

function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180);
}

function payloadOf(root: string, job: BenchJob, outDir: string, index: number) {
  return {
    id: `${String(index).padStart(4, "0")}_${sanitize(job.id).slice(0, 170)}`,
    direction: job.direction,
    context: job.context ? abs(root, job.context) : "",
    modelsDir: job.modelsDir ? abs(root, job.modelsDir) : "",
    opt: job.opt ? abs(root, job.opt) : "",
    input: job.inputPath.startsWith("/") ? job.inputPath : join(root, job.inputPath),
    outDir,
  };
}

async function readResult(
  outDir: string,
  safeId: string,
  jobId: string,
  ms: number,
): Promise<AdapterResult> {
  try {
    const output = await readJsonFile(join(outDir, `${safeId}.out.json`));
    return { output, diagnostics: [], ms };
  } catch {
    let error = `openFHIR oracle produced no output for ${jobId}`;
    try {
      error = (await Deno.readTextFile(join(outDir, `${safeId}.error.txt`))).split("\n")[0];
    } catch { /* keep default */ }
    return {
      error,
      diagnostics: [{ code: "openfhir-error", message: error }],
      ms,
    };
  }
}

export interface OpenfhirBatchOptions extends OpenfhirAdapterOptions {
  env?: Record<string, string>;
}

/**
 * Cold = a one-job JVM (process start included). Warm = the rest in a second
 * JVM, with `warmMeanMs = wall / n`.
 */
export async function runOpenfhirBatch(
  jobs: BenchJob[],
  options: OpenfhirBatchOptions,
): Promise<AdapterRun> {
  if (!jobs.length) throw new Error("runOpenfhirBatch: job list is empty");
  const script = options.runScript ?? resolveOpenfhirScript(options.root);
  const results = new Map<string, AdapterResult>();
  let crashed = 0;
  let rssHigh = 0;

  const runSlice = async (slice: BenchJob[]): Promise<number> => {
    const outDir = await Deno.makeTempDir({ prefix: "openfhir-matrix-" });
    const jobsPath = join(outDir, "jobs.json");
    const payload = slice.map((j, idx) => payloadOf(options.root, j, outDir, idx));
    await Deno.writeTextFile(jobsPath, JSON.stringify(payload));
    const measured = await runChildMeasured(script, [jobsPath], {
      cwd: options.root,
      env: options.env,
    });
    if (measured.rssHighWaterBytes > rssHigh) rssHigh = measured.rssHighWaterBytes;
    const perMs = slice.length ? measured.ms / slice.length : measured.ms;
    if (!measured.success) {
      const procErr =
        (measured.stderr || measured.stdout || `oracle/run.sh exited ${measured.code}`)
          .split("\n")[0];
      // Still try to pick up any per-job outputs the process did write.
      for (let i = 0; i < slice.length; i++) {
        const got = await readResult(outDir, payload[i].id, slice[i].id, perMs);
        if (got.output !== undefined) results.set(slice[i].id, got);
        else {
          results.set(slice[i].id, {
            error: got.error ?? procErr,
            diagnostics: [{ code: "openfhir-error", message: got.error ?? procErr }],
            ms: perMs,
          });
        }
      }
    } else {
      for (let i = 0; i < slice.length; i++) {
        try {
          results.set(slice[i].id, await readResult(outDir, payload[i].id, slice[i].id, perMs));
        } catch (err) {
          crashed++;
          results.set(slice[i].id, {
            error: err instanceof Error ? err.message : String(err),
            diagnostics: [{ code: "openfhir-error", message: String(err) }],
            ms: perMs,
          });
        }
      }
    }
    try {
      await Deno.remove(outDir, { recursive: true });
    } catch { /* best-effort */ }
    return measured.ms;
  };

  const coldMs = await runSlice(jobs.slice(0, 1));
  let warmMeanMs = coldMs;
  if (jobs.length > 1) {
    const wall = await runSlice(jobs.slice(1));
    warmMeanMs = wall / (jobs.length - 1);
  }
  const nOk = [...results.values()].filter((r) => r.output !== undefined && !r.error).length;
  return {
    name: "openfhir-inproc",
    results,
    crashed,
    nOk,
    nError: jobs.length - nOk,
    coldMs,
    warmMeanMs,
    memoryHighWaterBytes: rssHigh,
  };
}
