import modelSchema from "./vendor/model-mapping.schema.json" with { type: "json" };
import contextSchema from "./vendor/contextual-mapping.schema.json" with { type: "json" };
import pin from "./vendor/PIN.json" with { type: "json" };
import { type SchemaViolation, validateSchema } from "./validate.ts";
import { buildSchemas, type SchemaProfile } from "./patch.ts";

export type { SchemaProfile, SchemaViolation };
export { validateSchema };

/** Upstream commit the vendored schemas are pinned to (D21). SHA-256 values are checked in tests. */
export const SCHEMA_PIN = pin;

const schemas = buildSchemas(modelSchema, contextSchema);

/** Validate a parsed mapping document against the schema of `profile`. `context` uses the context schema; every other kind the model schema. */
export function validateMappingDocument(
  profile: SchemaProfile,
  kind: "context" | "model",
  doc: unknown,
): SchemaViolation[] {
  return validateSchema(schemas[profile][kind], doc);
}

/** The schema object used for a profile (read-only; for tooling and tests). */
export const schemaFor = (profile: SchemaProfile, kind: "context" | "model"): unknown =>
  schemas[profile][kind];
