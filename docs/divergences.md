# Divergence reference

Generated from the engine options registry (`packages/engine/divergences.ts`) and the live
`SPEC_DEFAULTS` / `OPENFHIR_COMPAT` profiles. Do not edit by hand — run
`deno task divergences` (CI checks that this file stays in sync).

Each row is a named place where the published mapping grammar is silent, ambiguous, or where
engines commonly differ. The **spec** column is the library default; **compat** is the
`openfhir-compat` profile targeting `openFHIR/openfhir` `develop@30e9efe` (3.1.0-SNAPSHOT).
Released openFHIR (<= 3.0.x) still behaves the old way on D13/D34/D66/D70/D71/D74 — pass the
previous option values explicitly (`idStrategy: 'uuid'`, `definingCodePreferredTerm: 'omit'`,
`dosageRateUnits: 'kds'`, `terminologyIdFormat: 'spaced'`, `snomedVersionUri: 'date'`,
`quantityUnitsSystem: 'omit'`) to target released openFHIR.

| Id | Option | Values | Spec default | Compat | Rationale |
| --- | --- | --- | --- | --- | --- |
| D01 | `schema` | `published`, `source-patched`, `strict` | `source-patched` | `source-patched` | Which JSON Schema profile validates mapping files |
| D02 | `keywordCase` | `insensitive`, `exact` | `insensitive` | `insensitive` | Case folding of mapping keywords |
| D03 | `resolution` | `strict`, `first-wins` | `strict` | `first-wins` | Duplicate metadata.name resolution (openFHIR#181 rejects duplicate context upload; spec: FHIRconnect-spec#107) |
| D04 | `acceptSingularConditionKeys` | `true`, `false` | `true` | `true` | Singular fhirCondition / openehrCondition keys |
| D05 | `acceptRootUnidirectional` | `true`, `false` | `false` | `true` | Root-level unidirectional flag |
| D06 | `extensionOrder` | `declaration`, `name` | `declaration` | `declaration` | Order extensions are applied |
| D07 | `caretSemantics` | `compile-time`, `runtime` | `compile-time` | `compile-time` | Caret / parent path operators |
| D08 | `dateTimeNormalisation` | `lexical`, `utc`, `{toFhir,toOpenEhr}` | `{"toFhir":"lexical","toOpenEhr":"lexical"}` | `{"toFhir":"lexical","toOpenEhr":"lexical"}` | Date/time lexical form vs UTC rewrite |
| D09 | `proportionExtensions` | `true`, `false` | `false` | `true` | Non-percent DV_PROPORTION FHIR extensions |
| D10 | `legacyDefaults` | `none`, `openfhir` | `none` | `openfhir` | Invented composition defaults (territory, …); kept intentionally by openFHIR |
| D11 | `strictness` | `fail`, `warn` | `fail` | `warn` | Whether data-dropping diagnostics refuse the run |
| D12 | `emitProvenance` | `true`, `false` | `false` | `true` | Emit Provenance on conversion |
| D13 | `idStrategy` | `deterministic`, `uuid`, `none` | `deterministic` | `deterministic` | How FHIR resource ids are minted (openFHIR develop@30e9efe: deterministic; spec: FHIRconnect-spec#94) |
| D14 | `occurrences` | `each`, `first` | `each` | `each` | Multiple start-archetype occurrences |
| D15 | `inferImpliedType` | `true`, `false` | `true` | `true` | Infer omitted canonical-JSON _type |
| D16 | `flatDialect` | `ehrtslib`, `ehrbase` | `ehrtslib` | `ehrbase` | FLAT path naming dialect |
| D17 | `grammar` | `1.0.0`, `legacy` | `1.0.0` | `legacy` | Accepted mapping grammar versions |
| D18 | `mappingCorpus` | `lib`, `openfhir-vendored` | `lib` | `openfhir-vendored` | Which mapping corpus a run is compared against |
| D19 | `fhirVersion` | `R4`, `R4B`, `R5` | `R4` | `R4` | FHIR version tables |
| D20 | `manualMerge` | `true`, `false` | `true` | `true` | Merge several paths inside one manual block |
| D21 | `reportSchemaPin` | `true`, `false` | `true` | `true` | Name the pinned schema commit in diagnostics |
| D22 | `pathSyntax` | `strict`, `lenient` | `strict` | `lenient` | Malformed openEHR path syntax |
| D23 | `appendPreservesAttributes` | `true`, `false` | `true` | `true` | append extensions keep base attributes |
| D24 | `slotFailure` | `abort`, `subtree` | `abort` | `subtree` | Failure inside a slotted child |
| D25 | `followedByIteration` | `per-parent` | `per-parent` | `per-parent` | followedBy fan-out keying |
| D26 | `rejectLegacySyntax` | `true`, `false` | `true` | `false` | Reject pre-1.0 legacy keys |
| D27 | `codedText` | `{userSelected,termMappingMatch}` | `{"userSelected":false,"termMappingMatch":false}` | `{"userSelected":false,"termMappingMatch":false}` | Carry Coding.userSelected / TERM_MAPPING.match |
| D29 | `bundleSplit` | `profile` | `profile` | `profile` | Split Bundle entries by meta.profile |
| D30 | `unknownContextParams` | `reject`, `ignore` | `reject` | `ignore` | Unknown REST context parameters (kept intentionally by openFHIR) |
| D31 | `tolerantComments` | `true`, `false` | `true` | `true` | Tolerate YAML value#comment |
| D37 | `unresolvedName` | `error`, `skip` | `error` | `skip` | Context lists a mapping name not in the set (openFHIR#178 still skips with warning; spec: FHIRconnect-spec#108) |
| D35 | `missingTemplateNode` | `keep`, `skip` | `keep` | `skip` | Rules whose openEHR path is not in the OPT (openFHIR#183 still skips with warning) |
| D41 | `contextResolution` | `name`, `templateId` | `name` | `templateId` | Which context wins when names collide (openFHIR still selects by templateId; spec: FHIRconnect-spec#107) |
| D38 | `textWithoutDisplay` | `error`, `skip`, `code` | `error` | `skip` | Coding without display into DV_TEXT |
| D39 | `codeTerminology` | `mapping`, `template` | `mapping` | `template` | Terminology id for FHIR code → DV_CODED_TEXT |
| D90 | `codeFromHl7ValueSet` | `none`, `hl7-system` | `none` | `none` | Derive HL7 CodeSystem from ValueSet/$expand OPT nodes |
| D93 | `contextBundleMeta` | `ignore`, `apply` | `ignore` | `apply` | Context profile._bundleMetadata stamps Bundle type/identifier/timestamp |
| D94 | `proportionQuantity` | `refuse`, `percent` | `refuse` | `percent` | Percent Quantity into DV_PROPORTION |
| D95 | `partyIdentifiedIdentifier` | `refuse`, `pair` | `refuse` | `pair` | PARTY_IDENTIFIED paired with Identifier |
| D96 | `eventEffective` | `period-when-width`, `point-first` | `period-when-width` | `period-when-width` | Abstract EVENT with width into effective[x] |
| D40 | `referenceParty` | `name`, `externalRef` | `name` | `externalRef` | Bare Reference → PARTY_IDENTIFIED |
| D42 | `codeTerminologyFallback` | `error`, `local` | `error` | `local` | Fallback when no terminology id is known |
| D43 | `nonIntegerCount` | `error`, `skip` | `error` | `skip` | Fractional Quantity into DV_COUNT |
| D44 | `conceptWithoutCoding` | `error`, `text` | `error` | `text` | CodeableConcept without coding on a coded slot |
| D45 | `siblingCoding` | `ignore`, `sibling` | `ignore` | `sibling` | coding.code alone: read sibling system/text |
| D60 | `unknownMappingCode` | `error`, `warn` | `error` | `warn` | Unregistered or failed mappingCode |
| D61 | `unresolvedLink` | `error`, `warn` | `error` | `warn` | link Reference not found in the Bundle |
| D62 | `linkRules` | `map`, `ignore` | `map` | `ignore` | Whether link rules are executed |
| D63 | `uniqueSplit` | `group`, `ignore` | `group` | `ignore` | HierarchyMappings unique / event splits |
| D70 | `terminologyIdFormat` | `compact`, `spaced` | `compact` | `compact` | Coding.version joined into TERMINOLOGY_ID (openFHIR develop@30e9efe: compact; pass spaced for <= 3.0.x) |
| D64 | `narrativeStyle` | `minimal`, `hapi-table` | `minimal` | `hapi-table` | generateNarrative HTML style |
| D65 | `narrativeFailure` | `error`, `skip` | `error` | `skip` | When narrative generation throws |
| D100 | `mappingCodeFhirStamp` | `inherit` | `inherit` | `inherit` | Parent fhirCondition stamps on mappingCode writes |
| D101 | `narrativeEntryScope` | `section` | `section` | `section` | generateNarrative(entry) resolution scope |
| D102 | `narrativeDeviceColumn` | `reference` | `reference` | `reference` | Device column in narrative tables |
| D103 | `emptyNarrative` | `omit` | `omit` | `omit` | Empty resource list for narrative |
| D104 | `narrativeXml` | `strip`, `keep` | `strip` | `strip` | Illegal XML 1.0 characters in narrative |
| D66 | `dosageRateUnits` | `any`, `kds` | `any` | `any` | Allowed rate units for ratio_to_dosage (openFHIR develop@30e9efe: template-driven + UCUM; pass kds for <= 3.0.x) |
| D71 | `snomedVersionUri` | `keep`, `date` | `keep` | `keep` | SNOMED edition URI → TERMINOLOGY_ID (openFHIR develop@30e9efe: keep; pass date for <= 3.0.x) |
| D32 | `inventCodingDisplay` | `omit`, `value` | `omit` | `value` | Invent Coding.display from DV_CODED_TEXT.value (kept intentionally by openFHIR; spec: FHIRconnect-spec#69) |
| D67 | `timingEventWhen` | `leaf`, `both` | `leaf` | `both` | EventTiming on Timing.repeat.when |
| D68 | `mappingCodeEmpty` | `warn-optional`, `error`, `skip` | `warn-optional` | `skip` | mappingCode handler returned empty (warn+skip optional targets, error 1..1) |
| D69 | `repeatingSiblingIndex` | `merge`, `family-append` | `merge` | `family-append` | Sibling rules on the same repeating FHIR element |
| D72 | `ordinalQuantity` | `refuse`, `pair` | `refuse` | `pair` | DV_ORDINAL ↔ Quantity pairing |
| D73 | `identifierIssuer` | `lossy`, `as-system` | `lossy` | `as-system` | DV_IDENTIFIER.issuer ↔ Identifier.system (kept intentionally by openFHIR) |
| D74 | `quantityUnitsSystem` | `copy`, `omit` | `copy` | `copy` | Quantity.system → DV_QUANTITY.units_system (openFHIR develop@30e9efe: copy; pass omit for <= 3.0.x; spec: FHIRconnect-spec#72) |
| D75 | `legacySetting` | `none`, `other-care` | `none` | `other-care` | Invent composition context.setting (kept intentionally by openFHIR) |
| D76 | `eventDefaults` | `none`, `actual` | `none` | `actual` | Invent EVENT.math_function = actual (kept intentionally by openFHIR) |
| D77 | `emptyReferencedResource` | `keep`, `prune` | `keep` | `prune` | Drop meta-only referenced Bundle entries |
| D78 | `untypedChoiceReference` | `error`, `auto` | `error` | `auto` | Reference into an untyped choice element |
| D79 | `ingredientReferenceDepth` | `full`, `shell` | `full` | `shell` | Recursive medication ingredient references |
| D80 | `historyTimingMode` | `event` | `event` | `event` | HISTORY ↔ Timing whole-object mode |
| D81 | `historyTimingFields` | `none`, `period-duration` | `none` | `none` | HISTORY ↔ Timing beyond event[] |
| D82 | `documentBundle` | `collection`, `document-composition` | `collection` | `document-composition` | Bundle.type for document compositions |
| D83 | `documentBundleMeta` | `none`, `openfhir` | `none` | `openfhir` | Invent document Bundle.identifier |
| D84 | `ratioToFhir` | `emit`, `skip` | `emit` | `skip` | ratio_to_dosage toFhir emission |
| D85 | `dosageDurationToFhir` | `emit`, `omit` | `emit` | `omit` | dosage duration toFhir emission |
| D86 | `ipsOracleStub` | `full` | `full` | `full` | IPS/EPS stub-oracle awareness (documentation) |
| D87 | `historyTimingFrequency` | `mapping-code` | `mapping-code` | `mapping-code` | Where Timing.repeat.frequency lives |
| D88 | `nameMismatchResolve` | `none`, `unique-suffix` | `none` | `unique-suffix` | Resolve openEHR name/value mismatches |
| D89 | `slotNameMismatch` | `skip`, `fan-out` | `skip` | `skip` | Slots under a residual name-mismatch |
| D105 | `emptyReasonWithEntries` | `always`, `entries-block` | `always` | `always` | section.emptyReason when entries exist |
| D106 | `documentBundleTimestamp` | `omit`, `stamp` | `omit` | `stamp` | Document Bundle.timestamp under D83 |
| D107 | `authorDisplay` | `composer`, `openfhir-literal` | `composer` | `composer` | Composition.author.display vs composer |
| D97 | `referenceFanOut` | `occurrence`, `merge` | `occurrence` | `merge` | Several referenced resources under one openEHR path: own occurrence or merged |
| D98 | `textNodeCoding` | `mappings`, `coded` | `mappings` | `coded` | Coding into a DV_TEXT node: term mappings or DV_CODED_TEXT subtype |
| D99 | `asOnCollection` | `error`, `filter` | `error` | `filter` | FHIRPath as(T) on a repeating element: singleton error or per-item filter |
| D34 | `definingCodePreferredTerm` | `display`, `omit` | `display` | `display` | defining_code.preferred_term from Coding.display (openFHIR develop@30e9efe: display; pass omit for <= 3.0.x) |
| D140 | `dateOnlyDateTime` | `keep`, `midnight` | `keep` | `midnight` | FHIR date written to DV_DATE_TIME |
| D141 | `parentValue` | `map`, `skip` | `map` | `map` | Value of an ELEMENT selected by a followedBy parent |
| D143 | `openehrRubric` | `mapping`, `terminology` | `mapping` | `terminology` | Value of a DV_CODED_TEXT in the openehr terminology |
| D144 | `defaultStartTime` | `omit`, `now` | `omit` | `now` | EVENT_CONTEXT.start_time when no mapping writes it (kept intentionally by openFHIR) |
| D145 | `compositionSlotArchetype` | `strict`, `root-fallback` | `strict` | `root-fallback` | COMPOSITION slotArchetype at / when archetype id misses template root |
| D146 | `identifierAssignerFormat` | `spec`, `openfhir` | `spec` | `openfhir` | DV_IDENTIFIER.assigner <-> Reference(Organization) Identifier+display |
| D147 | `quantityUnitsDisplayName` | `copy`, `omit` | `copy` | `omit` | Quantity.unit -> DV_QUANTITY.units_display_name (kept intentionally by openFHIR; spec: FHIRconnect-spec#72) |
| D148 | `partyIdentifiedExternalRef` | `spec`, `fallback` | `spec` | `fallback` | PARTY_IDENTIFIED.external_ref.id fallback when identifiers[0].id is absent |
| D149 | `instructionDefaults` | `omit`, `openfhir` | `omit` | `openfhir` | Placeholder defaults on unmapped INSTRUCTION narrative/timing/action_archetype_id |
| D150 | `quantityPrecision` | `omit`, `lexical` | `omit` | `omit` | Derive DV_QUANTITY.precision from lexical FHIR Quantity decimal digits |
