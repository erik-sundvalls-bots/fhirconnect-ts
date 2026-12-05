/**
 * openFHIR self-round-trip bar from docs/NOTES.md §3.3.
 * These numbers are only ever raised, never loosened.
 */
export interface OpenfhirRoundtripBar {
  nCompleted: number;
  nAttempted: number;
  meanRecall: number;
  medianRecall: number;
  meanPrecision: number;
  source: string;
}

export const OPENFHIR_ROUNDTRIP_BAR: OpenfhirRoundtripBar = {
  nCompleted: 165,
  nAttempted: 172,
  meanRecall: 0.903,
  medianRecall: 0.963,
  meanPrecision: 0.991,
  source: "docs/NOTES.md §3.3 (openFHIR vs itself, leaf values)",
};
