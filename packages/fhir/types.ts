/** FROZEN INTERFACE (WP0). FHIR side: reader (fhirpath.js), builder, Bundle assembly. */
import type { Json } from "@fhirconnect/model";

export type FhirVersion = "R4" | "R4B" | "R5";

export interface FhirResource {
  resourceType: string;
  id?: string;
  [k: string]: unknown;
}

export interface FhirBundle extends FhirResource {
  resourceType: "Bundle";
  type: string;
  entry?: Array<{ fullUrl?: string; resource?: FhirResource; [k: string]: unknown }>;
}

/** Read-only evaluation; fhirpath.js never writes. */
export interface FhirSource {
  select(root: unknown, fhirPath: string): unknown[];
  /** Evaluate a boolean FHIRPath condition (`fhirCondition`). */
  test(root: unknown, fhirPath: string): boolean;
}

export interface FhirNodeHandle {
  readonly resourceType?: string;
  readonly path: string;
}

export type IdStrategy = "deterministic" | "uuid" | "none";

export interface FhirBuilderOptions {
  fhirVersion?: FhirVersion;
  /** D13 */
  idStrategy?: IdStrategy;
  /** Namespace/seed for deterministic ids (composition uid + entry path are mixed in). */
  idSeed?: string;
}

export interface FhirBuilder {
  create(resourceType: string, profile?: string): FhirNodeHandle;
  /** Create or return the element at a FHIRPath-like creation path (`component.where(...)`, `value[x]`). */
  ensure(h: FhirNodeHandle, path: string, occurrence?: number[]): FhirNodeHandle;
  set(h: FhirNodeHandle, path: string, value: Json): void;
  /** Add `reference` links between resources (spec `reference`). */
  link(from: FhirNodeHandle, path: string, to: FhirNodeHandle, occurrence?: number[]): void;
  bundle(type?: "collection" | "transaction" | "document"): FhirBundle;
  resources(): FhirResource[];
}

export interface FhirModel {
  source(version?: FhirVersion): FhirSource;
  builder(opts?: FhirBuilderOptions): FhirBuilder;
}
