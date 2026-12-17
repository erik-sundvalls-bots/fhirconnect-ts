# fhirconnect-ts: phased implementation plan (full bidirectional)

Target: repo `erik-sundvalls-bots/fhirconnect-ts` (Apache-2.0, Deno + browsers), built on `ehrtslib` (changes in fork `erik-sundvalls-bots/ehrtslib`, PRs upstream to `ErikSundvall/ehrtslib` later, based on `main`, collated into few PRs) and `fhirpath.js`. **Not created yet.** Facts behind every choice: `NOTES.md` (same folder). Spec: FHIRconnect v1.0.0 (`repos/FHIRconnect-spec`, ~4.5k lines adoc).

Standing rules for every worker: tests fail loudly (no skips, no loosened thresholds, no `try/catch` that swallows); bundle stays lean (no compat aliases before 1.0); verify datatype/RM behaviour against the openEHR and FHIR specs, not only against openFHIR; docs use neutral examples and stay brief; free text only where a human typed it or it is generated from structured data; no merges (Erik merges); GitHub only as `erik-sundvalls-bots`; **licence hygiene**: openFHIR (Apache-2.0) may be ported with NOTICE attribution; FerroBRIDGE (BUSL-1.1) and any BUSL-derived fixture is read-only/behavioural reference — never copy code or commit its fixtures.

## 1. Architecture

Deno workspace, ES modules only, no `Deno.*`/`node:fs` in core (I/O at the edges; mappings/OPTs/StructureDefinitions come in as strings/maps). Packages (each `deno.json` with `exports`, npm build via `dnt` later):

```
fhirconnect-ts/
  packages/
    schema/        vendored JSON Schemas (spec source @5046a6d + patches) and a precompiled standalone validator (no runtime eval: browsers/CSP)
    model/         mapping AST (types), YAML loader with source positions, file-kind detection        <- WP1
    compile/       registry, extension merge, slot/sub-context resolution, CompiledProgram           <- WP2
    openehr/       OpenEhrModel: template index + source reader + builder over ehrtslib                <- WP3/WP4
    fhir/          FhirModel: R4 element table, source reader (fhirpath.js), builder, Bundle           <- WP5
    datatypes/     table-driven DV_* <-> FHIR codecs with typed diagnostics                            <- WP6
    engine/        toFhir(), toOpenEhr(), options (divergence knobs), diagnostics, hooks               <- WP7/WP8/WP10
    cli/           `check`, `run`, bench adapter (Deno only)                                           <- WP11
    bench/         harness, semdiff (TS), adapters, golden replay                                      <- WP9
  fixtures/        golden pairs (oracle-labelled), spec REST examples, per-datatype tables
  docs/            brief neutral docs
```

### Core interfaces (frozen at M0, changed only by PR to the interface file)

```ts
// packages/model
export type FileKind = "context" | "model" | "extension" | "operational";
export interface MappingFile { kind: FileKind; name: string; version?: string; source: { path: string; text: string }; ast: ContextAst | ModelAst | ExtensionAst | OperationalAst }
export function parseMappingFile(path: string, text: string, opts?: ParseOptions): { file?: MappingFile; diagnostics: Diagnostic[] };

// packages/compile
export interface MappingSet { files: MappingFile[] }                         // in-memory, no FS
export interface CompiledProgram { readonly templateId: string; readonly fhirVersion: "R4" | "R4B" | "R5"; /* immutable plan */ }
export function compile(set: MappingSet, contextName: string, tmpl: OpenEhrTemplateIndex, opts?: CompileOptions): { program?: CompiledProgram; diagnostics: Diagnostic[] };

// packages/openehr
export interface OpenEhrTemplateIndex { templateId: string; nodes: ReadonlyMap<string, TemplateNode>; resolve(path: ArchetypePath): TemplateNode[] }
export interface OpenEhrSource { select(path: ResolvedPath): Iterable<OpenEhrValue> /* with occurrence index chain */ }
export interface OpenEhrBuilder { ensure(path: ResolvedPath, occurrence: number[]): OpenEhrNodeHandle; set(h: OpenEhrNodeHandle, attr: string, v: RmValue): void; finish(): RmObject /* COMPOSITION via ehrtslib */ }

// packages/fhir
export interface FhirSource { select(root: FhirNode, path: string): FhirNode[]; test(root: FhirNode, cond: string): boolean }   // fhirpath.js, R4/R4B/R5 model
export interface FhirBuilder { create(resourceType: string): FhirNodeHandle; ensure(h: FhirNodeHandle, path: string, occurrence: number[]): FhirNodeHandle; set(h: FhirNodeHandle, path: string, v: FhirPrimitiveOrComplex): void; bundle(): FhirBundle }

// packages/datatypes
export interface Codec<O, F> { toFhir(o: O, ctx: CodecCtx): Result<F>; toOpenEhr(f: F, ctx: CodecCtx): Result<O> }
export const registry: ReadonlyMap<DatatypePair, Codec<any, any>>;       // keyed by (openEHR RM type | FHIR type)

// packages/engine (public API, matches issue #340)
export function toFhir(composition: RmObject | CanonicalJson, program: CompiledProgram, options?: EngineOptions): { bundle: FhirBundle; diagnostics: Diagnostic[] };
export function toOpenEhr(input: FhirBundle | FhirResource, program: CompiledProgram, template: OpenEhrTemplateIndex, options?: EngineOptions): { composition: RmObject; canonicalJson: string; diagnostics: Diagnostic[] };
export interface EngineOptions { /* every divergence D01..D20 in NOTES.md §6 is a named field, default = spec profile */ strictness?: "fail" | "warn"; idStrategy?: ...; compositionDefaults?: ...; hooks?: { mappingCode?: Record<string, ProgrammedFn>; terminology?: TerminologyHooks }; profile?: "spec" | "openfhir-compat" }
```

