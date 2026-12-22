import { assertEquals, assertThrows } from "@std/assert";
import { defaultsFor, OPENFHIR_COMPAT, SPEC_DEFAULTS, toFhir, toOpenEhr } from "./mod.ts";
import type { EngineProfileDefaults } from "./types.ts";

/**
 * One row per D01–D30 option, named as in docs/NOTES.md §6. The value is the spec-profile
 * default; `compat` is the openfhir-compat value when it differs.
 */
const D_OPTIONS: {
  id: string;
  key: keyof EngineProfileDefaults;
  spec: unknown;
  compat: unknown;
}[] = [
  { id: "D01", key: "schema", spec: "source-patched", compat: "source-patched" },
  { id: "D02", key: "keywordCase", spec: "insensitive", compat: "insensitive" },
  { id: "D03", key: "resolution", spec: "strict", compat: "first-wins" },
  { id: "D04", key: "acceptSingularConditionKeys", spec: true, compat: true },
  { id: "D05", key: "acceptRootUnidirectional", spec: false, compat: true },
  { id: "D06", key: "extensionOrder", spec: "declaration", compat: "declaration" },
  { id: "D07", key: "caretSemantics", spec: "compile-time", compat: "compile-time" },
  {
    id: "D08",
    key: "dateTimeNormalisation",
    spec: { toFhir: "lexical", toOpenEhr: "lexical" },
    compat: { toFhir: "lexical", toOpenEhr: "lexical" },
  },
  { id: "D09", key: "proportionExtensions", spec: false, compat: true },
  { id: "D10", key: "legacyDefaults", spec: "none", compat: "openfhir" },
  { id: "D11", key: "strictness", spec: "fail", compat: "warn" },
  { id: "D12", key: "emitProvenance", spec: false, compat: true },
  { id: "D13", key: "idStrategy", spec: "deterministic", compat: "deterministic" },
  { id: "D14", key: "occurrences", spec: "each", compat: "each" },
  { id: "D15", key: "inferImpliedType", spec: true, compat: true },
  { id: "D16", key: "flatDialect", spec: "ehrtslib", compat: "ehrbase" },
  { id: "D17", key: "grammar", spec: "1.0.0", compat: "legacy" },
  { id: "D18", key: "mappingCorpus", spec: "lib", compat: "openfhir-vendored" },
  { id: "D19", key: "fhirVersion", spec: "R4", compat: "R4" },
  { id: "D20", key: "manualMerge", spec: true, compat: true },
  { id: "D21", key: "reportSchemaPin", spec: true, compat: true },
  { id: "D22", key: "pathSyntax", spec: "strict", compat: "lenient" },
  { id: "D23", key: "appendPreservesAttributes", spec: true, compat: true },
  { id: "D24", key: "slotFailure", spec: "abort", compat: "subtree" },
  { id: "D25", key: "followedByIteration", spec: "per-parent", compat: "per-parent" },
  { id: "D26", key: "rejectLegacySyntax", spec: true, compat: false },
  {
    id: "D27",
    key: "codedText",
    spec: { userSelected: false, termMappingMatch: false },
    compat: { userSelected: false, termMappingMatch: false },
  },
  { id: "D29", key: "bundleSplit", spec: "profile", compat: "profile" },
  { id: "D30", key: "unknownContextParams", spec: "reject", compat: "ignore" },
];

Deno.test("spec profile defaults are the spec's (strict, deterministic ids, lexical dates)", () => {
  assertEquals(SPEC_DEFAULTS.profile, "spec");
  assertEquals(SPEC_DEFAULTS.strictness, "fail");
  assertEquals(SPEC_DEFAULTS.idStrategy, "deterministic");
  assertEquals(SPEC_DEFAULTS.dateTimeNormalisation, { toFhir: "lexical", toOpenEhr: "lexical" });
  assertEquals(SPEC_DEFAULTS.proportionExtensions, false);
});

