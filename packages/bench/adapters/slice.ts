/**
 * In-process adapter for the WP8 toOpenEhr vertical slice (`packages/engine/toopenehr`).
 * Handles only the `toopenehr` direction and only contexts whose rules the slice supports;
 * everything else is a recorded `fc-not-implemented` failure, never a crash.
 * TODO(WP2/WP7): replaced by the `fhirconnect-ts` adapter once `compile()` and `toOpenEhr` land.
 */
import { join } from "@std/path";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import type { MappingFile } from "@fhirconnect/model";
import { loadSliceRules, parseFiles, toOpenEhrSlice } from "../../engine/toopenehr/mod.ts";
import type { AdapterResult, BenchJob, EngineAdapter } from "../types.ts";

async function* walkYaml(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) yield* walkYaml(p);
    else if (/\.ya?ml$/i.test(e.name)) yield p;
  }
}

export interface SliceAdapterOptions {
  root: string;
  /** `openfhir-compat`: language de / territory DE / composer PARTY_SELF as openFHIR writes them. */
  profile?: "spec" | "openfhir-compat";
}

export function createSliceAdapter(options: SliceAdapterOptions): EngineAdapter {
  const profile = options.profile ?? "openfhir-compat";
  const templates = new Map<string, OpenEhrTemplateIndex>();
  const fileSets = new Map<string, Map<string, MappingFile[]>>();
  return {
    name: `fhirconnect-ts-slice:${profile}`,
    async run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      const fail = (code: string, message: string): AdapterResult => ({
        error: `${code}: ${message}`,
        diagnostics: [{ code, message }],
        ms: performance.now() - t0,
      });
      if (job.direction !== "toopenehr") {
        return fail("fc-not-implemented", "slice covers toopenehr only");
      }
      if (!job.modelsDir || !job.opt) return fail("fc-slice-no-inputs", "job has no modelsDir/opt");
      try {
        let tpl = templates.get(job.opt);
        if (!tpl) {
          tpl = indexOptXml(await Deno.readTextFile(join(options.root, job.opt)));
          templates.set(job.opt, tpl);
        }
        let files = fileSets.get(job.modelsDir);
        if (!files) {
          const texts: Array<{ path: string; text: string }> = [];
          for await (const p of walkYaml(join(options.root, job.modelsDir))) {
            texts.push({ path: p, text: await Deno.readTextFile(p) });
          }
          files = new Map();
          for (const f of parseFiles(texts).files) {
            files.set(f.name, [...(files.get(f.name) ?? []), f]);
          }
          fileSets.set(job.modelsDir, files);
        }
        const contextPath = join(options.root, job.context);
        const ctxFile =
          parseFiles([{ path: contextPath, text: await Deno.readTextFile(contextPath) }])
            .files[0];
        if (!ctxFile) return fail("fc-slice-context", `cannot parse ${job.context}`);
        const { rules } = loadSliceRules({ contextFile: ctxFile, files }, tpl);
        if (rules.length === 0) {
          return fail("fc-not-implemented", "no supported rules for this context");
        }
        const compat = profile === "openfhir-compat";
        const r = toOpenEhrSlice(job.input, rules, tpl, {
          composerSelf: compat,
          terminologies: compat
            ? { status: "ValueSet/$expand?url=http://hl7.org/fhir/ValueSet/observation-status" }
            : undefined,
          defaults: {
            composer: { name: "fhirconnect-ts" },
            language: compat ? "de" : "en",
            territory: compat ? "DE" : "SE",
            setting: { code: "238", value: "other care" },
            startTime: new Date().toISOString(),
          },
        });
        const errors = r.diagnostics.filter((d) => d.severity === "error");
        if (!r.canonicalJson) {
          return fail(errors[0]?.code ?? "fc-error", errors[0]?.message ?? "no output");
        }
        return {
          output: r.canonicalJson,
          error: errors.length ? `${errors[0].code}: ${errors[0].message}` : undefined,
          diagnostics: r.diagnostics.map((d) => ({ code: d.code, message: d.message })),
          ms: performance.now() - t0,
        };
      } catch (e) {
        return fail("fc-slice-error", (e as Error).message);
      }
    },
  };
}
