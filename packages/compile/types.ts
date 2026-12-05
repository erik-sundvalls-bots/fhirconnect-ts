/** FROZEN INTERFACE (WP0). Resolver / compiler contract. */
import type { Diagnostic, MappingFile } from "@fhirconnect/model";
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
  /** D06 */
  extensionOrder?: "declaration" | "name";
  /** D07 */
  caretSemantics?: "compile-time" | "runtime";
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
  toJSON(): unknown;
}

export interface CompiledRule {
  readonly id: string;
  /** Origin for diagnostics: file + yamlPath of the (possibly extension-merged) rule. */
  readonly origin: { file: string; yamlPath: string };
  readonly direction: "openehr->fhir" | "fhir->openehr" | "both";
  readonly openehrPath: string;
  readonly fhirPath: string;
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
