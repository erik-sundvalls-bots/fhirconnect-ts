export type SchemaProfile = "published" | "source-patched" | "strict";

// deno-lint-ignore no-explicit-any
type S = any;
const clone = <T>(x: T): T => structuredClone(x);

/**
 * Builds the three profiles from the vendored (pinned) schemas.
 * - `published`: the vendored schemas verbatim.
 * - `source-patched`: adds what the mapping library uses but the schema omits (D01): rule-level
 *   `link`, `mappingCode`, `participationsFunction`, `terminology`, and `mappings: null`.
 * - `strict`: source-patched plus `additionalProperties: false` on the document levels we know
 *   completely; unknown keys then fail validation.
 */
export function buildSchemas(model: S, context: S) {
  const patched = clone(model);
  const rule = patched.$defs.mapping.properties;
  rule.link = { type: ["object", "null"] };
  rule.mappingCode = { type: "string" };
  rule.participationsFunction = { type: "string" };
  rule.terminology = {};
  // Other FHIR releases are in scope (R4B/R5 builders, openFHIR STU3 tests).
  patched.properties.spec.properties.version.enum = ["STU3", "R4", "R4B", "R5"];
  patched.properties.mappings = { type: ["array", "null"], items: { $ref: "#/$defs/mapping" } };
  const patchedCtx = clone(context);
  patchedCtx.properties.spec.properties.version.enum = ["STU3", "R4", "R4B", "R5"];
  patchedCtx.properties.context.properties._query = {};

  const strict = clone(patched);
  strict.additionalProperties = false;
  strict.properties.spec.additionalProperties = false;
  strict.properties.spec.properties.openEhrConfig.properties.revision = { type: "string" };
  strict.properties.spec.properties.openEhrConfig.additionalProperties = false;
  strict.properties.spec.properties.fhirConfig.properties.resource = { type: "string" };
  strict.properties.spec.properties.fhirConfig.additionalProperties = false;
  strict.properties.metadata.additionalProperties = false;
  const strictCtx = clone(patchedCtx);
  strictCtx.additionalProperties = false;
  strictCtx.properties.spec.additionalProperties = false;
  strictCtx.properties.metadata.additionalProperties = false;
  strictCtx.properties.context.additionalProperties = false;
  return {
    "published": { model, context },
    "source-patched": { model: patched, context: patchedCtx },
    "strict": { model: strict, context: strictCtx },
  } as Record<SchemaProfile, { model: S; context: S }>;
}
