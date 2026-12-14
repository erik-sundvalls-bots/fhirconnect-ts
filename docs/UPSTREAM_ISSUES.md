# Upstream Issue Reports & Drafts

Reproducible bugs, schema/spec gaps, and mapping-corpus defects observed in upstream dependencies during `fhirconnect-ts` development and verification. **None of these have been filed automatically** — each section below documents the verified reproduction and includes a copy-paste `gh issue create` draft for maintainer review.

## Pinned upstream revisions

| Repository | Pinned revision | Source reference in `fhirconnect-ts` |
| --- | --- | --- |
| [`ErikSundvall/ehrtslib`](https://github.com/ErikSundvall/ehrtslib) | `v0.21` | `deno.json`, `deno.lock` |
| [`SevKohler/FHIRconnect-spec`](https://github.com/SevKohler/FHIRconnect-spec) | `5046a6dd9ee34f5a1de152301778f302c55e3b7b` | `packages/schema/vendor/PIN.json` |
| [`SevKohler/FHIRconnect-mapping-lib`](https://github.com/SevKohler/FHIRconnect-mapping-lib) | `2ba7cf5dc9c37d135e06571ae0a8e58b702b3471` | `fixtures/stage/SOURCES.md` |
| [`openFHIR/openfhir`](https://github.com/openFHIR/openfhir) | `554a83b5bbf22ebdcfa21a710caed064fb5ac35d` | `fixtures/stage/SOURCES.md` |

---

## `ErikSundvall/ehrtslib`

Already tracked or resolved upstream (do not duplicate):

- `#340` (open) — *Standalone TypeScript FHIRconnect v1.0.0 execution library (`fhirconnect-ts`) layered on `ehrtslib` + `fhirpath`*
- `#332` (open) — *Contribution Builder: simplified-formats add-on (FLAT/STRUCTURED create, read, patch)*
- `#255` (closed) — *FLAT/STRUCTURED writer emits keys its own reader rejects (coded text on DV_TEXT, unconstrained ELEMENT)*
- `#341` (closed, fixed after `v0.21`) — *Strict JsonConfigurableDeserializer rejects untagged DV_TEXT (e.g. COMPOSITION.name) that ITS-JSON allows*

### Draft 1: `serializeToFlat` / `deserializeFromFlat` throws `"Coded text on a DV_TEXT node"` on `KDS_Laborbericht`

- **Observed on:** `v0.21`, `dialect: "ehrtslib"` across `11/172` canonical golden compositions in `KDS_Laborbericht` (for example `Composition-mii-exa-test-data-patient-1-labreport-1`).
- **Details:** `buildWebTemplate` turns specimen item `at0041` (`Adequacy for testing`) into a `DV_CODED_TEXT` node with external terminology binding (`//fhir.hl7.org/ValueSet/$expand?...`), while both `at0041` and local code `at0062` exist in `KDS_Laborbericht.opt`. `serializeToFlat` emits the key/value pair that `deserializeFromFlat` then rejects with:
  `/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1]/data[at0001]/events[at0002]/data[at0003]/items[openEHR-EHR-CLUSTER.specimen.v1]/items[at0041 and name/value='Adequacy for testing']: Coded text on a DV_TEXT node: local code "at0062" is not in the archetype's terminology`.
- **Related:** Closed issue `#255` and open `#332`.

```sh
gh issue create -R ErikSundvall/ehrtslib \
  --title "FLAT round-trip throws 'Coded text on a DV_TEXT node' on KDS_Laborbericht (at0041 / at0062)" \
  --body $'Observed in `ehrtslib` `v0.21` when round-tripping `KDS_Laborbericht` canonical compositions (11/172 golden compositions, e.g. `Composition-mii-exa-test-data-patient-1-labreport-1`) through `serializeToFlat` + `deserializeFromFlat`:\n\n```\n/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1]/data[at0001]/events[at0002]/data[at0003]/items[openEHR-EHR-CLUSTER.specimen.v1]/items[at0041 and name/value=\x27Adequacy for testing\x27]: Coded text on a DV_TEXT node: local code "at0062" is not in the archetype\x27s terminology\n```\n\nIn `KDS_Laborbericht.opt`, both `at0041` and `at0062` exist (`buildWebTemplate` gives `at0041` an external `DV_CODED_TEXT` binding `//fhir.hl7.org/...`, while `at0062` is passed as a local/specimen status code).\n\nPossibly related to #255 / #332.'
```

### Draft 2: Minified bundles without `--keep-names` break `constructor.name` checks in OPT parser and RM serializer

- **Observed on:** `v0.21` when bundling `fhirconnect-ts` for the browser (`deno bundle --minify` without `--keep-names`; workaround in `demo/build.ts` passes `--keep-names`).
- **Details:** Internal OPT AST dispatch (`child.constructor.name` against `C_COMPLEX_OBJECT`, etc.) and RM serialization checks (`c.archetype_details.constructor.name === "ARCHETYPED"`) rely on unmangled class `Function.prototype.name` strings. Standard minification breaks these checks unless `--keep-names` (or equivalent minifier configuration) is enabled.

```sh
gh issue create -R ErikSundvall/ehrtslib \
  --title "Avoid relying on constructor.name for RM/OPT class dispatch (breaks minified browser bundles without keep-names)" \
  --body $'In `ehrtslib` `v0.21`, OPT parsing and RM serialization inspect `.constructor.name` (e.g. `C_COMPLEX_OBJECT`, `ARCHETYPED`). When downstream consumers bundle with `deno bundle --minify` (or similar JS minifiers) without `--keep-names`, mangled class names break OPT node dispatch and RM serialization.\n\nIf practical, a symbol/static tag property or `instanceof` / explicit `_type` discriminator would make browser bundling safe under default minification.'
```

### Related WebTemplate observation (`#332`)

- Comparing `indexOptXml` vs `indexWebTemplate` on `KDS_Vitalstatus` shows that `buildWebTemplate` does not carry structural `ITEM_TREE` node names in the WebTemplate tree (`optIdx.name` gives `"Item tree"` for `/content[openEHR-EHR-EVALUATION.vital_status.v1]/data[at0001]` and `/protocol[at0002]`, and `"Tree"` for `/context/other_context[at0001]`, whereas those structural node names are `undefined` in the WebTemplate index). When generating canonical compositions without an `.opt` file, callers fall back to node-id labels such as `"at0001"`.

---

## `SevKohler/FHIRconnect-spec`

Already tracked upstream: `#72`, `#74`, `#75`, `#80`, `#81`, `#82`, `#84`, `#85`, `#88`, `#90`, `#95`, `#96`, `#98`, `#99`.

### Draft 1: Published JSON Schemas (`v1.0.0`) reject valid mappings used in `FHIRconnect-mapping-lib` and `openFHIR`

- **Observed on:** Pinned spec commit `5046a6dd9ee34f5a1de152301778f302c55e3b7b`.
- **Details:** `model-mapping.schema.json` and `contextual-mapping.schema.json` reject `27/128` mapping files in `FHIRconnect-mapping-lib` and `56/281` files in `openFHIR` core tests (`D01` in [divergences](./divergences.md) / `packages/schema/patch.ts`, `fixtures/mappings/expected.json`):
  - Rule-level properties used in production mappings are absent from the schema: `link`, `mappingCode`, `participationsFunction`, `terminology`.
  - Top-level `mappings: null` (skeleton/commented-out mapping files).
  - Contextual queries: `context._query`.
  - Non-`R4` `spec.version` values (`STU3`, `R4B`, `R5`).

```sh
gh issue create -R SevKohler/FHIRconnect-spec \
  --title "Published JSON schemas omit valid v1.0.0 mapping fields (link, mappingCode, participationsFunction, terminology, spec.version != R4)" \
  --body $'Validating existing public v1.0.0 corpora against the schemas at commit `5046a6d` fails `27/128` files in `FHIRconnect-mapping-lib` and `56/281` files in `openFHIR` core tests because the published `model-mapping.schema.json` and `contextual-mapping.schema.json` omit:\n\n- Rule-level `link`, `mappingCode`, `participationsFunction`, `terminology`\n- Top-level `mappings: null`\n- `context._query` in contextual mappings\n- `spec.version` values other than `R4` (`STU3`, `R4B`, `R5`)\n\nAligning the schemas with what the mapping library and reference engine actually use would eliminate the need for downstream schema patching.'
```

### Draft 2: Clarify runtime semantics for terminology fallback, `mappingCode` empty returns, `data-absent-reason`, `Coding.display`, and round-trip rules

- **Related existing issues:** `#74` (Missing RM fields), `#80` (Add terminology to the spec), `#84`/`#85` (Composition layer / `LINK` output), `#88` (optional `openEHR`/`fhir` on `unidirectional`).
- **Details:** Real-world execution and bidirectional round-trips depend on behaviors where the current spec is silent (documented under `D32`, `D39`, `D68`, `D90`–`D92`, `R01`–`R11` in [NOTES.md](./NOTES.md) and [divergences.md](./divergences.md)):
  - Bare FHIR `code` -> `DV_CODED_TEXT` when no terminology hook or mapping binding supplies `terminology_id` (`D39`/`D90`, complements `#80`).
  - `mappingCode` returning empty or declining on optional vs `1..1` targets (`D68`/`D92`).
  - Bidirectional `data-absent-reason` extension <-> `ELEMENT.null_flavour` mapping table (complements `#74`).
  - `Coding` without `display` -> `DV_TEXT` vs `DV_CODED_TEXT` (`D91`).
  - Unidirectional and structural round-trip asymmetry expectations (`R01`–`R11`, complements `#88`).

```sh
gh issue create -R SevKohler/FHIRconnect-spec \
  --title "Clarify runtime behavior for bare code terminology lookup, mappingCode empty returns, data-absent-reason <-> null_flavour, and Coding without display" \
  --body $'During spec conformance testing we hit several areas where the v1.0.0 mapping grammar is silent and engines diverge (related to #74, #80, #88):\n\n1. Bare FHIR `code` -> `DV_CODED_TEXT` when no terminology binding/hook resolves `terminology_id`.\n2. `mappingCode` returning empty/null when writing optional vs mandatory (`1..1`) targets.\n3. Canonical `data-absent-reason` <-> `ELEMENT.null_flavour` value table.\n4. `Coding` without `display` -> `DV_CODED_TEXT` vs `DV_TEXT` fallback.\n\nDocumenting expected defaults in the spec (or marking them explicitly implementation-defined) would help cross-engine interoperability.'
```

---

## `SevKohler/FHIRconnect-mapping-lib`

Already tracked upstream (do not duplicate): `#9` (`specimen.v1.yml` BackboneElement), `#17`, `#20`, `#23`, `#24`, `#27`–`#36` (KDS procedure/diagnose/person/vitalstatus/medication mapping issues).

### Draft 1: Path typo `perfomer` (missing `r`) in 3 model mappings

- **Observed on:** Pinned commit `2ba7cf5dc9c37d135e06571ae0a8e58b702b3471`:
  - `model/evaluation/org.openehr/vital_status.v1.yml:51` (`openehr: $archetype/perfomer`)
  - `model/observation/org.openehr/laboratory_test_result.v1.yml:61` (`openehr: $composition/perfomer`)
  - `model/composition/org.openehr/report_result.v1.DiagnosticReport.yml:70` (`openehr: $composition/perfomer`)

```sh
gh issue create -R SevKohler/FHIRconnect-mapping-lib \
  --title "Typo 'perfomer' (missing 'r') in vital_status.v1.yml, laboratory_test_result.v1.yml, and report_result.v1.DiagnosticReport.yml" \
  --body $'Three model mappings at commit `2ba7cf5` use `perfomer` (missing the first `r`) instead of `performer` / intended RM attribute:\n\n- `model/evaluation/org.openehr/vital_status.v1.yml:51` (`openehr: $archetype/perfomer`)\n- `model/observation/org.openehr/laboratory_test_result.v1.yml:61` (`openehr: $composition/perfomer`)\n- `model/composition/org.openehr/report_result.v1.DiagnosticReport.yml:70` (`openehr: $composition/perfomer`)'
```

### Draft 2: Repository-wide integrity issues (duplicate `metadata.name`, dangling `extends`, empty file, unregistered `mappingCode` names)

- **Observed on:** Commit `2ba7cf5dc9c37d135e06571ae0a8e58b702b3471` (`fixtures/mappings/expected.json`):
  - **All-commented empty file:** `projects/org.openehr/EEHRxF/lab/bundle/lab_composition.yml` (parses to `null`).
  - **Duplicate `metadata.name`:**
    - `KDS_composition` across 6 projects: `projects/org.highmed/KDS/{fall,laborauftrag,person_pseudo,procedure,todesursache,vitalstatus}/KDS_composition.yml:4`
    - `KDS_Person.context` across `projects/org.highmed/KDS/person/person.context.yaml:4` and `projects/org.highmed/KDS/person_pseudo/pseudo_person.context.yaml:4`
  - **Dangling `extends`:** `projects/org.highmed/KDS/diagnose/KDS_composition.yml:9` extends `COMPOSITION.report_result.v1.Condition` (absent from the repository).
  - **Unregistered / undocumented `mappingCode` names:**
    - `dosageQuantityToRange` (`model/cluster/org.openehr/dosage.v2.yml:46`)
    - `rangeToText` (`model/cluster/org.openehr/dosage.v2.yml:76`)
    - `generateNarrative(...)` (`projects/org.openehr/IPS/{allergy,device,problem}/IPS_*_section.yml:63`)

```sh
gh issue create -R SevKohler/FHIRconnect-mapping-lib \
  --title "Repo-wide validation findings: duplicate KDS metadata names, dangling extends, commented-out file, and custom mappingCode names" \
  --body $'Validating all mapping sets in `2ba7cf5` surfaces four repo-wide lint/integrity issues:\n\n1. All-commented file (`null` YAML document): `projects/org.openehr/EEHRxF/lab/bundle/lab_composition.yml`.\n2. Duplicate `metadata.name` when indexing multiple projects together:\n   - `KDS_composition` in `projects/org.highmed/KDS/{fall,laborauftrag,person_pseudo,procedure,todesursache,vitalstatus}/KDS_composition.yml:4`\n   - `KDS_Person.context` in `projects/org.highmed/KDS/person/person.context.yaml:4` and `projects/org.highmed/KDS/person_pseudo/pseudo_person.context.yaml:4`\n3. Dangling `extends: COMPOSITION.report_result.v1.Condition` in `projects/org.highmed/KDS/diagnose/KDS_composition.yml:9`.\n4. Custom `mappingCode` identifiers with no standard registry/contract: `dosageQuantityToRange` (`dosage.v2.yml:46`), `rangeToText` (`dosage.v2.yml:76`), and `generateNarrative(...)` (`IPS_{allergy,device,problem}_section.yml:63`).'
```

---

## `openFHIR/openfhir`

Already tracked or resolved upstream (do not duplicate): `#79`, `#82`, `#88`, `#89`, `#161`; closed `#91` (`null_flavour` -> `data-absent-reason`), `#117`–`#120`.

### Draft 1: Stale FLAT-style path `context/_end_time` in KDS core test fixture `procedure.v1.yml`

- **Observed on:** Pinned commit `554a83b5bbf22ebdcfa21a710caed064fb5ac35d`:
  - `core/src/test/resources/kds/core/model/action/org.openehr/procedure.v1.yml:86,93,112` uses FLAT-style underscore `context/_end_time` (`targetAttribute: "_end_time"` and `openehr: "context/_end_time"`) instead of openEHR RM `end_time`.
  - Already updated to `end_time` in `FHIRconnect-mapping-lib`, while the bundled copy in `openfhir` still carries `_end_time` (as well as the `perfomer` typos noted above).

```sh
gh issue create -R openFHIR/openfhir \
  --title "KDS core test fixture procedure.v1.yml still uses FLAT-style context/_end_time instead of end_time" \
  --body $'In commit `554a83b`, `core/src/test/resources/kds/core/model/action/org.openehr/procedure.v1.yml` lines 86, 93, and 112 still reference `_end_time` (`targetAttribute: "_end_time"` and `openehr: "context/_end_time"`), whereas `FHIRconnect-mapping-lib` already uses the openEHR RM attribute `end_time`.'
```

### Reference note on observed oracle behaviors

When comparing `spec` vs `openfhir-compat` in [NOTES.md](./NOTES.md) and [divergences.md](./divergences.md), note that `core/src/test/resources/blood_pressure/blood-pressure.model.yml:173` already uses canonical `$archetype/feeder_audit`, and the remaining differences are documented openFHIR compatibility behaviors rather than silent failures (`D10` default `territory: DE`, `D32` `Coding.display` from `DV_CODED_TEXT.value`, `D39` synthesized `ValueSet/$expand?url=...` `terminology_id`, `D40` external refs from bare `Reference`, `D106` wall-clock `Bundle.timestamp`, and `D149` `<none>` INSTRUCTION placeholders).
