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

// D37 person/pseudo/lab compile aborts cleared by fixture-patches D111–D114 (NOTES).
// A reintroduced `fc-compile-unresolved-name` should fail the golden harness loudly.

export const EXPECTED_SPEC_DIVERGENCES: readonly ExpectedSpecDivergence[] = [
  {
    id: "ESD-D39-code-terminology",
    dids: ["D39", "D120", "D121"],
    reason:
      "FHIR `code` → DV_CODED_TEXT needs mapping terminology (D120; no FHIR `code` table). openFHIR uses OPT ValueSet URI (template). D90 hl7-system optionally clears 43 HL7-bound jobs — not default.",
    match: (_job, error) => codeIs(error, "fc-datatype-missing-hint"),
  },
  {
    id: "ESD-D40-reference-party",
    dids: ["D40", "D122"],
    reason:
      "Bare FHIR Reference (no display/identifier; Bundle target absent) cannot become PARTY_IDENTIFIED under the spec (D122). openFHIR writes external_ref.",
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
    dids: ["D43", "D125"],
    reason:
      "Fractional Quantity into DV_COUNT is an error under the spec (D125 NEWS2). openFHIR skips.",
    match: (_job, error) =>
      codeIs(error, "fc-datatype-invalid") && /DV_COUNT needs an integer/i.test(error),
  },
  {
    id: "ESD-D44-concept-without-coding",
    dids: ["D44", "D123"],
    reason:
      "CodeableConcept without coding cannot become DV_CODED_TEXT under the spec (D123). openFHIR skips or falls back.",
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
    dids: ["D61", "D124"],
    reason:
      "Unresolved `link` Reference is an error under spec (D124; target absent from Bundle). openFHIR never executes link (D62).",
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
