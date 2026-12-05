export type * from "./types.ts";
export { defaultsFor, OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";
import type { ToFhir, ToOpenEhr } from "./types.ts";
import { type FhirModelEx, loadFhirModel, type LoadFhirModelOptions } from "@fhirconnect/fhir";
import type { CanonicalJson } from "@fhirconnect/openehr";
import { runToFhir } from "./tofhir.ts";
export { miniCompile } from "./internal/mini_compile.ts";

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
  // Until WP2 lands, only programs from the internal `miniCompile` adapter carry a target resource type.
  if (!(program as unknown as { resourceType?: string })?.resourceType) {
    throw new Error(
      "fc-not-implemented: toFhir needs a compiled program (WP2 compiler not merged yet)",
    );
  }
  if (!fhirModel) {
    throw new Error("fc-engine-not-initialised: await initEngine({ resourceTypes }) first");
  }
  return runToFhir(fhirModel, composition as CanonicalJson, program, options);
};

/** WP8 replaces this stub. */
export const toOpenEhr: ToOpenEhr = (_input, _program, _template, _options) => {
  throw new Error("fc-not-implemented: toOpenEhr (WP8)");
};
