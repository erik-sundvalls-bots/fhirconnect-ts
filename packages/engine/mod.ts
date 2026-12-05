export type * from "./types.ts";
export { defaultsFor, OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";
import type { ToFhir, ToOpenEhr } from "./types.ts";

/** WP7 replaces this stub. */
export const toFhir: ToFhir = (_composition, _program, _options) => {
  throw new Error("fc-not-implemented: toFhir (WP7)");
};

/** WP8 replaces this stub. */
export const toOpenEhr: ToOpenEhr = (_input, _program, _template, _options) => {
  throw new Error("fc-not-implemented: toOpenEhr (WP8)");
};
