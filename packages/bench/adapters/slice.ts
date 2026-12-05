/**
 * In-process adapter for the WP8 toOpenEhr vertical slice (`packages/engine/toopenehr`).
 * Handles only the `toopenehr` direction; rules the slice cannot execute yet are reported as
 * diagnostics, and a context with nothing executable is a recorded `fc-not-implemented` failure.
 * TODO(WP7/WP8): replaced by the `fhirconnect-ts` adapter once the full `toOpenEhr` lands.
 */
import { join } from "@std/path";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { compile, type CompiledProgram } from "@fhirconnect/compile";
import { defaultsFor } from "../../engine/mod.ts";
import { selectSliceRules, toOpenEhrSlice } from "../../engine/toopenehr/mod.ts";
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
  const fileSets = new Map<string, MappingFile[]>();
  const programs = new Map<string, CompiledProgram>();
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
          files = [];
          for await (const p of walkYaml(join(options.root, job.modelsDir))) {
            const r = parseMappingFile(p, await Deno.readTextFile(p), { schema: "source-patched" });
            if (r.file) files.push(r.file);
          }
          fileSets.set(job.modelsDir, files);
        }
        const contextPath = join(options.root, job.context);
        const ctxKey = `${job.modelsDir}|${job.opt}|${job.context}`;
        let program = programs.get(ctxKey);
        if (!program) {
          let ctxFile = files.find((f) => f.source.path === contextPath);
          const set = [...files];
          if (!ctxFile) {
            ctxFile = parseMappingFile(contextPath, await Deno.readTextFile(contextPath), {
              schema: "source-patched",
            }).file;
            if (ctxFile) set.push(ctxFile);
          }
          if (!ctxFile) return fail("fc-slice-context", `cannot parse ${job.context}`);
          const d = defaultsFor(profile);
          const c = compile({ files: set }, ctxFile.name, tpl, {
            // the oracle corpus repeats names across folders (D03): strict would refuse it
            resolution: "first-wins",
            extensionOrder: d.extensionOrder,
            caretSemantics: d.caretSemantics,
          });
          if (!c.program) {
            const e = c.diagnostics.find((x) => x.severity === "error");
            return fail(e?.code ?? "fc-compile", e?.message ?? "compile failed");
          }
          program = c.program;
          programs.set(ctxKey, program);
        }
        const resourceType = String(
          (job.input as {
              resourceType?: string;
              entry?: Array<{ resource?: { resourceType?: string } }>;
            })
              .resourceType === "Bundle"
            ? (job.input as { entry: Array<{ resource?: { resourceType?: string } }> }).entry
              .find((e) => e.resource)?.resource?.resourceType
            : (job.input as { resourceType?: string }).resourceType,
        );
        if (selectSliceRules(program, resourceType).rules.length === 0) {
          return fail("fc-not-implemented", "no supported rules for this context");
        }
        const compat = profile === "openfhir-compat";
        const r = toOpenEhrSlice(job.input, program, tpl, {
          profile,
          // Finding: the `openfhir-compat` profile says "normalised" (UTC), but the oracle keeps the
          // input offset (`2024-02-21T16:46:17+01:00`), i.e. lexical. Overridden here until WP0's
          // profile table is corrected.
          dateTimeNormalisation: "lexical",
          terminologies: compat
            ? { status: "ValueSet/$expand?url=http://hl7.org/fhir/ValueSet/observation-status" }
            : undefined,
          compositionDefaults: {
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
