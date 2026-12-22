/**
 * FROZEN INTERFACE (WP0). Public API, matching ErikSundvall/ehrtslib#340.
 * Every divergence D01..D20 in docs/NOTES.md section 6 is a named option; defaults follow the spec.
 */
import type { Diagnostic, ParseOptions } from "@fhirconnect/model";
import type { CompiledProgram, CompileOptions } from "@fhirconnect/compile";
import type {
  CanonicalJson,
  CompositionDefaults,
  FlatOptions,
  OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import type { FhirBundle, FhirResource, IdStrategy } from "@fhirconnect/fhir";
import type { RuleTraceEntry } from "./trace.ts";

export type Profile = "spec" | "openfhir-compat";

/** D08 */
export type DateTimeNormalisation = "lexical" | "normalised";
/** D08: per-direction override. Omitted side falls back to `lexical`. */
export type DateTimeNormalisationByDirection = {
  toFhir?: DateTimeNormalisation;
  toOpenEhr?: DateTimeNormalisation;
};

export interface TerminologyCode {
  system?: string;
  code: string;
  display?: string;
}

export interface TerminologyResolveRequest {
  code: string;
  system?: string;
  valueSet?: string;
  dataPath?: string;
  direction: "toFhir" | "toOpenEhr";
}

export interface TerminologyResolved {
  system?: string;
  code?: string;
  display?: string;
}

export interface TerminologyHook {
  /** Resolve a terminology system / display (e.g. for D39 bare FHIR codes or local codes). */
  resolve?(
    req: TerminologyResolveRequest,
  ): TerminologyResolved | undefined | Promise<TerminologyResolved | undefined>;
  /** Validate a coded value against an expected ValueSet / referenceSet URI. */
  validate?(code: TerminologyCode, valueSet: string): boolean | Promise<boolean>;
  /** Translate a coded value into `targetSystem`. */
  translate?(
    code: TerminologyCode,
    targetSystem: string,
  ): TerminologyCode | undefined | Promise<TerminologyCode | undefined>;
}

/** Typed extension hooks (spec `mappingCode`, terminology lookups). */
export interface Hooks {
  mappingCode?: Record<string, (input: unknown, ctx: HookCtx) => unknown>;
  terminology?: TerminologyHook;
}

export interface HookCtx {
  direction: "toFhir" | "toOpenEhr";
  dataPath?: string;
}

/**
 * Public engine options. Every divergence D01–D30 in docs/NOTES.md §6 is a named field.
 * Defaults follow the spec (see `SPEC_DEFAULTS`); `openfhir-compat` flips documented
 * deviations so the engine can be compared to the openFHIR oracle (`OPENFHIR_COMPAT`).
 *
 * Parse/compile knobs already declared on `ParseOptions` / `CompileOptions` are inherited
 * and not re-declared here. This file was extended past the WP0 D01–D20 set to cover D21–D30.
 */
export interface EngineOptions extends CompileOptions, ParseOptions {
  /** `spec` = `SPEC_DEFAULTS`; `openfhir-compat` = `OPENFHIR_COMPAT`. */
  profile?: Profile;
  /** D11, spec Fail.adoc: `fail` (default) refuses on any data-dropping diagnostic. */
  strictness?: "fail" | "warn";
  /** D12 */
  emitProvenance?: boolean;
  /** D13 */
  idStrategy?: IdStrategy;
  /**
   * D08: lexical form vs UTC re-render. A string applies to both directions; an object
   * sets them independently. The current openFHIR oracle keeps offsets in both directions,
   * so both profiles default to `lexical`.
   */
  dateTimeNormalisation?: DateTimeNormalisation | DateTimeNormalisationByDirection;
  /** D09 */
  proportionExtensions?: boolean;
  /** D10 */
  compositionDefaults?: CompositionDefaults;
  /** D10: apply openFHIR's hard-coded composition defaults (e.g. territory `DE`). */
  legacyDefaults?: "none" | "openfhir";
  /** D14 */
  occurrences?: "each" | "first";
  /** D15: infer an omitted canonical-JSON `_type` where the RM attribute type is concrete. */
  inferImpliedType?: boolean;
  /**
   * D38 / D91 (toOpenEhr): a FHIR Coding without `display` written to a DV_TEXT, whose `value` is
   * mandatory. `error` (spec default): an error diagnostic — `DV_TEXT.adoc` Coding table only pairs
   * `display`→`value`. `skip` (openFHIR): the value is left out with a warning. `code` (D91): use
   * `Coding.code` as `value` by analogy with `DV_CODED_TEXT.adoc` (`code` when `display` empty).
   */
  textWithoutDisplay?: "error" | "skip" | "code";
  /**
   * D39 (toOpenEhr): where the terminology id of a FHIR `code` written to a DV_CODED_TEXT comes
   * from. `mapping` (spec default): only the mapping or a template value set that lists codes;
   * without one it is an error. `template` (openFHIR): the template's external value set
   * (`C_CODE_REFERENCE.referenceSetUri`, e.g. `ValueSet/$expand?url=...`) is the terminology id.
   */
  codeTerminology?: "mapping" | "template";
  /**
   * D90 (toOpenEhr): when a FHIR `code` has no mapping terminology and the OPT only has a
   * `C_CODE_REFERENCE` (`referenceSetUri` like `ValueSet/$expand?url=http://hl7.org/fhir/ValueSet/X`),
   * optionally derive the HL7 FHIR CodeSystem `http://hl7.org/fhir/X`. Spec is silent on bare
   * `code` → terminology (`DV_CODED_TEXT.adoc` / `CODE_PHRASE.adoc` only pair Coding.system).
   * `none` (spec default): leave D39/`fc-datatype-missing-hint`. `hl7-system`: use that CodeSystem.
   * Does not invent systems for non-HL7 ValueSets (MII, etc.).
   */
  codeFromHl7ValueSet?: "none" | "hl7-system";
  /**
   * D40 (toOpenEhr): a FHIR Reference written to a PARTY_IDENTIFIED. `name` (spec default): `display`
   * becomes `name`, `identifier` becomes `identifiers`; bare References are enriched from the
   * Bundle / contained target or `?identifier=` query (`demographics.adoc`) before that pairing.
   * A Reference that still has neither is an error (`fc-datatype-unpairable`).
   * `externalRef` (openFHIR): `reference` becomes `external_ref` (`PARTY_REF`, namespace/scheme
   * `N/A`), `display` and `identifier` are left out — Bundle enrichment is skipped.
   */
  referenceParty?: "name" | "externalRef";
  /**
   * D42 (toOpenEhr): a FHIR `code` for a DV_CODED_TEXT when no terminology id is known (not from the
   * mapping, the template, the value set reference or the sibling Coding). `error` (spec default):
   * `fc-datatype-missing-hint`. `local` (openFHIR): the terminology id is `local`.
   */
  codeTerminologyFallback?: "error" | "local";
  /**
   * D43 (toOpenEhr): a Quantity with a fractional value written to a DV_COUNT (RM: Integer).
   * `error` (spec default): `fc-datatype-invalid`. `skip` (openFHIR): the value is left out with a
   * warning `fc-datatype-skipped`.
   */
  nonIntegerCount?: "error" | "skip";
  /**
   * D44 (toOpenEhr): a CodeableConcept without `coding` for a DV_CODED_TEXT node. `error` (spec
   * default): `fc-datatype-invalid`, since `defining_code` is mandatory. `text`: written as a DV_TEXT
   * with `value = text` (the spec's CodeableConcept -> DV_TEXT mapping), with an info diagnostic.
   */
  conceptWithoutCoding?: "error" | "text";
  /**
   * D45 (toOpenEhr): a rule that maps only the `code` of a Coding (`...coding.code`) to a
   * DV_CODED_TEXT. `ignore` (spec default): the code alone has no terminology id (see D42). `sibling`
   * (openFHIR): the terminology id is the `system` of the same Coding and the DV_CODED_TEXT `value`
   * is the CodeableConcept's `text`, when it has one.
   */
  siblingCoding?: "ignore" | "sibling";
  /**
   * D60: an unregistered or failed `mappingCode`. `error` (spec default): error diagnostic.
   * `warn` (openFHIR): warning and skip the rule.
   */
  unknownMappingCode?: "error" | "warn";
  /**
   * D61: a `link` rule whose FHIR Reference cannot be resolved to a bundle entry. `error` (spec
   * default): error diagnostic `fc-engine-link`. `warn`: no LINK, warning `fc-engine-link-skipped`.
   */
  unresolvedLink?: "error" | "warn";
  /**
   * D62: `link` rules (spec Linked mappings). `map` (spec default): openEHR LINK <-> FHIR Reference.
   * `ignore` (openFHIR, which parses `link` but never executes it): the rule writes nothing, with an
   * info diagnostic `fc-engine-link-ignored`.
   */
  linkRules?: "map" | "ignore";
  /**
   * D63: HierarchyMappings `unique` / `openehr.create: event`. `group` (spec default): dosages (or
   * events) that differ on the named relative paths get their own EVENT (or resource). `ignore`
   * (openFHIR: the `unique` field is parsed but never read): one EVENT per start resource and one
   * resource per EVENT occurrence, as if `unique` were absent.
   */
  uniqueSplit?: "group" | "ignore";
  /**
   * D70 (toOpenEhr): how a Coding's `version` joins `system` in `TERMINOLOGY_ID.value`. `compact`
   * (spec default; the openEHR TERMINOLOGY_ID syntax): `name(version)`. `spaced` (openFHIR):
   * `name (version)`.
   */
  terminologyIdFormat?: "compact" | "spaced";
  /**
   * D64 (toFhir `generateNarrative`): how far to follow openFHIR's HAPI/Thymeleaf narrative HTML.
   * `minimal` (spec default): a small XHTML div with resource type + primary display text.
   * `hapi-table` (openFHIR): approximate the IPS section `hapiPropertyTable` markup without Thymeleaf.
   */
  narrativeStyle?: "minimal" | "hapi-table";
  /**
   * D65 (toFhir `generateNarrative`): when generation throws. `error` (spec default): the exception
   * propagates (fail loud). `skip` (openFHIR: catch and continue): warning `fc-engine-narrative`,
   * rule writes nothing. Empty resource lists are D103 (`emptyNarrative`), not this switch.
   */
  narrativeFailure?: "error" | "skip";
  /**
   * D100 (toFhir `mappingCode` writes): whether parent `fhirCondition` `where()` stamps apply.
   * `inherit` (spec default): restamp the write path so a section-slot narrative lands on the
   * owning `Composition.section`. `bare`: write at the bare relative path with the openEHR
   * occurrence only (previous bug: every `section.text` hit occurrence 0).
   */
  mappingCodeFhirStamp?: "inherit" | "bare";
  /**
   * D101 (toFhir `generateNarrative(entry, …)`): how `entry` references are resolved.
   * `section` (spec default): resolve `section.entry[].reference` against Bundle `fullUrl` / id,
   * scoped to the owning section. `bundle`: fall back to a whole-bundle profile scan when the
   * section has no resolvable entries (previous bug: Device table picked up unrelated Devices).
   */
  narrativeEntryScope?: "section" | "bundle";
  /**
   * D102 (toFhir `generateNarrative` hapi-table devices column): `DeviceUseStatement.device` is a
   * Reference. `reference` (spec default): resolve it, then prefer `Device.deviceName`, then
   * `Device.type`; only `DeviceUseStatement` rows. `codeable`: treat `device` as a CodeableConcept
   * (previous bug) and may include bare `Device` rows via the profile filter.
   */
  narrativeDeviceColumn?: "reference" | "codeable";
  /**
   * D103 (toFhir `generateNarrative` with `narrativeFailure: 'error'`): empty resource list.
   * `omit` (spec default): write nothing and push warning `fc-engine-narrative`. `placeholder`:
   * write `<h5>…</h5><p/>` with no diagnostic (previous behaviour).
   */
  emptyNarrative?: "omit" | "placeholder";
  /**
   * D104 (toFhir narrative XHTML): characters illegal in XML 1.0 (e.g. U+0001). `strip` (spec
   * default): drop them before entity-escaping. `keep`: only entity-escape `&<>"`.
   */
  narrativeXml?: "strip" | "keep";
  /**
   * D66 (toFhir dosage `ratio_to_dosage*`): when openEHR rate units are outside the KDS allow-list
   * (`l/h`, `ml/h`, `ml/s`, `ml/min`). `any` (spec default): still emit the Ratio.
   * `kds` (openFHIR): fall back to splitting a unit string only (rate quantity omitted on toOpenEhr;
   * toFhir still emits when duration+rate resolve).
   */
  dosageRateUnits?: "any" | "kds";
  /**
   * D71 (toOpenEhr): a `Coding.version` that is a SNOMED edition URI
   * (`http://snomed.info/sct/{edition}/version/{YYYYMMDD}`). `keep` (spec default): write the URI
   * as the TERMINOLOGY_ID version. `date` (openFHIR): write only `YYYYMMDD`.
   */
  snomedVersionUri?: "keep" | "date";
  /**
   * D32 (toFhir): invent `Coding.display` from `DV_CODED_TEXT.value` when `preferred_term` is
   * absent. `omit` (spec default): leave `display` unset. `value` (openFHIR): set
   * `display = value`.
   */
  inventCodingDisplay?: "omit" | "value";
  /**
   * D67 (toFhir): EventTiming `Timing.repeat.when` from `CLUSTER.timing_daily` / `timing_nondaily`.
   * `leaf` (spec default): only the `when.as(Enumeration)` leaf rule writes the code.
   * `both` (openFHIR): `timingToDaily` / `timingNonDaily` also copy `items[at0026]` / ereignis
   * into `when` (oracle often has the code twice).
   */
  timingEventWhen?: "leaf" | "both";
  /**
   * D68 / D92: a registered `mappingCode` whose handler returns false (children missing /
   * value not convertible) — toFhir (D68: e.g. `ratio_to_dosage` without a rate) and toOpenEhr
   * (D92: e.g. `dosageDurationToAdministrationDuration` when Timing.repeat has no duration).
   * Spec PROGRAMMED mappings (`concept-mappings.adoc`) are silent; `Fail.adoc` strictness targets
   * mandatory cardinality, not optional fields. `warn-optional` (spec default): warn
   * (`fc-engine-mapping-code-empty`) and skip when the target field is optional (`min === 0`),
   * error (`fc-engine-mapping-code`) when mandatory (`min >= 1`). `error`: strict fail on any
   * empty mappingCode. `skip` (openFHIR): continue on any target.
   */
  mappingCodeEmpty?: "warn-optional" | "error" | "skip";
  /**
   * D69 (toFhir): sibling rules that target the same repeating FHIR element (e.g. `dosage.route`
   * beside a `dosage` slot). `merge` (spec default): share the openEHR occurrence index.
   * `family-append` (openFHIR): each topmost sibling family that mentions the repeating head
   * gets its own array index (route → dosage[0], dosage slot → dosage[1]). Applied only to
   * `MedicationStatement.dosage` (not `MedicationAdministration.dosage`, which is 0..1).
   */
  repeatingSiblingIndex?: "merge" | "family-append";
  /**
   * D72: DV_ORDINAL ↔ Quantity pairing (NEWS2). Registered as a codec either way; this flag is
   * documentation-only for the profile table (the codec is always available). Kept so D-ids stay
   * unique and profiles can cite it.
   */
  ordinalQuantity?: "refuse" | "pair";
  /**
   * D73: DV_IDENTIFIER.issuer ↔ Identifier.system. `lossy` (spec): R10, do not invent. `as-system`
   * (openFHIR): copy both ways.
   */
  identifierIssuer?: "lossy" | "as-system";
  /**
   * D74: Quantity.system → DV_QUANTITY.units_system. `copy` (spec) or `omit` (openFHIR).
   */
  quantityUnitsSystem?: "copy" | "omit";
  /**
   * D75: extend D10 `legacyDefaults: openfhir` with composition `context.setting` =
   * `238` / `other care` (observed on every oracle toopenehr output). Spec leaves setting unset.
   * When `legacyDefaults` is `none`, this option is ignored.
   */
  legacySetting?: "none" | "other-care";
  /**
   * D76: invent EVENT.math_function = actual on toOpenEhr (openFHIR). `none` (spec) or `actual`.
   */
  eventDefaults?: "none" | "actual";
  /**
   * D77: drop referenced Medication/Substance Bundle entries that only carry meta/profile and
   * empty extension shells (openFHIR keeps shells on the parent Medication instead of nested
   * resources). `keep` (spec) or `prune`.
   */
  emptyReferencedResource?: "keep" | "prune";
  /**
   * D78: when a `reference` rule links into a choice element that includes Reference (e.g.
   * `medication[x]`), rewrite the path as `.ofType(Reference)`. `error` (spec: leave the path
   * and fail with `fc-fhir-choice-ambiguous`) or `auto` (openFHIR / KDS intent).
   */
  untypedChoiceReference?: "error" | "auto";
  /**
   * D79: recursive medication.v2 `reference` slots under wirkstoffrelation. `full` (spec: walk
   * every nested reference) or `shell` (openFHIR: do not create nested Medication/Substance for
   * ingredient relation slots — parent keeps empty extension shells).
   */
  ingredientReferenceDepth?: "full" | "shell";
  /**
   * D80: HISTORY ↔ Timing whole-object mode. `event` (default): Timing.event[] only.
   * `refuse`: unpairable until HISTORY.adoc leaves WIP.
   */
  historyTimingMode?: "event" | "refuse";
  /**
   * D81: HISTORY ↔ Timing beyond `event[]`. `none` (default): Timing.repeat/code are R11.
   * `period-duration`: HISTORY.period/duration ↔ Timing.repeat.period/duration and
   * `boundsPeriod` ↔ INTERVAL_EVENT. Frequency/when stay on `timingToDaily` mappingCodes.
   */
  historyTimingFields?: "none" | "period-duration";
  /**
   * D82: Bundle.type for toFhir. `collection` (default) or `document-composition` (document when
   * a Composition carries LOINC 60591-5 patient-summary — IPS/EPS).
   */
  documentBundle?: "collection" | "document-composition";
  /**
   * D83: when D82 emits a document Bundle, also invent openFHIR-style `identifier` (OID
   * `urn:oid:2.16.840.1.113883.3.72`) and `timestamp`. `none` (default) or `openfhir`.
   * IPS goldens are Composition-shell stubs; this only closes the envelope leaves, not the stub.
   */
  documentBundleMeta?: "none" | "openfhir";
  /**
   * D84: `ratio_to_dosage` toFhir. `emit` (default) or `skip` (openFHIR never writes `rateRatio`
   * on KDS Medikationseintrag tofhir goldens).
   */
  ratioToFhir?: "emit" | "skip";
  /**
   * D85: `dosageDurationToAdministrationDuration` toFhir. `emit` (default) or `omit` (no
   * `Timing.repeat.duration` in KDS Medikationseintrag tofhir goldens).
   */
  dosageDurationToFhir?: "emit" | "omit";
  /**
   * D86: IPS/EPS oracle stub awareness (documentation-only). `full` always; `match-stub` is not
   * implemented (would suppress clinical entries to chase a Composition-shell oracle).
   */
  ipsOracleStub?: "full" | "match-stub";
  /**
   * D87: where `Timing.repeat.frequency` / related schedule fields live relative to HISTORY ↔ Timing.
   * `mapping-code` (default / freeze): keep on `timingToDaily` / `timingNonDaily` — HISTORY.adoc
   * is WIP and openEHR HISTORY has no frequency attribute. `refuse` is document-only (same
   * runtime: the HISTORY codec never maps frequency). Do not add a frequency-on-HISTORY mode.
   */
  historyTimingFrequency?: "mapping-code" | "refuse";
  /**
   * D88: resolve openEHR `name/value` mismatches to a unique template node whose constrained name
   * is a trailing phrase of the wanted name (IPS `IPS Problem List` → OPT `Problem List`).
   * `none` (spec default): exact name only (`sub-contexts.adoc` uses OPT names verbatim).
   * `unique-suffix` (openFHIR-compat): bind the unique trailing-phrase node.
   */
  nameMismatchResolve?: "none" | "unique-suffix";
  /**
   * D89: `slotContext` / `slotArchetype` when the parent path is still a name-mismatch.
   * `skip` (default, both profiles): do not compile under the composition root (prevents
   * SECTION.adhoc fan-out — bug under any reading). `fan-out`: legacy multiply-across-all-sections.
   */
  slotNameMismatch?: "skip" | "fan-out";
  /**
   * D93: context `profile._bundleMetadata` (openFHIR authoring sugar — not in FHIRconnect
   * Preconditions/profile prose). `ignore` (spec) or `apply` (stamp Bundle.type / identifier /
   * timestamp from the context file).
   */
  contextBundleMeta?: "ignore" | "apply";
  /**
   * D94: FHIR percent Quantity → DV_PROPORTION (NEWS2 SpO₂). Spec only pairs Ratio
   * (`DV_PROPORTION.adoc`). `refuse` (spec) or `percent` (openFHIR).
   */
  proportionQuantity?: "refuse" | "percent";
  /**
   * D95: PARTY_IDENTIFIED ↔ Identifier (medication-order composer → MedicationRequest.identifier).
   * Spec only pairs Reference (`PARTY_IDENTIFIED.adoc`). `refuse` (spec) or `pair` (openFHIR).
   */
  partyIdentifiedIdentifier?: "refuse" | "pair";
  /**
   * D96: abstract EVENT → `effective[x]` when the EVENT carries `width`. `period-when-width`
   * (default): prefer Period (INTERVAL_EVENT). `point-first`: keep registry order (dateTime
   * before Period), which can emit both effectiveDateTime and effectivePeriod.
   */
  eventEffective?: "period-when-width" | "point-first";
  /**
   * D105: section `emptyReason` when the section already has `entry` references.
   * `always` (default): honour the mapped absence/exclusion slots as written.
   * `entries-block`: omit emptyReason writes on sections that already list entries (IPS flat
   * goldens otherwise get emptyReason alongside clinical entries from absence archetypes).
   */
  emptyReasonWithEntries?: "always" | "entries-block";
  /**
   * D106: complete D83 document Bundle envelope — also set `Bundle.timestamp` (ISO now) when
   * `documentBundleMeta: 'openfhir'`. `stamp` (default under openfhir meta path) or `omit`.
   * Spec `documentBundleMeta: 'none'` never stamps timestamp.
   */
  documentBundleTimestamp?: "omit" | "stamp";
  /**
   * D107: Composition.author.display vs openEHR composer. `composer` (default): map the
   * composition author from composer (Max Mustermann / …). `openfhir-literal` would invent
   * display `"openFHIR"` to chase IPS/EPS shell oracles — not implemented (D86 sibling).
   */
  authorDisplay?: "composer" | "openfhir-literal";
  /**
   * D97: toOpenEhr fan-out of a `reference` (or other rule) that matches several FHIR nodes but
   * adds no repeating openEHR node itself (`openehr: $reference`, e.g. DiagnosticReport.result).
   * `occurrence` (spec, `FollowedBy.adoc` 0..n): each match fills its own occurrence of the
   * first repeating node a descendant writes (one analyte CLUSTER per result Observation).
   * `merge`: all matches write occurrence 0, later values overwrite earlier ones.
   */
  referenceFanOut?: "occurrence" | "merge";
  /**
   * D98: FHIR Coding / CodeableConcept into a template node constrained to DV_TEXT.
   * `mappings` (spec, `DV_TEXT.adoc`): `display`/`text` → value, codings → TERM_MAPPING.
   * `coded`: write the RM subtype DV_CODED_TEXT with `defining_code` (openFHIR).
   */
  textNodeCoding?: "mappings" | "coded";
  /**
   * D99: FHIRPath `as(T)` on a repeating element (toOpenEhr). FHIRPath R4 (N1) makes `as` a
   * singleton operation: `error` (spec) reports the rule and writes nothing; `filter` evaluates
   * it per item like `ofType(T)` (openFHIR; `Timing.repeat.when.as(Enumeration)`).
   */
  asOnCollection?: "error" | "filter";
  /**
   * D34 (toOpenEhr): `DV_CODED_TEXT.defining_code.preferred_term`. `display` (spec default):
   * copy `Coding.display`. `omit` (openFHIR): leave it out (TERM_MAPPING targets are unaffected).
   */
  definingCodePreferredTerm?: "display" | "omit";
  /**
   * D140 (toOpenEhr): a FHIR full date (`YYYY-MM-DD`) written to DV_DATE_TIME. `keep` (spec
   * default): the lexical date. `midnight` (openFHIR): append `T00:00:00`.
   */
  dateOnlyDateTime?: "keep" | "midnight";
  /**
   * D141 (toFhir): a mapping with `followedBy` whose openEHR path selects an ELEMENT. `map` (spec
   * default; openFHIR agrees): the parent maps its own value unless it is `type: NONE`, a slot or a
   * reference, e.g. a coded case id → `Encounter.identifier`. `skip` (opt-in): the parent only
   * scopes its children.
   */
  parentValue?: "skip" | "map";
  /**
   * D143 (toOpenEhr): `DV_CODED_TEXT.value` for a code in the `openehr` terminology. `mapping`
   * (spec default): the value the mapping or input supplies. `terminology` (openFHIR, via its FLAT
   * layer): the openEHR terminology rubric (`completed`, `active`, …).
   */
  openehrRubric?: "mapping" | "terminology";
  /**
   * D144 (toOpenEhr): `EVENT_CONTEXT.start_time` when no mapping writes it. `omit` (spec default):
   * leave it to the caller (`compositionDefaults.startTime`). `now` (openFHIR): the current time.
   */
  defaultStartTime?: "omit" | "now";
  /**
   * D145 (compile): COMPOSITION `slotArchetype` at `/` whose `openEhrConfig.archetype` differs
   * from the template root. `strict` (spec default): skip; `root-fallback` (openFHIR): bind `/`.
   */
  compositionSlotArchetype?: "strict" | "root-fallback";
  /**
   * D146 (datatypes): `DV_IDENTIFIER.assigner` ↔ `Reference` format. `spec` (default): `display`
   * plain string on toFhir; `openfhir` (`compat`): split `system::value` into `assigner.identifier` + `display`.
   */
  identifierAssignerFormat?: "spec" | "openfhir";
  /**
   * D147 (toOpenEhr): `Quantity.unit` → `DV_QUANTITY.units_display_name`. `copy` (spec default)
   * or `omit` (`openfhir-compat`).
   */
  quantityUnitsDisplayName?: "copy" | "omit";
  /**
   * D148 (toFhir): fallback to `PARTY_IDENTIFIED.external_ref.id.value` (with `identifiers[0]`
   * issuer/assigner) when `identifiers[0]` lacks `id` (FLAT `identifiers_assigner` + `id`).
   */
  partyIdentifiedExternalRef?: "spec" | "fallback";
  /**
   * D149 (toOpenEhr): openFHIR placeholder defaults on unmapped INSTRUCTION fields (`narrative`
   * `<none>`, `activities[].timing` `R1`/`timing`, and `action_archetype_id` wildcard).
   * `omit` (spec default) or `openfhir` (`compat`).
   */
  instructionDefaults?: "omit" | "openfhir";
  /**
   * D150 (toOpenEhr): derive `DV_QUANTITY.precision` from lexical decimal digits (e.g. `12.30` → 2).
   * `omit` (spec default): leave `precision` unset (`DV_QUANTITY.adoc` does not map it).
   * `lexical`: populate `precision` from lexical numeric value / `decimalPrecision`.
   */
  quantityPrecision?: "omit" | "lexical";
  /** D16 (edge adapter only) */
  flatDialect?: "ehrbase" | "ehrtslib";
  /**
   * Additional FLAT options (`treeRootId`, `flavor`, `cdrProfile`, `locatableName`, `dialect`).
   * Overrides `flatDialect` when both are supplied. Spec-neutral defaults (`output` flavor).
   */
  flatOptions?: FlatOptions;
  /**
   * Also emit FLAT JSON from `toOpenEhr` (alongside canonical). Naming follows `flatDialect`.
   * Not a divergence: both profiles default to canonical-only.
   */
  emitFlat?: boolean;
  /** D17: `1.0.0` only, or also load pre-1.0 grammars. */
  grammar?: "1.0.0" | "legacy";
  /** D18: which mapping corpus a run is compared against (harness / reporting). */
  mappingCorpus?: "lib" | "openfhir-vendored";
  /** D20: merge several paths inside one `manual` block (spec) rather than last-wins. */
  manualMerge?: boolean;
  /** D21: include the pinned schema commit in diagnostics. */
  reportSchemaPin?: boolean;
  /** D22: `../` and other path-syntax defects; `strict` rejects, `lenient` warns. */
  pathSyntax?: "strict" | "lenient";
  /** D23: an `append` extension keeps every attribute of the base rule. */
  appendPreservesAttributes?: boolean;
  /** D24: failure of a slotted child's preprocessor: drop the sub-tree, or abort the parent. */
  slotFailure?: "subtree" | "abort";
  /** D25 */
  followedByIteration?: "per-parent" | "cross-product";
  /** D27: carry `Coding.userSelected` / `TERM_MAPPING.match` only when enabled (off by default). */
  codedText?: { userSelected?: boolean; termMappingMatch?: boolean };
  /** D29: split a Bundle into compositions by matching `meta.profile` to the context profile URL. */
  bundleSplit?: "profile" | "none";
  /**
   * D30: unknown REST context parameters. The spec-profile default is `reject`;
   * `ignore` warns. Independently configurable, but `warn` strictness usually pairs with `ignore`.
   */
  unknownContextParams?: "reject" | "ignore";
  /** Override terminology ids by FHIR path (`fhirPath -> terminologyId`). */
  terminologies?: Record<string, string>;
  hooks?: Hooks;
  /** Template index of the composition (from `openEhrModel.index`); needed for path-aware reading. */
  template?: OpenEhrTemplateIndex;
  /** Opt-in rule execution trace and output provenance (zero overhead when omitted/false). */
  trace?: boolean;
}

export interface ToFhirResult {
  bundle: FhirBundle;
  diagnostics: Diagnostic[];
  trace?: ReadonlyArray<RuleTraceEntry>;
}

export interface ToOpenEhrResult {
  /** ehrtslib RM COMPOSITION instance. */
  composition: unknown;
  canonicalJson: CanonicalJson;
  /** Present when `emitFlat` is true (D16 edge adapter; dialect from `flatDialect`). */
  flat?: Record<string, unknown>;
  diagnostics: Diagnostic[];
  trace?: ReadonlyArray<RuleTraceEntry>;
}

export type ToFhir = (
  composition: unknown | CanonicalJson,
  program: CompiledProgram,
  options?: EngineOptions,
) => ToFhirResult;

export type ToOpenEhr = (
  input: FhirBundle | FhirResource | string,
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
  options?: EngineOptions,
) => ToOpenEhrResult;

export type ToFhirAsync = (
  composition: unknown | CanonicalJson,
  program: CompiledProgram,
  options?: EngineOptions,
) => Promise<ToFhirResult>;

export type ToOpenEhrAsync = (
  input: FhirBundle | FhirResource | string,
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
  options?: EngineOptions,
) => Promise<ToOpenEhrResult>;

/** Keys of every D01–D31, D35, D37 and D38 option (plus the inherited parse/compile knobs they use). */
export type EngineProfileKeys =
  | "profile"
  | "schema"
  | "keywordCase"
  | "resolution"
  | "acceptSingularConditionKeys"
  | "acceptRootUnidirectional"
  | "extensionOrder"
  | "caretSemantics"
  | "dateTimeNormalisation"
  | "proportionExtensions"
  | "legacyDefaults"
  | "strictness"
  | "emitProvenance"
  | "idStrategy"
  | "occurrences"
  | "inferImpliedType"
  | "flatDialect"
  | "grammar"
  | "mappingCorpus"
  | "fhirVersion"
  | "manualMerge"
  | "reportSchemaPin"
  | "pathSyntax"
  | "appendPreservesAttributes"
  | "slotFailure"
  | "followedByIteration"
  | "rejectLegacySyntax"
  | "codedText"
  | "bundleSplit"
  | "unknownContextParams"
  | "tolerantComments"
  | "unresolvedName"
  | "missingTemplateNode"
  | "contextResolution"
  | "textWithoutDisplay"
  | "codeTerminology"
  | "codeFromHl7ValueSet"
  | "referenceParty"
  | "codeTerminologyFallback"
  | "nonIntegerCount"
  | "conceptWithoutCoding"
  | "siblingCoding"
  | "unknownMappingCode"
  | "unresolvedLink"
  | "linkRules"
  | "uniqueSplit"
  | "terminologyIdFormat"
  | "narrativeStyle"
  | "narrativeFailure"
  | "mappingCodeFhirStamp"
  | "narrativeEntryScope"
  | "narrativeDeviceColumn"
  | "emptyNarrative"
  | "narrativeXml"
  | "dosageRateUnits"
  | "snomedVersionUri"
  | "inventCodingDisplay"
  | "timingEventWhen"
  | "mappingCodeEmpty"
  | "repeatingSiblingIndex"
  | "ordinalQuantity"
  | "identifierIssuer"
  | "quantityUnitsSystem"
  | "legacySetting"
  | "eventDefaults"
  | "emptyReferencedResource"
  | "untypedChoiceReference"
  | "ingredientReferenceDepth"
  | "historyTimingMode"
  | "historyTimingFields"
  | "documentBundle"
  | "documentBundleMeta"
  | "ratioToFhir"
  | "dosageDurationToFhir"
  | "ipsOracleStub"
  | "historyTimingFrequency"
  | "nameMismatchResolve"
  | "slotNameMismatch"
  | "contextBundleMeta"
  | "proportionQuantity"
  | "partyIdentifiedIdentifier"
  | "eventEffective"
  | "emptyReasonWithEntries"
  | "documentBundleTimestamp"
  | "authorDisplay"
  | "referenceFanOut"
  | "textNodeCoding"
  | "asOnCollection"
  | "definingCodePreferredTerm"
  | "dateOnlyDateTime"
  | "parentValue"
  | "openehrRubric"
  | "defaultStartTime"
  | "compositionSlotArchetype"
  | "identifierAssignerFormat"
  | "quantityUnitsDisplayName"
  | "partyIdentifiedExternalRef"
  | "instructionDefaults"
  | "quantityPrecision";

export type EngineProfileDefaults = Required<Pick<EngineOptions, EngineProfileKeys>>;

const CODED_TEXT_OFF = { userSelected: false, termMappingMatch: false } as const;

/** Defaults of the `spec` profile (single source of truth; WP10 maintains the table). */
export const SPEC_DEFAULTS: EngineProfileDefaults = {
  profile: "spec",
  // D01: accept the published schema plus the known omissions (link, mappingCode, …).
  schema: "source-patched",
  // D02: spec prose is inconsistent; case-insensitive values + a warning is the safe default.
  keywordCase: "insensitive",
  // D03
  resolution: "strict",
  // D04
  acceptSingularConditionKeys: true,
  // D05: `unidirectional` only under `spec`.
  acceptRootUnidirectional: false,
  // D06
  extensionOrder: "declaration",
  // D07
  caretSemantics: "compile-time",
  // D08
  dateTimeNormalisation: { toFhir: "lexical", toOpenEhr: "lexical" },
  // D09
  proportionExtensions: false,
  // D10
  legacyDefaults: "none",
  // D11
  strictness: "fail",
  // D12: the REST adapter opts in; the library call does not invent Provenance by default.
  emitProvenance: false,
  // D13
  idStrategy: "deterministic",
  // D14
  occurrences: "each",
  // D15
  inferImpliedType: true,
  // D16
  flatDialect: "ehrtslib",
  // D17
  grammar: "1.0.0",
  // D18
  mappingCorpus: "lib",
  // D19
  fhirVersion: "R4",
  // D20
  manualMerge: true,
  // D21
  reportSchemaPin: true,
  // D22
  pathSyntax: "strict",
  // D23
  appendPreservesAttributes: true,
  // D24 (pairs with strictness `fail`)
  slotFailure: "abort",
  // D25
  followedByIteration: "per-parent",
  // D26 (ParseOptions; reject pre-1.0 keys such as `alwaysBundled`)
  rejectLegacySyntax: true,
  // D27
  codedText: { ...CODED_TEXT_OFF },
  // D29
  bundleSplit: "profile",
  // D30
  unknownContextParams: "reject",
  // D31 (WP1): inherited ParseOptions knob; default matches the loader.
  tolerantComments: true,
  // D37 (WP2)
  unresolvedName: "error",
  // D35 (WP2): emit rules whose path is not in the template
  missingTemplateNode: "keep",
  // D41: the spec makes metadata.name a unique id
  contextResolution: "name",
  // D38 (WP8)
  textWithoutDisplay: "error",
  // D39 (WP8)
  codeTerminology: "mapping",
  // D90
  codeFromHl7ValueSet: "none",
  // D40 (WP8)
  referenceParty: "name",
  // D42-D44 (WP8)
  codeTerminologyFallback: "error",
  nonIntegerCount: "error",
  conceptWithoutCoding: "error",
  siblingCoding: "ignore",
  // D60
  unknownMappingCode: "error",
  // D61
  unresolvedLink: "error",
  // D62
  linkRules: "map",
  // D63
  uniqueSplit: "group",
  // D70
  terminologyIdFormat: "compact",
  // D64
  narrativeStyle: "minimal",
  // D65
  narrativeFailure: "error",
  // D100
  mappingCodeFhirStamp: "inherit",
  // D101
  narrativeEntryScope: "section",
  // D102
  narrativeDeviceColumn: "reference",
  // D103
  emptyNarrative: "omit",
  // D104
  narrativeXml: "strip",
  // D66
  dosageRateUnits: "any",
  // D71
  snomedVersionUri: "keep",
  // D32
  inventCodingDisplay: "omit",
  // D67
  timingEventWhen: "leaf",
  // D68 / D92: warn and skip optional target fields; mandatory (1..1) targets still error
  mappingCodeEmpty: "warn-optional",
  // D69
  repeatingSiblingIndex: "merge",
  // D72
  ordinalQuantity: "refuse",
  // D73
  identifierIssuer: "lossy",
  // D74
  quantityUnitsSystem: "copy",
  // D75
  legacySetting: "none",
  // D76
  eventDefaults: "none",
  // D77
  emptyReferencedResource: "keep",
  // D78
  untypedChoiceReference: "error",
  // D79
  ingredientReferenceDepth: "full",
  // D80
  historyTimingMode: "event",
  // D81
  historyTimingFields: "none",
  // D82
  documentBundle: "collection",
  // D83
  documentBundleMeta: "none",
  // D84
  ratioToFhir: "emit",
  // D85
  dosageDurationToFhir: "emit",
  // D86
  ipsOracleStub: "full",
  // D87: freeze frequency on timingToDaily mappingCodes (not HISTORY)
  historyTimingFrequency: "mapping-code",
  // D88 / D89: exact name/value (spec); never fan out slots on residual mismatch
  nameMismatchResolve: "none",
  slotNameMismatch: "skip",
  // D93
  contextBundleMeta: "ignore",
  // D94
  proportionQuantity: "refuse",
  // D95
  partyIdentifiedIdentifier: "refuse",
  // D96
  eventEffective: "period-when-width",
  // D105: keep mapped emptyReason even when entries exist
  emptyReasonWithEntries: "always",
  // D106: no document meta under spec
  documentBundleTimestamp: "omit",
  // D107: author follows composer mapping
  authorDisplay: "composer",
  // D97: one openEHR occurrence per matched referenced resource
  referenceFanOut: "occurrence",
  // D98: DV_TEXT node keeps codings as term mappings
  textNodeCoding: "mappings",
  // D99: `as(T)` stays a singleton operation
  asOnCollection: "error",
  // D34: copy Coding.display (optional RM attribute, kept for round trip)
  definingCodePreferredTerm: "display",
  // D140: keep the lexical FHIR date
  dateOnlyDateTime: "keep",
  // D141: a followedBy parent on an ELEMENT also maps its own value
  parentValue: "map",
  // D143: keep the mapped value
  openehrRubric: "mapping",
  // D144: no invented clock values
  defaultStartTime: "omit",
  // D145: require exact COMPOSITION archetype match at /
  compositionSlotArchetype: "strict",
  // D146: spec assigner format (display plain string on toFhir)
  identifierAssignerFormat: "spec",
  // D147: preserve Quantity.unit as units_display_name when distinct from code
  quantityUnitsDisplayName: "copy",
  // D148: require DV_IDENTIFIER.id rather than falling back to external_ref
  partyIdentifiedExternalRef: "spec",
  // D149: no placeholder defaults on unmapped INSTRUCTION fields
  instructionDefaults: "omit",
  // D150: leave DV_QUANTITY.precision unset by default (spec DV_QUANTITY.adoc)
  quantityPrecision: "omit",
};

/**
 * openFHIR-compatible profile: documented deviations from the spec, so fhirconnect-ts can be
 * compared to the openFHIR oracle (target ≥ 99 % F1 on the golden set).
 */
export const OPENFHIR_COMPAT: EngineProfileDefaults = {
  profile: "openfhir-compat",
  schema: "source-patched",
  keywordCase: "insensitive",
  resolution: "first-wins",
  acceptSingularConditionKeys: true,
  acceptRootUnidirectional: true,
  extensionOrder: "declaration",
  caretSemantics: "compile-time",
  // oracle (tofhir and toopenehr) keeps input offsets; UTC would be a mismatch
  dateTimeNormalisation: { toFhir: "lexical", toOpenEhr: "lexical" },
  proportionExtensions: true,
  legacyDefaults: "openfhir",
  strictness: "warn",
  emitProvenance: true,
  // D13: openFHIR develop@30e9efe (#180, #177) uses deterministic UUIDs; pass `uuid` for released <= 3.0.x
  idStrategy: "deterministic",
  occurrences: "each",
  inferImpliedType: true,
  flatDialect: "ehrbase",
  grammar: "legacy",
  mappingCorpus: "openfhir-vendored",
  fhirVersion: "R4",
  manualMerge: true,
  reportSchemaPin: true,
  pathSyntax: "lenient",
  appendPreservesAttributes: true,
  slotFailure: "subtree",
  followedByIteration: "per-parent",
  rejectLegacySyntax: false,
  codedText: { ...CODED_TEXT_OFF },
  bundleSplit: "profile",
  unknownContextParams: "ignore",
  tolerantComments: true,
  unresolvedName: "skip",
  // D35: openFHIR skips mappings whose path is not in the template; measured +F1 on one Laborauftrag job, no regressions
  missingTemplateNode: "skip",
  // D41: openFHIR keys root contexts by template id (FhirConnectService.findContextByTemplateId)
  contextResolution: "templateId",
  // D38: openFHIR leaves a display-less Coding out of a DV_TEXT (observed: KDS Medikationsverabreichung)
  textWithoutDisplay: "skip",
  // D39: openFHIR uses the template value set reference as the terminology id (observed: KDS status elements)
  codeTerminology: "template",
  // D90: unused under template terminology
  codeFromHl7ValueSet: "none",
  // D40: openFHIR writes only external_ref for a Reference (observed: 138 PARTY_IDENTIFIED in the oracle outputs, none with a name)
  referenceParty: "externalRef",
  // D42: an EHRbase FLAT `|code` without `|terminology` is `local` (observed: KDS Medikationseintrag name and ingredient codes)
  codeTerminologyFallback: "local",
  // D43: the oracle has no DV_COUNT for the fractional NEWS2 temperature Quantity
  nonIntegerCount: "skip",
  // D44: openFHIR 3.0.1 notes: "DV_TEXT can implicitly be mapped to/from DV_CODED_TEXT"
  conceptWithoutCoding: "text",
  // D45: observed in KDS Medikationseintrag: terminology = Coding.system, value = CodeableConcept.text
  siblingCoding: "sibling",
  // D60: openFHIR warns and continues when a mapping code is missing or declines
  unknownMappingCode: "warn",
  // D61: skip with a warning rather than fail (only reached when D62 is `map`)
  unresolvedLink: "warn",
  // D62: openFHIR parses `link` but has no executor for it; no oracle output contains a LINK
  linkRules: "ignore",
  // D63: openFHIR never reads SplitModel.unique (observed: openfhir@554a83b)
  uniqueSplit: "ignore",
  // D70: openFHIR develop@30e9efe (#176) writes compact `name(version)`; pass `spaced` for released <= 3.0.x
  terminologyIdFormat: "compact",
  // D64: openFHIR uses HAPI CustomThymeleafNarrativeGenerator + IPS section tables
  narrativeStyle: "hapi-table",
  // D65: GenerateNarrativeCustomMapping catches and continues
  narrativeFailure: "skip",
  // D100–D104: same corrected defaults as spec (openFHIR oracle matches the fixed behaviour)
  mappingCodeFhirStamp: "inherit",
  narrativeEntryScope: "section",
  narrativeDeviceColumn: "reference",
  emptyNarrative: "omit",
  narrativeXml: "strip",
  // D66: openFHIR develop@30e9efe (#182, #192) reads rate units from template constraint + UCUM; pass `kds` for released <= 3.0.x
  dosageRateUnits: "any",
  // D71: openFHIR develop@30e9efe (#175, #176) keeps full Coding.version URI; pass `date` for released <= 3.0.x
  snomedVersionUri: "keep",
  // D32: openFHIR sets Coding.display = DV_CODED_TEXT.value when preferred_term is absent
  inventCodingDisplay: "value",
  // D67: DosageCustomMappings.toFhirTiming also copies ereignis into Timing.repeat.when
  timingEventWhen: "both",
  // D68: DosageCustomMappings returns null when rate/duration/text children do not resolve
  mappingCodeEmpty: "skip",
  // D69: observed KDS Medikationseintrag — route and dosage-slot content are separate Dosage entries
  repeatingSiblingIndex: "family-append",
  // D72: NEWS2 (and similar) write ordinal scores as Quantity.value
  ordinalQuantity: "pair",
  // D73: observed — Identifier.system ↔ DV_IDENTIFIER.issuer
  identifierIssuer: "as-system",
  // D74: openFHIR develop@30e9efe (#179) copies Quantity.system <-> units_system; pass `omit` for released <= 3.0.x
  quantityUnitsSystem: "copy",
  // D75: observed — every oracle toopenehr composition has setting 238 / other care
  legacySetting: "other-care",
  // D76: observed — POINT/INTERVAL_EVENT.math_function = actual
  eventDefaults: "actual",
  // D77: observed — nested Medication/Substance shells are not separate Bundle entries
  emptyReferencedResource: "prune",
  // D78: KDS medication.as(Reference) intent; bare `medication` choice must still link
  untypedChoiceReference: "auto",
  // D79: openFHIR keeps empty wirkstoffrelation extension shells on the parent Medication
  ingredientReferenceDepth: "shell",
  // D80 / D81: HISTORY.adoc WIP — lean event[]; Timing.repeat stays on mappingCodes
  historyTimingMode: "event",
  historyTimingFields: "none",
  // D82 / D83: IPS/EPS document Bundles (Composition start)
  documentBundle: "document-composition",
  documentBundleMeta: "openfhir",
  // D84 / D85: observed — KDS Medikationseintrag tofhir oracles never carry rateRatio / duration
  ratioToFhir: "skip",
  dosageDurationToFhir: "omit",
  // D86: IPS slotContext goldens are Composition-shell stubs; keep full clinical output
  ipsOracleStub: "full",
  // D87: same freeze — openFHIR also keeps frequency on timingToDaily
  historyTimingFrequency: "mapping-code",
  // D88 / D89: same correct scoping as spec (IPS `IPS …` → OPT bare names)
  nameMismatchResolve: "unique-suffix",
  slotNameMismatch: "skip",
  // D93: medication-order (and similar) context `_bundleMetadata`
  contextBundleMeta: "apply",
  // D94: NEWS2 pulse oximetry Quantity(%) → DV_PROPORTION
  proportionQuantity: "percent",
  // D95: medication-order composer/facility → Identifier
  partyIdentifiedIdentifier: "pair",
  // D96: INTERVAL-shaped EVENT → effectivePeriod (interoplab)
  eventEffective: "period-when-width",
  // D105: keep mapped emptyReason (entries-block hurts EPS section emptyReason leaves)
  emptyReasonWithEntries: "always",
  // D106: stamp Bundle.timestamp with openFHIR document meta (scored via semdiff ignore)
  documentBundleTimestamp: "stamp",
  // D107: do not invent author.display = "openFHIR"
  authorDisplay: "composer",
  // D97: openFHIR writes every result Observation into one analyte CLUSTER (lib/lab)
  referenceFanOut: "merge",
  // D98: DV_TEXT node with a Coding becomes DV_CODED_TEXT (lab Requested test)
  textNodeCoding: "coded",
  // D99: `as(T)` on Timing.repeat.when filters per item (KDS dosage events)
  asOnCollection: "filter",
  // D34: openFHIR develop@30e9efe (#185) writes defining_code.preferred_term in canonical output; pass `omit` for released <= 3.0.x
  definingCodePreferredTerm: "display",
  // D140: observed — oracle writes FHIR dates into DV_DATE_TIME as `YYYY-MM-DDT00:00:00`
  dateOnlyDateTime: "midnight",
  // D141: same as spec — Fall-ID, Laborauftrag/Medikationsverabreichung identifiers
  parentValue: "map",
  // D143: observed — ISM states come out as `completed` / `active` whatever the mapping says
  openehrRubric: "terminology",
  // D144: observed — unmapped start_time is the wall clock (Person, Vitalstatus, EHDS lab)
  defaultStartTime: "now",
  // D145: KDS_laborauftrag Composition slot archetype id mismatch (COMPOSITION.ServiceRequest.v1 vs request.v1)
  compositionSlotArchetype: "root-fallback",
  // D146: openFHIR Reference(Organization) assigner.identifier + display
  identifierAssignerFormat: "openfhir",
  // D147: observed — oracle omits units_display_name on DV_QUANTITY (NEWS2, lab)
  quantityUnitsDisplayName: "omit",
  // D148: simple-blood-pressure other_participations external_ref.id + assigner fallback
  partyIdentifiedExternalRef: "fallback",
  // D149: KDS_laborauftrag INSTRUCTION placeholder defaults (<none>, R1, /.*/)
  instructionDefaults: "openfhir",
  // D150: openFHIR goldens omit DV_QUANTITY.precision
  quantityPrecision: "omit",
};

/** Profile constants for `options.profile`. */
export function defaultsFor(profile: Profile = "spec"): EngineProfileDefaults {
  return profile === "openfhir-compat" ? OPENFHIR_COMPAT : SPEC_DEFAULTS;
}

/** Resolve D08 for one conversion direction. A string applies to both. */
export function dateTimeNormalisationFor(
  option: EngineOptions["dateTimeNormalisation"] | undefined,
  direction: "toFhir" | "toOpenEhr",
): DateTimeNormalisation {
  if (option === undefined) return "lexical";
  if (typeof option === "string") return option;
  return option[direction] ?? "lexical";
}
