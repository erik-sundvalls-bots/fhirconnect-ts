/**
 * Expected `spec`-profile divergences vs the openFHIR oracle.
 *
 * These cases fail the golden replay under `spec` because fhirconnect-ts follows
 * the FHIRconnect / openEHR / FHIR specs (loud D37–D44 / D60–D61 diagnostics),
 * while the oracle succeeds via documented openFHIR quirks. D40 Bundle enrichment (spec demographics) removed most bare-Reference jobs; residual ESD-D40 is unresolvable. They stay reviewable
 * here so they do not inflate `failed` and do not hide real engine bugs.
 *
 * Match carefully: only intentional strictness, never silent skips of unknown errors.
 */
import type { BenchJob } from "./types.ts";

export interface ExpectedSpecDivergence {
  /** Stable review id (not a NOTES §6 D-id). */
  id: string;
  /** NOTES §6 rows that justify treating the case as expected. */
  dids: string[];
  /** Why the oracle differs / why spec is right to complain. */
  reason: string;
  /** True when this job+error pair is an expected divergence. */
  match: (
    job: Pick<BenchJob, "id" | "contextLabel" | "direction" | "corpus">,
    error: string,
  ) => boolean;
}

function codeIs(error: string, code: string): boolean {
  return error === code || error.startsWith(`${code}:`);
}

/** Contexts whose dangling mapping names are pinned under D37 (NOTES). */
const D37_CONTEXTS = [
  "person.context",
  "pseudo_person.context",
  // D110: eps-patient-summary removed — stale unused `SECTION.adhoc.v1_medication_summary` entry dropped
  "lab.context",
] as const;

export const EXPECTED_SPEC_DIVERGENCES: readonly ExpectedSpecDivergence[] = [
  {
    id: "ESD-D37-unresolved-name",
    dids: ["D37"],
    reason:
      "Mapping corpus dangling names (NOTES § Compile-name failures). Spec unresolvedName=error; openFHIR skips.",
    match: (job, error) =>
      codeIs(error, "fc-compile-unresolved-name") &&
      D37_CONTEXTS.some((c) => job.contextLabel.includes(c)),
  },
  {
    id: "ESD-D39-code-terminology",
    dids: ["D39"],
    reason:
      "FHIR `code` → DV_CODED_TEXT needs a terminology id from the mapping (spec). openFHIR invents one from the template value set (D39 template).",
    match: (_job, error) => codeIs(error, "fc-datatype-missing-hint"),
  },
  {
    id: "ESD-D40-reference-party",
    dids: ["D40"],
    reason:
      "Bare FHIR Reference (no display/identifier) cannot become PARTY_IDENTIFIED under the spec. openFHIR writes external_ref (D40 externalRef).",
    match: (_job, error) =>
      codeIs(error, "fc-datatype-unpairable") &&
      /neither display nor identifier|resolve `reference`/i.test(error),
  },
  {
    id: "ESD-D38-coding-without-display",
    dids: ["D38"],
    reason:
      "Coding → DV_TEXT requires display (DV_TEXT.adoc Coding table). openFHIR omits the leaf (D38 skip). D91 code is opt-in.",
    match: (_job, error) =>
      codeIs(error, "fc-datatype-invalid") && /Coding without `display`/i.test(error),
  },
  {
    id: "ESD-D43-non-integer-count",
    dids: ["D43"],
    reason: "Fractional Quantity into DV_COUNT is an error under the spec. openFHIR skips (D43).",
    match: (_job, error) =>
      codeIs(error, "fc-datatype-invalid") && /DV_COUNT needs an integer/i.test(error),
  },
  {
    id: "ESD-D44-concept-without-coding",
    dids: ["D44"],
    reason:
      "CodeableConcept without coding cannot become DV_CODED_TEXT under the spec. openFHIR skips or falls back (D44).",
    match: (_job, error) => codeIs(error, "fc-datatype-invalid") && /without coding/i.test(error),
  },
  {
    id: "ESD-D60-D68-mapping-code",
    dids: ["D60", "D68"],
    reason:
      "Empty dosage mappingCode (dosageDuration without Timing.duration) fails under spec (D60/D68/D92). openFHIR skips.",
    match: (job, error) =>
      codeIs(error, "fc-engine-mapping-code") &&
      job.contextLabel.toLowerCase().includes("medikationseintrag"),
  },
  {
    id: "ESD-D61-unresolved-link",
    dids: ["D61"],
    reason:
      "Unresolved `link` Reference is an error under spec (D61). openFHIR never executes link (D62 ignore).",
    match: (_job, error) => codeIs(error, "fc-engine-link"),
  },
];

/** First matching expected divergence for a failed job, if any. */
export function matchExpectedSpecDivergence(
  job: Pick<BenchJob, "id" | "contextLabel" | "direction" | "corpus">,
  error: string | undefined,
): ExpectedSpecDivergence | undefined {
  if (!error) return undefined;
  return EXPECTED_SPEC_DIVERGENCES.find((e) => e.match(job, error));
}