Design decisions (from NOTES facts):
1. **Canonical RM object graph is the only internal openEHR model.** Do not use FLAT (openFHIR's choice) internally: ehrtslib FLAT naming differs from EHRbase's (19/57 corpus FLAT files load) and FLAT flattens away information. FLAT in/out = adapter on the edges.
2. **Compile once, interpret many**: `CompiledProgram` is immutable (FerroBRIDGE's good idea; openFHIR rebuilds per request). Extensions applied in declared order.
3. **Both directions share one path resolver and one codec table**; direction only decides who is source and who is builder; `unidirectional` filtering is applied at compile time.
4. **Typed diagnostics, not exceptions**: `Diagnostic{severity, code (fc-*), file, yamlPath, line, mapping, modelPath}`; `strictness: 'fail'` (spec `Fail.adoc`) turns warnings that drop data into errors.
5. **fhirpath.js reads only**; creation of FHIR elements is our `FhirBuilder` over a generated R4 element table (from `fhir-types`/StructureDefinition JSON, vendored, tree-shaken per version).
6. **Schema validator precompiled** (standalone code, no `eval`) so the browser bundle is CSP-safe; ajv only as a build-time tool.
7. Bundle budget: core (`engine`+`compile`+`model`) ≤ 250 kB min+gzip excluding ehrtslib and fhirpath.js and the R4 table (lazy-loaded); enforced in CI.

## 2. Phases and milestones

| Phase | Milestone | Exit criteria (all measured by CI) |
|---|---|---|
| **P0** (1–2 days) | **M0 scaffolding**: repo, CI, licence, import maps for ehrtslib (CDN tag or vendored zip) + fhirpath, interfaces frozen, golden fixtures imported, bench smoke | `deno task ci` green on empty impls; goldens replay harness runs; interface PR merged |
| **P1** (1–2 wks) | **M1 openEHR→FHIR slice**: Blood-pressure-style Observation (v0.0.1 core tests) then KDS Vitalstatus, Todesursache, Studienteilnahme | ≥ 95 % leaf-F1 vs oracle on those contexts' golden `tofhir` pairs in `openfhir-compat` profile; schema + linter pass on their mappings |
| **P2** (2–3 wks) | **M2 breadth openEHR→FHIR**: all KDS modules, EEHRxF lab, IPS (slotContext/sub-contexts), conditions/followedBy/reference/hierarchy | ≥ 99 % F1 on all `core`+`lib` goldens the oracle can run (173+19 tofhir); each remaining diff tagged with a D-id |
| **P3** (2–3 wks) | **M3 FHIR→openEHR**: same corpora in reverse; composition builder, defaults, validation against OPT | ≥ 99 % F1 on `toopenehr` goldens (344+25); output validates with ehrtslib `TemplateValidator` |
| **P4** (1–2 wks) | **M4 round trip + spec profile**: openEHR→FHIR→openEHR ≥ openFHIR baseline (mean leaf recall ≥ 0.90, precision ≥ 0.99, per-context table); D01–D20 options + conformance tests | `spec` profile diffs all explained by D-ids; `openfhir-compat` ≥ 99 % |
| **P5** (1–2 wks) | **M5 packaging**: Deno CLI, browser bundle + demo page, docs, JSR/npm dry run, size budget | Playwright run of the demo in Chromium passes goldens for 3 contexts; bundle budget met |
| **P6** | Phase-2 items from #340: LINKED compositions, PARTICIPATION, HIERARCHY join/split edge cases, R4B/R5 adapters, terminology hooks | per-feature fixtures from openFHIR R4B/R5 tests |

## 3. Work packages (parallelisable; one worker = one WP = one branch/PR based on `main`)

Ownership by directory avoids merge conflicts. "Fixtures" = what the worker must create/commit. All packages: unit tests colocated, coverage report, `deno lint/fmt/check` clean, brief README with a neutral example.

| WP | Title | Depends on | Owns | Deliverable & interface | Fixtures | Definition of done |
|---|---|---|---|---|---|---|
| **WP0** | Repo scaffold & infra | – | root, CI, `docs/` | repo, `deno.json` workspace, import map replicating ehrtslib's bare specifiers (NOTES §7), CDN/vendor switch, licence + NOTICE, CI (fmt/lint/check/test/size), interface files from §1 | none | CI green; `import { rm } from "ehrtslib"` works in Deno and in a Vite/esbuild browser bundle; interfaces merged |
| **WP1** | Mapping model, loader, schema validation | WP0 | `packages/schema`, `packages/model` | `parseMappingFile`; AST for all four kinds incl. `link`, `mappingCode`, `participationsFunction`, `conceptmap`, `slotContext`, `manual`, `hierarchy`, `followedBy`, `fhirCondition`/`openehrCondition` (plural keys, option for singular); patched schema + precompiled validator; semantic checks (unique names, dangling refs, `targetRoot`, `$reference`, `mappingCode` registered, unidirectional/keyword case per D02/D05) | all 128 lib files, 281 openFHIR test mapping files, FerroBRIDGE `mapping check` verdicts as *expected diagnostics list* (names only, not BUSL text), 27 known schema-invalid lib files as expected-invalid under `published` profile | 100 % of lib files load in `source-patched`; exact set invalid under `published` equals the pinned 27 (test fails if it changes); every D01–D06 option has a test; line/col in diagnostics |
| **WP2** | Compiler / resolver | WP1, WP3(index) | `packages/compile` | `compile()`: registry by `metadata.name`, `spec.extends` + `add/append/overwrite/appendTo`, `slotArchetype`, `slotContext`/sub-contexts (cycle-checked), `context.start`, direction filtering, program IR; resolution per D03/D06 | merged-model snapshots (YAML→JSON) for ≥ 12 contexts, generated by instrumenting the openFHIR oracle (`FhirConnectModelMerger`) — script in `bench/` | snapshot equality for those contexts; ordering/collision tests; cycle detection tests incl. openFHIR `slotcontext_cyclic` |
| **WP3** | ehrtslib: what the engine needs | WP0 | `packages/openehr` (template index, canonical wiring); ehrtslib fork only if truly needed | (a) **implied `_type`: RESOLVED by configuration, no ehrtslib change**: use `JsonConfigurableDeserializer` with `CANONICAL_JSON_DESERIALIZE_CONFIG` (155/155 distinct corpus compositions; `JsonCanonicalDeserializer` is lean and requires `_type`, hence the earlier 0/189; see NOTES §7; known gap: strict mode over-rejects an omitted `_type` on concrete slots with subtypes such as `DV_TEXT`, which ITS-JSON allows) — wired in `packages/openehr/canonical.ts`; (b) clear errors (strict-mode errors name the attribute and declared type); (c) **DONE**: OPT→`OpenEhrTemplateIndex` (`indexOptXml`: archetype-path → node incl. intermediate nodes, occurrences, single-value name constraints, value sets, choice `valueTypes`) from `parseOptXml`'s definition tree, tested on the 35 distinct public OPTs (36 paths); `{ webTemplate }` input is not supported yet; (d) optional EHRbase FLAT dialect (`flatDialect`) *only if cheap* — **TODO** (FLAT naming differs from EHRbase's; low priority); (e) browser-safe terminology loading hook — **TODO** (ehrtslib reads `terminology_data` from the CWD) | all 172 golden canonical compositions + all public OPTs (`fixtures/opt/`, gzip) | every public OPT indexed (loud failure otherwise); all golden canonical compositions deserialize; abstract-slot `_type` omission is an error |
| **WP4** | openEHR path engine (source + builder) | WP3 | `packages/openehr/{source,builder}` | `$archetype/…`, `$openehrRoot`, `$composition`, `$reference`, `../`, `^`; node-id predicates and `name/value=` filters; occurrence index chains for repeated nodes; builder creating RM nodes with required attributes/defaults honoring OPT constraints; `PARTY_*`, `participations`, `feeder_audit` | hand-made mini compositions + corpus compositions; table of path → expected node list generated from openFHIR `HelpersCreator` (oracle script) | selects identical node sets as oracle on 12 contexts; builder output validates against OPT; round-trip select∘build identity tests |

**WP4 status (2026-12-05):** `packages/openehr/{source,builder,model}.ts` implemented. Source: `$archetype`/`$composition`/`$openehrRoot`/absolute/relative paths, `[atNNNN]`, `[archetype-id]` and `[.. and name/value='X']` predicates, `..`, occurrence chains per list segment; `$reference` throws (it initialises a resource, it selects nothing). Builder: `ensure`/`ensureAs`/`set`/`toCanonicalJson`/`finish` over the template index, defaults per `CompositionDefaults`, `EVENT` defaults to `POINT_EVENT`. Tests: all 3561 locatable nodes of the 172 golden canonical compositions are selected by their path; 161 compositions rebuild through ensure/set to the identical document, pass the strict deserializer and give the same ehrtslib `TemplateValidator` errors as the original; the other 11 (13 nodes of `KDS_Laborauftrag` outside its OPT) are refused by `ensure`. Not done: `^` (not used by any mapping in the corpora), oracle-generated path tables from openFHIR `HelpersCreator` and 12-context node-set equality (needs WP1/WP2 to read mappings), `$reference` handling in the engine, builder defaults beyond COMPOSITION/ENTRY/EVENT_CONTEXT, `PARTY_*`/participations helpers (plain `set()` of canonical JSON works).
| **WP5** | FHIR model, source and builder | WP0 | `packages/fhir` | R4 element table generated from vendored R4 StructureDefinitions (script committed; table lazy-loaded); `FhirSource` on fhirpath.js (R4 model) incl. `where`, `ofType`, `extension()`, `^` parent; `FhirBuilder`: create by FHIRPath-like path, slices via `fhirCondition` discriminators, choice types (`value[x]`), extensions, contained/Bundle assembly, id strategy hooks (D13) | R4 resource instances from lib (KDS/IPS/lab) as parse/serialize fixtures; builder-vs-HAPI expectations from oracle outputs | all FHIR resources in corpora parse→build→equal; choice/slice tests; **no `#`-prefixed ids**; works in browser |
| **WP6a** | Codecs: text, coded, quantity, count, date/time/duration | WP0, WP5 | `packages/datatypes/{text,coded,quantity,temporal}` | `DV_TEXT`, `DV_CODED_TEXT`, `CODE_PHRASE`, `TERM_MAPPING`, `DV_QUANTITY`, `DV_COUNT`, `DV_DATE/TIME/DATE_TIME/DURATION` ↔ FHIR (`CodeableConcept`, `Coding`, `Quantity`, `date/dateTime/instant/Duration`) per spec tables; lexical preservation (D08) | table-driven tests transcribed from `pages/types-of-mappings/data-type/*.adoc` (both directions) + oracle pairs | every row of each spec table has a test; partial-date and offset cases; fails loudly on unpaired types (like FerroBRIDGE `fc-unpaired-types`) |
| **WP6b** | Codecs: identifiers, parties, participations, refs | WP0, WP5 | `.../identifier,party,reference` | `DV_IDENTIFIER`, `PARTY_IDENTIFIED/SELF/RELATED`, `PARTICIPATION`, `DV_URI/EHR_URI`, `FHIRReference`, performer collapse rules | spec pages + oracle pairs (`focus`, `performer`, `participations` in blood pressure and KDS) | as above; ids/refs deterministic per D13 |
| **WP6c** | Codecs: interval, proportion, ordinal, scale, multimedia, parsable, null flavour, event/history | WP0, WP5 | `.../interval,...` | rest of the datatype list from issue #340 incl. `NULL_FLAVOUR`, `EVENT`, `HISTORY`; D09 behaviour (refuse non-percent unless carrier) | spec pages + oracle pairs (null-flavour tests in openFHIR) | as above |
| **WP7** | toFhir executor | WP2, WP4, WP5, WP6a–c | `packages/engine/tofhir` | rule execution: `with`, `followedBy` (list iteration, `type: NONE`), `manual`, `reference`, `hierarchy`, slots, `operational`/`$context.*`, conditions, discriminator stamping, Bundle assembly, `unidirectional` skipping, Provenance (D12), ids (D13) | oracle goldens (`tofhir`: 173 core + 19 lib) | profile `openfhir-compat`: ≥ 99 % F1 on goldens (P2 gate); each diff tagged with a D-id or a bug issue |
| **WP8** | toOpenEhr executor | WP2, WP4, WP5, WP6a–c | `packages/engine/toopenehr` | bundle/resource traversal by start archetype, `fhirCondition` filters, builder calls, composition construction (composer/context/start_time/language/territory/setting defaults per D10 as options, recorded in `feeder_audit`), `hierarchy` join, `link` resolution | oracle goldens (`toopenehr`: 344 core + 25 lib) | ≥ 99 % F1 (P3 gate); outputs pass ehrtslib `TemplateValidator` against the OPT |
| **WP9** | Benchmark harness & adapters | WP0 (parallel from day 1) | `packages/bench`, `bench/` | TS port of `bench/semdiff.py`; adapters: golden-replay (default), `openfhir-rest`/`inproc` (scripts from `tools/`), `ferrobridge-rest`, `dotnet-cli`, `fhirconnect-ts`; matrices impl×spec, impl×impl, round trip (as NOTES §8); timing; HTML/Markdown report; **WP-B**: a cleaned mapping-lib patch set (the 32 FerroBRIDGE linter findings + 27 schema violations) as a branch of a *fork* of the mapping lib so FerroBRIDGE can run the corpus | corpora from NOTES §4; `golden/` imported with LICENSE notes | `deno task bench` produces the three matrices from goldens in < 2 min without JVM; `bench --regen` reproduces goldens with openFHIR on a machine with Java; report diff vs previous run; round-trip baseline equals NOTES §3.3 within 0.1 pt |

**WP9 status (2026-12-05):** harness, golden replay, round trip and adapters shipped in PR #7. `deno task bench:matrix` adds the programmatic impl×impl F1 grid, per-impl vs-oracle diffs tagged by D-id, and cold/warm + RSS high-water. FerroBRIDGE remains excluded (BUSL).
| **WP10** | Divergence options & spec conformance | WP7/8 (starts with tests early) | `packages/engine/options`, `tests/spec` | implement D01–D20 as named options with `spec` and `openfhir-compat` profiles; spec REST chapter (`$tofhir`/`$toopenehr` Parameters in/out) as a thin handler; table-driven conformance tests from `golden/spec-rest-api/` | `golden/spec-rest-api/*`, per-D fixtures (one minimal case each, both behaviours asserted) | every D-id has two tests (spec default, alternative); switching profile changes exactly the outputs recorded in the divergence table |
| **WP11** | CLI, browser bundle, docs | WP7/8 | `packages/cli`, `docs/`, `demo/` | `fhirconnect-ts check|run`, browser ESM bundle + static demo page (GitHub Pages) loading mappings/OPT from strings; docs (neutral examples, brief); JSR/npm dry-run | demo fixtures: blood pressure, one KDS module | Chromium (Playwright) test runs demo on 3 goldens; bundle budget; docs reviewed against "neutral & brief" rule |
| **WP12** | Phase-2 extras (P6) & optional `@fhirconnect/verify` | M4 | various, `packages/verify` | LINKED compositions, PARTICIPATION edge cases, R4B/R5 builders, terminology callbacks, FLAT adapter; optional Z3 subpath `@fhirconnect/verify` (outside [`size-budget.json`](../size-budget.json)) per [FORMAL_VERIFICATION.md](FORMAL_VERIFICATION.md) | openFHIR R4B/R5/STU3 tests (`stu3_blood_pressure`, `allergies`) | per-feature fixtures green; optional `@fhirconnect/verify` keeps core bundle budgets unchanged |

### Parallelism / critical path
Start immediately in parallel: **WP0 → (WP1, WP3, WP5, WP6a/b/c, WP9)**. WP2 needs WP1 + the template index from WP3; WP4 needs WP3; WP7/WP8 need WP2/4/5/6; WP10/11 follow. Critical path: WP0 → WP3 → WP4 → WP7 → WP8 → WP10. Suggested worker allocation (Grok Bot executors, no Cursor quota): 6 concurrent workers after WP0: {WP1+WP2}, {WP3}, {WP4}, {WP5}, {WP6a,6b,6c sequential or 2 workers}, {WP9}. Merge order is Erik's call; every PR based on `main` (rebase before opening), small enough to review, one per WP (collated fixtures included).

## 4. Fixtures and test strategy (per layer)
- **Goldens** (`golden/` in this folder): 561 oracle pairs + REST + spec REST examples; imported into `fixtures/golden/` with `README` stating "oracle output, not truth" and the exact openFHIR commit; regenerated by `bench --regen`.
- **Spec tables**: per datatype page → TSV → generated tests (both directions).
- **Linter parity**: expected diagnostic *codes* on the 129 lib files (derived from observed FerroBRIDGE output, recorded as our own list).
- **Differential**: fhirconnect-ts vs openFHIR (profile `openfhir-compat`), vs FerroBRIDGE and dotnet on the subsets they can run; the divergence table (NOTES §6) is the contract for expected differences.
- **Property tests** (fast-check): select∘build identity on paths; datatype round trips (`toOpenEhr(toFhir(x)) = x` for lossless pairs); JSON canonicalisation idempotence.
- **Round trip**: baseline from NOTES §3.3, per-context thresholds stored as data and only ever raised.
- **Browser**: Playwright (Chromium) smoke of the demo; fhirpath.js and ehrtslib loaded from the same bundles users get.

## 5. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Oracle quirks mistaken for truth (`territory=DE`, `#uuid` ids) | profiles; D-table; spec conformance tests; goldens labelled |
| Mapping-lib itself defective/drifting (27 schema-invalid, dangling refs) | patched-schema profile; lib clean-up branch (WP-B); test both lib main and openFHIR-vendored copies |
| ehrtslib canonical/FLAT gaps (WP3) | (a) resolved by configuration; (c) done; FLAT dialect and terminology hook remain; fork only if truly needed |
| fhirpath.js ≠ HAPI FhirPath semantics | differential tests on all conditions in corpora; document deviations as D-ids |
| FHIR element table size in browser | lazy per-resource-type load; budget in CI |
| FerroBRIDGE BUSL contamination | behaviour-only use; reviewer checks PRs for copied identifiers/structure |
| Template path naming mismatch (EHRbase vs ehrtslib) | canonical-first design; FLAT only as adapter |
| Time/scale (~12 WPs) | P1 vertical slice first (BP → KDS vitalstatus) to flush interface mistakes before fan-out |

## 6. Immediate next actions (when Erik approves creating repos)
1. Create `erik-sundvalls-bots/fhirconnect-ts` (Apache-2.0) and fork `erik-sundvalls-bots/ehrtslib`; push WP0 scaffold from this folder's `smoke/deno.json` import map and `bench/`.
2. Dispatch WP0, then fan out WP1/WP3/WP5/WP6/WP9 as parallel Grok Bot executors; WP3's `_type` inference first (smallest, unblocks everything).
3. Import `golden/` (excluding BUSL-derived material: none currently committed there except the FerroBRIDGE linter *output* text — keep local) into `fixtures/`.

## 7. Addendum (after external research cross-check, see RESEARCH-CROSSCHECK.md)

New divergence rows D21-D30 and round-trip loss classes R01-R11 (NOTES section 6/6b) land in these work packages:

| WP | Added scope |
|---|---|
| WP1 | D21 vendor spec schemas pinned to a commit with a SHA-256 check; D26 reject `alwaysBundled` and other legacy-only keys with a typed diagnostic, keep accepting `fhirConfig`/`openEhrConfig`/`type: NONE` |
| WP2 | D23 `append` keeps all base-rule attributes (one regression test per attribute); D24 slot failure scope |
| WP4 / WP5 | D22 interpret `meta.url` as the profile canonical URL, `pathSyntax` option |
| WP6a/b/c | D27, D28 and R01-R10: typed `fc-datatype-lossy` diagnostics, carrier extensions opt-in |
| WP7 / WP8 | D25 `followedBy` iteration, D29 cycle detection and Bundle splitting |
| WP10 | D30 REST unknown-parameter handling; tests per new D-id |
| WP9 | evaluate the openFHIR Atlas sandbox as an extra oracle; consider the RSO Zuid-Limburg corpus (check licence first) |