Deno.test("every D01–D30 option exists on SPEC_DEFAULTS with its spec default", () => {
  const ids = [...D_OPTIONS.map((r) => r.id), "D28"];
  assertEquals(
    ids.sort(),
    Array.from({ length: 30 }, (_, i) => `D${String(i + 1).padStart(2, "0")}`),
  );
  // D28 is a per-conversion refusal (CodecCtx.intervalOf), not a global engine toggle.

  for (const row of D_OPTIONS) {
    assertEquals(
      SPEC_DEFAULTS[row.key],
      row.spec,
      `${row.id} SPEC_DEFAULTS.${row.key}`,
    );
    assertEquals(
      OPENFHIR_COMPAT[row.key],
      row.compat,
      `${row.id} OPENFHIR_COMPAT.${row.key}`,
    );
  }
  assertEquals(SPEC_DEFAULTS.profile, "spec");
  assertEquals(OPENFHIR_COMPAT.profile, "openfhir-compat");
  assertEquals(defaultsFor("spec"), SPEC_DEFAULTS);
  assertEquals(defaultsFor("openfhir-compat"), OPENFHIR_COMPAT);
  assertEquals(defaultsFor(), SPEC_DEFAULTS);
  // D35: skip only in openfhir-compat (measured: one Laborauftrag F1 up, no regressions). D36 pathAxis stays child in both.
  assertEquals(SPEC_DEFAULTS.missingTemplateNode, "keep");
  assertEquals(OPENFHIR_COMPAT.missingTemplateNode, "skip");
  // D32 / D71
  assertEquals(SPEC_DEFAULTS.inventCodingDisplay, "omit");
  assertEquals(OPENFHIR_COMPAT.inventCodingDisplay, "value");
  assertEquals(SPEC_DEFAULTS.snomedVersionUri, "keep");
  assertEquals(OPENFHIR_COMPAT.snomedVersionUri, "keep");
});

Deno.test("toFhir / toOpenEhr fail loudly without a compiled program", () => {
  assertThrows(() => toFhir({}, {} as never), Error, "fc-not-implemented");
  assertThrows(
    () => toOpenEhr({ resourceType: "X" }, {} as never, {} as never),
    Error,
    "fc-not-implemented",
  );
});

Deno.test("D67–D69 profile defaults", () => {
  assertEquals(SPEC_DEFAULTS.timingEventWhen, "leaf");
  assertEquals(SPEC_DEFAULTS.mappingCodeEmpty, "warn-optional");
  assertEquals(SPEC_DEFAULTS.repeatingSiblingIndex, "merge");
  assertEquals(OPENFHIR_COMPAT.timingEventWhen, "both");
  assertEquals(OPENFHIR_COMPAT.mappingCodeEmpty, "skip");
  assertEquals(OPENFHIR_COMPAT.repeatingSiblingIndex, "family-append");
});

Deno.test("D72–D79 profile defaults", () => {
  assertEquals(SPEC_DEFAULTS.ordinalQuantity, "refuse");
  assertEquals(SPEC_DEFAULTS.identifierIssuer, "lossy");
  assertEquals(SPEC_DEFAULTS.quantityUnitsSystem, "copy");
  assertEquals(SPEC_DEFAULTS.legacySetting, "none");
  assertEquals(SPEC_DEFAULTS.eventDefaults, "none");
  assertEquals(SPEC_DEFAULTS.emptyReferencedResource, "keep");
  assertEquals(SPEC_DEFAULTS.untypedChoiceReference, "error");
  assertEquals(SPEC_DEFAULTS.ingredientReferenceDepth, "full");
  assertEquals(OPENFHIR_COMPAT.ordinalQuantity, "pair");
  assertEquals(OPENFHIR_COMPAT.identifierIssuer, "as-system");
  assertEquals(OPENFHIR_COMPAT.quantityUnitsSystem, "copy");
  assertEquals(OPENFHIR_COMPAT.legacySetting, "other-care");
  assertEquals(OPENFHIR_COMPAT.eventDefaults, "actual");
  assertEquals(OPENFHIR_COMPAT.emptyReferencedResource, "prune");
  assertEquals(OPENFHIR_COMPAT.untypedChoiceReference, "auto");
  assertEquals(OPENFHIR_COMPAT.ingredientReferenceDepth, "shell");
});

Deno.test("D80–D87 profile defaults", () => {
  assertEquals(SPEC_DEFAULTS.historyTimingMode, "event");
  assertEquals(SPEC_DEFAULTS.historyTimingFields, "none");
  assertEquals(SPEC_DEFAULTS.documentBundle, "collection");
  assertEquals(SPEC_DEFAULTS.documentBundleMeta, "none");
  assertEquals(SPEC_DEFAULTS.ratioToFhir, "emit");
  assertEquals(SPEC_DEFAULTS.dosageDurationToFhir, "emit");
  assertEquals(SPEC_DEFAULTS.ipsOracleStub, "full");
  assertEquals(SPEC_DEFAULTS.historyTimingFrequency, "mapping-code");
  assertEquals(OPENFHIR_COMPAT.historyTimingMode, "event");
  assertEquals(OPENFHIR_COMPAT.historyTimingFields, "none");
  assertEquals(OPENFHIR_COMPAT.documentBundle, "document-composition");
  assertEquals(OPENFHIR_COMPAT.documentBundleMeta, "openfhir");
  assertEquals(OPENFHIR_COMPAT.ratioToFhir, "skip");
  assertEquals(OPENFHIR_COMPAT.dosageDurationToFhir, "omit");
  assertEquals(OPENFHIR_COMPAT.ipsOracleStub, "full");
  assertEquals(OPENFHIR_COMPAT.historyTimingFrequency, "mapping-code");
});

