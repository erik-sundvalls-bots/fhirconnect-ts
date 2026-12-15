/** FROZEN INTERFACE (WP0). Resolver / compiler contract. */
import type { ConditionSpec, Diagnostic, MappingFile } from "@fhirconnect/model";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import type { FhirVersion } from "@fhirconnect/fhir";

export type { FhirVersion };

/** In-memory set of mapping files; the compiler never touches the file system. */
export interface MappingSet {
  files: MappingFile[];
}

export interface CompileOptions {
  fhirVersion?: FhirVersion;
  /** D03 */
  resolution?: "strict" | "first-wins";
  /**
   * D41: which context file wins when several declare the requested `metadata.name`.
   * `name` (spec default): the spec makes the name a unique id, so a duplicate is an error.
   * `templateId` (openFHIR): root contexts are keyed by `context.template.id`, not by name; among
   * the same-named contexts the one whose template id is the one compiled for is used.
   */
  contextResolution?: "name" | "templateId";
  /**
   * Source path (`MappingFile.source.path`) of the context file to compile. A mapping set may hold
   * several contexts that share a `metadata.name`; a caller that addresses one file picks it
   * unambiguously, so `contextResolution` is not consulted. Not a divergence: names stay unique for
   * every reference (`archetypes`, `contexts`, `slotContext`, ...).
   */
  contextFile?: string;
  /** D06 */
  extensionOrder?: "declaration" | "name";
  /** D07 */
  caretSemantics?: "compile-time" | "runtime";
  /**
   * D35: a rule whose openEHR path addresses a node the template does not contain.
   * `keep` (spec default): emit the rule with `openehrResolution.kind: "none"` and a warning.
   * `skip` (openFHIR): omit the rule and its children, warning `fc-compile-openehr-path-skipped`.
   */
  missingTemplateNode?: "keep" | "skip";
  /**
   * D36: how `/` is walked against the template index.
   * `child` (spec / openEHR path default): `/` is a child, `//` a descendant.
   * `descendant` (openFHIR): every segment is a shallowest-descendant match; `//` is a no-op.
   */
  pathAxis?: "child" | "descendant";
  /**
   * D37: a mapping named by a context (`archetypes`, `extensions`, `contexts`, `start`) or by a
   * `slotArchetype` / `slotContext` that is not in the set.
   * `error` (spec default): `fc-compile-unresolved-name` is an error and no program is produced.
   * `skip` (openFHIR): the reference is dropped with the warning `fc-compile-unresolved-name`.
   */
  unresolvedName?: "error" | "skip";
  /**
   * D88: when a path's archetype id hits but `name/value` does not, try to bind a unique template
   * node whose constrained name is a trailing phrase of the wanted name (e.g. mapping
   * `IPS Problem List` → OPT `Problem List`).
   * `none` (spec default): leave `kind: "name-mismatch"` — FHIRconnect
   * `sub-contexts.adoc` writes the OPT name exactly (`name/value='Problem List'`).
   * `unique-suffix` (openFHIR-compat): promote that unique node to `kind: "node"`.
   */
  nameMismatchResolve?: "none" | "unique-suffix";
  /**
   * D89: `slotContext` / `slotArchetype` when the parent openEHR path is still a name-mismatch
   * (no unique D88 bind). `skip` (default, both profiles): do not compile the slot under the
   * composition root (avoids SECTION.adhoc × N fan-out — a bug under any reading).
   * `fan-out` (legacy): previous behaviour — compile under `scope.archetypeRoot`.
   */
  slotNameMismatch?: "skip" | "fan-out";
  /**
   * D145: a `slotArchetype` mapping a COMPOSITION subtype at `/` (`$composition`) whose
   * `openEhrConfig.archetype` differs from the template's composition root archetype (e.g.
   * KDS_laborauftrag's `COMPOSITION.ServiceRequest.v1` vs `COMPOSITION.request.v1`).
   * `strict` (spec default): skip the model with `fc-compile-archetype-not-in-template`.
   * `root-fallback` (openFHIR): warn and bind at `/`.
   */
  compositionSlotArchetype?: "strict" | "root-fallback";
}

/**
 * Immutable plan for one (context, template, FHIR version). Opaque to callers; the engine package
 * is its only interpreter. Must be structured-clone-safe and JSON-serialisable (`toJSON()`), so a
 * program can be cached or shipped to a worker.
 */
