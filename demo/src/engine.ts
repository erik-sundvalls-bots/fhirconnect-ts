/**
 * Browser-facing wrapper around the library. Lives under demo/ only — packages/* must not import it.
 */
import { compile, type CompiledProgram, type CompileResult } from "@fhirconnect/compile";
import {
  defaultsFor,
  type EngineOptions,
  initEngine,
  type Profile,
  toFhir,
  toOpenEhr,
} from "@fhirconnect/engine";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";

export type DemoDirection = "tofhir" | "toopenehr";
export type DemoProfile = Profile;

export interface DemoExampleMeta {
  id: string;
  title: string;
  description: string;
  contextName: string;
  contextFile: string;
  templateId: string;
  directions: DemoDirection[];
  defaultDirection: DemoDirection;
  inputKind?: Partial<Record<DemoDirection, string>>;
  flatDialect?: "ehrbase" | "ehrtslib";
}

export interface DemoManifest {
  examples: DemoExampleMeta[];
  note?: string;
}

export interface DemoRunResult {
  output: unknown;
  flat?: Record<string, unknown>;
  diagnostics: Array<{
    severity: string;
    code: string;
    message: string;
    mapping?: string;
    dataPath?: string;
  }>;
  ms: number;
  compileDiagnostics: CompileResult["diagnostics"];
}

let engineReady: Promise<void> | undefined;

export function ensureEngine(): Promise<void> {
  engineReady ??= initEngine({
    resourceTypes: [
      "Bundle",
      "Observation",
      "Condition",
      "Patient",
      "Provenance",
      "Composition",
      "MedicationStatement",
      "Medication",
      "Encounter",
      "Procedure",
      "AllergyIntolerance",
      "List",
    ],
  });
  return engineReady;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url}: ${res.status}`);
  return await res.text();
}

async function fetchJson(url: string): Promise<unknown> {
  return JSON.parse(await fetchText(url));
}

export async function loadManifest(base = "examples"): Promise<DemoManifest> {
  return await fetchJson(`${base}/manifest.json`) as DemoManifest;
}

async function loadMappings(exampleBase: string): Promise<MappingFile[]> {
  // Prefer listing via a small index if present; otherwise try known context + sibling fetch fails.
  // Each example ships mappings/ under a predictable set discovered from a mapping-index.json written by build.
  const index = await fetchJson(`${exampleBase}/mapping-index.json`) as { files: string[] };
  const files: MappingFile[] = [];
  for (const name of index.files) {
    const path = `${exampleBase}/mappings/${name}`;
    const text = await fetchText(path);
    const r = parseMappingFile(path, text, { schema: "source-patched" });
    if (r.file) files.push(r.file);
    else {
      const err = r.diagnostics.find((d) => d.severity === "error");
      if (err && err.code !== "fc-model-empty-document") {
        throw new Error(`${err.code}: ${err.message} (${name})`);
      }
    }
  }
  return files;
}

export async function prepareExample(
  example: DemoExampleMeta,
  base = "examples",
): Promise<{
  program: CompiledProgram;
  template: OpenEhrTemplateIndex;
  compileDiagnostics: CompileResult["diagnostics"];
  files: MappingFile[];
}> {
  const exampleBase = `${base}/${example.id}`;
  const [files, optXml] = await Promise.all([
    loadMappings(exampleBase),
    fetchText(`${exampleBase}/template.opt`),
  ]);
  const template = indexOptXml(optXml);
  const contextPath = `${exampleBase}/${example.contextFile}`;
  let ctx = files.find((f) =>
    f.source.path === contextPath || f.source.path.endsWith(example.contextFile)
  );
  if (!ctx) {
    ctx = files.find((f) => f.name === example.contextName);
  }
  if (!ctx) throw new Error(`context ${example.contextName} not found in mapping set`);
  const d = defaultsFor("openfhir-compat"); // compile knobs; runtime profile chosen at run
  const result = compile({ files }, ctx.name, template, {
    resolution: "first-wins",
    unresolvedName: d.unresolvedName,
    missingTemplateNode: d.missingTemplateNode,
    contextResolution: d.contextResolution,
    nameMismatchResolve: d.nameMismatchResolve,
    slotNameMismatch: d.slotNameMismatch,
    compositionSlotArchetype: d.compositionSlotArchetype,
    contextFile: ctx.source.path,
  });
  if (!result.program) {
    const e = result.diagnostics.find((x) => x.severity === "error");
    throw new Error(e ? `${e.code}: ${e.message}` : "compile failed");
  }
  return {
    program: result.program,
    template,
    compileDiagnostics: result.diagnostics,
    files,
  };
}

export async function loadInput(
  example: DemoExampleMeta,
  direction: DemoDirection,
  base = "examples",
): Promise<unknown> {
  const path = `${base}/${example.id}/input-${direction}.json`;
  const text = await fetchText(path);
  // Some fixtures carry whole-line // comments.
  const stripped = text.replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(stripped);
}

export async function runExample(
  example: DemoExampleMeta,
  direction: DemoDirection,
  profile: DemoProfile,
  prepared: { program: CompiledProgram; template: OpenEhrTemplateIndex },
  input: unknown,
): Promise<DemoRunResult> {
  await ensureEngine();
  const t0 = performance.now();
  const options: EngineOptions = {
    profile,
    template: prepared.template,
    emitFlat: direction === "toopenehr",
    flatDialect: example.flatDialect ?? defaultsFor(profile).flatDialect,
    // Stable ids for demos; avoid random churn in the JSON pane.
    idStrategy: "none",
  };
  if (direction === "tofhir") {
    const r = toFhir(input, prepared.program, options);
    return {
      output: r.bundle,
      diagnostics: r.diagnostics,
      ms: performance.now() - t0,
      compileDiagnostics: [],
    };
  }
  const r = toOpenEhr(input as never, prepared.program, prepared.template, options);
  return {
    output: r.canonicalJson,
    flat: r.flat,
    diagnostics: r.diagnostics,
    ms: performance.now() - t0,
    compileDiagnostics: [],
  };
}
