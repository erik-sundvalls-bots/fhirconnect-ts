/**
 * FROZEN INTERFACE (WP0). Changes only via a PR that edits this file and says why.
 * Mapping AST, loader contract and the shared Diagnostic type (re-exported by every package).
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export type Severity = "error" | "warning" | "info";

/** Typed, machine-readable diagnostic. Codes are `fc-<area>-<slug>`, stable across releases. */
export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  /** Mapping file the diagnostic refers to (as given to the loader), if any. */
  file?: string;
  /** JSON-pointer-like path inside the YAML document, e.g. `/mappings/3/with/fhir`. */
  yamlPath?: string;
  line?: number;
  column?: number;
  /** Rule name (`mappings[].name`) when known. */
  mapping?: string;
  /** Path in the composition / resource being converted when known. */
  dataPath?: string;
  /** Divergence id from docs/NOTES.md section 6 when the behaviour is option-controlled (e.g. `D04`). */
  divergence?: string;
}

export type FileKind = "context" | "model" | "extension" | "operational";

export type DirectionFilter = "openehr->fhir" | "fhir->openehr" | "both";

/** One entry of `mappings:`; unknown keys are kept in `extra` so a superset schema can be validated. */
export interface MappingRule {
  name: string;
  /** Free-form `type` (e.g. `NONE`, `CONTEXT`); semantics owned by the compiler. */
  type?: string;
  with?: { fhir?: string; openehr?: string; type?: string; value?: string };
  fhirCondition?: ConditionSpec | ConditionSpec[];
  openehrCondition?: ConditionSpec | ConditionSpec[];
  followedBy?: { mappings: MappingRule[] };
  /** Rules applied by hand (spec `manual`); several paths per block are merged (D20). */
  manual?: unknown[];
  reference?: unknown;
  hierarchy?: unknown;
  slotArchetype?: string;
  /** Not in the published schema, used by the mapping library (D01). */
  mappingCode?: string;
  link?: unknown;
  unidirectional?: DirectionFilter | string;
  extra: Record<string, Json>;
}

export interface ConditionSpec {
  targetRoot?: string;
  targetAttribute?: string;
  targetAttributes?: string[];
  operator?: string;
  criteria?: string;
  criterias?: string[];
}

export interface MappingMetadata {
  name: string;
  version?: string;
  [k: string]: Json | undefined;
}

export interface ModelAst {
  kind: "model";
  grammar: string;
  metadata: MappingMetadata;
  spec: {
    openEhrConfig?: { archetype?: string; [k: string]: Json | undefined };
    fhirConfig?: { structureDefinition?: string; resource?: string; [k: string]: Json | undefined };
    unidirectional?: DirectionFilter | string;
    mappings: MappingRule[];
    extra: Record<string, Json>;
  };
}

export interface ExtensionAst {
  kind: "extension";
  grammar: string;
  metadata: MappingMetadata;
  spec: {
    extends: string;
    extension: "add" | "append" | "overwrite" | string;
    appendTo?: string;
    mappings: MappingRule[];
    extra: Record<string, Json>;
  };
}

export interface ContextAst {
  kind: "context";
  grammar: string;
  metadata: MappingMetadata;
  context: {
    archetypes?: string[];
    extensions?: string[];
    start?: string;
    template?: { id?: string; [k: string]: unknown };
    [k: string]: unknown;
  };
  extra: Record<string, Json>;
}

export interface OperationalAst {
  kind: "operational";
  grammar: string;
  metadata: MappingMetadata;
  spec: { mappings: MappingRule[]; extra: Record<string, Json> };
}

export type MappingAst = ModelAst | ExtensionAst | ContextAst | OperationalAst;

export interface MappingFile {
  kind: FileKind;
  /** `metadata.name`. */
  name: string;
  version?: string;
  source: { path: string; text: string };
  ast: MappingAst;
}

/** Schema strictness (D01). `source-patched` = published schema plus the known omissions. */
export type SchemaProfile = "published" | "source-patched" | "strict";

export interface ParseOptions {
  schema?: SchemaProfile;
  /** D02 */
  keywordCase?: "insensitive" | "exact";
  /** D04 */
  acceptSingularConditionKeys?: boolean;
  /** D05 */
  acceptRootUnidirectional?: boolean;
}

export interface ParseResult {
  file?: MappingFile;
  diagnostics: Diagnostic[];
}

export type ParseMappingFile = (path: string, text: string, opts?: ParseOptions) => ParseResult;
