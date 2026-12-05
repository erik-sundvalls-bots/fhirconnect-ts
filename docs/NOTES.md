> **Provenance note.** Phase-0 research notes, imported from the working area. Paths like `golden/…` now live under `fixtures/golden/…`. FerroBRIDGE (BUSL-1.1) is a behavioural reference only: its column in the divergence table and its documentation-derived claims have been omitted from this committed copy. `tools/`, `repos/` and `smoke/` mentioned below are local, uncommitted work areas.

# fhirconnect-ts: setup & fact-finding notes (phase 0)

Written 2026-12-05 (Europe/Stockholm). Everything lives under `/workspace/fhirconnect-work`. Nothing was pushed, no repos created.
Legend: **[observed]** = I ran it on this box; **[claimed]** = taken from the project's own docs/changelog/issues, not independently reproduced.

## 1. Layout

| Path | What |
|---|---|
| `repos/` | shallow clones (see §2) |
| `oracle/` | Java batch harness around openFHIR core (`Oracle.java`, `run.sh`, job lists `jobs-*.json`, raw outputs `out/`, `results-*.txt`) |
| `golden/` | **561 golden pairs** from the oracle + `STATS.tsv`, `ERRORS.tsv`, `manifest.json`; `http-rest-openfhir-bp/` (real REST calls); `spec-rest-api/` (spec's own REST examples) |
| `bench/` | `semdiff.py` (semantic JSON diff), `roundtrip_jobs.py`, `rt_report.py`, openFHIR round-trip baseline |
| `smoke/` | Deno smoke tests for ehrtslib + fhirpath.js (`smoke.ts`, `smoke2.ts`, `cdn.ts`) |
| `tools/` | Maven 3.9.9, Rust 1.99.1 (rustup), .NET SDK 10.0.404, MongoDB 7.0.14, `start-openfhir.sh`, FerroBRIDGE debug build `ferro-target/debug/ferrobridge`, python venv (jsonschema, pyyaml) |
| `inventory.py/json`, `genjobs.py`, `mkgolden.py`, `validate_schemas.py`, `schema-validation.json` | scripts + data used below |
| `logs-*.txt` | raw build/test logs |

Reproduce: `export PATH=$PWD/tools/apache-maven-3.9.9/bin:$PATH; cd repos/openfhir && TZ=Europe/Ljubljana mvn -B install -DskipTests` then `python3 inventory.py && python3 genjobs.py` (jobs), run `oracle/run.sh oracle/jobs-shardN.json`, `python3 mkgolden.py`.

## 2. Every FHIRconnect implementation / asset found

| # | Project | Lang | License | Status (as of 2026-12-05) | Role | Exercised here |
|---|---|---|---|---|---|---|
| 1 | [openFHIR/openfhir](https://github.com/openFHIR/openfhir) (ex Medblocks/Gasper Andrejc; 3.1.0-SNAPSHOT `develop@554a83b`) | Java 17+/Spring Boot, Archie + EHRbase SDK + HAPI | Apache-2.0 | Active (commits 2026-12-04). OSS edition "not for production"; Enterprise edition (open-fhir.com) adds terminology server, auth, perf. STU3/R4/R4B/R5 | **Reference engine**, both directions + AQL | **Yes**: built; 1006 own tests green; oracle + REST both directions (§3) |
| 2 | [medblocks/openFHIR](https://github.com/medblocks/openFHIR) | Java | Apache-2.0 | Stale (2026-03-05), predecessor of #1 | History only | cloned only |
| 3 | [SevKohler/FHIRconnect-spec](https://github.com/SevKohler/FHIRconnect-spec) (`5046a6d`, rendered site v1.0.0) | AsciiDoc + 2 JSON Schemas | Apache-2.0 | Active-ish (2026-10-29). ~4.5k lines adoc | **The spec** | read; schemas used (§5) |
| 4 | [SevKohler/FHIRconnect-mapping-lib](https://github.com/SevKohler/FHIRconnect-mapping-lib) (`2ba7cf5`) | YAML + OPT + FHIR/openEHR examples | Apache-2.0 | 2026-10-30. README says "v1.0.0 currently has no implementation; openFHIR only supports 0.9.0" **(contradicted: openFHIR runs v1.0.0, §3/§6)** | Mappings (KDS, IPS, EEHRxF lab) + examples | yes, oracle runs |
| 5 | [FerroHEALTH/FerroBRIDGE](https://github.com/FerroHEALTH/FerroBRIDGE) v0.0.32 (`390ce182`) — **the FerroEHR-family implementation** (FerroEHR itself is the CDR; FerroBRIDGE is its FHIR/OMOP bridge) | Rust (pure; crates `fhirconnect`, `openehr-mapping-core`, ...) | **BUSL-1.1** (Cadasto B.V.) — not usable as a port source for Apache-2.0 code | Very active. Implements FHIRconnect 1.0.0 `$tofhir`/`$toopenehr` + FHIR R4 facade + OMOP | Strict second engine; self-reports mapping-lib conformance **32/129** (97 "held upstream") | **Yes**: built (5m25s debug), `ferrobridge mapping check` run on lib [observed]; `serve` + `/fhir/$tofhir` reachable; full KDS run blocked by lib defects (§6) |
| 6 | [veratech-es/vscode-fhir-connect](https://github.com/veratech-es/vscode-fhir-connect) (David Moner, veratech.es) | TypeScript (LSP, 6.3k LOC) | Apache-2.0 | Active (2026-11-30) | **Editor tooling, not an engine**: schema/path validation vs OPT/ADL/StructureDefinition; "run mapping" delegates to an openFHIR ≥3.0.3. Ships fixtures `mapping-lib-0.9.0` and `1.0.0` + OPTs. Only other veratech-es repos: OMOP/ETL (no FHIRconnect engine) | cloned; reusable TS reference for path resolution/validation |
| 7 | [GinoCanessa/dotnet-fhirconnect](https://github.com/GinoCanessa/dotnet-fhirconnect) | C# (.NET 10, Firely) | MIT | Pre-alpha v0.x (2026-06-23): only `EVALUATION.vital_status.v1` walked both ways; narrow FHIRPath normaliser; not AOT | Third engine (tiny coverage) | built/tested: see §3.4 |
| 8 | [better-care/fhir-connect-mapping-spec](https://github.com/better-care/fhir-connect-mapping-spec) | Spec + Java reference impl (not published) | Apache-2.0 | **Archived** 2025-03-04. Original v0.x grammar (2 layers) | Historical; Better's engine not public | cloned (src has Java spec parser bits) |
| 9 | [openFHIR/openfhir-hapi-interceptor](https://github.com/openFHIR/openfhir-hapi-interceptor), [openfhir-firely-plugin](https://github.com/openFHIR/openfhir-firely-plugin) | Java / C# | Apache-2.0 / other | Wrappers that call an openFHIR engine from HAPI / Firely servers | Not engines | cloned |
| 10 | [openFHIR/intellij-fhir-connect](https://github.com/openFHIR/intellij-fhir-connect), [SevKohler/FHIRconnectTools](https://github.com/SevKohler/FHIRconnectTools) | Java / Kotlin+Python skills | Apache-2.0 | Tooling (IntelliJ plugin; Claude skills incl. a Python test harness that drives openFHIR or dotnet-fhirconnect) | Not engines; harness idea reusable | cloned |
| 11 | Misc: `fhir-openehr-ips-integration` (IPS facade demo on openFHIR), `Marcvanaalten/fhirconnect-mappings`, `wg-hl7-openehr-ch/immunization-fhirconnect` (README only), `martinkochdesign/FHIRconnect_schema_explorer`, `freshehrteam/FHIRconnect-mapping-lib` (fork) | mixed | mixed | small | extra mapping content / demos | first 3 cloned |
| 12 | openFHIR Enterprise (open-fhir.com); public sandbox `https://sandbox.open-fhir.com/atlas` | Java (closed additions) | commercial | Atlas UI reachable (HTTP 200); API probe `/openfhir/actuator/health` → 401, i.e. behind auth | Hosted/closed | **Not exercised** (needs account; could be used for sanity cross-checks of enterprise-only behaviour, e.g. terminology) |
| 13 | Better's original engine ("FHIRConnect" in Better Platform) | Java | closed | no public API/demo/docs beyond the archived spec | closed | not exercisable |
| 14 | FerroBRIDGE hosted/Docker | image `ghcr.io/ferrohealth/ferrobridge` (amd64/arm64), docs `ferrobridge.eu/docs` | BUSL | public docs + image; no hosted demo found | closed-ish | docker unavailable on box → built from source instead |
| 15 | openFHIR Atlas sandbox (`sandbox.open-fhir.com/atlas`) + openFHIR IntelliJ plugin (`openFHIR/intellij-fhir-connect`, Apache-2.0) | hosted UI / Kotlin-Java | n/a / Apache-2.0 | public sandbox UI | tooling | [claimed: external research, unverified] new vs §2. To check: whether the sandbox exposes a callable `$tofhir`/`$toopenehr` endpoint (could serve as an extra oracle without local MongoDB). |
| 16 | openFHIR Enterprise (Syntaric d.o.o.) | Java | commercial | closed | superset of OSS: Postgres, Kafka, terminology server, OPT sync, RBAC, git-backed mapping sync | [claimed: external research, unverified] Known from the openFHIR README in part (OSS edition says not for production). Not exercisable; only public docs. |
| 17 | RSO Zuid-Limburg mappings (`RSO-Zuid-Limburg/RSO-ZL-clinical-models`) | YAML corpus run through openFHIR | licence unchecked | open | FHIRconnect mapping corpus for a Dutch PoC | [claimed: external research, unverified] New candidate corpus for the benchmark (a third corpus besides `core` and `lib`). Check licence before importing anything. |
| 18 | `veratech-es/vscode-fhir-connect`, `CKMFHIRLogicalModel` | TypeScript / other | Apache-2.0 (claimed) | open | authoring tooling, no engine | Already known as editor tooling (row on Veratech); `CKMFHIRLogicalModel` is new. Possible reuse of the VS Code extension's schemas for WP1 after licence check. |
| 19 | FerroBRIDGE `fhir-types` / `hl7v2-types` crates | Rust | Apache-2.0 (claimed, separate from the BUSL engine) | open | FHIR type model crates | [claimed: external research, unverified] New. Only relevant as a licence-clean *reference* for an R4 element table (WP5); verify the crate licence in its own repository before looking at it. FerroBRIDGE also has OMOCL (OMOP) and `eehrxf` crates: out of scope. |
| 20 | EHRbase `fhir-bridge` (archived), vitagroup HIP CDR-Bridge, DIPS, Nedap | Java / closed | Apache-2.0 / commercial / none | archived / closed | not FHIRconnect (custom code or proprietary DSL) | [claimed: external research, unverified] Context only: none implement FHIRconnect; no engine to benchmark. |
| 21 | Paper: Kohler et al., arXiv:2511.14618 (npj Digit. Public Health 2026) | n/a | n/a | open | evaluation of FHIRconnect with openFHIR | [claimed: external research, unverified] New reading item; not read yet. |

Searches (GitHub code/repo search, web) found **no** Python, Go, Kotlin, JS/TS or Medblocks-JS FHIRconnect *execution* engine; JS/TS only has the veratech editor tooling (consistent with issue #340's "no JS/TS engine exists"). Medblocks's open code is openFHIR; they also run blogs/podcast but no second engine.

## 3. Oracle: openFHIR builds and runs

### 3.1 Build/run [observed]
- JDK 21 present; Maven installed to `tools/`. `mvn -B -q -DskipTests install` OK (all 5 modules). `TZ=Europe/Ljubljana mvn -B -pl core test` → **1006 tests, 0 failures, 0 errors, 35 skipped, BUILD SUCCESS** (log `logs-openfhir-core-tests.txt`). (Do not run with `-o` offline first time: surefire provider needs download.)
- **In-process oracle** (`oracle/Oracle.java`, same wiring as openFHIR's `GenericTest`): batch jobs `{context, modelsDir, opt, input, direction}`; JVM startup ≈5 s, per job setup ≈1 s, mapping 2–5 ms warm (first call ≈2 s). Output canonical JSON + FLAT (toopenehr) / FHIR JSON (tofhir).
- **REST oracle**: MongoDB 7.0.14 binary + `engine/target/open-fhir-engine-3.1.0-SNAPSHOT.jar` via `tools/start-openfhir.sh` (mongod :27117, engine :18080; bootstrap dir loads `*.context.y*ml`, other YAML = models, `*.opt`). Calls that worked: `POST /openfhir/tofhir?templateId=Blood%20Pressure` (FLAT in → Bundle, 3 Observations), `POST /openfhir/toopenehr?templateId=...` (Bundle → canonical COMPOSITION), and the **spec operation** `POST /$tofhir` with `Parameters` (→ Bundle with an extra `Provenance`). Captured in `golden/http-rest-openfhir-bp/`.

### 3.2 Golden fixtures [observed]
`golden/<src>/<context>/<direction>/NNN/{input.json, oracle-output.json, [oracle-output.flat.json], meta.json}` — **561 pairs**:

| source of mappings | tofhir ok / attempted | toopenehr ok / attempted | note |
|---|---|---|---|
| `core` = mappings+fixtures vendored in openFHIR (`core/src/test/resources`; 29 contexts with OPT) | 173 / 206 | 344 / 348 | KDS 12 modules, IPS(slotcontext), EPS, NEWS2, growth chart, allergies (STU3), blood pressure ×5 variants, problem list NL, medication order, interoplab |
| `lib` = current `FHIRconnect-mapping-lib` main + its own examples (17 contexts) | 19 / 40 | 25 / 42 | many lib contexts do not load in openFHIR (10× `NPE mappers is null` = dangling extension/model names), others fail on FLAT parts the template lacks (`UnmarshalException: Could not consume Parts ...`) |
| REST (`http-rest-openfhir-bp`) | 1 + 1 + 1 | | legacy `/openfhir/*` and `$tofhir` |
| spec REST examples (`spec-rest-api/`, 7 files, verbatim from rest-api.adoc) | | | requests + expected response shapes; KDS_Fall_einfach |

Errors are classified in `golden/ERRORS.tsv`. These are **oracle results, not truth**: where openFHIR errors on valid-per-spec input the pair is excluded; where it succeeds it may still deviate from the spec (§6). Also exported: FerroBRIDGE linter verdicts (kept locally, not committed: BUSL-derived output).

### 3.3 Round-trip baseline (openFHIR vs itself) [observed]
`bench/roundtrip-baseline-summary.txt`: for 165/172 canonical compositions, openEHR→FHIR→openEHR with openFHIR recovers **mean 90.3 % (median 96.3 %) of leaf values** (precision 99.1 %), per context from 28.5 % (pseudo_person: template mismatch) to 100 % (Todesursache, Vitalstatus, Laborauftrag). This is the bar fhirconnect-ts must meet/explain, with `bench/semdiff.py` (ignores ids/uuids/`_type`/meta/text, order-insensitive).

### 3.4 dotnet-fhirconnect (MIT, pre-alpha) [observed]
.NET SDK 10.0.404 installed under `tools/dotnet`. Needs `-p:NuGetAudit=false -p:TreatWarningsAsErrors=false` (NU1902 vulnerability audit is an error otherwise; command-line only, repo untouched). `dotnet test -c Release`: **118 tests pass** (109 core + 9 CLI), 0 fail. CLI: `transform -d to-fhir|to-openehr -m <bundle root> -i <in> -o <out>`; `validate`. Ran KDS Vitalstatus (same input as the openFHIR oracle golden `golden/core/*Vitalstatus*/tofhir/000`) → `golden/dotnet-vitalstatus-tofhir.json`. First impl-vs-impl diff via `bench/semdiff.py`: 9/10 leaves common (F1 0.90); dotnet is missing `status: final`, and adds a bogus `performer[].display = "DotnetOpenEhr.Rm.Common.PartySelf"` (leaks a type name); output is a bare Observation (openFHIR here also yields one Observation entry in a Bundle). Only vital_status is mapped; it is useful as a third voice on that archetype, not as a general oracle.

## 4. Inventory of mappings / templates / examples [observed]
- **mapping-lib main**: 128 FHIRconnect YAML files with `grammar` (61 model, 49 extension, 18 context; FerroBRIDGE counts 129 incl. one empty doc), 25 `.opt` (KDS 12, IPS 6+6 dupes, EEHRxF lab 1), 852 JSON files (mostly FHIR IG package examples: KDS 646 files, IPS 127, EEHRxF 79). Curated example pairs: KDS 11 modules × 3 FHIR + 3 openEHR, IPS 3 openEHR, lab 6 FHIR bundles.
- **openFHIR test resources**: 962 files, 127 Java test classes; 281 mapping YAMLs (grammar v0.0.1:45, v0.9.0:5, v1.0.0:231); expected-output fixtures `toFHIR/output`, `toOpenEHR/output` per KDS module (carry `//` comments → strip before JSON parse). 35 skipped tests ( @Ignore reasons e.g. KDS Diagnose "Condition would reference itself").
- **Runnable through openFHIR as oracle**: all 25 core contexts with ≥1 golden pair incl. 12 KDS; 11 of 17 lib contexts (EEHRxF lab 6/6, KDS studienteilnahme 6/6, medikationseintrag, fall, procedure, laborbericht partially).
- **FerroBRIDGE own corpus** (BUSL: use for local differential runs only, never copy into the Apache repo): 63 contexts, ~100 model/extension files in `crates/fhirconnect/tests/fixtures`, REST fixtures, testkit OPTs/compositions.
- **veratech fixtures** (Apache-2.0, redistributable): `test/fixtures/mapping-lib-0.9.0|1.0.0` incl. OPTs.

## 5. Spec vs mapping-lib vs schemas [observed, `validate_schemas.py`, JSON Schema draft-07]
Published model/context schemas (`FHIRconnect-spec/modules/ROOT/attachments/*.schema.json`) vs the lib:
- **mapping-lib main: 101 valid / 27 invalid of 128.** Causes: `link` not allowed (22 files), `mappingCode` not allowed (12), `mappings: null` (3).
- openFHIR vendored kds/core: 82 / 22 invalid; all openFHIR test mappings (any grammar): 225 / 56 invalid.
- FerroBRIDGE **linter on lib main** [observed]: 32 errors: duplicate `metadata.name` (`KDS_composition` ×6 dirs), dangling refs (`CLUSTER.lebensphase.v0`, `COMPOSITION.report_result.v1.Condition`, `KDS_person_data.v0`, ...), `extension: add` used in non-extension files, `$composition/context` condition roots, `reference` mappings without `$reference`, `generateNarrative(...)` mappingCode unknown, one empty document (`lab_composition.yml`).
=> fhirconnect-ts must ship a **patched/superset schema** (source-repo version + `link`/`mappingCode`/`participationsFunction`/`conceptmap`/`slotContext`) plus a semantic validator, and a configurable strictness profile.

## 6. Known divergences: spec vs implementations (feeds configurable behaviour)

`fhirconnect-ts` default = **spec** wherever the spec is decisive; where the spec is silent/inconsistent the default is the *safest* choice named below and a config knob exists. Every row becomes a named option in `FhirconnectOptions` and a differential test.

| ID | Topic | Spec says | openFHIR | FerroBRIDGE | dotnet-fhirconnect | mapping-lib | fhirconnect-ts default → option |
|---|---|---|---|---|---|---|---|
| D01 | Published JSON Schema completeness | schema = normative grammar | n/a (own Jackson model) | (omitted: BUSL-licensed source; see local notes) | own | uses `link`, `mappingCode` outside schema (27/128 invalid) [obs] | accept superset schema; `validation.schema: 'published'|'source-patched'|'strict'` |
| D02 | Keyword case (`unidirectional`, `$openehrRoot`) | prose inconsistent (`openehr->fhir`, `openEHRCondition`) | tolerant (case-insensitive in practice [claimed]) | (omitted: BUSL-licensed source; see local notes) | ? | 21/50 `unidirectional` values mis-cased [claimed] | case-insensitive values + warning → `keywordCase: 'insensitive'|'strict'` |
| D03 | `metadata.name` uniqueness / resolution | "a unique id" | name lookup per template repo; order depends on DB [claimed]; lib → `mappers is null` NPE ×10 [obs] | (omitted: BUSL-licensed source; see local notes) | ? | 6× `KDS_composition`, dangling refs [obs] | error on duplicate within a loaded set; `resolution: 'strict'|'nearest-folder'` (veratech heuristic) |
| D04 | Condition keys | `targetAttributes`/`criterias` plural arrays, OR across attrs | ≤2.x first attribute only; plural OR since 3.0.0 [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | mixed | plural + OR; `acceptSingularConditionKeys: true` |
| D05 | `unidirectional` location | under `spec` | also accepted at document root (2.2.5) [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | `spec.unidirectional` and root | `spec` only; `acceptRootUnidirectional: false` |
| D06 | Extension application order | silent | DB result order, nondeterministic [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | declaration order, collision = error; `extensionOrder` |
| D07 | `^` / `../` path operators | one sentence | `^` unimplemented [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | uses `^`? (check) | implement; `caretSemantics: 'compile-time'` default until spec clarifies |
| D08 | Date/time | lexical primitives both RMs | ≤3.0.1 re-rendered `dateTime`/`instant` in server zone, truncated seconds [claimed]; `DV_DATE→dateTime` silently dropped until Unreleased fix [changelog]. **Current oracle keeps input offsets in both directions** (tofhir: openEHR date-times stay lexical; toopenehr: e.g. `2024-02-21T16:46:17+01:00`, not UTC) [obs] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | preserve lexical form; per-direction (`dateTimeNormalisation: 'lexical'\|'normalised' \| { toFhir, toOpenEhr }`). Both `spec` and `openfhir-compat` default both sides to `lexical` |
| D09 | Non-percent `DV_PROPORTION` | `Ratio` or two DV_QUANTITY; `type` "manual mapping should cover" | invents 2 extension URLs `proportion-denominator`/`proportion-kind` [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | refuse (typed diagnostic); `proportionExtensions: false` |
| D10 | Composition defaults | `defaults-for-fields.adoc`: recommended composer/start_time/setting/language/territory/category | **territory=`DE` hard-coded: 369/369 toopenehr outputs [obs]** | (omitted: BUSL-licensed source; see local notes) | ? | n/a | caller-supplied `compositionDefaults` (required if mapping lacks), recorded in feeder_audit; `legacyDefaults: 'none'|'openfhir'` |
| D11 | Partial results | `Fail.adoc`: strict recommended; all or fail | warn-and-continue via issue collector (`failFast` default in unit tests) [obs/claimed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | `strictness: 'fail'` (spec) \| `'warn'` |
| D12 | Provenance on `$tofhir` | rest-api.adoc: engine generates `Provenance` every run | `/$tofhir` yes (4th entry) [obs]; legacy `/openfhir/tofhir` no [obs] | (omitted: BUSL-licensed source; see local notes) | n/a | n/a | yes in API-level op; `emitProvenance` |
| D13 | FHIR ids in Bundle | id-management: deterministic hash of composition UID + entry path | random UUID; **`Observation.id = "#<uuid>"` and `fullUrl "#<uuid>"`** [obs]: `#` is not valid in FHIR `id` | (omitted: BUSL-licensed source; see local notes) | ? | n/a | deterministic hash; `idStrategy: 'deterministic'|'uuid'|callback` |
| D14 | Multiple start-archetype occurrences | silent | one resource per occurrence (own) | (omitted: BUSL-licensed source; see local notes) | ? | n/a | per occurrence; `occurrences: 'each'|'first'` |
| D15 | Canonical JSON `_type` | RM JSON may omit `_type` when type implied | Archie writes none for `archetype_details`, `archetype_id`, `template_id`, some `data` (map keys) [obs: 189 fixtures] | (omitted: BUSL-licensed source; see local notes) | n/a | n/a | **ehrtslib must infer implied `_type`** (ehrtslib change, §ehrtslib) |
| D16 | FLAT naming | spec requires FLAT *and* canonical input | EHRbase-SDK FLAT naming is the engine's internal data model | (omitted: BUSL-licensed source; see local notes) | no | examples use FLAT | canonical-JSON-first internal model; FLAT via adapter, `flatDialect: 'ehrbase'|'ehrtslib'` |
| D17 | Grammar versions | v1.0.0 only | v0.0.1, 0.9.0, 1.0.0 all load [obs] | (omitted: BUSL-licensed source; see local notes) | v1.0.0 | README claims openFHIR only 0.9.0 [contradicted] | 1.0.0 only (+ optional legacy loader) |
| D18 | Mapping vendoring drift | n/a | openFHIR vendored KDS ≠ lib main (many files differ) [obs, diff -rq] | (omitted: BUSL-licensed source; see local notes) | own | main | test both corpora, report per corpus |
| D19 | FHIR versions | R4 (spec examples) | STU3/R4/R4B/R5 | (omitted: BUSL-licensed source; see local notes) | R4/R4B/R5 | R4 | R4 first; R4B/R5 phase 2 per #340 |
| D20 | `manual` blocks with several paths | "merge inside manual" | overwrote each other until 3.0.0 [claimed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | merge |
| D21 | Schema release pinning | normative JSON schemas on `main` were edited in place under the static v1.0.0 tag ([claimed: external research, unverified], upstream #856 via FerroBRIDGE #477). Our own §5 finding (rendered v1.0.0 copy lacks `slotContext`) is consistent with that [observed] | unknown | (omitted: BUSL-licensed source; see local notes) | ? | n/a | vendor schemas pinned to commit `5046a6d` with a hash check; `validation.schema` (D01) names the profile; report the pin in diagnostics |
| D22 | Prose defects in spec | `meta.url` is not a FHIR element but the spec says engines look up context mappings by it [observed: `concept-mappings.adoc:67`]; `../` is not valid openEHR path syntax; some data-type table fields correspond to no RM/FHIR element ([claimed: external research, unverified] for the last two) | permissive path parsing [claimed: external research, unverified] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | interpret `meta.url` as `meta.profile[]` canonical URL (documented), `pathSyntax: 'strict'|'lenient'` (extends D07) |
| D23 | `append` extension keeps all attributes | an `append` should only add; engines may drop `manual`, `reference`, `conceptmap`, `unidirectional` on the base rule ([claimed: external research, unverified], FerroBRIDGE #177) | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | preserve all base-rule attributes; one regression test per attribute (WP2) |
| D24 | Failure scope of a slotted child's `preprocessor` | spec silent: drop only the slotted sub-tree or abort the parent? ([claimed: external research, unverified]) `preprocessor` itself is real [observed: `HierarchyMappings.adoc`, `Conditions.adoc`] | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | `slotFailure: 'subtree'` (warning, default under `strictness: 'warn'`) | `'abort'` (default under `strictness: 'fail'`) |
| D25 | `followedBy` over nested repetition | per-parent-occurrence iteration vs flattened cross-product of child matches ([claimed: external research, unverified]) | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | per-parent-occurrence (matches spec recurrence wording); `followedByIteration: 'per-parent'|'cross-product'` |
| D26 | Legacy (Better v0.x) syntax | `alwaysBundled`, `DOSAGE` shadow root, Observation-only conditions, `format` are pre-1.0 ([claimed: external research, unverified]). **The same research also lists `fhirConfig`, `openEhrConfig` and `type: NONE` as legacy/invalid; this is contradicted by our observation:** they are in the v1.0.0 spec's own examples (`manual.adoc`, `SlotArchetypes.adoc`, `HierarchyMappings.adoc`) and used in 62 / 60 / 32 lib mapping files; `alwaysBundled` occurs in none of our corpora | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | accept `fhirConfig`/`openEhrConfig`/`type: NONE`; reject `alwaysBundled` etc. with a typed diagnostic; optional legacy loader stays under D17 |
| D27 | Coded-text gaps | `preferred_term` <-> `Coding.display`, `defining_code` <-> `Coding.userSelected`, `TERM_MAPPING.match` <-> ConceptMap equivalence not defined deterministically (spec issue #69, [claimed: external research, unverified]). The spec's `CODE_PHRASE`/`DV_CODED_TEXT` pages list `userSelected` with no mapping [observed] | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | do not invent; carry `match`/`userSelected` only when the mapping says so; `codedText: {userSelected, termMappingMatch}` options, off by default; report loss as `fc-datatype-lossy` |
| D28 | `DV_INTERVAL<DV_DATE_TIME>` -> `Period`, `DV_PARSABLE` | incompletely specified (upstream #93, [claimed: external research, unverified]) | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | refuse with typed diagnostic unless the mapping names the pairing (same posture as D09) |
| D29 | Cyclic references, Bundle splitting | cycle handling not formalised (upstream #94); splitting a Bundle into compositions by `meta.profile` is engine design ([claimed: external research, unverified]) | ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | cycle detection with diagnostic `fc-ref-cycle`; split by matching context `profile.url` against `meta.profile`; `bundleSplit` option |
| D30 | REST: unknown context parameters | newer REST chapter requires rejecting unknown context parameters ([claimed: external research, unverified]; check against `golden/spec-rest-api/` and the chapter in our spec clone) | extra params tolerated? ? | (omitted: BUSL-licensed source; see local notes) | ? | n/a | reject in `strictness: 'fail'`, ignore with warning in `'warn'` |
| D31 | YAML `"value"#comment` (no space before `#`) | YAML 1.2 rejects it | accepted by openFHIR's parser [obs] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | insert the space, warn, keep the source text; `tolerantComments` (default true; error when disabled) |
| D32 | `Coding.display` invented from `DV_CODED_TEXT.value` | no obligation to invent `display` | openFHIR sets `Coding.display = DV_CODED_TEXT.value` when `preferred_term` is absent [observed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | invent only in the `openfhir-compat` profile (WP7) |
| D33 | Period vs other types on a choice element | silent | `x.as(Period)` parts are deferred; the Period is dropped when another type already filled the same choice element [observed] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | same as openFHIR (observed, WP7); no dedicated option yet |
| D34 | `CODE_PHRASE.preferred_term` on toOpenEhr | optional; no obligation to copy `Coding.display` | openFHIR does not write `preferred_term` [obs] | (omitted: BUSL-licensed source; see local notes) | ? | n/a | our `DV_CODED_TEXT` codec copies `Coding.display` into `preferred_term`; ignored only in the `openfhir-compat` bench profile |
| D35 | Rules whose openEHR path is not in the template | (silent in the prose) | warn and skip the mapping and its children (`HelpersCreator`, [observed]) | (omitted: BUSL) | ? | n/a | `missingTemplateNode: 'keep'` (default, warning + still emit) or `'skip'` (openFHIR) |
| D36 | `/` vs `//` against the template | openEHR paths: `/` child, `//` descendant | every segment is a shallowest-descendant match; `//` is a no-op (`AqlToFlatPathConverter`, [observed]) | (omitted: BUSL) | ? | n/a | `pathAxis: 'child'` (default) or `'descendant'` (openFHIR) |
| D37 | A context (or `slotArchetype`/`slotContext`) names a mapping that is not in the set | the context lists mapping names; a dangling name is an error (no resolver behaviour defined) | the reference is dropped, the rest compiles [observed: person, person_pseudo, EPS and EHDS lab corpora contain dangling names and still ran] | (omitted: BUSL) | ? | n/a | `unresolvedName: 'error'` (default) or `'skip'` (openFHIR; warning `fc-compile-unresolved-name`) |

Rows with "?" for dotnet-fhirconnect are unknown: it covers one archetype only (see §3.4).


### 6b. Round-trip loss classes (openEHR -> FHIR R4 -> openEHR) — [claimed: external research, unverified]

From external research C; each row needs confirmation against the spec data-type tables (WP6) and our round-trip baseline (`bench/roundtrip-baseline-summary.txt`). Policy for fhirconnect-ts: never invent data; report each loss as a typed diagnostic (`fc-datatype-lossy`, with `dataPath`), and make carrier extensions opt-in options.

| ID | Type / structure | Likely loss on round trip |
|---|---|---|
| R01 | `DV_QUANTITY` | `accuracy`, `accuracy_is_percent`, `magnitude_status`, reference ranges when not inside `Observation`, `precision` |
| R02 | `DV_TEXT` / `DV_CODED_TEXT` | `encoding`, `language`, `formatting`, `hyperlink`; `TERM_MAPPING.match/purpose` (see D27) |
| R03 | `DV_PROPORTION` | `type` (PROPORTION_KIND), `precision`; units asymmetry with `Ratio` (see D09) |
| R04 | `DV_ORDINAL` / `DV_SCALE` | numeric value vs coded symbol unless an `ordinalValue`-style carrier is used |
| R05 | `DV_INTERVAL<T>` | `lower_included`/`upper_included`, unbounded flags; date granularity (see D28) |
| R06 | `DV_DURATION` | composite ISO 8601 durations normalised to one UCUM unit (calendar drift) |
| R07 | `DV_DATE/TIME/DATE_TIME` | partial dates/times, fractional seconds, offsets, `accuracy` (see D08) |
| R08 | `DV_BOOLEAN` | archetypes constrained to `true`: FHIR explicit `false` has no slot |
| R09 | `DV_MULTIMEDIA` / `DV_PARSABLE` | `charset`, integrity/compression fields, `thumbnail`, `formalism` |
| R10 | `DV_URI` / `DV_EHR_URI` / `DV_IDENTIFIER` | internal `ehr://` links; issuer vs `system`/`assigner` |
| R11 | structure | `ELEMENT.null_flavour`/`null_reason`, `feeder_audit`, nested `CLUSTER`/slots, ordering of repeated nodes, `HISTORY`/`EVENT` kind (point vs interval), `ISM_TRANSITION`, `PARTICIPATION`, `LINK` |


## 6c. Spec data-type table findings (WP6) — [observed]

- **NULL_FLAVOUR codes 253 vs 271.** The FHIRconnect `NULL_FLAVOUR.adoc` table labels every `253` row "unknown", and also has a default row `unknown` / 271 plus a default row `unknown` / 253 described as "no information" for FHIR `unknown`. The openEHR terminology (null_flavours) names **253 "no information"** and **271 "unknown"**. fhirconnect-ts uses the terminology names. FHIR `unknown` maps to 271; the other data-absent-reason codes that the table maps to 253 become "no information". A round trip of FHIR `unknown` is therefore 271, not 253.

- **DV_IDENTIFIER gaps (R10).** The spec table maps `assigner`↔`assigner`, `value`↔`id`, and `type.coding` (first)↔`type`. It has no counterpart for openEHR `issuer` or for FHIR `Identifier.system`, `use`, or `period`. Codecs report these as `fc-datatype-lossy` (R10) and do not invent a `system` from `issuer`.

## 7. ehrtslib: facts for consuming it

- Repo `ErikSundvall/ehrtslib` `34c2434`, v0.20.0 (tag `v0.20`, released 2026-11-26). **Not on JSR/npm** (jsr.io/@ehrtslib/ehrtslib 404; npm `ehrtslib` not found). Consumption options (docs/library-package.md): (a) git tag via CDN `https://cdn.jsdelivr.net/gh/ErikSundvall/ehrtslib@v0.20/mod.ts` — **[observed]** works in Deno (`EHRTSLIB_VERSION 0.20.0`), also browser-friendly; (b) source zip from GitHub Release; (c) single-file ESM bundles `ehrtslib-<v>*.min.js`; (d) git submodule/vendor. Exports: `.` (`mod.ts`: namespaces `rm`, `am`, `base`, `parser`, `serialization`, `validation`, `generation`, `meta`, `term`, `lang`), `./full`, `./contribution-builder`, ...
- **Gotcha [observed]**: ehrtslib sources use bare specifiers (`fast-xml-parser`, `yaml`, `canonicalize`, `fflate`, `@std/*`), resolved only via ehrtslib's own `deno.json` import map → consumer's `deno.json` must replicate them (done in `smoke/deno.json`). Terminology XML is read from CWD (`terminology_data/…`) → browser needs bundling/fetch hook.
- Tests [observed]: `deno task test` → **1493 passed, 2 failed, 8 ignored (53 s)**. Both failures are environmental: the ITS-XML XSD fixtures are missing (`deno task refresh:openehr-its-xml` needs network; `xmllint` from `libxml2-utils` is also needed) and a write to `/opt/cursor/artifacts/…` is not permitted.
- Capabilities used here **[observed in `smoke/`]**:
  - `parser.parseOptXml(xml)` → OPERATIONAL_TEMPLATE; `serialization.buildWebTemplate(opt)` → WebTemplate: **34/34** OPTs from lib+openFHIR parse and build.
  - Canonical JSON deserialization **[observed 2026-12-05, 155 distinct compositions = 176 paths = the 189 canonical oracle jobs]**: `serialization.JsonCanonicalDeserializer` is deliberately lean and requires `_type` on every object, so it reads **0/155** of the corpus (they omit `_type` where the RM attribute type is concrete, which ITS-JSON allows). **Use `new serialization.JsonConfigurableDeserializer(serialization.CANONICAL_JSON_DESERIALIZE_CONFIG)`** (`{ strict: true }`): it infers an omitted `_type` from the declared RM attribute type, throws on an omitted `_type` on an abstract slot (`PARTY_PROXY`, `DATA_VALUE`, `ITEM_STRUCTURE`, ...), on unknown attributes and on unknown types. **155/155** deserialize, reserialize losslessly (ignoring `_type`) and get the same types as the ITS-JSON rule (default lenient mode also reads 155/155, but guesses a type for abstract slots, e.g. `PARTY_PROXY` for an untagged `composer`, so do not use it). Checked against the ITS-JSON RM 1.1.0 schema: 142/155 documents validate; the other 13 are data problems (9 without `start_time.value`, 3 interval events without `width`, 1 `terminology_id` without `value`), not `_type` problems. **Known ehrtslib 0.20 gap**: strict mode also rejects an omitted `_type` on a *concrete slot that has subtypes* (e.g. `COMPOSITION.name`: DV_TEXT, `DV_TEXT.hyperlink`: DV_URI), which the schema allows (absent means the declared type). The corpus does not hit it. **WP3(a) is therefore resolved by configuration; no ehrtslib change is needed.** Wired in `packages/openehr/canonical.ts` (`deserializeCanonical`). A reference implementation of an inferring `JsonCanonicalDeserializer` exists as branch `ref/lean-canonical-implied-type` in the fork `erik-sundvalls-bots/ehrtslib` (no PR).
  - FLAT (`deserializeFromFlatJson`/`serializeToFlat`): 19/57 corpus FLAT fixtures load; failures = web-template path naming differs from EHRbase's (`no Web Template node has this path`, template-root mismatch, strict DV_CODED_TEXT `|code`). Don't build the engine on FLAT.
  - DV_* classes, `meta` (RM attribute introspection), `serialization.simplified.resolveAtPath/countInstancesAtPath/assignAtAqlPath` (path navigation & building), ADL/OPT2/OPT1.4 parsers, `validation.TemplateValidator` (UCUM).
- **fhirpath.js in Deno [observed]**: `npm:fhirpath@4` (4.11.0) + `npm:fhirpath@4/fhir-context/r4/index.js` works with `nodeModulesDir: "auto"`; `fhirpath.evaluate(bundle, "Bundle.entry.resource.ofType(Observation).component.value.ofType(Quantity).value", {}, r4)` → `[500,501,600,...]` on openFHIR output. Pure JS (browser OK). It evaluates reads; **writes (creating FHIR elements by path) need our own builder** (HAPI-style `FhirInstanceCreator` equivalent). Note HAPI FhirPath vs fhirpath.js semantic differences must be differential-tested.

## 8. Benchmark harness design (`bench/`)

**Goal**: same inputs through every implementation; report (a) impl-vs-spec (b) impl-vs-impl (c) round-trip fidelity (d) timing.

1. **Corpus** (`golden/manifest.json`): entries `{id, direction, context, modelsDir, opt, input, kind}` + a corpus tag (`core`, `lib`, `veratech-1.0.0`, `ferrobridge-fixtures`(local only), `spec-rest`). Inputs are immutable files; mappings are staged read-only symlink trees (`stage/`).
2. **Adapters** (one per implementation, same contract `run(job) -> {output | error, diagnostics[], ms}`):
   - `openfhir-inproc` (exists: `oracle/run.sh`), `openfhir-rest` (`tools/start-openfhir.sh`, `/$tofhir`, `/$toopenehr`),
   - `ferrobridge-rest` (`ferrobridge serve --set mappings.directory=… --set mappings.templates=… --set auth.enabled=false`, POST `/fhir/$tofhir` — needs a mapping set that passes its strict loader; `mapping check` doubles as spec-linter adapter),
   - `dotnet-cli` (`dotnet run --project src/DotnetFhirConnect.Cli -- transform --direction to-fhir|to-openehr …`; vital_status only),
   - `fhirconnect-ts` (Deno CLI `fhirconnect-ts run`), later.
3. **Normalisation + semantic diff** (`bench/semdiff.py` v0 → port to TS in `bench/`): drop volatile (`id`, `fullUrl`, `uid`, UUIDs, `meta`, `text`, Provenance timestamps), canonical key order, set-semantics for repeated elements (configurable `ordered`), FHIR-aware numeric/date normalisation (`1.0`=`1`, offset-preserving), openEHR-aware (`_type` implied, `name` vs `archetype_node_id` path keys). Metrics: leaf-multiset recall/precision/F1, structural diffs list (missing/extra/changed with path), JSON-pointer-addressed.
4. **Three comparison matrices**: `impl × spec` (spec oracle = (i) JSON-schema/FHIR profile validation of outputs [HL7 validator or `fhir-types` R4 schema], (ii) the spec's own worked examples `golden/spec-rest-api/` and per-datatype tables transcribed into table-driven unit tests, (iii) linter verdicts from `ferrobridge mapping check` and published schemas), `impl × impl` (pairwise F1 + divergence IDs from §6, each diff tagged with the D-id when explainable), `impl × corpus`.
5. **Round-trip fidelity**: openEHR→FHIR→openEHR (leaf recall/precision, as in §3.3) and FHIR→openEHR→FHIR for all FHIR example inputs; report *intentional loss* separately by honouring `unidirectional` and extension-injected constants (known asymmetry, dotnet README lists `link`, `performer`, constants).
6. **Timing**: wall + CPU per job, cold (first call) and warm (best of N, N=20 after 5 warm-ups), reported per implementation with JVM/Deno/browser(chromium via playwright, later) caveats; memory high-water. openFHIR in-proc warm ≈2–5 ms/composition [observed], REST adds HTTP.
7. **Config knobs under test**: every §6 row is a `fhirconnect-ts` option; the harness runs fhirconnect-ts in profile `spec` and profile `openfhir-compat` (all D-options set to openFHIR behaviour) and expects the latter to reach ≥99 % F1 vs oracle on the golden set; `spec` profile diffs must all map to a D-id.
8. **CI split**: fast tier (unit + golden replay, no JVM; goldens are committed) and slow tier (regenerate goldens with openFHIR/FerroBRIDGE, nightly). Licence guard: BUSL-derived fixtures never committed.

## 9. Blockers / caveats
- No Docker on the box → openFHIR via jars + local MongoDB binary; FerroBRIDGE built from source (needs Rust ≥1.99, installed under `tools/`; 5.4 GB target dir at `tools/ferro-target`).
- FerroBRIDGE cannot load the current mapping-lib (strict refusals); the REST path was demonstrated only up to endpoint reachability + template-pin check. A runnable FerroBRIDGE-vs-openFHIR comparison needs a mapping set both accept: derive from FerroBRIDGE `crates/fhirconnect/tests/fixtures` (BUSL) or a lib-cleanup patch set (the 32 linter findings) — scheduled as WP-B in PLAN.md.
- openFHIR OSS is "not for production"; terminology translation absent → outputs with `translate` hooks differ from Enterprise.
- 75 of 636 oracle jobs still error (see `golden/ERRORS.tsv`): includes inputs from the wrong template (pseudo-person), mappings referencing absent template nodes, FLAT parts the template lacks.
- Oracle outputs capture openFHIR's *quirks* (e.g. `#uuid` ids, `territory=DE`); goldens are labelled `oracle-output`, never "expected".
- `Provenance` absence on `/openfhir/tofhir` and Provenance presence on `/$tofhir`: verified on one template only.


## WP7 engine notes (openEHR -> FHIR slice)

- **D08 is direction-dependent** (`dateTimeNormalisation: { toFhir, toOpenEhr }`, a string still applies to both).
  Oracle keeps date/time *lexical* on to-FHIR. The earlier note that UTC/`Z` is observed on to-openEHR does
  not hold on the KDS Vitalstatus toopenehr goldens (e.g. `2024-02-21T16:46:17+01:00`, not `Z`). Both `spec`
  and `openfhir-compat` therefore default both sides to `lexical`. Slice tests no longer override the profile.
- **D32 (compat only):** openFHIR invents `Coding.display = DV_CODED_TEXT.value`.
- **D33 (observed, compat):** `onset.as(Period).start|end` rules are deferred; the Period is dropped when another
  type (e.g. `dateTime`) already filled the same choice element. Candidate for spec behaviour: emit Period only.
- **Manual selection by openEHR value:** manual items carrying `openehr` conditions are selected on
  `terminology_id` + `code_string` only; the `value` (display text) condition is ignored (oracle input carries
  localised text, e.g. "Festgestellt" vs "Established").
- `fhirCondition` on a rule *with* `manual` is currently not evaluated as a filter (TODO with slice stamping).
- WP6 `terminologyOf` now trims the terminology name before `(version)` (was producing `...icd-10 ` with a trailing space).
