# SE Cancer Genomics Experimental Corpus (`se-genomics`)

Experimental bidirectional FHIRconnect mappings, openEHR templates (OPT 1.4), FSH-generated FHIR R4 `StructureDefinition` profiles, example payloads, and openFHIR 3.0.2 reference outputs for the Swedish cancer genomics data set.

## Source

- Repository: <https://github.com/erik-sundvalls-bots/openehr-genomik-templates>
- Commit: `f70900f8cfcc565a63be6b1285d78dac8fe5d7a8`
- Subtree: `ehr-slice/`

## Contents

- `fhirconnect/` — 15 `FHIRConnect/v1.0.0` mapping files:
  - `model/openehr-lib/`: 8 models reused from `SevKohler/FHIRconnect-mapping-lib` (Apache-2.0; see `fhirconnect/model/openehr-lib/LICENSE` and `NOTICE.md`).
  - `model/local/`: `genomic_variant_result-cancer.v1.yml`.
  - `projects/se-genomics/report/`: `se_genomics_report.context.yaml` and extensions (`T1`).
  - `projects/se-genomics/request/`: `se_genomics_request.context.yaml` and extensions (`T2`).
- `templates/opt14/` — `openEHR-EHR-COMPOSITION.t_genomics_cancer_report.opt` (`T1`, bilingual `en`/`sv` labels) and `openEHR-EHR-COMPOSITION.t_genomics_request.opt` (`T2`, bilingual `en`/`sv` labels).
- `examples/` — `T1-report` and `T2-request` input FHIR Bundles and openEHR canonical/flat JSON compositions.
- `oracle/` — `T1-report.tofhir.bundle.json` and `T2-request.tofhir.bundle.json` captured from openFHIR 3.0.2 (`ehr-slice/roundtrip/out/`).
- `profiles/` — 6 FSH-generated `StructureDefinition` profiles (`se-genomic-report`, `se-variant`, `se-genomics-specimen`, `se-genomics-laboratory`, `se-genomics-servicerequest`, `se-genomics-referring-diagnosis`).
- `manifest.json` — 4 benchmark/corpus jobs consumed by `experimentalCombos()` (`@fhirconnect/compile/corpus.ts`) and `loadExperimentalJobs()` (`@fhirconnect/bench/corpus.ts`).

Kept separate from the pinned 561-entry `fixtures/golden/` baseline so regression thresholds on `core`/`lib` remain unchanged.
