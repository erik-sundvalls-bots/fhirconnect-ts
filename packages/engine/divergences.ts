/**
 * Options registry for documented divergences (NOTES §6).
 *
 * Each profile knob that corresponds to a D-id is listed once. Spec / compat
 * defaults are always read from `SPEC_DEFAULTS` / `OPENFHIR_COMPAT` so the
 * generated reference cannot drift from the live profiles.
 */
import { type EngineProfileDefaults, OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";

export interface DivergenceMeta {
  /** NOTES §6 id (e.g. D39). */
  id: string;
  /** `EngineOptions` / profile key. */
  option: keyof EngineProfileDefaults;
  /** Allowed values shown in the reference (stringified). */
  values: readonly string[];
  /** One-line rationale (neutral). */
  rationale: string;
}

export interface DivergenceRow extends DivergenceMeta {
  specDefault: string;
  compatValue: string;
}

/** Format a profile default for tables. */
export function formatOptionValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null || value === undefined) return String(value);
  return JSON.stringify(value);
}

/**
 * Registry of every profile option that is a named divergence.
 * Keep in the same order as `SPEC_DEFAULTS` (excluding `profile`).
 */
export const DIVERGENCE_REGISTRY: readonly DivergenceMeta[] = [
  {
    id: "D01",
    option: "schema",
    values: ["published", "source-patched", "strict"],
    rationale: "Which JSON Schema profile validates mapping files",
  },
  {
    id: "D02",
    option: "keywordCase",
    values: ["insensitive", "exact"],
    rationale: "Case folding of mapping keywords",
  },
  {
    id: "D03",
    option: "resolution",
    values: ["strict", "first-wins"],
    rationale:
      "Duplicate metadata.name resolution (openFHIR#181 rejects duplicate context upload; spec: FHIRconnect-spec#107)",
  },
  {
    id: "D04",
    option: "acceptSingularConditionKeys",
    values: ["true", "false"],
    rationale: "Singular fhirCondition / openehrCondition keys",
  },
  {
    id: "D05",
    option: "acceptRootUnidirectional",
    values: ["true", "false"],
    rationale: "Root-level unidirectional flag",
  },
  {
    id: "D06",
    option: "extensionOrder",
    values: ["declaration", "name"],
    rationale: "Order extensions are applied",
  },
  {
    id: "D07",
    option: "caretSemantics",
    values: ["compile-time", "runtime"],
    rationale: "Caret / parent path operators",
  },
  {
    id: "D08",
    option: "dateTimeNormalisation",
    values: ["lexical", "utc", "{toFhir,toOpenEhr}"],
    rationale: "Date/time lexical form vs UTC rewrite",
  },
  {
    id: "D09",
    option: "proportionExtensions",
    values: ["true", "false"],
    rationale: "Non-percent DV_PROPORTION FHIR extensions",
  },
  {
    id: "D10",
    option: "legacyDefaults",
    values: ["none", "openfhir"],
    rationale: "Invented composition defaults (territory, …); kept intentionally by openFHIR",
  },
  {
    id: "D11",
    option: "strictness",
    values: ["fail", "warn"],
    rationale: "Whether data-dropping diagnostics refuse the run",
  },
  {
    id: "D12",
    option: "emitProvenance",
    values: ["true", "false"],
    rationale: "Emit Provenance on conversion",
  },
  {
    id: "D13",
    option: "idStrategy",
    values: ["deterministic", "uuid", "none"],
    rationale:
      "How FHIR resource ids are minted (openFHIR develop@30e9efe: deterministic; spec: FHIRconnect-spec#94)",
  },
  {
    id: "D14",
    option: "occurrences",
    values: ["each", "first"],
    rationale: "Multiple start-archetype occurrences",
  },
  {
    id: "D15",
    option: "inferImpliedType",
    values: ["true", "false"],
    rationale: "Infer omitted canonical-JSON _type",
  },
  {
    id: "D16",
    option: "flatDialect",
    values: ["ehrtslib", "ehrbase"],
    rationale: "FLAT path naming dialect",
  },
  {
    id: "D17",
    option: "grammar",
    values: ["1.0.0", "legacy"],
    rationale: "Accepted mapping grammar versions",
  },
  {
    id: "D18",
    option: "mappingCorpus",
    values: ["lib", "openfhir-vendored"],
    rationale: "Which mapping corpus a run is compared against",
  },
  {
    id: "D19",
    option: "fhirVersion",
    values: ["R4", "R4B", "R5"],
    rationale: "FHIR version tables",
  },
  {
    id: "D20",
    option: "manualMerge",
    values: ["true", "false"],
    rationale: "Merge several paths inside one manual block",
  },
  {
    id: "D21",
    option: "reportSchemaPin",
    values: ["true", "false"],
    rationale: "Name the pinned schema commit in diagnostics",
  },
  {
    id: "D22",
    option: "pathSyntax",
    values: ["strict", "lenient"],
    rationale: "Malformed openEHR path syntax",
  },
  {
    id: "D23",
    option: "appendPreservesAttributes",
    values: ["true", "false"],
    rationale: "append extensions keep base attributes",
  },
  {
    id: "D24",
    option: "slotFailure",
    values: ["abort", "subtree"],
    rationale: "Failure inside a slotted child",
  },
  {
    id: "D25",
    option: "followedByIteration",
    values: ["per-parent"],
    rationale: "followedBy fan-out keying",
  },
  {
    id: "D26",
    option: "rejectLegacySyntax",
    values: ["true", "false"],
    rationale: "Reject pre-1.0 legacy keys",
  },
  {
    id: "D27",
    option: "codedText",
    values: ["{userSelected,termMappingMatch}"],
    rationale: "Carry Coding.userSelected / TERM_MAPPING.match",
  },
  {
    id: "D29",
    option: "bundleSplit",
    values: ["profile"],
    rationale: "Split Bundle entries by meta.profile",
  },
  {
    id: "D30",
    option: "unknownContextParams",
    values: ["reject", "ignore"],
    rationale: "Unknown REST context parameters (kept intentionally by openFHIR)",
  },
  {
    id: "D31",
    option: "tolerantComments",
    values: ["true", "false"],
    rationale: "Tolerate YAML value#comment",
  },
  {
    id: "D37",
    option: "unresolvedName",
    values: ["error", "skip"],
    rationale:
      "Context lists a mapping name not in the set (openFHIR#178 still skips with warning; spec: FHIRconnect-spec#108)",
  },
  {
    id: "D35",
    option: "missingTemplateNode",
    values: ["keep", "skip"],
    rationale: "Rules whose openEHR path is not in the OPT (openFHIR#183 still skips with warning)",
  },
  {
    id: "D41",
    option: "contextResolution",
    values: ["name", "templateId"],
    rationale:
      "Which context wins when names collide (openFHIR still selects by templateId; spec: FHIRconnect-spec#107)",
  },
  {
    id: "D38",
    option: "textWithoutDisplay",
    values: ["error", "skip", "code"],
    rationale: "Coding without display into DV_TEXT",
  },
  {
    id: "D39",
    option: "codeTerminology",
    values: ["mapping", "template"],
    rationale: "Terminology id for FHIR code → DV_CODED_TEXT",
  },
  {
    id: "D90",
    option: "codeFromHl7ValueSet",
    values: ["none", "hl7-system"],
    rationale: "Derive HL7 CodeSystem from ValueSet/$expand OPT nodes",
  },
  {
    id: "D93",
    option: "contextBundleMeta",
    values: ["ignore", "apply"],
    rationale: "Context profile._bundleMetadata stamps Bundle type/identifier/timestamp",
  },
  {
    id: "D94",
    option: "proportionQuantity",
    values: ["refuse", "percent"],
    rationale: "Percent Quantity into DV_PROPORTION",
  },
  {
    id: "D95",
    option: "partyIdentifiedIdentifier",
    values: ["refuse", "pair"],
    rationale: "PARTY_IDENTIFIED paired with Identifier",
  },
  {
    id: "D96",
    option: "eventEffective",
    values: ["period-when-width", "point-first"],
    rationale: "Abstract EVENT with width into effective[x]",
  },
  {
    id: "D40",
    option: "referenceParty",
    values: ["name", "externalRef"],
    rationale: "Bare Reference → PARTY_IDENTIFIED",
  },
  {
    id: "D42",
    option: "codeTerminologyFallback",
    values: ["error", "local"],
    rationale: "Fallback when no terminology id is known",
  },
  {
    id: "D43",
    option: "nonIntegerCount",
    values: ["error", "skip"],
    rationale: "Fractional Quantity into DV_COUNT",
  },
  {
    id: "D44",
    option: "conceptWithoutCoding",
    values: ["error", "text"],
    rationale: "CodeableConcept without coding on a coded slot",
  },
  {
    id: "D45",
    option: "siblingCoding",
    values: ["ignore", "sibling"],
    rationale: "coding.code alone: read sibling system/text",
  },
  {
    id: "D60",
    option: "unknownMappingCode",
    values: ["error", "warn"],
    rationale: "Unregistered or failed mappingCode",
  },
  {
    id: "D61",
    option: "unresolvedLink",
    values: ["error", "warn"],
    rationale: "link Reference not found in the Bundle",
  },
  {
    id: "D62",
    option: "linkRules",
    values: ["map", "ignore"],
    rationale: "Whether link rules are executed",
  },
  {
    id: "D63",
    option: "uniqueSplit",
    values: ["group", "ignore"],
    rationale: "HierarchyMappings unique / event splits",
  },
  {
    id: "D70",
    option: "terminologyIdFormat",
    values: ["compact", "spaced"],
    rationale:
      "Coding.version joined into TERMINOLOGY_ID (openFHIR develop@30e9efe: compact; pass spaced for <= 3.0.x)",
  },
  {
    id: "D64",
    option: "narrativeStyle",
    values: ["minimal", "hapi-table"],
    rationale: "generateNarrative HTML style",
  },
  {
    id: "D65",
    option: "narrativeFailure",
    values: ["error", "skip"],
    rationale: "When narrative generation throws",
  },
  {
    id: "D100",
    option: "mappingCodeFhirStamp",
    values: ["inherit"],
    rationale: "Parent fhirCondition stamps on mappingCode writes",
  },
  {
    id: "D101",
    option: "narrativeEntryScope",
    values: ["section"],
    rationale: "generateNarrative(entry) resolution scope",
  },
  {
    id: "D102",
    option: "narrativeDeviceColumn",
    values: ["reference"],
    rationale: "Device column in narrative tables",
  },
  {
    id: "D103",
    option: "emptyNarrative",
    values: ["omit"],
    rationale: "Empty resource list for narrative",
  },
  {
    id: "D104",
    option: "narrativeXml",
    values: ["strip", "keep"],
    rationale: "Illegal XML 1.0 characters in narrative",
  },
  {
    id: "D66",
    option: "dosageRateUnits",
    values: ["any", "kds"],
    rationale:
      "Allowed rate units for ratio_to_dosage (openFHIR develop@30e9efe: template-driven + UCUM; pass kds for <= 3.0.x)",
  },
  {
    id: "D71",
    option: "snomedVersionUri",
    values: ["keep", "date"],
    rationale:
      "SNOMED edition URI → TERMINOLOGY_ID (openFHIR develop@30e9efe: keep; pass date for <= 3.0.x)",
  },
  {
    id: "D32",
    option: "inventCodingDisplay",
    values: ["omit", "value"],
    rationale:
      "Invent Coding.display from DV_CODED_TEXT.value (kept intentionally by openFHIR; spec: FHIRconnect-spec#69)",
  },
  {
    id: "D67",
    option: "timingEventWhen",
    values: ["leaf", "both"],
    rationale: "EventTiming on Timing.repeat.when",
  },
  {
    id: "D68",
    option: "mappingCodeEmpty",
    values: ["warn-optional", "error", "skip"],
    rationale: "mappingCode handler returned empty (warn+skip optional targets, error 1..1)",
  },
  {
    id: "D69",
    option: "repeatingSiblingIndex",
    values: ["merge", "family-append"],
    rationale: "Sibling rules on the same repeating FHIR element",
  },
  {
    id: "D72",
    option: "ordinalQuantity",
    values: ["refuse", "pair"],
    rationale: "DV_ORDINAL ↔ Quantity pairing",
  },
  {
    id: "D73",
    option: "identifierIssuer",
    values: ["lossy", "as-system"],
    rationale: "DV_IDENTIFIER.issuer ↔ Identifier.system (kept intentionally by openFHIR)",
  },
  {
    id: "D74",
    option: "quantityUnitsSystem",
    values: ["copy", "omit"],
    rationale:
      "Quantity.system → DV_QUANTITY.units_system (openFHIR develop@30e9efe: copy; pass omit for <= 3.0.x; spec: FHIRconnect-spec#72)",
  },
  {
    id: "D75",
    option: "legacySetting",
    values: ["none", "other-care"],
    rationale: "Invent composition context.setting (kept intentionally by openFHIR)",
  },
  {
    id: "D76",
    option: "eventDefaults",
    values: ["none", "actual"],
    rationale: "Invent EVENT.math_function = actual (kept intentionally by openFHIR)",
  },
  {
    id: "D77",
    option: "emptyReferencedResource",
    values: ["keep", "prune"],
    rationale: "Drop meta-only referenced Bundle entries",
  },
  {
    id: "D78",
    option: "untypedChoiceReference",
    values: ["error", "auto"],
    rationale: "Reference into an untyped choice element",
  },
  {
    id: "D79",
    option: "ingredientReferenceDepth",
    values: ["full", "shell"],
    rationale: "Recursive medication ingredient references",
  },
  {
    id: "D80",
    option: "historyTimingMode",
    values: ["event"],
    rationale: "HISTORY ↔ Timing whole-object mode",
  },
  {
    id: "D81",
    option: "historyTimingFields",
    values: ["none", "period-duration"],
    rationale: "HISTORY ↔ Timing beyond event[]",
  },
  {
    id: "D82",
    option: "documentBundle",
    values: ["collection", "document-composition"],
    rationale: "Bundle.type for document compositions",
  },
  {
    id: "D83",
    option: "documentBundleMeta",
    values: ["none", "openfhir"],
    rationale: "Invent document Bundle.identifier",
  },
  {
    id: "D84",
    option: "ratioToFhir",
    values: ["emit", "skip"],
    rationale: "ratio_to_dosage toFhir emission",
  },
  {
    id: "D85",
    option: "dosageDurationToFhir",
    values: ["emit", "omit"],
    rationale: "dosage duration toFhir emission",
  },
  {
    id: "D86",
    option: "ipsOracleStub",
    values: ["full"],
    rationale: "IPS/EPS stub-oracle awareness (documentation)",
  },
  {
    id: "D87",
    option: "historyTimingFrequency",
    values: ["mapping-code"],
    rationale: "Where Timing.repeat.frequency lives",
  },
  {
    id: "D88",
    option: "nameMismatchResolve",
    values: ["none", "unique-suffix"],
    rationale: "Resolve openEHR name/value mismatches",
  },
  {
    id: "D89",
    option: "slotNameMismatch",
    values: ["skip", "fan-out"],
    rationale: "Slots under a residual name-mismatch",
  },
  {
    id: "D105",
    option: "emptyReasonWithEntries",
    values: ["always", "entries-block"],
    rationale: "section.emptyReason when entries exist",
  },
  {
    id: "D106",
    option: "documentBundleTimestamp",
    values: ["omit", "stamp"],
    rationale: "Document Bundle.timestamp under D83",
  },
  {
    id: "D107",
    option: "authorDisplay",
    values: ["composer", "openfhir-literal"],
    rationale: "Composition.author.display vs composer",
  },
  {
    id: "D97",
    option: "referenceFanOut",
    values: ["occurrence", "merge"],
    rationale: "Several referenced resources under one openEHR path: own occurrence or merged",
  },
  {
    id: "D98",
    option: "textNodeCoding",
    values: ["mappings", "coded"],
    rationale: "Coding into a DV_TEXT node: term mappings or DV_CODED_TEXT subtype",
  },
  {
    id: "D99",
    option: "asOnCollection",
    values: ["error", "filter"],
    rationale: "FHIRPath as(T) on a repeating element: singleton error or per-item filter",
  },
  {
    id: "D34",
    option: "definingCodePreferredTerm",
    values: ["display", "omit"],
    rationale:
      "defining_code.preferred_term from Coding.display (openFHIR develop@30e9efe: display; pass omit for <= 3.0.x)",
  },
  {
    id: "D140",
    option: "dateOnlyDateTime",
    values: ["keep", "midnight"],
    rationale: "FHIR date written to DV_DATE_TIME",
  },
  {
    id: "D141",
    option: "parentValue",
    values: ["map", "skip"],
    rationale: "Value of an ELEMENT selected by a followedBy parent",
  },
  {
    id: "D143",
    option: "openehrRubric",
    values: ["mapping", "terminology"],
    rationale: "Value of a DV_CODED_TEXT in the openehr terminology",
  },
  {
    id: "D144",
    option: "defaultStartTime",
    values: ["omit", "now"],
    rationale:
      "EVENT_CONTEXT.start_time when no mapping writes it (kept intentionally by openFHIR)",
  },
  {
    id: "D145",
    option: "compositionSlotArchetype",
    values: ["strict", "root-fallback"],
    rationale: "COMPOSITION slotArchetype at / when archetype id misses template root",
  },
  {
    id: "D146",
    option: "identifierAssignerFormat",
    values: ["spec", "openfhir"],
    rationale: "DV_IDENTIFIER.assigner <-> Reference(Organization) Identifier+display",
  },
  {
    id: "D147",
    option: "quantityUnitsDisplayName",
    values: ["copy", "omit"],
    rationale:
      "Quantity.unit -> DV_QUANTITY.units_display_name (kept intentionally by openFHIR; spec: FHIRconnect-spec#72)",
  },
  {
    id: "D148",
    option: "partyIdentifiedExternalRef",
    values: ["spec", "fallback"],
    rationale: "PARTY_IDENTIFIED.external_ref.id fallback when identifiers[0].id is absent",
  },
  {
    id: "D149",
    option: "instructionDefaults",
    values: ["omit", "openfhir"],
    rationale: "Placeholder defaults on unmapped INSTRUCTION narrative/timing/action_archetype_id",
  },
  {
    id: "D150",
    option: "quantityPrecision",
    values: ["omit", "lexical"],
    rationale: "Derive DV_QUANTITY.precision from lexical FHIR Quantity decimal digits",
  },
] as const;

