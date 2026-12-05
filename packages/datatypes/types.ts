/**
 * FROZEN INTERFACE (WP0). One codec per openEHR data type <-> FHIR type pair, table-driven from
 * the spec's data-type pages. Codecs never throw for data problems; they return a Result.
 */
import type { Diagnostic } from "@fhirconnect/model";

export type Result<T> = { ok: true; value: T; diagnostics: Diagnostic[] } | {
  ok: false;
  diagnostics: Diagnostic[];
};

export interface CodecCtx {
  /** D08 */
  dateTimeNormalisation: "lexical" | "normalised";
  /** D09 */
  proportionExtensions: boolean;
  /** Mapping `with.type`/`value` hints from the rule, if any. */
  hints?: Record<string, string>;
  /** Path used in diagnostics. */
  dataPath?: string;
}

export interface Codec<O = unknown, F = unknown> {
  /** openEHR RM type name, e.g. `DV_QUANTITY`. */
  readonly openehrType: string;
  /** FHIR data type name, e.g. `Quantity`, `CodeableConcept`, `dateTime`. */
  readonly fhirType: string;
  toFhir(o: O, ctx: CodecCtx): Result<F>;
  toOpenEhr(f: F, ctx: CodecCtx): Result<O>;
}

export interface CodecRegistry {
  /** Codec for an exact (RM type, FHIR type) pair; `undefined` means unpaired (fail loudly upstream). */
  get(openehrType: string, fhirType: string): Codec | undefined;
  /** All FHIR types an RM type can map to. */
  fhirTypesFor(openehrType: string): string[];
  list(): Codec[];
}
