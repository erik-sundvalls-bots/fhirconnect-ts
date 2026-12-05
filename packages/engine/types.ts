/**
 * FROZEN INTERFACE (WP0). Public API, matching ErikSundvall/ehrtslib#340.
 * Every divergence D01..D20 in docs/NOTES.md section 6 is a named option; defaults follow the spec.
 */
import type { Diagnostic, ParseOptions } from "@fhirconnect/model";
import type { CompiledProgram, CompileOptions } from "@fhirconnect/compile";
import type {
  CanonicalJson,
  CompositionDefaults,
  OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import type { FhirBundle, FhirResource, IdStrategy } from "@fhirconnect/fhir";

export type Profile = "spec" | "openfhir-compat";

/** Typed extension hooks (spec `mappingCode`, terminology lookups). */
export interface Hooks {
  mappingCode?: Record<string, (input: unknown, ctx: HookCtx) => unknown>;
  terminology?: {
    translate?(code: { system?: string; code: string }, targetSystem: string): unknown;
    validate?(code: { system?: string; code: string }, valueSet: string): boolean;
  };
}

export interface HookCtx {
  direction: "toFhir" | "toOpenEhr";
  dataPath?: string;
}

export interface EngineOptions extends CompileOptions, ParseOptions {
  /** `spec` = defaults below; `openfhir-compat` flips documented options to match openFHIR. */
  profile?: Profile;
  /** D11, spec Fail.adoc: `fail` (default) refuses on any data-dropping diagnostic. */
  strictness?: "fail" | "warn";
  /** D12 */
  emitProvenance?: boolean;
  /** D13 */
  idStrategy?: IdStrategy;
  /** D08 */
  dateTimeNormalisation?: "lexical" | "normalised";
  /** D09 */
  proportionExtensions?: boolean;
  /** D10 */
  compositionDefaults?: CompositionDefaults;
  /** D14 */
  occurrences?: "each" | "first";
  /** D16 (edge adapter only) */
  flatDialect?: "ehrbase" | "ehrtslib";
  hooks?: Hooks;
}

export interface ToFhirResult {
  bundle: FhirBundle;
  diagnostics: Diagnostic[];
}

export interface ToOpenEhrResult {
  /** ehrtslib RM COMPOSITION instance. */
  composition: unknown;
  canonicalJson: CanonicalJson;
  diagnostics: Diagnostic[];
}

export type ToFhir = (
  composition: unknown | CanonicalJson,
  program: CompiledProgram,
  options?: EngineOptions,
) => ToFhirResult;

export type ToOpenEhr = (
  input: FhirBundle | FhirResource,
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
  options?: EngineOptions,
) => ToOpenEhrResult;

/** Defaults of the `spec` profile (single source of truth; WP10 maintains the table). */
export const SPEC_DEFAULTS: Required<
  Pick<
    EngineOptions,
    | "profile"
    | "strictness"
    | "emitProvenance"
    | "idStrategy"
    | "dateTimeNormalisation"
    | "proportionExtensions"
    | "occurrences"
  >
> = {
  profile: "spec",
  strictness: "fail",
  emitProvenance: false,
  idStrategy: "deterministic",
  dateTimeNormalisation: "lexical",
  proportionExtensions: false,
  occurrences: "each",
};
