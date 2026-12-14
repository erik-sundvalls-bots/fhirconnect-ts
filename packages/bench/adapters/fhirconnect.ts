/**
 * In-process fhirconnect-ts adapter: compile each job's context against its OPT
 * (`fixtures/stage`), call `initEngine`, pass `options.template`, and run
 * `toFhir` / `toOpenEhr`.
 */
import { join } from "@std/path";
import { fromFileUrl } from "@std/path";
import { compile, type CompiledProgram } from "@fhirconnect/compile";
import {
  defaultsFor,
  type EngineOptions,
  initEngine,
  toFhir,
  toOpenEhr,
} from "@fhirconnect/engine";
import { type Diagnostic, type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import type { FhirBundle, FhirResource } from "@fhirconnect/fhir";
import type { AdapterDiagnostic, AdapterResult, BenchJob, EngineAdapter } from "../types.ts";

async function* walkYaml(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) yield* walkYaml(p);
    else if (/\.ya?ml$/i.test(e.name)) yield p;
  }
}
export interface FhirconnectAdapterOptions {
  profile?: EngineOptions["profile"];
  /** Repository root (defaults to the package's ../../..). */
  root?: string;
  /** Per-run engine/compile overrides on top of the profile (ablation runs). */
  overrides?: Partial<EngineOptions>;
}

const toAdapterDiagnostic = (d: Diagnostic): AdapterDiagnostic => ({
  code: d.code,
  message: d.message,
  severity: d.severity,
  mapping: d.mapping,
  dataPath: d.dataPath,
});

const defaultRoot = () => fromFileUrl(new URL("../../../", import.meta.url));

export function createFhirconnectAdapter(
  options: FhirconnectAdapterOptions = {},
): EngineAdapter {
  const profile = options.profile ?? "spec";
  const root = options.root ?? defaultRoot();
  const templates = new Map<string, OpenEhrTemplateIndex>();
  const fileSets = new Map<string, MappingFile[]>();
  const programs = new Map<string, CompiledProgram | { error: string; code: string }>();
  let ready: Promise<void> | undefined;

  const ensureEngine = () => {
    ready ??= initEngine({ resourceTypes: "*" });
    return ready;
  };

  const fail = (t0: number, code: string, message: string): AdapterResult => ({
    error: `${code}: ${message}`,
    diagnostics: [{ code, message }],
    ms: performance.now() - t0,
  });

  async function loadProgram(
    job: BenchJob,
  ): Promise<
    | { program: CompiledProgram; template: OpenEhrTemplateIndex }
    | { error: string; code: string }
  > {
    if (!job.modelsDir || !job.opt) {
      return { code: "fc-adapter-no-inputs", error: "job has no modelsDir/opt" };
    }
    let tpl = templates.get(job.opt);
    if (!tpl) {
      tpl = indexOptXml(await Deno.readTextFile(join(root, job.opt)));
      templates.set(job.opt, tpl);
    }
    let files = fileSets.get(job.modelsDir);
    if (!files) {
      files = [];
      for await (const p of walkYaml(join(root, job.modelsDir))) {
        const r = parseMappingFile(p, await Deno.readTextFile(p), { schema: "source-patched" });
        if (r.file) files.push(r.file);
      }
      fileSets.set(job.modelsDir, files);
    }
    const ctxKey = `${job.modelsDir}|${job.opt}|${job.context}`;
    const cached = programs.get(ctxKey);
    if (cached && "error" in cached) return cached;
    if (cached && "rules" in cached) return { program: cached, template: tpl };
    const contextPath = join(root, job.context);
    let ctxFile = files.find((f) => f.source.path === contextPath);
    const set = [...files];
    if (!ctxFile) {
      ctxFile = parseMappingFile(contextPath, await Deno.readTextFile(contextPath), {
        schema: "source-patched",
      }).file;
      if (ctxFile) set.push(ctxFile);
    }
    if (!ctxFile) {
      const miss = { code: "fc-adapter-context", error: `cannot parse ${job.context}` };
      programs.set(ctxKey, miss);
      return miss;
    }
    const d = { ...defaultsFor(profile), ...options.overrides };
    const c = compile({ files: set }, ctxFile.name, tpl, {
      // the oracle corpus repeats names across folders (D03): strict would refuse it
      resolution: "first-wins",
      extensionOrder: d.extensionOrder,
      caretSemantics: d.caretSemantics,
      unresolvedName: d.unresolvedName,
      missingTemplateNode: d.missingTemplateNode,
      contextResolution: d.contextResolution,
      nameMismatchResolve: d.nameMismatchResolve,
      slotNameMismatch: d.slotNameMismatch,
      compositionSlotArchetype: d.compositionSlotArchetype,
      // the job names its context file: two files may share a name (KDS_Person.context)
      contextFile: contextPath,
    });
    if (!c.program) {
      const e = c.diagnostics.find((x) => x.severity === "error");
      const miss = {
        code: e?.code ?? "fc-compile",
        error: e?.message ?? "compile failed",
      };
      programs.set(ctxKey, miss);
      return miss;
    }
    programs.set(ctxKey, c.program);
    return { program: c.program, template: tpl };
  }

  return {
    name: `fhirconnect-ts:${profile}`,
    async run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      try {
        await ensureEngine();
        const loaded = await loadProgram(job);
        if ("error" in loaded) return fail(t0, loaded.code, loaded.error);
        const { program, template } = loaded;
        const engineOpts: EngineOptions = {
          profile,
          template,
          // golden comparison: do not invent identifiers the oracle did not emit
          idStrategy: "none",
          // D08 is direction-dependent: the oracle keeps lexical date-times on both
          // directions; `openfhir-compat` says "normalised". Override until the
          // profile is split per direction (docs/NOTES.md).
          dateTimeNormalisation: "lexical",
          // the corpus FLAT inputs are written for the EHRbase SDK (D16), whatever the profile says
          flatDialect: "ehrbase",
          ...options.overrides,
        };
        if (job.direction === "tofhir") {
          const r = toFhir(job.input, program, engineOpts);
          return {
            output: r.bundle,
            diagnostics: r.diagnostics.map(toAdapterDiagnostic),
            ms: performance.now() - t0,
          };
        }
        const r = toOpenEhr(
          job.input as FhirBundle | FhirResource,
          program,
          template,
          engineOpts,
        );
        const errors = r.diagnostics.filter((d) => d.severity === "error");
        if (!r.canonicalJson) {
          return fail(
            t0,
            errors[0]?.code ?? "fc-error",
            errors[0]?.message ?? "no output",
          );
        }
        return {
          output: r.canonicalJson,
          error: errors.length ? `${errors[0].code}: ${errors[0].message}` : undefined,
          diagnostics: r.diagnostics.map(toAdapterDiagnostic),
          ms: performance.now() - t0,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = message.includes("fc-not-implemented")
          ? "fc-not-implemented"
          : "fc-adapter-error";
        return fail(t0, code, message);
      }
    },
  };
}
