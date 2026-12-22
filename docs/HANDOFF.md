# Handoff for Erik (week of 2026-12-07)

> **Status update (2026-12-15):** Core WP12 / Phase-2 spec completeness ([#69](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/69) / PR [#77](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/77), through `D150`, with `ehrtslib v0.23` in PR [#71](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/71)), **Parallel Wave 1** ([#72](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/72) `@fhirconnect/model/edit`, [#73](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/73) `@fhirconnect/fhir/profile`, [#74](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/74) `@fhirconnect/engine/trace`), and **Wave 2** ([#75](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/75) `@fhirconnect/compile/coverage` + labels + compatibility, [#76](https://github.com/erik-sundvalls-bots/fhirconnect-ts/issues/76) `@fhirconnect/engine/roundtrip`) are all **merged on `main`**. See [`docs/EDITOR_AND_VALIDATION.md`](EDITOR_AND_VALIDATION.md) and downstream companion workbench waves in [`erik-sundvalls-bots/intehrgrator#58`](https://github.com/erik-sundvalls-bots/intehrgrator/issues/58).

Written 2026-12-05, Europe/Stockholm, for you to decide where next week's effort goes, and for any agent (including Google Antigravity) working from this repo alone. The living plan and divergence table stay in [PLAN.md](PLAN.md) and [NOTES.md](NOTES.md). This file is a historical snapshot of the initial buildout.

**Latest benchmark baseline (2026-12-13 / #64, 561 goldens):** spec F1 **0.822**, `openfhir-compat` F1 **0.951**; round-trip compat **0.674** (**0.944** canonical). See `docs/NOTES.md` and `docs/divergences.md` for live numbers.

Repo: [erik-sundvalls-bots/fhirconnect-ts](https://github.com/erik-sundvalls-bots/fhirconnect-ts) (Apache-2.0). Nothing has been published to npm or JSR.

## Status by work package (historical baseline — see status update above for `#69` & `#72`–`#76`)

| WP | On `main` | What's left |
|---|---|---|
| **WP0** scaffold | [#1](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/1) | Done. |
| **WP1** mapping loader | [#5](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/5), [WP1.md](WP1.md) | 128 lib files load under `source-patched`. Keep the published-schema "27 invalid" pin up to date. **D31** = tolerant YAML `"value"#comment`. |
| **WP2** compiler | [#11](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/11), follow-up [#17](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/17), D-id cleanup [#19](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/19) | **32/36** oracle (context, OPT) combos compile by default and **36/36** with **D37** `unresolvedName: 'skip'` (#21; the four failures are dangling mapping names that exist in no file of their corpus). Unresolved openEHR paths were reduced **1617 → 1438** (`//` and name predicates). The remaining unresolved paths are genuine: the template (OPT) prunes those nodes. 1493 instances are 123 distinct paths, mostly the recursive `medication.v2` Wirkstoffrelation cluster in KDS Medikationseintrag. Still to do: openFHIR merger snapshots, compile-time `manual`/`hierarchy`, D07 caret, and the unresolved-name failures. Options: **D35** `missingTemplateNode`, **D36** `pathAxis`. |
| **WP3** template index + canonical JSON | [#3](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/3) | Implied `_type` is a deserializer config, not an ehrtslib change. Still open: browser terminology hook, `{ webTemplate }` input, and [ehrtslib #341](https://github.com/ErikSundvall/ehrtslib/issues/341) (strict mode vs untagged `DV_TEXT`). |
| **WP4** openEHR source + builder | [#8](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/8) | In use by the executors. |
| **WP5** FHIR model | [#6](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/6) | R4 element tables, fhirpath.js reader, creation-path builder. |
| **WP6** datatype codecs | [#4](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/4), [DATATYPES.md](DATATYPES.md); parties in [#43](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/43); EVENT/HISTORY in #46; D80–D81 beyond `event[]` | Timing.repeat frequency stays on mappingCodes; D81 `period-duration` optional. |
| **WP7** `toFhir` | [#10](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/10), [#15](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/15) | Wired on `main`. KDS Vitalstatus and KDS Todesursache pin at F1 **1.0** in `openfhir-compat`. Full-corpus `tofhir` is still **0.345**. Biggest gaps: `fhirCondition`/`openehrCondition`, `reference` + `link` + Bundle `urn:uuid`, hierarchy split (one Observation per event), FLAT inputs. **D32**: invent `Coding.display` from `DV_CODED_TEXT.value` only in `openfhir-compat`. **D33**: Period on a choice element may be deferred/dropped. |
| **WP8** `toOpenEhr` | [#12](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/12), wired in [#18](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/18) | KDS Vitalstatus `toopenehr` **F1 99.1 %** in `openfhir-compat` (P3 gate for that slice). Full-corpus `toopenehr` is still **0.263**. Same rule gaps as WP7. **D34**: our codec writes `preferred_term` from `Coding.display`; ignored only in the compat bench profile. |
| **WP9** bench harness | [#7](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/7), pairwise matrix [#14](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/14), D10 tag fix [#16](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/16), real adapter [#20](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/20), [BENCH.md](BENCH.md) | `deno task bench` runs the real engine in-process, no JVM. openFHIR and .NET adapters exist for a box with those binaries. No FerroBRIDGE adapter (BUSL). Atlas and extra corpora are evaluated, not staged. |
| **Profiles** | [#9](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/9), uniqueness of D-ids in [#19](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/19) | `SPEC_DEFAULTS` / `OPENFHIR_COMPAT` cover D01–D30 plus later rows in NOTES. |
| **WP10** conformance + REST | options exist; handler in `packages/engine/rest.ts` | `$tofhir` / `$toopenehr` Parameters (+ direct payload) handler with D30 and D12 Provenance. Per-D profile table tests remain in `engine_test.ts` / `divergences_test.ts`. |
| **WP11** CLI, browser bundle, docs | CLI `check`/`run` started; browser demo under `demo/` | `deno task cli -- check|run …`. `deno task demo:serve` / Pages workflow (`pages` concurrency). Still no npm/JSR publish. |
| **WP12** R4B/R5, FLAT, LINKED, … | not started | Phase 2. FLAT input is already a WP7/WP8 gap. |

Research cross-check: [#2](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/2).

## Tests and bench numbers (on `main`, 11:13)

- After WP2 (#11) landed, `deno task test` was **107 passed**. Later PRs added more; re-run `deno task ci` after you pull.
- **Goldens:** 561 committed oracle pairs (192 `tofhir`, 369 `toopenehr`) plus spec REST examples. These are openFHIR outputs, not the spec.
- **Full-corpus bench, 561 jobs, 0 crashes,** fhirconnect-ts engine, semdiff `openfhir-compat` ignore profile:
  - engine profile **`spec`**: mean F1 **0.291** (`tofhir` 0.345, `toopenehr` 0.263).
  - engine profile **`openfhir-compat`**: mean F1 **0.312**. Two contexts are already above 0.95: **lib Todesursache 1.0**, **lib Vitalstatus 1.0**. KDS Vitalstatus `toopenehr` is **99.1 %** in compat (#18).
- **openFHIR self-run** on the same 561 jobs: **96.2 %** F1, 561/561, warm **~140 ms/job**. fhirconnect-ts is **~0.2 ms/job**.
- **openFHIR self-round-trip bar** (NOTES §3.3, `packages/bench/thresholds.ts`, only ever raised): mean recall **90.3 %**, median **96.3 %**, mean precision **99.1 %**, on 165/172 canonical compositions.
- Plan gates still ahead: P2/P3 ≥ 99 % F1 in `openfhir-compat` on the *full* `tofhir` / `toopenehr` golden sets (currently 0.345 / 0.263).

### Update after #22, #26, #28, #29 (11:50)

- **#22** `fhirCondition` stamping and `openehrCondition` filtering in toFhir (`packages/engine/conditions.ts`, operators `one of`, `not of`, `empty`, `not empty`, `type`). **#26** `reference` rules create the referenced resource as its own Bundle entry linked by `urn:uuid`. **#28** a referenced resource is only created once a codec value is written, plus the `type` operator and stamp dedupe.
- **#29** hierarchy split (start model): one resource per occurrence of `with.openehr`. It does not move the full-corpus numbers below yet; the corpus has few multi-occurrence starts.
- Golden bench (measured on `main` at #29), engine `spec`: mean F1 **0.347** (`tofhir` **0.508**, `toopenehr` 0.263). Engine `openfhir-compat`: mean F1 **0.374** (`tofhir` 0.534, `toopenehr` 0.291). `bench:matrix` vs oracle (spec): F1 **0.195**, 178/561 ok. Round-trip 0.146 (spec).
- **Findings, not done:**
  - `link` is unimplemented, but no golden input or output contains a `links` key, so it is not measurable on the current corpus. Needs a public example with openEHR LINKs first.
  - FHIR→openEHR conditions: the executor skips every nested rule, so supporting `fhirCondition` alone gives no F1 gain (tried: conditional leaf rules ran, F1 unchanged, but 27 more cases failed on `Coding without display`). Do nested `followedBy` rules in `toOpenEhr` first, then conditions with `packages/engine/conditions.ts`.
  - **Open list:** `link`; toOpenEhr `unique` reverse split and remaining gaps (see the rule-tree update); reference/Medication fan-out; `unique`/`openehr.create` and toOpenEhr hierarchy split; FLAT output from `toOpenEhr`; the compile name failures (4/36 contexts with the unresolved-name option off); WP6 remainders; WP10/WP11.
  - Remaining toFhir regressions: patient-2 medstatement-4/5. One `Medication` is emitted per nested `reference` rule (18 extra entries) where openFHIR emits one. Holding back constant-only referenced resources fixes that case but loses `Encounter` constants that openFHIR does emit (net F1 −0.005), so the rule for when a reference resource exists is not yet understood.

### Update after FLAT input (2026-12-06)

- **FLAT input** (D16) is now an edge adapter: `toFhir` expands a FLAT composition to canonical JSON (`packages/openehr/flat.ts`, ehrtslib's `buildWebTemplate` + `deserializeFromFlat` against the OPT behind `options.template`) and maps that. Canonical JSON stays the only internal model. `flatDialect` is `ehrtslib` (spec default) or `ehrbase` (`openfhir-compat`); the bench adapter always uses `ehrbase` because the corpus FLAT is written for the EHRbase SDK. A bad key or a missing template throws, it never skips. FLAT *output* from `toOpenEhr` is not done.
- **ehrtslib is pinned to a fork commit** in `deno.json` (`erik-sundvalls-bots/ehrtslib@9ec4a7b`, branch `feat/flat-ehrbase-dialect`, [ehrtslib #342](https://github.com/ErikSundvall/ehrtslib/pull/342)), because `dialect: "ehrbase"` is not in a release yet. **To unpin**, once Erik has merged #342 and a release or tag exists, set `"ehrtslib"` back to `https://cdn.jsdelivr.net/gh/ErikSundvall/ehrtslib@<tag>/mod.ts`, run `deno task ci`, and refresh `deno.lock`. If more commits land on the fork branch first, re-pin to the new full SHA and re-run `deno task bench` (the pins in `packages/bench/harness_test.ts` will move).
- Golden bench before → after (561 jobs; 20 `tofhir` inputs are FLAT; all failed before with `Cannot determine type`):

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs |
|---|---|---|---|---|
| `spec` (scored with the compat ignore list, as pinned in the test) | 0.347 → **0.367** | 0.508 → **0.565** | 0.263 → 0.263 | 383 → **368** |
| `openfhir-compat` | 0.374 → **0.396** | 0.534 → **0.597** | 0.291 → 0.291 | 377 → **361** |

  `bench:matrix` vs oracle (spec scoring): F1 0.195 → **0.214**, 178 → **193**/561 ok. 17 of the 20 FLAT inputs now run (F1 0.05–0.99).
- Still failing among the FLAT cases (not FLAT problems): `simple-blood-pressure` ×2 (`where()` on non-repeating `bodySite`), one `blood-pressure` and `medication-order` (FHIRPath `ofType()` after `where()` in a creation path: "'type' without a preceding element"), IPS 0.05–0.21.
- **Hierarchy split:** blood pressure now runs (F1 0.96–0.97, one Observation per composition, as the oracle). Growth chart runs but emits 4 Observations where the oracle has 12: each of its four models declares `hierarchy` on a *nested* model (`events[...]` of the slotted archetype), and only the start model's split is implemented (#29). Medication-order has two `MedicationRequest` and two `Medication` in the oracle and does not run yet (FHIRPath error above, then the `reference`-declared split). Nested and `reference`-declared splits are not implemented; the compiler keeps `program.splits` for the start model only, so it needs a per-model split carried on nested rules.

### Update after FHIRPath creation-path fix (2026-12-06)

- The FHIR builder now accepts `where()` on a non-repeating element (a filter on the single item; writing through it sets what it asserts, e.g. `bodySite.where(text = 'X').coding`) and filters after an element in any order (`x.where(...).ofType(T)`, `.first()`).
- Golden bench, before → after: `spec` mean F1 0.367 → **0.390** (`tofhir` 0.565 → **0.633**, `toopenehr` 0.263, failed 368 → **336**); `openfhir-compat` 0.396 → **0.431** (`tofhir` 0.597 → **0.701**, `toopenehr` 0.291, failed 361 → **329**). `bench:matrix` vs oracle 0.214 → **0.238**, 193 → **225**/561 ok.
- Side effect: 58 KDS Medikationsverabreichung cases drop by about 0.01 F1 (the singleton `where()` now writes the asserted value, which the oracle leaves out there).
- Simple blood pressure, blood pressure and medication-order now run. Medication-order already gives the oracle's 2 `MedicationRequest` + 2 `Medication`. Simple/stu3 blood pressure gave 1 Observation where the oracle gives 3; fixed in the next update.

### Re-pin ehrtslib (2026-12-06)

- `deno.json` now pins `erik-sundvalls-bots/ehrtslib@9ec4a7bcbdc10b93d62ec2c1ab82045b944e4915`, the settled state of [ehrtslib #342](https://github.com/ErikSundvall/ehrtslib/pull/342) (adds the OPT parser fix, `ctx/participation_*`, coded names, composition-name root for `cdrProfile: "ehrbase"`). `flat.ts` builds the Web Template with `dialect` only, not `cdrProfile`, and hard-codes no root, so nothing else changed. Golden bench and matrix are identical to the previous pin (all 561 case scores equal).

### Update after nested hierarchy split (2026-12-06)

- `program.splits` now also holds the `hierarchy` of a model slotted inside a `reference` (split id `<slot rule>><model>:hierarchy`). With no start-model split, `toFhir` runs one pass per occurrence of each nested split: rules under that `reference` see only the kept occurrence and get a fresh referenced resource; rules under other split references are skipped; rules outside every split reference run once into the shared main resource. A Bundle-profile context no longer emits an empty `Bundle` entry. openFHIR and the spec agree here, so there is no new divergence (D38 is still free).
- Split cases vs the oracle (resource counts now all match): growth chart 12/12 Observations (F1 0.50 → **0.97** spec, 0.53 → **0.99** compat); stu3 blood pressure 3/3 (0.96 → **1.0**); blood pressure 1/1 (0.97 → **1.0**, the second case 0.71 → 0.74); simple blood pressure 3/3 (0.69/0.71 → **0.83/0.81**); medication-order 2 `MedicationRequest` + 2 `Medication` (unchanged, F1 0.73 spec, 0.77 compat).
- Golden bench, before → after: `spec` mean F1 0.390 → **0.392** (`tofhir` 0.633 → **0.640**, `toopenehr` 0.263, failed 336); `openfhir-compat` 0.431 → **0.433** (`tofhir` 0.701 → **0.707**, `toopenehr` 0.291, failed 329). `bench:matrix` vs oracle 0.238 → **0.240**, 225/561 ok. No case got worse.
- Not done: `split.fhir.unique` and `openehr.create` forms (still reported as unsupported), splits of a nested model *not* under a `reference`, and the reverse split in `toOpenEhr`.

### Unpinned to upstream ehrtslib (2026-12-06)

- Erik merged [ehrtslib #342](https://github.com/ErikSundvall/ehrtslib/pull/342). `deno.json` now imports `https://cdn.jsdelivr.net/gh/ErikSundvall/ehrtslib@303dc69e4c74e3843963ad4893ad3bb020c153fc/mod.ts` (upstream `main`, the merge commit; no release tag after `v0.20` exists yet). When a tag is cut, switch to `@<tag>` and re-run `deno task ci`. Golden bench and matrix are identical to the fork pin (all 561 case scores equal). The fork-pin notes above are history.

### Update after toOpenEhr rule tree (2026-12-06)

- `toOpenEhr` now walks the rule tree (`packages/engine/toopenehr/tree.ts`) instead of the WP8 slice's flat ELEMENT list: each rule selects FHIR nodes relative to its parent's match (per-parent iteration, `followedBy`), slotted models run under their slot rule, `reference` rules continue in the referenced Bundle entry (or the entry itself for `Bundle.entry` contexts), and each match gets its own occurrence of the deepest repeating openEHR node the rule adds. Targets can be ELEMENTs, data values or RM attributes below a node (`context/start_time`, `composer`, `context/participations/...`). A parent rule whose target is an ELEMENT also writes its value (as openFHIR does).
- Conditions in toOpenEhr: `fhirCondition` filters FHIR matches (per match when the condition root is the rule's own path, else one verdict for the rule); `openehrCondition` `one of` writes its criterion on the openEHR side; `manual` openEHR entries and `with.value` write constants.
- **D38** `textWithoutDisplay`: a FHIR Coding without `display` into a DV_TEXT is an error in `spec` (DV_TEXT.value is mandatory) and left out with a warning in `openfhir-compat` (openFHIR omits it). This is what produced the earlier "Coding without display" failures.
- Golden bench, before → after: `spec` mean F1 0.392 → **0.602** (`tofhir` 0.640, `toopenehr` 0.263 → **0.582**, failed 336 → **285**); `openfhir-compat` 0.433 → **0.648** (`tofhir` 0.707, `toopenehr` 0.291 → **0.618**, failed 329 → **255**). `bench:matrix` vs oracle 0.240 → **0.351**, 225 → **276**/561 ok. No case got worse.
- 42 cases (KDS Laborbericht, Studienteilnahme, two Medikationseintrag) now have an error diagnostic where they had none, although their F1 went up (e.g. Laborbericht 0.07 → 0.77): the tree now reaches values that need a terminology id for a FHIR `code` (`fc-datatype-missing-hint`) or a Reference with neither display nor identifier (`fc-datatype-unpairable`). Both are loud by design.
- Not done in toOpenEhr: `link`, `mappingCode`, `fhirCondition` operator `type`, nested extension values such as Diagnosesicherheit in KDS Diagnose.

### Update after reverse hierarchy split (2026-12-06)

- `toOpenEhr` now joins resources: when the start model declares a `hierarchy` split and the Bundle holds several resources of the start type, each further resource is converted as the next occurrence of the split path (one EVENT per resource, spec HierarchyMappings). Composition-level fields (composer, context, ...) keep the first resource's values; later resources write only at or below the split path. Same behaviour in `spec` and `openfhir-compat` (the oracle joins too), so no new D-id.
- Golden bench: `spec` mean 0.602 → **0.603** (`toopenehr` 0.582 → **0.583**), `openfhir-compat` 0.648 → **0.649** (`toopenehr` 0.618, unchanged to three decimals), failed jobs and matrix unchanged (0.351, 276/561). Three KDS Medikationseintrag cases (two MedicationStatements, one dosage each) went from 1 to the oracle's 2 events (F1 0.56–0.59 → 0.66–0.68). No case got worse. The corpus has no other multi-resource start-type input: lab, Laborbericht and procedure start on a single resource, and the oracle keeps one event for lab's 8 Observations.
- Not done: the `unique` form (`split.openehr.create: event` with `unique: [route, timing.event]`): dosages with equal route/timing.event share one event, others get their own. The corpus gives no evidence (27 two-dosage cases already match the oracle's single event without it).

### Update after code terminology and Reference parties (2026-12-06)

- **D39** `codeTerminology`: the terminology id of a FHIR `code` written to a DV_CODED_TEXT. `mapping` (spec default): only the mapping or a template value set that lists codes; otherwise `fc-datatype-missing-hint`. `template` (openFHIR, `openfhir-compat`): the template's external value set is the id, e.g. `ValueSet/$expand?url=http://hl7.org/fhir/ValueSet/observation-status`. The source is the OPT itself (`C_CODE_REFERENCE.referenceSetUri`; ehrtslib hands it over as a `C_TERMINOLOGY_CODE` with no code list), indexed as `TemplateNode.referenceSet`, not a FHIR StructureDefinition binding: the oracle's ids come from the template verbatim, and the generated FHIR tables carry no bindings (adding them would cost bundle size). A FHIR-binding fallback is not needed by any corpus case.
- **D40** `referenceParty`: a FHIR Reference into a PARTY_IDENTIFIED. `name` (spec default): `display` becomes `name`, `identifier` becomes `identifiers`, a Reference with neither is `fc-datatype-unpairable`. `externalRef` (openFHIR): `reference` becomes `external_ref` (`PARTY_REF`, namespace and scheme `N/A`, type `PARTY`), `display` and `identifier` are left out with an info diagnostic. All 138 PARTY_IDENTIFIED in the oracle outputs are of that shape and none has a name.
- Golden bench (`spec` is unchanged by design, since both are compat-only): `openfhir-compat` mean F1 0.649 → **0.667** (`toopenehr` 0.618 → **0.646**, failed 255 → **103**). 190 cases improved, none got worse. `spec` stays 0.603 / failed 285: its loud errors are the point.
- Left in compat: 31 KDS Medikationseintrag cases still error with `fc-datatype-missing-hint` (the oracle takes the terminology of a `Medication.code.coding.code` from the sibling `coding.system`, and the status `MedicationStatement.status` from a CodeSystem, neither is in the template), 70 KDS Person cases fail with `fc-compile-ambiguous-name` (two files define `KDS_Person.context`), one NEWS2 DV_COUNT and one CodeableConcept-without-coding.

### Update after context resolution, manual conditions and code fallbacks (2026-12-07)

- **D41** `contextResolution`: `name` (spec default, `metadata.name` is a unique id: a duplicate is `fc-compile-ambiguous-name`) or `templateId` (openFHIR, root contexts are keyed by `context.template.id`). This cleared the 70 KDS Person failures (two contexts named `KDS_Person.context`).
- `manual` entries with their own `fhirCondition` now apply only when the matched FHIR node satisfies it (not a divergence; before, every manual entry wrote its constants). `openehrCondition` `type` now gates a rule on the template node's value type. Both are spec grammar.
- **D42** `codeTerminologyFallback` (`error` | `local`), **D43** `nonIntegerCount` (`error` | `skip`), **D44** `conceptWithoutCoding` (`error` | `text`), **D45** `siblingCoding` (`ignore` | `sibling`); `openfhir-compat` uses `local`, `skip`, `text`, `sibling`. A string from `CodeableConcept.text` / `Coding.display` is written as DV_TEXT, not as a code.
- Golden bench before (main at `bdf701e`) → after: `spec` mean F1 0.603 → **0.607** (toOpenEhr 0.583 → **0.590**, failed 285 → 285); `openfhir-compat` 0.667 → **0.774** (toFhir 0.707 → **0.790**, toOpenEhr 0.646 → **0.765**, failed 103 → **3**). After the D41 step alone: compat 0.707 (failed 74); after the manual-condition step 0.773 (failed 36).
- Worse: spec none; compat one case, KDS Medikationseintrag `MedicationStatement-dosage-custom-mapping`, 0.785 → 0.737: the CodeableConcept without coding now becomes a DV_TEXT (D44) that the oracle does not have; its error is gone but the leaf is wrong. D44 may be better as `error`/skip there; undecided.
- Left (other agents): 3 compat failures (two KDS Person bundles: `fc-no-resource` and `gender.extension.value.ofType(CodeableConcept)`), the 56 spec-profile Medikationseintrag errors (by design), `fhirCondition` operator `type` (D46+). Next divergence ids from **D60** for mapping-code / link options in this branch.
- **mappingCode / link / nested extensions (2026-12-07, branch `cursor/mappingcode-link-extensions-4a89`)**: Built-in `mappingCode` registry (feederAudit, timingToDaily/NonDaily, dosage helpers from openFHIR); `link` openEHR LINK ↔ FHIR Reference; Extension `value[x]` traversal for nested extensions (KDS Diagnosesicherheit). Options **D60** `unknownMappingCode`, **D61** `unresolvedLink`. Golden bench before → after (`deno task bench -- --golden-only`, semdiff `openfhir-compat`):

  | profile | mean F1 | failed | tofhir | toopenehr |
  |---|---:|---:|---:|---:|
  | `spec` | 0.607 → **0.605** | 285 → **294** | 0.64 (unch.) | 0.590 → **0.587** |
  | `openfhir-compat` | 0.774 → **0.771** | 3 → **4** | 0.79 (unch.) | 0.765 → **0.762** |

  Spec `failed` rises mostly from **D60** (`generateNarrative`, partial dosage codes) where rules used to be silent `fc-engine-unsupported-rule`; compat stays within a few cases of prior pins. Not done: `unique` / `openehr.create` splits, full dosage / narrative mapping-code parity, toFhir link coverage on all composition-level LINK paths.

### Update after compat zero-fail + ehrtslib v0.21 (2026-12-07)

- **ehrtslib** pinned to `@v0.21` (strict implied-`_type` [#341](https://github.com/ErikSundvall/ehrtslib/issues/341), EHRbase FLAT dialect [#342](https://github.com/ErikSundvall/ehrtslib/pull/342)).
- **Empty Bundle** (inactive Patient filtered in toFhir): `toOpenEhr` emits template defaults only (`fc-engine-empty-bundle`), matching the oracle.
- **toFhir** primitive extensions: paths like `Patient.gender.extension` use the `_gender` JSON container (FHIR R4).
- **`fhirCondition` `type`** in `toOpenEhr`: filters on inferred FHIR type names (e.g. `Extension`).
- **D44** narrowed: `conceptWithoutCoding: text` only writes **DV_TEXT** when the template slot is DV_TEXT; **DV_CODED_TEXT** targets are skipped like openFHIR (fixes Medikationseintrag `MedicationStatement-dosage-custom-mapping` F1 regression).
- Golden bench before (`main` at `90dbbcb`) → after:

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs |
|---|---|---|---|---|
| `spec` | 0.607 → 0.607 | 0.64 → 0.64 | 0.59 → 0.59 | 285 → 285 |
| `openfhir-compat` | 0.774 → **0.778** | 0.790 → **0.793** | 0.765 → **0.770** | 3 → **0** |

  `bench:matrix` vs oracle (`spec` scoring): F1 0.351 → **0.353**, 276/561 ok.
- Still open: spec-profile Medikationseintrag loud errors (by design), `mappingCode`, `link`, nested extension values (Diagnosesicherheit), spec `toOpenEhr` F1 lifts that are grammar not divergences. Next free D-id remains **D46** (D46–D69 reserved for parallel agents; this line of work continues at **D70**).

### Update after spec-profile grammar fixes (2026-12-07)

- **toOpenEhr manual `fhirCondition`**: `$resource` / ancestor roots are evaluated with `condHolds` (ISM transition on KDS Procedure). Inside `manual`, empty/`$fhirRoot` still means the matched node.
- **toFhir**: a `type: NONE` (or other structural) rule that carries `manual` is no longer skipped; each entry's own `openehrCondition` is compiled (`manualConditionRoots`) and applied (Procedure.status).
- **`CompileOptions.contextFile`**: when the caller names the context file, that file wins even if several share `metadata.name`. Not a divergence (D41 still applies when no file is named). The bench adapter always passes the job's file; the 70 prior `fc-compile-ambiguous-name` person jobs now fail as **D37** `fc-compile-unresolved-name` (`KDS_person_data.v0`).
- **D70** `terminologyIdFormat`: `compact` (`name(version)`, spec) vs `spaced` (`name (version)`, openFHIR).
- **`as(DateTime)` / `ofType(DateTime)`**: FhirSource normalises PascalCase / HAPI `*Type` primitives to fhirpath.js camelCase (spec examples write `DateTime`). Fixes ACTION.time from `performedDateTime`.
- **FLAT `_attr`**: RM attribute lookup accepts a leading underscore (`_end_time` → `end_time`) used in openFHIR-staged mappings.
- **Identifier → DV_CODED_TEXT**: codec for case_identification (system/value → defining_code); Identifier without `system` stays a warning (`fc-datatype-unpaired`), not a job error.
- Golden bench before (compat zero-fail pin on this line) → after:

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs |
|---|---|---|---|---|
| `spec` | 0.607 → **0.632** | 0.64 → **0.647** | 0.59 → **0.624** | 285 → 285 |
| `openfhir-compat` | 0.778 → **0.809** | 0.793 → **0.800** | 0.770 → **0.814** | 0 → 0 |

  `bench:matrix` vs oracle (`spec` scoring): F1 0.353 → **0.361**, 276/561 ok.
- Spec failure codes (intentional strictness): 115 `fc-datatype-missing-hint` (D39), 77 `fc-compile-unresolved-name` (D37), 67 `fc-datatype-unpairable` (D40), 26 `fc-datatype-invalid` (23× D38 Coding without display, 2× D44, 1× D43). Two IPS `tofhir` cases drop ~0.015 (oracle stub vs more complete `type: NONE` manual output).
- Still open: SNOMED `Coding.version` URI → version_id date (oracle strips the URI), Laborbericht at0015 CLUSTER items, Medikationseintrag Dosis/Frequenz (`mappingCode`/unique — other agents), D32 as a real option, tofhir `missingTemplateNode: keep` Medication fan-out, nested extension leftovers beyond Diagnosesicherheit.

### Integration: mappingCode/link + openfhir-compat fixes (2026-12-07)

- Branch `cursor/integration-unique-split-b8b6` merges `cursor/mappingcode-link-extensions-4a89` (D60–D61) with `cursor/openfhir-compat-fixes-42f0` (empty Bundle, `_gender`, D44 skip on DV_CODED_TEXT, `fhirCondition` `type`, ehrtslib `@v0.21`) on top of `main` @ `90dbbcb`.
- Follow-ups on the merge: timing mappingCodes write the at-codes of `CLUSTER.timing_daily` / `timing_nondaily` (and accept `d` for both, as openFHIR does); Extension `value.as(T)` / `ofType(T)` is honoured; **D61** now actually fires (no invented `ehr://unresolved…` URI); **D62** `linkRules` (`map` | `ignore`) because openFHIR parses `link` but never executes it and no oracle output has a LINK.
- Golden bench after the merge (561 jobs, semdiff `openfhir-compat`):

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs | matrix F1 (vs oracle) |
|---|---|---|---|---|---|
| `spec` | 0.607 → **0.612** | 0.640 | 0.590 → **0.598** | 285 → **294** | 0.353 → **0.341** (267/561) |
| `openfhir-compat` | 0.774 → **0.784** | 0.790 → **0.793** | 0.765 → **0.779** | 3 → **0** | 0.771 → **0.781** (561/561) |

  Spec `failed` rises from D60 (unknown mapping codes) and D61 (unresolved `link` References) — loud by design. Compat gains come from timing + Extension `as(T)` + D62 ignoring LINKs the oracle never writes.
- Still open after the merge: `generateNarrative` (HAPI Thymeleaf) and fuller dosage mappingCode toFhir parity; D46–D59 / D70+ reserved for other agents.

### Unique / openehr.create hierarchy splits (2026-12-07)

- Compiler: `CompiledSplit` now carries `fhirWith`, `fhirUnique`, `openehrCreate`, `openehrCreatePath`, `openehrUnique`. The medication_statement form (`with.fhir: $resource.dosage`, `split.fhir.unique` + `split.openehr.create: event`) is **supported**.
- Engine: **D63** `uniqueSplit` (`group` | `ignore`). Spec groups dosages (or events) by the named relative paths with null-tolerant merge; `openfhir-compat` ignores `unique` (openFHIR parses it but never reads it). Conflicting dosage routes → two EVENTs under `spec`, one under compat (unit-tested).
- Golden bench unchanged vs the integration pins (corpus has no conflicting unique keys): `spec` 0.612 / failed 294; `openfhir-compat` 0.784 / 0 failed; matrix F1 0.341 / 0.781.
- Next free D-id after D63 was **D64** (D70 landed on the parallel spec-profile branch).

### Merge: unique-split integration + spec-profile bench fixes (2026-12-07)

- Branch `cursor/merge-spec-into-unique-8c5e` = `cursor/integration-unique-split-b8b6` + `cursor/spec-profile-bench-fixes-8c5e`.
- Kept **D60–D63** and **D70**. Nested Extension.value: walk `valueCoding` locally under Extension objects *and* collapse deep `*.extension` bases in FhirSource (`fhirpathTypeBase`) — one combined implementation.
- Also brought over: manual `$resource` fhirCondition, toFhir `type: NONE` + entry `openehrCondition`, `contextFile`, `as(DateTime)` aliases, FLAT `_end_time`, Identifier→DV_CODED_TEXT.
- Golden bench vs both parents (must not drop below the better parent):

| engine profile | integration | spec-profile | **merged** |
|---|---|---|---|
| `spec` mean F1 | 0.612 | 0.632 | **0.634** |
| `spec` tofhir / toopenehr | 0.640 / 0.598 | 0.647 / 0.624 | **0.646 / 0.628** |
| `spec` failed | 294 | 285 | **294** |
| `openfhir-compat` mean F1 | 0.784 | 0.809 | **0.812** |
| `openfhir-compat` tofhir / toopenehr | 0.793 / 0.779 | 0.800 / 0.814 | **0.799 / 0.818** |
| `openfhir-compat` failed | 0 | 0 | **0** |
| `bench:matrix` vs oracle (spec) | 0.341 | 0.361 | **0.347** (267/561) |

- **Next free D-id was D64**, then **D71**. Still open after #40: `generateNarrative`, dosage mappingCode toFhir completeness, SNOMED version URI strip, Laborbericht at0015, FLAT output from `toOpenEhr`, WP6/WP10/WP11.

### Update after dosage toFhir mappingCodes + generateNarrative (2026-12-08)

- **toFhir mappingCode**: dosage handlers now have `toFhir` (`dosageDurationToAdministrationDuration`, `dosageQuantityToRange`, `rangeToText`, `ratio_to_dosage` / `_action`). The executor selects openEHR nodes (same as leaf rules), serialises ehrtslib RM values to canonical JSON before reading magnitudes/durations, and merges object writes so `timingToDaily` + duration compose on `Timing.repeat`. Empty openEHR selects skip quietly (no more spurious “wrote nothing”).
- **`generateNarrative`**: dependency-free XHTML Narrative writer. **D64** `narrativeStyle` (`minimal` | `hapi-table`), **D65** `narrativeFailure` (`error` | `skip`), **D66** `dosageRateUnits` (`any` | `kds`). No Thymeleaf.
- Golden bench before (`main` @ #40) → after:

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs | matrix F1 (vs oracle) |
|---|---|---|---|---|---|
| `spec` | 0.634 → **0.635** | 0.646 → **0.649** | 0.628 | 294 | 0.347 → **0.348** |
| `openfhir-compat` | 0.812 → **0.813** | 0.799 → **0.802** | 0.818 → **0.819** | 0 | — |

- Still open after #41: `when.as(Enumeration)` codec for EventTiming on dosage timing; ratio_to_dosage toFhir when rate/duration children are absent (D60 warn); Medikationseintrag still emits one Dosage where the oracle has two (hierarchy/split); WP6/WP10/WP11. **Next free D-id: D67** (D64–D66 and D70–D71 taken).

### Update after FLAT out / SNOMED URI / Laborbericht / D32 (2026-12-08)

- **FLAT output** from `toOpenEhr`: `emitFlat: true` adds `result.flat` via ehrtslib `serializeToFlat` (`compositionToFlat` in `packages/openehr/flat.ts`); dialect follows existing D16 `flatDialect` (`ehrbase` in compat).
- **D71** `snomedVersionUri`: `keep` (spec) vs `date` (openFHIR strips `http://snomed.info/sct/{edition}/version/{YYYYMMDD}` to `YYYYMMDD`).
- **D32** is a real option: `inventCodingDisplay: 'omit' | 'value'` (was hard-coded on `profile === "openfhir-compat"`).
- **Laborbericht at0015**: `reference` (and `link`) resolve `#id` against `contained` resources, so `CLUSTER.specimen` / Collection date-time is written. A `link` child that sees the resolved resource as `$fhirRoot` is treated as already resolved (not a missing Reference).
- Golden bench before (`main` @ #41) → after rebase:

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs |
|---|---|---|---|---|
| `spec` | 0.635 → **0.663** | 0.649 | 0.628 → **0.671** | 294 → **285** |
| `openfhir-compat` | 0.813 → **0.847** | 0.802 | 0.819 → **0.871** | 0 → **0** |

  `bench:matrix` vs oracle (spec): F1 0.348 → **0.371**, ok **276**/561.

### Update after WP6/WP10/WP11 + compile-name pin (2026-12-08)

- **WP6:** codecs for `PARTY_SELF` ↔ Reference, `PARTY_RELATED` ↔ Reference, `PARTICIPATION` ↔ BackboneElement (`packages/datatypes/identity.ts`). Spec tables only name `PARTY_IDENTIFIED`; extra fields are R11 `fc-datatype-lossy`. No new D-id. Avoided EventTiming / dosage Timing (parallel agent).
- **WP10:** `packages/engine/rest.ts` — parse FHIR Parameters / direct payloads for `$tofhir` and `$toopenehr`, enforce **D30** (`unknownContextParams`), attach **D12** Provenance on `$tofhir` (REST defaults `emitProvenance: true`; library `toFhir` still does not invent Provenance so golden F1 is unchanged). Tests cover the spec-rest-api fixtures and a Vitalstatus Parameters round-trip.
- **WP11:** `deno task cli -- check|run` (`packages/cli/main.ts`). `check` compiles a context against an OPT; empty YAML documents in a models tree are skipped. Browser demo under `demo/` (`deno task demo:serve`, Pages workflow). No npm/JSR.
- **Compile names (4/36):** pinned the exact dangling names under D37 (EPS `SECTION.adhoc.v1_medication_summary`, person `KDS_person_data.v0`, person_pseudo `KDS_person_pseudo_cluster.v1` + `COMPOSITION.person.v1`, lab `COMPOSITION.report-result.v1.DiagnosticReport`). Mapping-lib defects; `unresolvedName: 'skip'` still yields 36/36. No D72 — near-miss aliases were considered and rejected (openFHIR skips, it does not rename).
- Golden bench / matrix unchanged vs #42 by design (no engine F1 work in this slice).

### Update after EventTiming / mappingCodeEmpty / dosage family-append (2026-12-08)

- **D67** `timingEventWhen` (`leaf` | `both`): DV_TEXT↔`code` for `when.as(Enumeration)` (EventTiming); `Enumeration` normalises to `code` in the executor. Compat also lets `timingToDaily`/`timingNonDaily` copy ereignis into `when`.
- **D68** `mappingCodeEmpty` (`error` | `skip`): registered dosage mappingCodes that decline (`ratio_to_dosage` without rate, `rangeToText` on a Quantity) are quiet in compat; spec still errors "wrote nothing".
- **D69** `repeatingSiblingIndex` (`merge` | `family-append`): compat gives route and the dosage slot separate `Dosage` entries (KDS Medikationseintrag: **28/28** MedicationStatements with 2 dosages). Scoped to **`MedicationStatement.dosage` only** (`MedicationAdministration.dosage` is 0..1).
- Also: multi-criteria `one of` no longer stamps `where(attr = criteria[0])` (was spawning empty Dosage siblings once EventTiming writes succeeded).
- Golden bench before (`main` @ #43 / 80673e0) → after (branch `cursor/dosage-eventtiming-split-4baa`):

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs | matrix F1 (vs oracle) |
|---|---|---|---|---|---|
| `spec` | 0.663 → **0.663** | 0.649 | 0.671 | 285 → **285** | 0.371 → **0.371** (276/561) |
| `openfhir-compat` | 0.847 → **0.848** | 0.802 | 0.871 | 0 → **0** | — |

  Still open: remaining Medikationseintrag leaf gaps beyond the 1→2 Dosage split; next free D-id **D72** (aliases for dangling compile names still rejected).

### Update after EVENT/HISTORY codecs + Medikationseintrag + D72–D79 (2026-12-08)

- **WP6:** whole-object `POINT_EVENT` / `INTERVAL_EVENT` / `EVENT` / `HISTORY` codecs (`packages/datatypes/event.ts`). EVENT.adoc table (temporal → POINT, Period → INTERVAL); HISTORY ↔ Timing is WIP (only `Timing.event[]`).
- **D72** `ordinalQuantity` — DV_ORDINAL ↔ Quantity (NEWS2).
- **D73** `identifierIssuer` — `issuer` ↔ `Identifier.system`.
- **D74** `quantityUnitsSystem` — omit `units_system` on toOpenEhr in compat.
- **D75** `legacySetting` — D10 openfhir also sets `context.setting` = `238` / `other care`.
- **D76** `eventDefaults` — invent `INTERVAL_EVENT.math_function=actual` (not on POINT_EVENT; RM has no such attribute).
- **D77** `emptyReferencedResource` — prune empty Medication/Substance Bundle shells.
- **D78** `untypedChoiceReference` — auto `.ofType(Reference)` on choice links.
- **D79** `ingredientReferenceDepth` — skip nested wirkstoffrelation Medication/Substance fan-out.
- Also: promote `DV_TEXT`+`defining_code` → `DV_CODED_TEXT` before deserialize (Diagnose / Laborauftrag manuals); EVENT whole-object merge into `$openehrRoot`.
- Golden bench before (`main` @ #44 / `c477529`) → after (branch `cursor/wp6-event-history-kds-2f07`):

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed jobs | matrix F1 (vs oracle) |
|---|---|---|---|---|---|
| `spec` | 0.663 → **0.669** | 0.649 → **0.650** | 0.671 → **0.679** | 285 → **285** | 0.371 → **0.374** (276/561) |
| `openfhir-compat` | 0.848 → **0.886** | 0.802 → **0.841** | 0.871 → **0.909** | 0 → **0** | — |

  Biggest context gains (compat): Medikationseintrag 0.764 → **0.855**, laborauftrag 0.790 → **0.863**, NEWS2 0.635 → **0.702**, Diagnose 0.901 → **0.955**.
- Still open: IPS oracle-stub parity (n=2, low ROI); nested study_participation path collision (Studienteilnahme period); HISTORY Timing beyond `event[]`; dosage dose/rate mappingCode gaps on some Medikationseintrag fixtures; next free D-id **D80**.

### Update after D80–D86 (Studienteilnahme, doseAndRate, HISTORY, IPS envelope) (2026-12-08)

- **Bug fixes:** bare `$archetype` join no longer adds trailing `/` (Studienteilnahme period → study_details); `fhirpathTypeBase` maps `*.doseAndRate` → `Dosage.doseAndRate`; dosage mappingCodes write via CLUSTER root when the rule targets an ELEMENT.
- **D80–D81** HISTORY ↔ Timing modes (`event`/`refuse`, `none`/`period-duration`).
- **D82–D83** document Bundle when Composition.type is LOINC `60591-5` + openFHIR identifier.
- **D84–D85** skip `rateRatio` / `Timing.repeat.duration` on toFhir in compat.
- **D86** IPS oracle stub documented (`full` only; no stub-matching).
- Golden before (`main` @ #46 / `5bc8635`) → after (`cursor/d80-ips-history-studie-med-2f07`):

| engine profile | mean F1 | `tofhir` F1 | `toopenehr` F1 | failed | matrix F1 |
|---|---|---|---|---|---|
| `spec` | 0.669 → **0.680** | 0.650 | 0.679 → **0.695** | 285 | 0.374 → **0.378** |
| `openfhir-compat` | 0.886 → **0.897** | 0.841 → **0.842** | 0.909 → **0.925** | 0 | — |

  Context gains (compat): Studienteilnahme 0.814 → **0.939**, Medikationseintrag 0.855 → **0.869**, IPS 0.114 → **0.154**, EPS 0.875 → **0.894**.
- Still open: IPS stub clinical content (oracle shell).
- **D87 (2026-12-08):** researched moving `Timing.repeat.frequency` onto the HISTORY ↔ Timing codec — **no-go**. Spec `HISTORY.adoc` is WIP (no field table); RM HISTORY has no frequency; goldens/openFHIR use `timingToDaily` → `CLUSTER.timing_daily` only. Documented freeze/refuse option.

### Update after D87–D89 / D105–D109 (IPS section scoping) (2026-12-08)

- **D87** freeze confirmed (no frequency-on-HISTORY).
- **D88** `nameMismatchResolve: 'none'` (spec — `sub-contexts.adoc` uses exact OPT names) / `'unique-suffix'` (`openfhir-compat` for mapping-lib `IPS …` prefixes).
- **D89** `slotNameMismatch: 'skip'` (both profiles — composition-root fan-out is a bug); residual mismatches stay diagnostic-only.
- **D105** `emptyReasonWithEntries` (default `always`; `entries-block` available).
- **D106** `documentBundleTimestamp: 'stamp'` under openFHIR document meta; `timestamp` added to `OPENFHIR_COMPAT_IGNORE`.
- **D107** `authorDisplay: 'composer'` (no inventing `"openFHIR"`).
- **D108** remaining IPS clinical extras vs Composition-shell documented under D86.
- **D109** compile coverage pins updated (4801 rules; name-mismatch 3).
- Golden after rebase onto `#51` + IPS work + **spec-strict D88** (`cursor/d87-ips-fidelity-2f07`):

| engine profile | mean F1 | IPS F1 | EPS F1 | failed |
|---|---|---|---|---|
| `spec` | **0.687** | 0.221 → **0.727** (exact name + skip fan-out) | 0.000 | 0 (exp 231) |
| `openfhir-compat` | **0.902** | **0.276** (unique-suffix unchanged) | **0.898** | 0 |

  Next free D-id was **D110**.

### Update after D110 (EPS spec compile abort) (2026-12-08)

- **Cause:** EPS under `spec` was F1 0.000 because `eps-patient-summary.context.yml` listed `SECTION.adhoc.v1_medication_summary` in `archetypes` while no such mapping exists and the medication `slotArchetype` was already commented out — whole-job D37 abort (`fc-compile-unresolved-name`). Compat skipped the name (D37 `skip`) → F1 0.898.
- **Fix (D110):** corpus hygiene — drop the stale list entry (cite `context-mappings.adoc` § Archetypes). Not an alias invent.
- Spec EPS **0.000 → 0.858**; compat EPS unchanged **0.898**. Overall spec **0.687 → 0.688**, expectedDivergences **231 → 230**. Next free D-id was **D111**.

### Update after D111–D119 (D37 corpus audit) (2026-12-08)

- Audited all **76** ESD-D37 jobs: **35 (a)** dead person extension, **41 (b)** typos (pseudo + EEHRxF lab), **0 (c)** engine bugs, **0 (d)** residual D37.
- Fixture-patches D111–D114 (NOTES re-sync list). Spec posture unchanged; `unresolvedName: skip` stays compat-only (D118).
- Spec overall **0.688 → 0.789**, expectedDivergences **230 → 200**, D37 expected **76 → 0**. Compat **0.902 → 0.892** (pseudo applies previously skipped slots; leaf gap = other agent). Next free D-id was **D120**.

### Update after D120–D129 (D39 + residual ESD audit) (2026-12-08)

- Audited **140** ESD-D39 + residuals D40/D44/D61/D43: **all genuine** under spec; **0** corpus defects; **0** engine bugs. No new fixture-patches.
- D90 would clear **43** HL7-ValueSet D39 jobs if enabled — stays opt-in. `pseudo_person` compat **0.731** not liftably vs these goldens (D126).
- Bench unchanged: spec **0.789** / exp **200**; compat **0.892**. Next free D-id **D130**.

### Update after D140–D144 (compat parity) (2026-12-08)

- Grouped compat-vs-oracle leaf diffs by root cause (lab/ and Medikationseintrag left to another worker). New compat options: D140 date → `T00:00:00`, D141 followedBy parent value to FHIR, D98 (`textNodeCoding`, from #59) widened to coded concepts into DATA_VALUE choices (D142 was folded into it and is unused), D143 openEHR rubric values, D144 wall-clock `start_time`; D34 got its option (`definingCodePreferredTerm`); D10 language = OPT language.
- Bugs fixed in both profiles: composition name uses the root name constraint / specialised `at0000.x` term (Diagnose, Laborbericht, Studienteilnahme, Person); `math_function` default code `640`.
- `bench:matrix` vs oracle (from main after #59): compat **0.909 → 0.937** (live openFHIR pairwise 88.9% → 91.9%), spec **0.505 → 0.507**. Golden: compat **0.917 → 0.937**, spec **0.804 → 0.807**, exp **199**.
- Perf: template `resolve` reuses parsed node paths, `asCanonical` memoised — EPS tofhir cold **~290–360 → ~170 ms**, warm **~55 → ~28 ms**; engine gzip 84721 → 85718 B. Next free D-id **D145**.

## Critical path

The compiler and both executors are on `main`. Next week is about **raising full-corpus F1**, not about unblocking stubs.

Order that pays off first:

1. Engine rule coverage: `fhirCondition` / `openehrCondition`, `reference` + `link` + Bundle `urn:uuid`, hierarchy split, FLAT inputs.
2. Compiler: the remaining unresolved / ambiguous names that take down person, IPS, lab, NEWS2 (32/36 contexts already compile).
3. Then WP10 (conformance + REST) and WP11 (CLI / browser demo).

## Decisions for you

1. **openFHIR Atlas credentials.** [sandbox.open-fhir.com/atlas](https://sandbox.open-fhir.com/atlas/) has a public OpenAPI document (`/$tofhir`, `/$toopenehr`), but every conversion call returns 401. With a demo account it becomes a second oracle. Without one, we stay on the local JVM `oracle/run.sh`. Details: [BENCH.md](BENCH.md).
2. **[ehrtslib #341](https://github.com/ErikSundvall/ehrtslib/issues/341)** (your issue, still `needs-triage`). Strict `JsonConfigurableDeserializer` rejects an untagged concrete slot that has subtypes (e.g. `COMPOSITION.name`: `DV_TEXT`). The public corpus happens not to hit it, so fhirconnect-ts is not blocked. A reference branch is on `erik-sundvalls-bots/ehrtslib:ref/lean-canonical-implied-type`. Do you want a proper PR into `ErikSundvall/ehrtslib`?
3. **FerroBRIDGE / BUSL.** Standing rule: observe behaviour only, never copy code or fixtures. Confirm we keep that, even if it means FerroBRIDGE stays out of the CI matrix.
4. **D-ids are now unique** (#19 added a test). Current assignments: **D31** YAML `#` comments, **D32** invent `Coding.display`, **D33** Period deferral on a choice, **D34** `preferred_term`, **D35** `missingTemplateNode`, **D36** `pathAxis`, **D37** `unresolvedName`. New divergences get the next free id and a NOTES row.
5. **Publishing.** Still no npm/JSR, as agreed. WP11 can do a dry-run only.
6. **Extra corpora.** IPS / EU lab / Synthea etc. are licence-checked in BENCH.md and not staged. RSO Zuid-Limburg has no licence and must not be copied. Say if you want any of the CC0/Apache candidates added later.

## Suggested split for next week

### Good for Antigravity (repo-only, no JVM)

These can be done from a clone of `main` plus the golden fixtures already in git. Paste the brief below. Prefer **one WP per agent**, branch off latest `main`, rebase before the PR.

| Order | WP | Why it is self-contained |
|---|---|---|
| First | **WP7 / WP8 next slices** | Raise full-corpus F1. Start with conditions, then `reference`/`link`/Bundle ids, then hierarchy split, then FLAT if cheap. Score with `deno task bench` against `fixtures/golden`. No need to regenerate the oracle. |
| Parallel | **WP2 leftovers** | Unresolved/ambiguous names (person, IPS, lab, NEWS2); merger snapshots; compile-time `manual`/`hierarchy`. Fixtures already staged. |
| Parallel | **WP6 remainders** | Done through D81; D87 freezes Timing.repeat frequency on mappingCodes; D88–D89 / D105–D109 raise IPS section scoping. |
| After F1 moves | **WP10** | Options already named; add per-D tests and a thin REST Parameters handler. |
| After a broader slice is stable | **WP11** (CLI + brief docs + browser demo, no publish) | Uses public fixtures only. |
| Optional, your call | **ehrtslib #341** on the bot fork, PR to you for upstream | Isolated TypeScript, existing reference branch. |

### Keep on a Grok Bot box (needs local binaries)

- Regenerate goldens (`bench --regen` / `oracle/run.sh`) against openFHIR (`openfhir@554a83b`).
- impl×impl runs: fhirconnect-ts vs local openFHIR (already 96.2 % self-F1, ~140 ms/job) vs the .NET CLI.
- Behaviour-only FerroBRIDGE runs, if you want them (output stays off-repo).
- Atlas, if you supply credentials.
- Large optional corpora (Synthea), nightly only.

### Ready-to-paste brief (one WP at a time)

Copy the block, replace the `WP?` line, and give the agent a fresh branch off `main`.

```
You are working in https://github.com/erik-sundvalls-bots/fhirconnect-ts (Apache-2.0).
Read docs/HANDOFF.md, then docs/PLAN.md for your WP row (fixtures + definition of done)
and the frozen interface in packages/<your-package>/types.ts. Do not change another
package's types.ts unless the brief says to.

WP = <WP7 next slice | WP8 next slice | WP2 leftovers | WP6 remainders | WP10 | WP11>

Rules:
- GitHub only as erik-sundvalls-bots. One branch, one PR onto main, rebase before opening.
- Do not merge unless Erik or the brief explicitly says to squash-merge after CI is green.
- Licence: Apache-2.0 only. You may port from openFHIR (Apache-2.0) with NOTICE attribution.
  Never copy code, identifiers, or fixtures from FerroBRIDGE or any BUSL source.
  Use only public test data already in fixtures/ or listed as licensed in docs/BENCH.md.
  Do not touch RSO Zuid-Limburg material.
- Tests fail loudly: no skips, no loosened F1 thresholds, no swallowed errors.
- Do not publish to npm or JSR.
- Docs stay brief and use neutral examples (no vendor product names).
- Keep the bundle lean. Prefer Grok Bot credits if you dispatch further workers.

Done means: PLAN.md DoD for that WP, deno task ci green, a short PR body that names
any new divergence ids (D31–D37 are already taken; see docs/NOTES.md and docs/HANDOFF.md).
```

For a **WP7 next slice**, add: implement `fhirCondition`/`openehrCondition`, then `reference`/`link` and Bundle `urn:uuid` ids, then hierarchy split (start model done: docs/WP2.md; nested/`reference` models and `unique` splits left); keep exact F1 assertions against `fixtures/golden`. For **WP8**, add: the same rule coverage in the other direction; outputs should pass ehrtslib `TemplateValidator`. For **WP2 leftovers**, add: drive unresolved paths below 1438 and get the remaining 4/36 contexts compiling, or pin each failure to a typed diagnostic and a NOTES row. For **WP6 remainders**, add: docs/DATATYPES.md and the spec data-type tables; emit `fc-datatype-lossy` for R-class losses.

## How to run what is already here

```sh
deno task ci          # fmt, lint, typecheck, tests, golden:check, size
deno task bench       # in-process fhirconnect-ts engine, no JVM
```

Mappings and OPTs used by the harness live in `fixtures/stage/` (rewritten from the Apache-2.0 pins in NOTICE). Regenerating them or the oracle needs `$FC_WORK` and the Java stack, which is box work, not Antigravity work.

### Re-bench against openFHIR `develop@30e9efe` (2026-12-22, issue #88)

- Built `openFHIR/openfhir` `develop@30e9efe7c3ef51447ff788d913e2c6db2553fd8e` (3.1.0-SNAPSHOT, JDK 17) and ran all 561 golden jobs: **555 OK, 6 error** (all 6 `EEHRxF_lab_bundle` `toopenehr` jobs throw `UnmarshalException` on `generic_laboratory_report/context/start_time/null_flavour`, triggered by openFHIR#183's bare-RM `null_flavour` fallback).
- Verified fixed on `develop@30e9efe` and updated `openfhir-compat` defaults (keeping previous values as explicit options for released openFHIR `<= 3.0.x`): **D13** (`idStrategy: "deterministic"`), **D34** (`definingCodePreferredTerm: "display"`), **D66** (`dosageRateUnits: "any"`), **D70** (`terminologyIdFormat: "compact"`), **D71** (`snomedVersionUri: "keep"`), **D74** (`quantityUnitsSystem: "copy"`). `spec` profile unchanged.
- Before → after on the 555 OK jobs (semdiff `spec` / `openfhir-compat`):
  - `spec` (semdiff `spec`): `0.812` (`554a83b`) → **`0.825`** (`30e9efe`; `toopenehr` `0.811 → 0.857`).
  - `openfhir-compat` (semdiff `openfhir-compat`): `0.948` (`554a83b`) → `0.938` (old compat vs `30e9efe`) → **`0.952`** (updated compat vs `30e9efe`; `toopenehr` **`0.985`**).
- Committed `fixtures/golden/` remain pinned at `554a83b` (561/561) until the 6 `EEHRxF_lab_bundle` crashes and staged `KDS_medikationseintrag.yml` path (`openFHIR#183`) are resolved; `harness_test.ts` pins both updated `openfhir-compat` (`0.936`) and the `<= 3.0.x` overrides (`0.951`).
