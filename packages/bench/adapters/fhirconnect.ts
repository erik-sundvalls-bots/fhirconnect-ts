/**
 * In-process fhirconnect-ts adapter. Engine stubs (WP7/WP8) throw
 * `fc-not-implemented`; we surface that as a failed conversion, not a crash.
 */
import { type EngineOptions, toFhir, toOpenEhr } from "@fhirconnect/engine";
import type { CompiledProgram } from "@fhirconnect/compile";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import type { FhirBundle, FhirResource } from "@fhirconnect/fhir";
import type { AdapterResult, BenchJob, EngineAdapter } from "../types.ts";

const STUB_PROGRAM = {} as CompiledProgram;
const STUB_TEMPLATE = {} as OpenEhrTemplateIndex;

export interface FhirconnectAdapterOptions {
  profile?: EngineOptions["profile"];
}

export function createFhirconnectAdapter(
  options: FhirconnectAdapterOptions = {},
): EngineAdapter {
  const profile = options.profile ?? "spec";
  return {
    name: `fhirconnect-ts:${profile}`,
    run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      try {
        if (job.direction === "tofhir") {
          const r = toFhir(job.input, STUB_PROGRAM, { profile });
          return Promise.resolve({
            output: r.bundle,
            diagnostics: r.diagnostics.map((d) => ({
              code: d.code,
              message: d.message,
            })),
            ms: performance.now() - t0,
          });
        }
        const r = toOpenEhr(
          job.input as FhirBundle | FhirResource,
          STUB_PROGRAM,
          STUB_TEMPLATE,
          { profile },
        );
        return Promise.resolve({
          output: r.canonicalJson,
          diagnostics: r.diagnostics.map((d) => ({
            code: d.code,
            message: d.message,
          })),
          ms: performance.now() - t0,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = message.includes("fc-not-implemented")
          ? "fc-not-implemented"
          : "fc-adapter-error";
        return Promise.resolve({
          error: message,
          diagnostics: [{ code, message }],
          ms: performance.now() - t0,
        });
      }
    },
  };
}
