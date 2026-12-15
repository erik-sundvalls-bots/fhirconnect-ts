export type * from "./types.ts";
export { dateTimeNormalisationFor, defaultsFor, OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";
export {
  DIVERGENCE_REGISTRY,
  divergenceCatalog,
  type DivergenceMeta,
  type DivergenceRow,
  formatOptionValue,
  renderDivergencesMarkdown,
} from "./divergences.ts";
export { initEngine, toFhir, toFhirAsync, toOpenEhr, toOpenEhrAsync } from "./api.ts";
export {
  buildProvenance,
  checkUnknownContextParams,
  handleToFhir,
  handleToOpenEhr,
  mergeContext,
  parseToFhirRequest,
  parseToOpenEhrRequest,
  TOFHIR_CONTEXT_FIELDS,
} from "./rest.ts";
export type {
  ParsedToFhirRequest,
  ParsedToOpenEhrRequest,
  RestDirection,
  RestHandlerDeps,
  RestQuery,
  RestResult,
  RestToFhirContext,
  ToFhirContextField,
} from "./rest.ts";
export { rulesForOutputPointer } from "./trace.ts";
export type { ConditionVerdict, RuleTraceEntry, TraceDirection, TraceOutcome } from "./trace.ts";
