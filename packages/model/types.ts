import type { Document } from "yaml";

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
  /** WP1: rule-level extension verb (`add`/`append`/`overwrite`), used in extension files. */
  extension?: "add" | "append" | "overwrite" | string;
  /** WP1: target rule name for `extension: append`. */
  appendTo?: string;
  /** WP1: name of a context entered at this slot (mutually exclusive with `slotArchetype`). */
  slotContext?: string;
  participationsFunction?: string;
  terminology?: unknown;
  /** Source position of the rule (1-based), when parsed from text. */
  line?: number;
  column?: number;
  extra: Record<string, Json>;
}

export interface ConditionSpec {
  targetRoot?: string;
  targetAttribute?: string;
  targetAttributes?: string[];
  operator?: string;
  criteria?: string;
  criterias?: string[];
  identifying?: boolean;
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
    /** WP1 additions: `spec.system` / `spec.version` (FHIR / R4). */
    system?: string;
    version?: string;
    openEhrConfig?: { archetype?: string; [k: string]: Json | undefined };
    fhirConfig?: { structureDefinition?: string; resource?: string; [k: string]: Json | undefined };
    unidirectional?: DirectionFilter | string;
    mappings: MappingRule[];
    extra: Record<string, Json>;
  };
  /** WP1: the optional root `preprocessor` block (conditions / hierarchy), kept as written. */
  preprocessor?: Record<string, Json>;
}

export interface ExtensionAst {
  kind: "extension";
  grammar: string;
  metadata: MappingMetadata;
  spec: {
    system?: string;
    version?: string;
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
  spec?: { system?: string; version?: string };
  context: {
    archetypes?: string[];
    extensions?: string[];
    start?: string;
    template?: { id?: string; sem_ver?: string; [k: string]: unknown };
    scope?: "root" | "sub" | string;
    profile?: { url?: string; version?: string };
    contexts?: string[];
    operational?: string[];
    [k: string]: unknown;
  };
  extra: Record<string, Json>;
}

export interface OperationalAst {
  kind: "operational";
  grammar: string;
  metadata: MappingMetadata;
  spec: {
    system?: string;
    version?: string;
    fhirConfig?: { structureDefinition?: string; [k: string]: Json | undefined };
    unidirectional?: DirectionFilter | string;
    mappings: MappingRule[];
    extra: Record<string, Json>;
  };
}

export type MappingAst = ModelAst | ExtensionAst | ContextAst | OperationalAst;

export interface MappingFile {
  kind: FileKind;
  /** `metadata.name`. */
  name: string;
  version?: string;
  source: { path: string; text: string };
  ast: MappingAst;
  /** WP1: 1-based line/column of a YAML path (JSON pointer, `/mappings/3/with`); `key` targets the key instead of the value. */
  locate?: (yamlPath: string, key?: boolean) => { line: number; column: number } | undefined;
  /** Retained `yaml` parsed CST document when `ParseOptions.keepDocument` is true. */
  readonly doc?: Document.Parsed;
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
  /** D26 (WP1): reject pre-1.0 legacy keys such as `alwaysBundled` with `fc-model-legacy-syntax` (default true). */
  rejectLegacySyntax?: boolean;
  /** D31 (WP1): accept `"value"#comment` (no space before `#`) as the openFHIR YAML parser does; warns with `fc-yaml-comment-spacing` (default true). */
  tolerantComments?: boolean;
  /** Retain `yaml`'s parsed CST `Document.Parsed` as `file.doc` for comment-preserving round-trip editing. */
  keepDocument?: boolean;
}

export interface ParseResult {
  file?: MappingFile;
  diagnostics: Diagnostic[];
}

export type ParseMappingFile = (path: string, text: string, opts?: ParseOptions) => ParseResult;