export interface CompiledProgram {
  readonly templateId: string;
  readonly contextName: string;
  readonly fhirVersion: FhirVersion;
  readonly rules: ReadonlyArray<CompiledRule>;
  /** `preprocessor.hierarchy` blocks of the start model and of models slotted inside a `reference` (id contains `>`). */
  readonly splits?: ReadonlyArray<CompiledSplit>;
  /**
   * openFHIR `context.profile._bundleMetadata` (D93). Absent when the context has none.
   * Applied by toFhir when `contextBundleMeta: 'apply'`.
   */
  readonly bundleMetadata?: {
    type?: string;
    profile?: string;
    identifier_system?: string;
    identifier_value?: string;
  };
  toJSON(): unknown;
}

/**
 * One `preprocessor.hierarchy` block (spec HierarchyMappings).
 *
 * - Plain: `split.fhir.create: resource` with `with.fhir: $resource` → one resource per occurrence
 *   of `openehrPath`.
 * - Unique: `split.fhir.unique` / `split.openehr.create: event` with `unique` → group by the named
 *   relative paths (medication name / dosage route+timing.event). See docs/NOTES.md D63.
 */
export interface CompiledSplit {
  readonly id: string;
  readonly model: string;
  readonly origin: { file: string; yamlPath: string };
  /** Absolute openEHR path whose occurrences each get their own resource (or unique group). */
  readonly openehrPath: string;
  readonly resourceType: string;
  /** `with.fhir` from the hierarchy block (`$resource` or `$resource.dosage`). */
  readonly fhirWith?: string;
  /** openEHR→FHIR: relative openEHR paths under each occurrence that decide the resource group. */
  readonly fhirUnique?: readonly string[];
  /** FHIR→openEHR: create an EVENT (or other) per unique dosage group. */
  readonly openehrCreate?: string;
  /** Absolute openEHR path of the element created (`split.openehr.path`). Defaults to `openehrPath`. */
  readonly openehrCreatePath?: string;
  /** FHIR→openEHR: relative FHIR paths under `fhirWith` that decide the event group. */
  readonly openehrUnique?: readonly string[];
  /** Optional slot rule id when a nested split is attached to a direct `slotArchetype` rule. */
  readonly slotRuleId?: string;
  readonly supported: boolean;
  readonly reason?: string;
}

export type CompiledRuleKind =
  | "with"
  | "manual"
  | "followedBy"
  | "slotArchetype"
  | "slotContext"
  | "reference"
  | "hierarchy"
  | "link"
  | "mappingCode";

export interface ExtensionProvenanceStep {
  file: string;
  yamlPath: string;
  action: "base" | "add" | "append" | "overwrite";
  appendTo?: string;
}

/** How an openEHR path met the template index (also on CompiledRule.openehrResolution). */
export type PathResolutionKind = "node" | "attribute" | "name-mismatch" | "none";

/** How an openEHR path met the template index. */
export interface PathResolution {
  /** `node`: found as written; `attribute`: found up to a trailing RM attribute (`remainder`); `name-mismatch`: id hits but the `name/value` does not; `none`: not found. */
  kind: PathResolutionKind;
  nodes: { path: string; rmType: string }[];
  remainder?: string;
  /** Present on `name-mismatch`: the name the mapping asked for. */
  wantedName?: string;
  /** Classification of a `none` (pruned child, descendant miss, RM/FLAT attribute, ...). */
  reason?: string;
  /** Set when the index could not parse the path. */
  error?: string;
}

export interface CompiledRule {
  readonly id: string;
  /** Origin for diagnostics: file + yamlPath of the (possibly extension-merged) rule. */
  readonly origin: { file: string; yamlPath: string };
  readonly direction: "openehr->fhir" | "fhir->openehr" | "both";
  readonly openehrPath: string;
  readonly fhirPath: string;
  readonly parentId?: string;
  readonly ruleKind?: CompiledRuleKind;
  readonly openehrResolution?: PathResolution;
  readonly conditions?: { openehr?: ConditionSpec[]; fhir?: ConditionSpec[] };
  readonly extensionChain?: ReadonlyArray<ExtensionProvenanceStep>;
  readonly [k: string]: unknown;
}

export interface CompileResult {
  program?: CompiledProgram;
  diagnostics: Diagnostic[];
}

export type Compile = (
  set: MappingSet,
  contextName: string,
  template: OpenEhrTemplateIndex,
  opts?: CompileOptions,
) => CompileResult;
