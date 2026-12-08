export type * from "./types.ts";
export { dateTimeNormalisationFor, defaultsFor, OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";
import { defaultsFor, type ToFhir, type ToOpenEhr } from "./types.ts";
import { toOpenEhrSlice } from "./toopenehr/mod.ts";
import { type FhirModelEx, loadFhirModel, type LoadFhirModelOptions } from "@fhirconnect/fhir";
import {
  type CanonicalJson,
  compositionToFlat,
  flatToCanonical,
  isFlat,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import { runToFhir } from "./tofhir.ts";

let fhirModel: FhirModelEx | undefined;

/**
 * FHIR element tables load asynchronously, but `toFhir` is synchronous (frozen interface): call
 * this once with the resource types the programs create before using `toFhir`.
 */
export async function initEngine(opts: LoadFhirModelOptions = {}): Promise<void> {
  fhirModel = await loadFhirModel(opts);
}

/** WP7 vertical slice: value rules, manual blocks, composition slots (see docs/ENGINE-SLICE.md). */
export const toFhir: ToFhir = (composition, program, options) => {
  if (!Array.isArray(program?.rules)) {
    throw new Error("fc-not-implemented: toFhir needs a compiled program (CompiledProgram.rules)");
  }
  if (!fhirModel) {
    throw new Error("fc-engine-not-initialised: await initEngine({ resourceTypes }) first");
  }
  // FLAT is an edge format: expand it to canonical JSON first (D16).
  const input = isFlat(composition)
    ? flatToCanonical(
      composition as string | Record<string, unknown>,
      options?.template as OpenEhrTemplateIndex,
      { dialect: options?.flatDialect ?? defaultsFor(options?.profile).flatDialect },
    )
    : composition as CanonicalJson;
  return runToFhir(fhirModel, input, program, options);
};

/** WP8 vertical slice: plain fhir->openehr ELEMENT rules (see packages/engine/toopenehr). */
export const toOpenEhr: ToOpenEhr = (input, program, template, options) => {
  if (!Array.isArray(program?.rules)) {
    throw new Error(
      "fc-not-implemented: toOpenEhr needs a compiled program (CompiledProgram.rules)",
    );
  }
  const r = toOpenEhrSlice(input, program, template, options);
  if (!r.canonicalJson || r.composition === undefined) {
    const e = r.diagnostics.find((d) => d.severity === "error");
    throw new Error(`${e?.code ?? "fc-error"}: ${e?.message ?? "no composition"}`);
  }
  const defaults = defaultsFor(options?.profile);
  const out: ReturnType<ToOpenEhr> = {
    composition: r.composition,
    canonicalJson: r.canonicalJson,
    diagnostics: r.diagnostics,
  };
  if (options?.emitFlat) {
    out.flat = compositionToFlat(r.composition, template, {
      dialect: options.flatDialect ?? defaults.flatDialect,
    });
  }
  return out;
};
