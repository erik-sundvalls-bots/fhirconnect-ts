# Datatype codecs (`packages/datatypes`)

One `Codec` per (openEHR RM type, FHIR R4 type) pair, both directions, looked up with
`defaultRegistry.get("DV_QUANTITY", "Quantity")`. Inputs and outputs are plain canonical JSON
(openEHR JSON with or without `_type`, FHIR JSON). Codecs never throw on data problems: they return
`{ ok, value, diagnostics }`. A missing pair is `undefined` (the engine fails loudly, like
`fc-unpaired-types`).

| openEHR | FHIR | Notes |
|---|---|---|
| `DV_TEXT` | `string`, `Coding`, `CodeableConcept`, `code` | codings <-> `mappings`; `code` for EventTiming / `when.as(Enumeration)` (D67) |
| `DV_CODED_TEXT` | `CodeableConcept`, `Coding`, `code` | `defining_code` = coding with `terminology`, else first; rest -> `mappings`; `code` needs `terminology` |
| `CODE_PHRASE` | `Coding`, `string` (`system::code`) | |
| `TERM_MAPPING` | `Coding` | `match` is `=` |
| `STRING` | `Coding` | `system::code` |
| `DV_QUANTITY` | `Quantity`, `integer`, `decimal` | primitives: units `"1"`; comparator <-> `magnitude_status`; optional lexical precision (D150) |
| `DV_COUNT` | `integer`, `Quantity`, `Count` | |
| `DV_BOOLEAN` | `boolean` | |
| `DV_PROPORTION` | `Ratio` | percent only by default (D09); other kinds need `proportionExtensions`; FHIR -> openEHR needs `proportionType` |
| `DV_DATE`, `DV_TIME`, `DV_DATE_TIME` | `date`, `time`, `dateTime`/`instant` | lexical by default, `normalised` = UTC (D08) |
| `DV_DURATION` | `Duration` | UCUM `a mo wk d h min s` (+ `ms` from FHIR); composites normalised (R06) |
| `DV_IDENTIFIER` | `Identifier` | `type` <-> first coding `system::code`; `assigner` <-> `assigner` |
| `DV_URI`, `DV_EHR_URI` | `url`/`uri`, `Reference` | `DV_EHR_URI` is string-level only; link resolution is the engine's |
| `PARTY_IDENTIFIED` | `Reference` | `name` <-> `display`, first identifier <-> `identifier`; demographics resolution is the engine's |
| `PARTY_SELF` | `Reference` | empty Reference (no RM fields); extra Reference fields are R11 lossy |
| `PARTY_RELATED` | `Reference` | as `PARTY_IDENTIFIED`; `relationship` is R11 lossy (no Reference counterpart) |
| `PARTICIPATION` | `BackboneElement` | `function`/`mode` coded or text, `time` <-> `period`, `performer`/`actor`/`individual` via party codecs |
| `POINT_EVENT` | `dateTime`, `instant`, `date`, `time` | whole-object: `time` ↔ temporal; optional `math_function=actual` (D76) |
| `INTERVAL_EVENT` | `Period` | `time` → `start`, `width` → `end` (D72 event pairing / EVENT.adoc) |
| `EVENT` | same as POINT / Period | FHIR type chooses POINT vs INTERVAL (EVENT.adoc) |
| `HISTORY` | `Timing` | WIP: default `Timing.event[]` ↔ POINT_EVENTs (D80); D81 can map period/duration/boundsPeriod; frequency/when stay on `timingToDaily` mappingCodes (**D87 freeze** — do not move onto this codec) |
| `DV_INTERVAL` | `Range` (quantity/count), `Period` | `Observation.referenceRange` metadata (`type`/`appliesTo`/`age`/`text`) reported as R05; `Period` refused unless `intervalOf` names `DV_DATE_TIME`/`DV_DATE` (D28) |
| `DV_ORDINAL`, `DV_SCALE` | `CodeableConcept`, `Quantity` (D72) | `value` is not in FHIR CodeableConcept: `ordinalValue` restores it (R04); Quantity carries only the numeric score |
| `DV_MULTIMEDIA`, `DV_PARSABLE` | `Attachment` | `hash` only for SHA-1; `DV_PARSABLE` needs a media type formalism or `contentType` |
| `NULL_FLAVOUR` (`{null_flavour, null_reason}`) | `code` (data-absent-reason) | spec table; matching `null_reason` wins |

Diagnostic codes: `fc-datatype-lossy` (round-trip loss class in `message`, R01-R11), `-refused`
(D09, D28), `-invalid`, `-unpairable`, `-missing-hint`, `-defaulted`, `-inconsistent`,
`-timezone-missing`, `-unspecified`.


`CodecCtx` names the mapping-supplied pairings (`terminology`, `proportionType`, `intervalOf`,
`ordinalValue`, `contentType`, `formalism`) and the D27 toggles (`userSelected`,
`termMappingMatch`). `hints` is only an escape hatch for untyped rule leftovers. When
`userSelected` is on, `Coding.userSelected` is copied onto CODE_PHRASE as an opt-in JSON
member (not an RM attribute). When `termMappingMatch` is on, a non-`=` `match` is carried on
the Coding extension `TERM_MAPPING_MATCH_EXTENSION`.

Engine-level D01–D30 knobs, including `codedText: { userSelected, termMappingMatch }` (off by
default), live on `SPEC_DEFAULTS` / `OPENFHIR_COMPAT` in `@fhirconnect/engine`.

## Spec findings

- The NULL_FLAVOUR table labels the code `253` rows "unknown"; the openEHR terminology names 253
  "no information" and 271 "unknown". The codecs use the terminology names, and map FHIR `unknown`
  to 271 and the other absent reasons to 253.
- `DV_DATE_TIME -> Period` (spec table) does not say which end an openEHR value fills; not
  implemented (no codec registered).
- `DV_IDENTIFIER.issuer` and FHIR `Identifier.system/use/period` have no counterpart in the spec
  table, so they are reported as lossy (R10), not invented.

## Not done yet

`R08` (needs the template), `instant` <-> `DV_DATE_TIME` in `normalised` mode for partials. HISTORY ↔
Timing beyond `event[]` is gated by D81 (`period-duration`); corpus Timing.repeat frequency still
goes through programmed mappingCodes, not the HISTORY codec. **D87** freezes that split: the
FHIRconnect v1.0.0 `HISTORY.adoc` is WIP with no field table, openEHR HISTORY has no frequency
attribute, and openFHIR/goldens put frequency only on `CLUSTER.timing_daily` — so no gated
frequency-on-HISTORY mode. IPS section scoping is D88/D89 (spec: exact `name/value`; compat:
unique-suffix; both: skip slot fan-out), not a datatype change.
