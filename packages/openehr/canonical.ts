/**
 * Canonical JSON -> ehrtslib RM objects.
 *
 * Uses ehrtslib's `JsonConfigurableDeserializer` with `CANONICAL_JSON_DESERIALIZE_CONFIG` (strict):
 * an omitted `_type` is inferred from the declared RM attribute type, and an omitted `_type` on an
 * abstract slot (`PARTY_PROXY`, `DATA_VALUE`, `ITEM_STRUCTURE`, ...) is an error. Not
 * `JsonCanonicalDeserializer`, which requires `_type` everywhere (docs/NOTES.md section 7).
 *
 * Since ehrtslib v0.21 (#341), strict mode also allows an omitted `_type` on a concrete slot with
 * subtypes (e.g. `COMPOSITION.name`: `DV_TEXT`), matching openEHR ITS-JSON.
 */
import { serialization } from "ehrtslib";
import type { CanonicalJson } from "./types.ts";

// deno-lint-ignore no-explicit-any
export function deserializeCanonical<T = any>(input: string | CanonicalJson): T {
  const json = typeof input === "string" ? input : JSON.stringify(input);
  return new serialization.JsonConfigurableDeserializer(
    serialization.CANONICAL_JSON_DESERIALIZE_CONFIG,
  ).deserialize<T>(json);
}