/** Live catalogue: registry rows filled with current profile defaults. */
export function divergenceCatalog(): DivergenceRow[] {
  return DIVERGENCE_REGISTRY.map((row) => ({
    ...row,
    specDefault: formatOptionValue(SPEC_DEFAULTS[row.option]),
    compatValue: formatOptionValue(OPENFHIR_COMPAT[row.option]),
  }));
}

/** Markdown body for docs/divergences.md (no leading title fence). */
export function renderDivergencesMarkdown(rows: DivergenceRow[] = divergenceCatalog()): string {
  const lines: string[] = [
    "# Divergence reference",
    "",
    "Generated from the engine options registry (`packages/engine/divergences.ts`) and the live",
    "`SPEC_DEFAULTS` / `OPENFHIR_COMPAT` profiles. Do not edit by hand — run",
    "`deno task divergences` (CI checks that this file stays in sync).",
    "",
    "Each row is a named place where the published mapping grammar is silent, ambiguous, or where",
    "engines commonly differ. The **spec** column is the library default; **compat** is the",
    "`openfhir-compat` profile targeting `openFHIR/openfhir` `develop@30e9efe` (3.1.0-SNAPSHOT).",
    "Released openFHIR (<= 3.0.x) still behaves the old way on D13/D34/D66/D70/D71/D74 — pass the",
    "previous option values explicitly (`idStrategy: 'uuid'`, `definingCodePreferredTerm: 'omit'`,",
    "`dosageRateUnits: 'kds'`, `terminologyIdFormat: 'spaced'`, `snomedVersionUri: 'date'`,",
    "`quantityUnitsSystem: 'omit'`) to target released openFHIR.",
    "",
    "| Id | Option | Values | Spec default | Compat | Rationale |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of rows) {
    const values = r.values.map((v) => `\`${v}\``).join(", ");
    const esc = (s: string) => s.replace(/\|/g, "\\|");
    lines.push(
      `| ${r.id} | \`${r.option}\` | ${values} | \`${esc(r.specDefault)}\` | \`${
        esc(r.compatValue)
      }\` | ${esc(r.rationale)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
