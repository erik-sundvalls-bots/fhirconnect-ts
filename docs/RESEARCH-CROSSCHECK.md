# Cross-check of external research against NOTES.md

Three reports (landscape, spec ambiguities, round-trip losses) produced by Gemini, **external and
unverified**; the raw files are not committed. This note records what was new, what we already
had, and what our own evidence contradicts. New rows in `NOTES.md` carry the tag
`[claimed: external research, unverified]` unless marked `[observed]`.

## A. Landscape

| Item | Status |
|---|---|
| Only two public engines (openFHIR, FerroBRIDGE); Better archived; Veratech editor tooling only; no TS/Python/Go engine | **Already had** (§2); consistent |
| openFHIR Atlas sandbox, IntelliJ plugin, Enterprise edition split | **New** rows 15, 16 (partly known) |
| RSO Zuid-Limburg mapping corpus (`RSO-Zuid-Limburg/RSO-ZL-clinical-models`) | **New**, row 17: candidate third benchmark corpus (licence unchecked) |
| `CKMFHIRLogicalModel`, vscode-fhir-connect | **New / known**, row 18 |
| FerroBRIDGE `fhir-types` / `hl7v2-types` Apache-2.0 crates, OMOCL, `eehrxf` | **New**, row 19 |
| EHRbase `fhir-bridge`, HIP CDR-Bridge, DIPS, Nedap | **New context**, row 20; none implement FHIRconnect |
| Kohler et al. paper (arXiv:2511.14618) | **New** reading item, row 21 |

## B. Spec ambiguities

| Report item | Result |
|---|---|
| Schema mutated in place under v1.0.0 | New D21 (consistent with our `slotContext` finding) |
| `meta.url` is not a FHIR element | **Confirmed** in our spec clone (`concept-mappings.adoc:67`); D22 |
| `../` invalid, `^` underspecified | Already D07; extended by D22 |
| `append` silently drops attributes | New D23 |
| Slot child `preprocessor` failure scope | New D24 (`preprocessor` exists in the spec) |
| `followedBy` nested repetition | New D25 |
| Legacy v0.x syntax (`fhirConfig`, `openEhrConfig`, `type: NONE`, `alwaysBundled`) | D26. **Partly contradicted:** `fhirConfig`/`openEhrConfig`/`type: NONE` are used by the v1.0.0 spec's own examples and by 60/62/32 files of the mapping library; only `alwaysBundled` (absent in all our corpora) is clearly legacy |
| `CODE_PHRASE`/`TERM_MAPPING` gaps (#69) | New D27 |
| Interval/`DV_PARSABLE` (#93) | New D28 |
| Cycles, Bundle splitting (#94) | New D29 |
| REST: reject unknown context params | New D30 (to verify against the REST chapter) |
| Defaults for non-nullable RM attributes, partial results | Already D10, D11 |
| Extension ordering, search/identity/failure policy out of scope | Already D06, D11, D13 |

## C. Round-trip losses

Added as §6b (R01-R11). Most overlap D08/D09; the new content is the per-type loss list, to be
verified against the spec data-type tables and the round-trip baseline in WP6/WP9.

## Design takeaways adopted

Pin schemas by commit hash; strict path syntax by default with a lenient option; deterministic extension
order; configurable `strictness`; typed lossy-conversion diagnostics. All already reflected in PLAN.md,
except the schema hash pin (add to WP1) and cycle detection (add to WP7/WP8).
