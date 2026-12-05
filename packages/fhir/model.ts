import type { FhirBuilder, FhirBuilderOptions, FhirModel, FhirVersion } from "./types.ts";
import { Builder } from "./builder.ts";
import { createSource, type FhirSourceEx } from "./source.ts";
import { RESOURCE_TYPES, Tables } from "./tables.ts";

export interface LoadFhirModelOptions {
  fhirVersion?: FhirVersion;
  /** Resource types the builder will create (their element tables load lazily); `"*"` = all R4. */
  resourceTypes?: readonly string[] | "*";
}

export interface FhirModelEx extends FhirModel {
  source(version?: FhirVersion): FhirSourceEx;
  builder(opts?: FhirBuilderOptions): FhirBuilder;
}

/**
 * Async factory (table loading is lazy and async; the interface methods stay synchronous).
 * Only the tables of the requested resource types and the datatypes they reference are fetched.
 */
export async function loadFhirModel(opts: LoadFhirModelOptions = {}): Promise<FhirModelEx> {
  const tables = new Tables();
  const types = opts.resourceTypes === "*" ? RESOURCE_TYPES : opts.resourceTypes ?? [];
  await tables.load(types);
  return {
    source: (v) => createSource(v ?? opts.fhirVersion),
    builder: (o) => new Builder(tables, { fhirVersion: opts.fhirVersion, ...o }),
  };
}
