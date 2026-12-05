/**
 * dotnet-fhirconnect CLI adapter (MIT, pre-alpha; vital_status only).
 *   dotnet run --project src/DotnetFhirConnect.Cli -- transform \
 *     --direction to-fhir|to-openehr --mapping <file> --input <in> --output <out>
 * Paths come from DOTNET_FHIRCONNECT_PROJECT or FC_WORK/repos/dotnet-fhirconnect.
 */
import { join } from "@std/path";
import type { AdapterResult, BenchJob, EngineAdapter } from "../types.ts";
import { readJsonFile } from "../corpus.ts";

export interface DotnetAdapterOptions {
  root: string;
  project?: string;
  mapping?: string;
}

export function createDotnetAdapter(options: DotnetAdapterOptions): EngineAdapter {
  const project = options.project ??
    Deno.env.get("DOTNET_FHIRCONNECT_PROJECT") ??
    (Deno.env.get("FC_WORK")
      ? join(Deno.env.get("FC_WORK")!, "repos/dotnet-fhirconnect/src/DotnetFhirConnect.Cli")
      : undefined);
  return {
    name: "dotnet-cli",
    async run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      if (!project) {
        const message = "dotnet-cli adapter: set DOTNET_FHIRCONNECT_PROJECT or FC_WORK";
        return {
          error: message,
          diagnostics: [{ code: "dotnet-unavailable", message }],
          ms: performance.now() - t0,
        };
      }
      const outDir = await Deno.makeTempDir({ prefix: "dotnet-fhirconnect-" });
      const outFile = join(outDir, "out.json");
      const direction = job.direction === "tofhir" ? "to-fhir" : "to-openehr";
      const mapping = options.mapping ?? job.context;
      const args = [
        "run",
        "--project",
        project,
        "--",
        "transform",
        "--direction",
        direction,
        "--mapping",
        mapping.startsWith("/") ? mapping : join(options.root, mapping),
        "--input",
        job.inputPath,
        "--output",
        outFile,
      ];
      try {
        const cmd = new Deno.Command("dotnet", {
          args,
          cwd: options.root,
          stdout: "piped",
          stderr: "piped",
        });
        const r = await cmd.output();
        const stderr = new TextDecoder().decode(r.stderr);
        const stdout = new TextDecoder().decode(r.stdout);
        if (!r.success) {
          const message = (stderr || stdout || `dotnet exited ${r.code}`).split(
            "\n",
          )[0];
          return {
            error: message,
            diagnostics: [{ code: "dotnet-error", message: stderr || stdout }],
            ms: performance.now() - t0,
          };
        }
        const output = await readJsonFile(outFile);
        return { output, diagnostics: [], ms: performance.now() - t0 };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          error: message,
          diagnostics: [{ code: "dotnet-unavailable", message }],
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