Deno.test("D88–D89 / D105–D107 IPS fidelity profile defaults", () => {
  assertEquals(SPEC_DEFAULTS.nameMismatchResolve, "none");
  assertEquals(SPEC_DEFAULTS.slotNameMismatch, "skip");
  assertEquals(SPEC_DEFAULTS.emptyReasonWithEntries, "always");
  assertEquals(SPEC_DEFAULTS.documentBundleTimestamp, "omit");
  assertEquals(SPEC_DEFAULTS.authorDisplay, "composer");
  assertEquals(OPENFHIR_COMPAT.nameMismatchResolve, "unique-suffix");
  assertEquals(OPENFHIR_COMPAT.slotNameMismatch, "skip");
  assertEquals(OPENFHIR_COMPAT.emptyReasonWithEntries, "always");
  assertEquals(OPENFHIR_COMPAT.documentBundleTimestamp, "stamp");
  assertEquals(OPENFHIR_COMPAT.authorDisplay, "composer");
});

Deno.test("D100–D104 narrative profile defaults", () => {
  assertEquals(SPEC_DEFAULTS.mappingCodeFhirStamp, "inherit");
  assertEquals(SPEC_DEFAULTS.narrativeEntryScope, "section");
  assertEquals(SPEC_DEFAULTS.narrativeDeviceColumn, "reference");
  assertEquals(SPEC_DEFAULTS.emptyNarrative, "omit");
  assertEquals(SPEC_DEFAULTS.narrativeXml, "strip");
  assertEquals(OPENFHIR_COMPAT.mappingCodeFhirStamp, "inherit");
  assertEquals(OPENFHIR_COMPAT.narrativeEntryScope, "section");
  assertEquals(OPENFHIR_COMPAT.narrativeDeviceColumn, "reference");
  assertEquals(OPENFHIR_COMPAT.emptyNarrative, "omit");
  assertEquals(OPENFHIR_COMPAT.narrativeXml, "strip");
});

Deno.test("D90 codeFromHl7ValueSet defaults to none (strict)", () => {
  assertEquals(SPEC_DEFAULTS.codeFromHl7ValueSet, "none");
  assertEquals(OPENFHIR_COMPAT.codeFromHl7ValueSet, "none");
});

Deno.test("D91 textWithoutDisplay code is opt-in; D92 mappingCodeEmpty covers toOpenEhr", () => {
  assertEquals(SPEC_DEFAULTS.textWithoutDisplay, "error");
  assertEquals(OPENFHIR_COMPAT.textWithoutDisplay, "skip");
  assertEquals(SPEC_DEFAULTS.mappingCodeEmpty, "warn-optional");
  assertEquals(OPENFHIR_COMPAT.mappingCodeEmpty, "skip");
});

Deno.test("D93–D96 bottom-context options", () => {
  assertEquals(SPEC_DEFAULTS.contextBundleMeta, "ignore");
  assertEquals(SPEC_DEFAULTS.proportionQuantity, "refuse");
  assertEquals(SPEC_DEFAULTS.partyIdentifiedIdentifier, "refuse");
  assertEquals(SPEC_DEFAULTS.eventEffective, "period-when-width");
  assertEquals(OPENFHIR_COMPAT.contextBundleMeta, "apply");
  assertEquals(OPENFHIR_COMPAT.proportionQuantity, "percent");
  assertEquals(OPENFHIR_COMPAT.partyIdentifiedIdentifier, "pair");
  assertEquals(OPENFHIR_COMPAT.eventEffective, "period-when-width");
});

Deno.test("D145–D149 issue #63 compat options", () => {
  assertEquals(SPEC_DEFAULTS.compositionSlotArchetype, "strict");
  assertEquals(SPEC_DEFAULTS.identifierAssignerFormat, "spec");
  assertEquals(SPEC_DEFAULTS.quantityUnitsDisplayName, "copy");
  assertEquals(SPEC_DEFAULTS.partyIdentifiedExternalRef, "spec");
  assertEquals(SPEC_DEFAULTS.instructionDefaults, "omit");
  assertEquals(OPENFHIR_COMPAT.compositionSlotArchetype, "root-fallback");
  assertEquals(OPENFHIR_COMPAT.identifierAssignerFormat, "openfhir");
  assertEquals(OPENFHIR_COMPAT.quantityUnitsDisplayName, "omit");
  assertEquals(OPENFHIR_COMPAT.partyIdentifiedExternalRef, "fallback");
  assertEquals(OPENFHIR_COMPAT.instructionDefaults, "openfhir");
});
