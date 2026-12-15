/**
 * FROZEN INTERFACE (WP0). One codec per openEHR data type <-> FHIR type pair, table-driven from
 * the spec's data-type pages. Codecs never throw for data problems; they return a Result.
 *
 * CodecCtx fields beyond `dateTimeNormalisation` / `proportionExtensions` / `hints` / `dataPath`
 * were added so mapping-supplied pairings (D09, D27, D28, R04) are named fields, not `hints` keys.
 * `hints` remains only as an escape hatch for rule leftovers the engine has not yet typed.
 */
import type { Diagnostic } from "@fhirconnect/model";

export type Result<T> = { ok: true; value: T; diagnostics: Diagnostic[] } | {
  ok: false;
  diagnostics: Diagnostic[];
};

/** openEHR `DV_PROPORTION.type` (PROPORTION_KIND 0..4) or the equivalent name. */
export type ProportionKind =
  | 0
  | 1
  | 2
  | 3
  | 4
  | "ratio"
  | "unitary"
  | "percent"
  | "fraction"
  | "integer_fraction";

export interface CodecCtx {
  /** D08 */
  dateTimeNormalisation: "lexical" | "normalised";
  /** D09 */
  proportionExtensions: boolean;
  /**
   * D27: copy `Coding.userSelected` onto CODE_PHRASE as an opt-in JSON member `userSelected`
   * (not an RM attribute). Off (default): report loss, do not copy.
   */
  userSelected?: boolean;
  /**
   * D27: preserve `TERM_MAPPING.match` other than `=` on a Coding extension. Off (default):
   * hard-code `=` and report loss.
   */
  termMappingMatch?: boolean;
  /**
   * D40 (Reference -> PARTY_IDENTIFIED): carry `Reference.reference` as `external_ref`
   * (`PARTY_REF`, namespace/scheme `N/A`) and leave `name` out, as openFHIR does. Off (spec): a
   * Reference with neither display nor identifier is an error and `display` becomes `name`.
   */
  referenceExternalRef?: boolean;
  /**
   * D70: write a Coding's `version` as `name (version)` in `TERMINOLOGY_ID.value`, as openFHIR does.
   * Off (spec, and the openEHR TERMINOLOGY_ID syntax): `name(version)`.
   */
  terminologyIdSpaced?: boolean;
  /**
   * D71: strip a SNOMED edition URI in `Coding.version` to its `YYYYMMDD` date, as openFHIR does.
   * Off (spec): keep the version string as written.
   */
  snomedVersionDate?: boolean;
  /**
   * D73: write DV_IDENTIFIER.issuer ↔ Identifier.system (openFHIR). Off (spec): issuer is R10
   * lossy and system is not invented from it.
   */
  identifierIssuerAsSystem?: boolean;
  /**
   * D140: a FHIR full date (`YYYY-MM-DD`) written to DV_DATE_TIME gains `T00:00:00` (openFHIR).
   * Off (spec): keep the lexical date.
   */
  dateOnlyMidnight?: boolean;
  /**
   * D74: omit Quantity.system → DV_QUANTITY.units_system (openFHIR). Off (spec): copy system.
   */
  omitQuantityUnitsSystem?: boolean;
  /**
   * D76: invent INTERVAL/POINT_EVENT.math_function = actual on toOpenEhr (openFHIR). Off (spec):
   * do not invent.
   */
  eventDefaults?: boolean;
  /**
   * D80: HISTORY ↔ Timing whole-object mode. `event` (default): Timing.event[] ↔ POINT_EVENTs.
   * `refuse`: treat the pair as unpairable until HISTORY.adoc leaves WIP.
   */
  historyTimingMode?: "event" | "refuse";
  /**
   * D81: HISTORY ↔ Timing beyond `event[]`. `none` (default / WIP): Timing.repeat and
   * Timing.code stay R11. `period-duration`: map `repeat.period`/`duration` ↔ HISTORY.period /
   * HISTORY.duration and `repeat.boundsPeriod` ↔ an INTERVAL_EVENT.
   */
  historyTimingFields?: "none" | "period-duration";
  /** R04: `DV_ORDINAL` / `DV_SCALE.value` is not in FHIR; the mapping supplies it. */
  ordinalValue?: number;
  /** D09: `DV_PROPORTION.type` when a FHIR Ratio has no kind (manual mapping covers `type`). */
  proportionType?: ProportionKind;
  /**
   * D94: FHIR Quantity (percent / %) → DV_PROPORTION. Spec only pairs Ratio (`DV_PROPORTION.adoc`);
   * openFHIR accepts a percent Quantity as numerator/100 (NEWS2 pulse oximetry).
   */
  proportionFromQuantity?: boolean;
  /**
   * D95: PARTY_IDENTIFIED ↔ Identifier. Spec only pairs Reference (`PARTY_IDENTIFIED.adoc`).
   */
  partyIdentifiedIdentifier?: boolean;
  /**
   * D146: DV_IDENTIFIER.assigner ↔ Reference(Organization) Identifier+display (openFHIR).
   * Off (spec): assigner.display plain string / `reference ?? identifier ?? display` priority.
   */
  identifierAssignerOpenFhir?: boolean;
  /** D147: omit Quantity.unit → DV_QUANTITY.units_display_name (openFHIR). Off (spec): copy. */
  omitQuantityUnitsDisplayName?: boolean;
  /**
   * D148: fallback to PARTY_IDENTIFIED.external_ref.id.value (and identifiers[0].issuer/assigner)
   * when identifiers[0] has no `id` (FLAT `identifiers_assigner:0` + `id`).
   */
  partyIdentifiedExternalRefFallback?: boolean;
  /** D28: element type of `DV_INTERVAL` when pairing with Period. */
  intervalOf?: "DV_DATE_TIME" | "DV_DATE";
  /** `DV_PARSABLE`: FHIR `contentType` when `formalism` is not a media type. */
  contentType?: string;
  /** `DV_PARSABLE`: openEHR `formalism` when converting from Attachment. */
  formalism?: string;
  /** Terminology id used to pick `defining_code` / to bind a FHIR `code`. */
  terminology?: string;
  /** Mapping `with.type`/`value` and any other rule-level leftovers. Escape hatch only. */
  hints?: Record<string, string>;
  /** D150 (toOpenEhr): derive DV_QUANTITY.precision from lexical decimals (`"12.30"` -> 2). Off (spec): omit. */
  quantityPrecision?: "omit" | "lexical";
  /** Optional raw JSON decimal lexeme for D150 `quantityPrecision: "lexical"` (e.g. `"12.30"`). */
  lexicalValue?: string;
  /** Path used in diagnostics. */
  dataPath?: string;
}

export interface Codec<O = unknown, F = unknown> {
  /** openEHR RM type name, e.g. `DV_QUANTITY`. */
  readonly openehrType: string;
  /** FHIR data type name, e.g. `Quantity`, `CodeableConcept`, `dateTime`. */
  readonly fhirType: string;
  toFhir(o: O, ctx: CodecCtx): Result<F>;
  toOpenEhr(f: F, ctx: CodecCtx): Result<O>;
}

export interface CodecRegistry {
  /** Codec for an exact (RM type, FHIR type) pair; `undefined` means unpaired (fail loudly upstream). */
  get(openehrType: string, fhirType: string): Codec | undefined;
  /** All FHIR types an RM type can map to. */
  fhirTypesFor(openehrType: string): string[];
  /** All openEHR RM types that can map to a FHIR type. */
  openehrTypesFor(fhirType: string): string[];
  /** True when a codec exists for the `(openehrType, fhirType)` pair. */
  isCompatiblePair(openehrType: string, fhirType: string): boolean;
  list(): Codec[];
}
