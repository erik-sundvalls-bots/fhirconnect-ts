/**
 * In-process fhirconnect-ts adapter. WP7 can run openEHR→FHIR for the KDS
 * Vitalstatus slice (compiled program + initEngine). Other to-FHIR contexts and
 * all to-openEHR jobs still pass a stub program, so `toOpenEhr` (now wired in
 * `packages/engine/mod.ts`) throws `fc-not-implemented` as a failed conversion,
 * not a crash.
 */
import { join } from "@std/path";
import { compile } from "@fhirconnect/compile";
import { type EngineOptions, initEngine, toFhir, toOpenEhr } from "@fhirconnect/engine";
import type { CompiledProgram } from "@fhirconnect/compile";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import type { FhirBundle, FhirResource } from "@fhirconnect/fhir";
import type { AdapterResult, BenchJob, EngineAdapter } from "../types.ts";

const STUB_PROGRAM = {} as CompiledProgram;
const STUB_TEMPLATE = {} as OpenEhrTemplateIndex;

const MODELS = [
  "model/evaluation/org.openehr/vital_status.v1.yml",
  "model/composition/org.openehr/report.v1.Observation.yml",
  "model/cluster/org.openehr/case_identification.v0.yml",
];

/** How to find the WP7 Vitalstatus mappings under fixtures/stage, keyed by corpus. */
const VITALSTATUS: Record<string, { base: string; project: string; opt: string }> = {
  core: {
    base: "core/kds/core",
    project: "projects/org.highmed/KDS/vitalstatus",
    opt: "core/kds/vitalstatus/KDS_Vitalstatus.opt",
  },
  lib: {
    base: "lib",
    project: "projects/org.highmed/KDS/vitalstatus",
    opt: "lib/projects/org.highmed/KDS/resources/openehr/templates/KDS_Vitalstatus.opt",
  },
};

export interface FhirconnectAdapterOptions {
  profile?: EngineOptions["profile"];
  /** Repository root (fixtures/stage lives here). */
  root?: string;
}

async function loadFiles(stage: string, base: string, rels: string[]): Promise<MappingFile[]> {
  const files: MappingFile[] = [];
  for (const rel of rels) {
    const dir = join(stage, base, rel);
    let paths: string[];
    try {
      const st = await Deno.stat(dir);
      paths = st.isDirectory
        ? [...Deno.readDirSync(dir)].filter((e) => /\.ya?ml$/.test(e.name)).map((e) =>
          join(dir, e.name)
        )
        : [dir];
    } catch {
      continue;
    }
    for (const p of paths) {
      const r = parseMappingFile(p, await Deno.readTextFile(p));
      const errors = r.diagnostics.filter((d) => d.severity === "error");
      if (errors.length || !r.file) {
        throw new Error(`parse ${p}: ${errors.map((e) => e.message).join("; ") || "no file"}`);
      }
      files.push(r.file);
    }
  }
  return files;
}

export function createFhirconnectAdapter(
  options: FhirconnectAdapterOptions = {},
): EngineAdapter {
  const profile = options.profile ?? "spec";
  const programs = new Map<string, CompiledProgram>();
  let ready: Promise<void> | undefined;
  const ensure = () => ready ??= initEngine({ resourceTypes: ["Observation", "Bundle"] });

  const programFor = async (job: BenchJob): Promise<CompiledProgram | undefined> => {
    if (!/vitalstatus/i.test(job.context + job.contextLabel + (job.opt ?? ""))) {
      return undefined;
    }
    const set = VITALSTATUS[job.corpus];
    if (!set) return undefined;
    const hit = programs.get(job.corpus);
    if (hit) return hit;
    const root = options.root;
    if (!root) return undefined;
    const stage = join(root, "fixtures/stage");
    const files = await loadFiles(stage, set.base, [set.project, ...MODELS]);
    const index = indexOptXml(await Deno.readTextFile(join(stage, set.opt)));
    const { program, diagnostics } = compile({ files }, "KDS_Vitalstatus.context", index);
    if (!program) {
      throw new Error(
        `compile KDS_Vitalstatus.context (${job.corpus}): ${
          diagnostics.map((d) => d.message).join("; ")
        }`,
      );
    }
    programs.set(job.corpus, program);
    return program;
  };

  return {
    name: `fhirconnect-ts:${profile}`,
    async run(job: BenchJob): Promise<AdapterResult> {
      const t0 = performance.now();
      try {
        if (job.direction === "tofhir") {
          await ensure();
          const program = await programFor(job);
          if (!program) {
            throw new Error(
              "fc-not-implemented: toFhir needs a compiled program (WP7 slice is KDS Vitalstatus only)",
            );
          }
          const r = toFhir(job.input, program, {
            profile,
            idStrategy: "none",
            ...(profile === "openfhir-compat" ? { dateTimeNormalisation: "lexical" as const } : {}),
          });
          return {
            output: r.bundle,
            diagnostics: r.diagnostics.map((d) => ({
              code: d.code,
              message: d.message,
            })),
            ms: performance.now() - t0,
          };
        }
        const r = toOpenEhr(
          job.input as FhirBundle | FhirResource,
          STUB_PROGRAM,
          STUB_TEMPLATE,
          { profile },
        );
        return {
          output: r.canonicalJson,
          diagnostics: r.diagnostics.map((d) => ({
            code: d.code,
            message: d.message,
          })),
          ms: performance.now() - t0,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = message.includes("fc-not-implemented")
          ? "fc-not-implemented"
          : "fc-adapter-error";
        return {
          error: message,
          diagnostics: [{ code, message }],
          ms: performance.now() - t0,
        };
      }
    },
  };
}
