/**
 * `@fhirconnect/fhir/profile` sub-entry: StructureDefinition indexer & instance validator.
 * Kept separate from `@fhirconnect/fhir` runtime exports so core engine bundles stay lean.
 */
export {
  type FhirProfileBinding,
  type FhirProfileDiscriminator,
  type FhirProfileIndex,
  type FhirProfileNode,
  type FhirProfileType,
  indexStructureDefinition,
  type IndexStructureDefinitionOptions,
} from "./profile_index.ts";
export { validateAgainstProfile } from "./profile_validate.ts";
