/**
 * openFHIR in-process oracle via `oracle/run.sh`.
 * Jobs are written as the Java Oracle expects: {id, direction, context,
 * modelsDir, opt, input, outDir}. Paths are made absolute against the repo root.
 * Requires a local openFHIR build (see docs/BENCH.md); not used in default CI.
 */
import { join } from "@std/path";
import type { AdapterResult, BenchJob, EngineAdapter } from "../types.ts";
import { readJsonFile } from "../corpus.ts";

export interface OpenfhirAdapterOptions {
  root: string;
  runScript?: string;
  workDir?: string;
}

function abs(root: string, p: string): string {
  if (p.startsWith("/")) return p;
  return join(root, p);
}

export function createOpenfhirAdapter(
  options: OpenfhirAdapterOptions,
): EngineAdapter {
  const script = options.runScript ?? join(options.root, "oracle/run.sh");
  return {
    name: "openfhir-inproc",
    async run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      const outDir = await Deno.makeTempDir({ prefix: "openfhir-oracle-" });
      const jobsPath = join(outDir, "job.json");
      const context = job.context ? abs(options.root, job.context) : "";
      const modelsDir = job.modelsDir ? abs(options.root, job.modelsDir) : "";
      const opt = job.opt ? abs(options.root, job.opt) : "";
      const payload = [{
        id: job.id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180),
        direction: job.direction,
        context,
        modelsDir,
        opt,
        input: job.inputPath.startsWith("/") ? job.inputPath : join(options.root, job.inputPath),
        outDir,
      }];
      await Deno.writeTextFile(jobsPath, JSON.stringify(payload));
      try {
        const cmd = new Deno.Command(script, {
          args: [jobsPath],
          cwd: options.root,
          stdout: "piped",
          stderr: "piped",
        });
        const r = await cmd.output();
        const stdout = new TextDecoder().decode(r.stdout);
        const stderr = new TextDecoder().decode(r.stderr);
        const safeId = payload[0].id;
        const outFile = join(outDir, `${safeId}.out.json`);
        const errFile = join(outDir, `${safeId}.error.txt`);
        try {
          const output = await readJsonFile(outFile);
          return { output, diagnostics: [], ms: performance.now() - t0 };
        } catch {
          let error = `openFHIR oracle produced no output for ${job.id}`;
          try {
            error = await Deno.readTextFile(errFile);
          } catch {
            if (!r.success) {
              error = `oracle/run.sh exited ${r.code}: ${stderr || stdout}`;
            }
          }
          return {
            error: error.split("\n")[0],
            diagnostics: [{ code: "openfhir-error", message: error }],
            ms: performance.now() - t0,
          };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          error: message,
          diagnostics: [{ code: "openfhir-unavailable", message }],
          ms: performance.now() - t0,
        };
      } finally {
        try {
          await Deno.remove(outDir, { recursive: true });
        } catch { /* best-effort */ }
      }
    },
  };
}
