/**
 * Browser-facing wrapper around the library. Lives under demo/ only — packages/* must not import it.
 */
import { compile, type CompiledProgram, type CompileResult } from "@fhirconnect/compile";
import {
  type BidirectionalCoverageReport,
  computeBidirectionalCoverage,
} from "@fhirconnect/compile/coverage";
import { defaultRegistry } from "@fhirconnect/datatypes";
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
import {
  type RoundTripReport,
  semanticDiff,
  validateRoundTrip,
} from "@fhirconnect/engine/roundtrip";
import { rulesForOutputPointer, type RuleTraceEntry } from "@fhirconnect/engine/trace";
import {
  type FhirProfileIndex,
  indexStructureDefinition,
  validateAgainstProfile,
} from "@fhirconnect/fhir/profile";
import {
  type Diagnostic,
  type DirectionFilter,
  type MappingFile,
  parseMappingFile,
} from "@fhirconnect/model";
import {
  parseEditableMappingFile,
  scaffoldMappingFile,
  setRuleDirection,
} from "@fhirconnect/model/edit";
import {
  type FlatOptions,
  indexOptXml,
  indexWebTemplate,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";

export {
  type BidirectionalCoverageReport,
  defaultRegistry,
  type DirectionFilter,
  type FhirProfileIndex,
  indexStructureDefinition,
  type RoundTripReport,
  rulesForOutputPointer,
  type RuleTraceEntry,
  semanticDiff,
};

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

export interface DemoProfileFile {
  name: string;
  title: string;
  url: string;
  resourceType: string;
  raw: unknown;
  index: FhirProfileIndex;
}

export interface EditableRuleSummary {
  yamlPath: string;
  name: string;
  direction: DirectionFilter;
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
  trace?: boolean;
  lexicalPrecision?: boolean;
}

export interface DemoRunResult {
  output: unknown;
  flat?: Record<string, unknown>;
  diagnostics: Diagnostic[];
  trace?: ReadonlyArray<RuleTraceEntry>;
  ms: number;
  compileDiagnostics: CompileResult["diagnostics"];
}

export interface PreparedDemoExample {
  program: CompiledProgram;
  template: OpenEhrTemplateIndex;
  compileDiagnostics: CompileResult["diagnostics"];
  files: MappingFile[];
  mappingFiles: DemoMappingFile[];
  profiles: DemoProfileFile[];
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
      "DiagnosticReport",
      "ServiceRequest",
      "Specimen",
      "Organization",
      "Practitioner",
      "CarePlan",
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

async function loadMappingsAndProfiles(
  exampleBase: string,
  contextFile?: string,
): Promise<{ files: MappingFile[]; rawFiles: DemoMappingFile[]; profiles: DemoProfileFile[] }> {
  const index = await fetchJson(`${exampleBase}/mapping-index.json`) as {
    files: string[];
    profiles?: string[];
  };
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

  const profiles: DemoProfileFile[] = [];
  for (const name of index.profiles ?? []) {
    const raw = await fetchJson(`${exampleBase}/profiles/${name}`) as {
      title?: unknown;
      name?: unknown;
    };
    const indexed = indexStructureDefinition(raw);
    const title = typeof raw.title === "string" && raw.title
      ? raw.title
      : typeof raw.name === "string" && raw.name
      ? raw.name
      : name;
    profiles.push({
      name,
      title,
      url: indexed.url,
      resourceType: indexed.resourceType,
      raw,
      index: indexed,
    });
  }
  return { files, rawFiles, profiles };
}

function compileExampleFiles(
  example: DemoExampleMeta,
  exampleBase: string,
  files: MappingFile[],
  template: OpenEhrTemplateIndex,
): { program: CompiledProgram; diagnostics: CompileResult["diagnostics"] } {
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
  return { program: result.program, diagnostics: result.diagnostics };
}

export async function prepareExample(
  example: DemoExampleMeta,
  baseOrOpts: string | { base?: string; templateMode?: DemoTemplateMode } = "examples",
): Promise<PreparedDemoExample> {
  const base = typeof baseOrOpts === "string" ? baseOrOpts : (baseOrOpts.base ?? "examples");
  const templateMode = typeof baseOrOpts === "string" ? "opt" : (baseOrOpts.templateMode ?? "opt");
  const exampleBase = `${base}/${example.id}`;
  const [{ files, rawFiles, profiles }, templateText] = await Promise.all([
    loadMappingsAndProfiles(exampleBase, example.contextFile),
    fetchText(
      templateMode === "webTemplate"
        ? `${exampleBase}/web-template.json`
        : `${exampleBase}/template.opt`,
    ),
  ]);
  const template = templateMode === "webTemplate"
    ? indexWebTemplate(templateText)
    : indexOptXml(templateText);
  const { program, diagnostics } = compileExampleFiles(example, exampleBase, files, template);
  return {
    program,
    template,
    compileDiagnostics: diagnostics,
    files,
    mappingFiles: rawFiles,
    profiles,
  };
}

export function recompileExample(
  example: DemoExampleMeta,
  basePrepared: PreparedDemoExample,
  overrides: ReadonlyMap<string, string>,
  base = "examples",
): PreparedDemoExample {
  const exampleBase = `${base}/${example.id}`;
  const mappingFiles: DemoMappingFile[] = [];
  const files: MappingFile[] = [];
  for (const raw of basePrepared.mappingFiles) {
    const content = overrides.get(raw.name) ?? raw.content;
    mappingFiles.push({ name: raw.name, content });
    const path = `${exampleBase}/mappings/${raw.name}`;
    const r = parseMappingFile(path, content, { schema: "source-patched" });
    if (r.file) files.push(r.file);
    else {
      const err = r.diagnostics.find((d) => d.severity === "error");
      if (err && err.code !== "fc-model-empty-document") {
        throw new Error(`${err.code}: ${err.message} (${raw.name})`);
      }
    }
  }
  const { program, diagnostics } = compileExampleFiles(
    example,
    exampleBase,
    files,
    basePrepared.template,
  );
  return {
    program,
    template: basePrepared.template,
    compileDiagnostics: diagnostics,
    files,
    mappingFiles,
    profiles: basePrepared.profiles,
  };
}

export function listEditableRules(file: DemoMappingFile): EditableRuleSummary[] {
  try {
    const editable = parseEditableMappingFile(file.content, file.name, {
      schema: "source-patched",
    });
    if (editable.ast.kind === "context") return [];
    const rules = editable.ast.spec.mappings ?? [];
    return rules.map((rule, idx) => ({
      yamlPath: `/mappings/${idx}`,
      name: rule.name || `Rule #${idx + 1}`,
      direction: rule.unidirectional === "openehr->fhir" || rule.unidirectional === "fhir->openehr"
        ? rule.unidirectional
        : "both",
    }));
  } catch {
    return [];
  }
}

export function applyRuleDirectionEdit(
  file: DemoMappingFile,
  ruleYamlPath: string,
  direction: DirectionFilter,
): { text: string; changed: boolean; diagnostics: CompileResult["diagnostics"] } {
  const editable = parseEditableMappingFile(file.content, file.name, { schema: "source-patched" });
  const res = setRuleDirection(editable, ruleYamlPath, direction);
  return { text: res.text, changed: res.changed, diagnostics: res.diagnostics };
}

export function previewScaffoldYaml(example: DemoExampleMeta): string {
  return scaffoldMappingFile("model", {
    name: `${example.id}_custom`,
    archetype: "openEHR-EHR-OBSERVATION.example.v1",
    structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation",
    mappings: [
      {
        name: "value",
        with: {
          fhir: "$resource.valueQuantity",
          openehr: "$archetype/data[at0001]/events[at0002]/data[at0003]/items[at0004]",
        },
      },
    ],
  });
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
    ...(runOpts.trace ? { trace: true } : {}),
    ...(runOpts.lexicalPrecision ? { quantityPrecision: "lexical" } : {}),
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
      ...(r.trace ? { trace: r.trace } : {}),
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
    ...(r.trace ? { trace: r.trace } : {}),
    ms: performance.now() - t0,
    compileDiagnostics: [],
  };
}

export async function runDemoRoundTrip(
  example: DemoExampleMeta,
  direction: DemoDirection,
  profile: DemoProfile,
  prepared: Pick<PreparedDemoExample, "program" | "template">,
  input: unknown,
  runOpts: DemoRunOptions = {},
): Promise<RoundTripReport> {
  await ensureEngine();
  const flatMode = runOpts.flatMode ?? "default";
  const { flatDialect, flatOptions } = flatSettingsFor(example, direction, profile, flatMode);
  const options: EngineOptions = {
    profile,
    template: prepared.template,
    flatDialect,
    ...(flatOptions ? { flatOptions } : {}),
    ...(runOpts.lexicalPrecision ? { quantityPrecision: "lexical" } : {}),
    idStrategy: "none",
  };
  const rtDir = direction === "tofhir" ? "from-openehr" : "from-fhir";
  return validateRoundTrip(input, rtDir, prepared.program, prepared.template, options);
}

export function computeDemoCoverage(
  prepared: Pick<PreparedDemoExample, "program" | "template">,
  fhirProfile?: FhirProfileIndex,
): BidirectionalCoverageReport {
  return computeBidirectionalCoverage(prepared.program, prepared.template, fhirProfile);
}

export function validateDemoProfile(
  resourceOrBundle: unknown,
  profileIndex: FhirProfileIndex,
): Diagnostic[] {
  return validateAgainstProfile(resourceOrBundle, profileIndex);
}
