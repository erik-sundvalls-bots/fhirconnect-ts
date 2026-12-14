/**
 * Browser-facing wrapper around the library. Lives under demo/ only — packages/* must not import it.
 */
import { compile, type CompiledProgram, type CompileResult } from "@fhirconnect/compile";
import {
  defaultsFor,
  type EngineOptions,
  initEngine,
  type Profile,
  type TerminologyHook,
  toFhir,
  toFhirAsync,
  toOpenEhr,
  toOpenEhrAsync,
} from "@fhirconnect/engine";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import {
  type FlatOptions,
  indexOptXml,
  indexWebTemplate,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";

export type DemoDirection = "tofhir" | "toopenehr";
export type DemoProfile = Profile;
export type DemoTemplateMode = "opt" | "webTemplate";
export type DemoFlatOption =
  | "default"
  | "ehrbase"
  | "ehrtslib"
  | "template-root"
  | "archetype-root";

export interface DemoMappingFile {
  name: string;
  content: string;
}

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

export interface DemoRunOptions {
  flatMode?: DemoFlatOption;
  useTerminologyHook?: boolean;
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

export interface PreparedDemoExample {
  program: CompiledProgram;
  template: OpenEhrTemplateIndex;
  compileDiagnostics: CompileResult["diagnostics"];
  files: MappingFile[];
  mappingFiles: DemoMappingFile[];
}

const DEMO_CODE_TABLE: Record<string, { system: string; display: string }> = {
  final: {
    system: "http://hl7.org/fhir/observation-status",
    display: "Final",
  },
  registered: {
    system: "http://hl7.org/fhir/diagnostic-report-status",
    display: "Registered",
  },
  active: {
    system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
    display: "Active",
  },
  confirmed: {
    system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
    display: "Confirmed",
  },
  survey: {
    system: "http://terminology.hl7.org/CodeSystem/observation-category",
    display: "Survey",
  },
  T: {
    system:
      "https://www.medizininformatik-initiative.de/fhir/core/modul-person/CodeSystem/Vitalstatus",
    display: "Patient verstorben",
  },
  "67162-8": {
    system: "http://loinc.org",
    display: "Living status [Vitalstatus]",
  },
  "A15.0": {
    system: "http://hl7.org/fhir/sid/icd-10",
    display: "Lungentuberkulose, bakteriologisch/histologisch gesichert",
  },
  "16100001": {
    system: "http://snomed.info/sct",
    display: "Death diagnosis (qualifier value)",
  },
  "79378-6": {
    system: "http://loinc.org",
    display: "Cause of death",
  },
};

/** Small async demo terminology hook showcasing pluggable browser lookups without bundling data. */
export const sampleTerminologyHook: TerminologyHook = {
  async resolve(req) {
    await Promise.resolve();
    const hit = DEMO_CODE_TABLE[req.code];
    if (!hit) return undefined;
    return {
      system: req.system ?? hit.system,
      display: hit.display,
    };
  },
  async validate(code) {
    await Promise.resolve();
    return Boolean(code.code);
  },
};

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

async function loadMappings(
  exampleBase: string,
  contextFile?: string,
): Promise<{ files: MappingFile[]; rawFiles: DemoMappingFile[] }> {
  const index = await fetchJson(`${exampleBase}/mapping-index.json`) as { files: string[] };
  const files: MappingFile[] = [];
  const rawFiles: DemoMappingFile[] = [];
  for (const name of index.files) {
    const path = `${exampleBase}/mappings/${name}`;
    const text = await fetchText(path);
    rawFiles.push({ name, content: text });
    const r = parseMappingFile(path, text, { schema: "source-patched" });
    if (r.file) files.push(r.file);
    else {
      const err = r.diagnostics.find((d) => d.severity === "error");
      if (err && err.code !== "fc-model-empty-document") {
        throw new Error(`${err.code}: ${err.message} (${name})`);
      }
    }
  }
  const ctxBase = contextFile?.split("/").pop();
  rawFiles.sort((a, b) => {
    const aCtx = a.name === ctxBase ? 0 : 1;
    const bCtx = b.name === ctxBase ? 0 : 1;
    return aCtx !== bCtx ? aCtx - bCtx : a.name.localeCompare(b.name);
  });
  return { files, rawFiles };
}

export async function prepareExample(
  example: DemoExampleMeta,
  baseOrOpts: string | { base?: string; templateMode?: DemoTemplateMode } = "examples",
): Promise<PreparedDemoExample> {
  const base = typeof baseOrOpts === "string" ? baseOrOpts : (baseOrOpts.base ?? "examples");
  const templateMode = typeof baseOrOpts === "string" ? "opt" : (baseOrOpts.templateMode ?? "opt");
  const exampleBase = `${base}/${example.id}`;
  const [{ files, rawFiles }, templateText] = await Promise.all([
    loadMappings(exampleBase, example.contextFile),
    fetchText(
      templateMode === "webTemplate"
        ? `${exampleBase}/web-template.json`
        : `${exampleBase}/template.opt`,
    ),
  ]);
  const template = templateMode === "webTemplate"
    ? indexWebTemplate(templateText)
    : indexOptXml(templateText);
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
    mappingFiles: rawFiles,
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

function flatSettingsFor(
  example: DemoExampleMeta,
  direction: DemoDirection,
  profile: DemoProfile,
  flatMode: DemoFlatOption,
): { flatDialect: "ehrbase" | "ehrtslib"; flatOptions?: FlatOptions } {
  if (direction === "tofhir") {
    return { flatDialect: example.flatDialect ?? defaultsFor(profile).flatDialect };
  }
  switch (flatMode) {
    case "ehrbase":
      return { flatDialect: "ehrbase", flatOptions: { dialect: "ehrbase" } };
    case "ehrtslib":
      return { flatDialect: "ehrtslib", flatOptions: { dialect: "ehrtslib" } };
    case "template-root":
      return {
        flatDialect: "ehrtslib",
        flatOptions: { dialect: "ehrtslib", treeRootId: "template" },
      };
    case "archetype-root":
      return {
        flatDialect: "ehrtslib",
        flatOptions: { dialect: "ehrtslib", treeRootId: "archetype" },
      };
    default: {
      const dialect = example.flatDialect ?? defaultsFor(profile).flatDialect;
      return { flatDialect: dialect };
    }
  }
}

export async function runExample(
  example: DemoExampleMeta,
  direction: DemoDirection,
  profile: DemoProfile,
  prepared: Pick<PreparedDemoExample, "program" | "template">,
  input: unknown,
  runOpts: DemoRunOptions = {},
): Promise<DemoRunResult> {
  await ensureEngine();
  const t0 = performance.now();
  const flatMode = runOpts.flatMode ?? "default";
  const { flatDialect, flatOptions } = flatSettingsFor(example, direction, profile, flatMode);
  const options: EngineOptions = {
    profile,
    template: prepared.template,
    emitFlat: direction === "toopenehr",
    flatDialect,
    ...(flatOptions ? { flatOptions } : {}),
    ...(runOpts.useTerminologyHook ? { hooks: { terminology: sampleTerminologyHook } } : {}),
    // Stable ids for demos; avoid random churn in the JSON pane.
    idStrategy: "none",
  };
  if (direction === "tofhir") {
    const r = runOpts.useTerminologyHook
      ? await toFhirAsync(input, prepared.program, options)
      : toFhir(input, prepared.program, options);
    return {
      output: r.bundle,
      diagnostics: r.diagnostics,
      ms: performance.now() - t0,
      compileDiagnostics: [],
    };
  }
  const r = runOpts.useTerminologyHook
    ? await toOpenEhrAsync(input as never, prepared.program, prepared.template, options)
    : toOpenEhr(input as never, prepared.program, prepared.template, options);
  return {
    output: r.canonicalJson,
    flat: r.flat,
    diagnostics: r.diagnostics,
    ms: performance.now() - t0,
    compileDiagnostics: [],
  };
}
