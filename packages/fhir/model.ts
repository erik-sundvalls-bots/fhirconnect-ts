import type { FhirBuilder, FhirBuilderOptions, FhirModel, FhirVersion } from "./types.ts";
import { Builder } from "./builder.ts";
import { createSource, type FhirSourceEx } from "./source.ts";
import { RESOURCE_TYPES, Tables } from "./tables.ts";
import { R4B_RESOURCE_TYPES } from "./version_deltas.ts";

export interface LoadFhirModelOptions {
  fhirVersion?: FhirVersion;
  /** Resource types the builder will create (their element tables load lazily); `"*"` = all for version. */
  resourceTypes?: readonly string[] | "*";
}

export interface FhirModelEx extends FhirModel {
  source(version?: FhirVersion): FhirSourceEx;
  builder(opts?: FhirBuilderOptions): FhirBuilder;
  /** True when every segment along `path` on `resourceType` has `min >= 1` in FHIR. */
  isRequired?(resourceType: string, path: string): boolean;
}

/**
 * Async factory (table loading is lazy and async; the interface methods stay synchronous).
 * Only the tables of the requested resource types and the datatypes they reference are fetched.
 */
export async function loadFhirModel(opts: LoadFhirModelOptions = {}): Promise<FhirModelEx> {
  const version = opts.fhirVersion ?? "R4";
  const tables = new Tables(version);
  const all = version === "R4" ? RESOURCE_TYPES : [...RESOURCE_TYPES, ...R4B_RESOURCE_TYPES];
  const types = opts.resourceTypes === "*" ? all : opts.resourceTypes ?? [];
  await tables.load(types);
  return {
    source: (v) => createSource(v ?? opts.fhirVersion),
    builder: (o) => new Builder(tables, { fhirVersion: opts.fhirVersion, ...o }),
    isRequired: (rt, path) => tables.isRequiredPath(rt, path),
  };
}
