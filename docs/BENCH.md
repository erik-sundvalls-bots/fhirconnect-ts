# Benchmark harness (WP9)

TypeScript harness in `packages/bench`. It scores the same golden inputs through
one or more engines using a leaf-level semantic diff, and writes a per-context
Markdown + JSON report.

```sh
deno task bench              # fhirconnect-ts adapter (default CI path, no JVM)
deno task bench:stage        # copy mappings/OPTs from $FC_WORK and rewrite meta.json
deno task bench:matrix       # pairwise impl×impl F1 + vs-oracle D-ids, cold/warm, RSS
```

Reports land in `bench-out/bench-report.md` and `bench-out/bench-report.json`
(gitignored). Flags: `--adapter fhirconnect-ts|openfhir|dotnet|slice`, `--profile
spec|openfhir-compat|roundtrip`, `--golden-only`, `--roundtrip-only`, `--direction`, `--context`, `--root`,
`--out`.

## What it measures

1. **Golden replay.** Each of the 561 `fixtures/golden` pairs is sent through
   the adapter and compared to the committed openFHIR oracle output.
2. **Round trip.** `tofhir` fixtures run openEHR→FHIR→openEHR; `toopenehr`
   fixtures run FHIR→openEHR→FHIR. The recovered document is compared to the
   original input with the `roundtrip` ignore profile.
3. **Impl × impl matrix.** `deno task bench:matrix` probes available adapters
   (fhirconnect-ts always; openFHIR when a JDK and `oracle/run.sh` plus classes
   are present; dotnet when the CLI and project are present), runs them on the
   same golden inputs, and writes `bench-out/matrix/matrix.md` and `matrix.json`.
   The report is a pairwise mean-F1 grid (spec profile, jobs both completed),
   per-impl vs-oracle scores with D-id tags where a leaf is distinctive (D08,
   D09, D10, D12, D13, D15, D16), and cold/warm wall time plus RSS high-water
   per adapter. Flags: `--root`, `--out`, `--limit N`, `--only fhirconnect-ts,openfhir,dotnet`.

The openFHIR self-round-trip bar from NOTES §3.3 is stored in
`packages/bench/thresholds.ts` and is only ever raised: **mean recall 90.3 %,
median 96.3 %, mean precision 99.1 %** on 165/172 canonical compositions.

WP7 runs KDS Vitalstatus openEHR→FHIR in the fhirconnect-ts adapter (non-zero F1
on those contexts). Other to-FHIR contexts and all to-openEHR jobs still throw
`fc-not-implemented`, which the harness records as a failed conversion (not a crash).

FLAT inputs (20 `tofhir` jobs, `inputKind: flat` in `meta.json`) are expanded by the engine's FLAT adapter. The corpus FLAT is EHRbase-dialect, so the fhirconnect-ts adapter passes `flatDialect: "ehrbase"` whatever the profile says.

## Semantic diff and ignore profiles

Port of `bench/semdiff.py`. Metrics are leaf-multiset recall, precision and F1
(JSON-pointer-like paths; arrays are order-insensitive unless `ordered: true`).
UUIDs in string values, including oracle `#<uuid>` ids (D13), are normalised to
`<uuid>`. Integer-valued floats match ints (`1.0` = `1`).

Clock-generated "now" values on default-time paths (`start_time`, `end_time`,
`origin`) — high-precision instants that change from run to run, as when openFHIR
fills a missing `COMPOSITION.context.start_time` — are tagged **D10** (composition
defaults), not D08, and are normalised to `<generated-now>` before matrix F1 is
computed. Same-instant lexical variants (`Z` vs `+01:00`) stay D08.

| profile | besides `id`, `fullUrl`, `uid`, `_type`, `meta`, `text` |
| --- | --- |
| `spec` | (nothing else — `territory=DE` remains a visible D10 diff) |
| `openfhir-compat` | also `territory` (D10, openFHIR hard-codes `DE`), `start_time` (wall clock), `timestamp` (D106 Bundle wall clock), `preferred_term` (D34, see below) |
| `roundtrip` | compat + `archetype_details`, `feeder_audit`, `time`, `origin`, `start_time`, `end_time`, `language`, `encoding` |

Golden replay defaults to `openfhir-compat` so a compat-profile engine can be
scored against oracle output. The `spec` profile is what you use to list
remaining implementation differences.

## Adapters

Same contract: `run(job) → { output?, error?, diagnostics[], ms }`. An adapter
must not throw out to the runner; missing binaries become `error`.

| name | how | when it runs |
| --- | --- | --- |
| `slice` | in-process WP8 toOpenEhr vertical slice (`packages/engine/toopenehr`); `toopenehr` only | `deno task bench -- --adapter slice --direction toopenehr` |
| `fhirconnect-ts` | in-process `toFhir` / `toOpenEhr` | default, CI |
| `openfhir` | `oracle/run.sh` + a one-job JSON file (absolute paths) | local box with the openFHIR build under `$FC_WORK` |
| `dotnet` | `dotnet run --project $DOTNET_FHIRCONNECT_PROJECT -- transform --direction to-fhir\|to-openehr --mapping … --input … --output …` | local checkout of [GinoCanessa/dotnet-fhirconnect](https://github.com/GinoCanessa/dotnet-fhirconnect) (MIT) |

FerroBRIDGE is BUSL-1.1: **no adapter and no fixtures** are committed.

## Staged mappings and OPTs

`meta.json` used to point at the phase-0 working area (`repos/openfhir/…`,
`stage/lib`, `FHIRconnect-mapping-lib/…`). WP9 rewrites those to repo-relative
`fixtures/stage/core/…` and `fixtures/stage/lib/…`, and copies the YAML
mappings plus each referenced OPT from the public Apache-2.0 checkouts pinned
in NOTICE (`openfhir@554a83b`, `FHIRconnect-mapping-lib@2ba7cf5`). Example
JSON is not copied; the fixture `input.json` is the input. See
`fixtures/stage/SOURCES.md`. Re-run `deno task bench:stage` with `$FC_WORK`
set if you need to refresh the tree.

## openFHIR Atlas sandbox (evaluated 2026-12-05, Europe/Stockholm)

[sandbox.open-fhir.com/atlas](https://sandbox.open-fhir.com/atlas/) serves the
Atlas UI (HTTP 200). The same host publishes an OpenAPI document at
`GET /v3/api-docs` (HTTP 200, unauthenticated) that **does** list conversion
operations: `POST /$tofhir`, `POST /$toopenehr`, `POST /openfhir/tofhir`,
`POST /openfhir/toopenehr`.

Those operations are **not callable without credentials**. Probes this run:

- `GET /openfhir/actuator/health` → 401
- `POST /openfhir/tofhir` → 401
- `POST /$tofhir` with `Content-Type: application/fhir+json` and an empty
  FHIR `Parameters` body → 401
- Many `/atlas/…` paths return the SPA HTML (client-side router), not the API

So Atlas is a useful documented API surface and a possible extra oracle **once
someone has an account**. It is not an unauthenticated replacement for the
local `oracle/run.sh`. No Atlas adapter is wired by default.

## RSO Zuid-Limburg corpus — licence

There is **no published, redistributable test corpus** under a clear licence
that we can stage.

- [RSO-Zuid-Limburg/RSO-ZL-clinical-models](https://github.com/RSO-Zuid-Limburg/RSO-ZL-clinical-models)
  and [RSO-Zuid-Limburg/PZP](https://github.com/RSO-Zuid-Limburg/PZP) are public
  GitHub repositories of clinical models. GitHub reports `license: null` for
  both; neither has a LICENSE file. They are not composition/FHIR example
  corpora.
- The [RSO data-liberation strategy](https://rsozuidlimburg.nl/wp-content/uploads/RSO-data-strategy.pdf)
  (v2.0, 2026-07-15) describes a regional federation of **real care-provider
  data** in openEHR and FHIR, not a public test set.

**Do not stage or copy RSO material** until a licence is published and the
artefact is clearly sample/test data rather than patient data.

## Candidate public corpora (not staged in this PR)

External research (`research/D-test-data.txt`, 2026-12-05) listed further
sources. Licences below were checked before any copy; nothing from this list is
in the tree yet (the golden set already covers Apache-2.0 paired fixtures from
openFHIR and the mapping library).

| source | intended use | licence (verified) | stage? |
| --- | --- | --- | --- |
| FHIRconnect-spec + openFHIR + mapping-lib fixtures | paired OPT / openEHR / FHIR / YAML | Apache-2.0 (NOTICE) | already in `fixtures/golden` + `fixtures/stage` |
| [HL7 IPS IG examples](https://github.com/HL7/fhir-ips) | IPS Bundles, including no-info sections | CC0 1.0 (standard HL7 IG) | candidate; not needed for WP9 CI |
| [HL7 Europe laboratory IG](https://github.com/hl7-eu/laboratory) | EEHRxF lab Bundles | CC0 1.0 | candidate |
| [HL7 R4 vital signs examples](https://hl7.org/fhir/R4/observation-vitalsigns.html) | `Observation` vitals | CC0 1.0 | candidate |
| [MII KDS module IGs](https://github.com/orgs/medizininformatik-initiative/repositories) | extra KDS FHIR examples | **CC BY 4.0** (attribution required) | candidate; do not vendor without NOTICE credit |
| [synthiFHIR](https://github.com/medizininformatik-initiative/synthiFHIR) | generated KDS FHIR | Apache-2.0 | candidate generator, not a fixture dump |
| [Synthea sample downloads](https://synthea.mitre.org/downloads) | large FHIR R4 patient sets (36 MB / 81 MB / 9 GB) | generator Apache-2.0; synthetic data is not about real people | too large for CI; optional nightly corpus |
| [atalagk/openEHR-Data-Generator](https://github.com/atalagk/openEHR-Data-Generator) | synthetic openEHR compositions | **Apache-2.0** (GitHub `license` key; research text said only “open source”) | candidate generator |
| [openEHR/CKM-mirror](https://github.com/openEHR/CKM-mirror) | archetypes / OPTs | GitHub licence is `NOASSERTION`. Research claims CKM content is CC-BY-SA 3.0. | **not staged** until terms are confirmed |
| RSO Zuid-Limburg (above) | models / regional data | no licence | **not staged** |

NHS England IPS examples were also mentioned in the research note; verify that
repository's licence before any copy.

## WP8 vertical slice (FHIR -> openEHR), measured 2026-12-05

`packages/engine/toopenehr` is a separate module (it does not touch the files WP7 owns). It reads
the FHIR resource with fhirpath.js (`packages/fhir`), converts leaves with the `packages/datatypes`
codecs and builds the composition with the WP4 `CompositionBuilder`; `finish()` runs the strict
canonical deserializer, and a failure is an `fc-openehr-invalid` error diagnostic.

Rules come from the WP2 `compile()` output (`CompiledProgram.rules`). `selectSliceRules` keeps the
`fhir->openehr` rules that are plain (no `manual`, `mappingCode`, `link`, conditions, fixed `value`,
`followedBy` nesting, references or slots; rules directly below a bare slot on the resource root are
plain) and whose target is a single template ELEMENT. Every other rule is reported as an
`fc-slice-unsupported-rule` info diagnostic, never dropped silently. Options are the engine's
(`defaultsFor(profile)`, `compositionDefaults`, `legacyDefaults`, `codedText`).

`deno task bench -- --adapter slice --direction toopenehr` (golden replay, `openfhir-compat`):

| context | cases | mean recall | mean precision | mean F1 |
| --- | ---: | ---: | ---: | ---: |
| KDS Vitalstatus (the slice target) | 16 | 99.1 % | 99.1 % | 99.1 % |
| all 369 `toopenehr` pairs | 369 | 21.7 % | 96.7 % | 30.8 % |

The other contexts only get the plain rules (no slots, `followedBy`, `manual`, references, links,
conditions), so their recall is low by construction; that column is the work list for WP8.
The P3 gate (>= 99 % F1 on all goldens) is not met across the corpus; the slice target itself is 99.1 % mean F1 (D08 date-padding on 6 of 16 cases keeps it off a perfect 1.0).

Remaining differences on Vitalstatus, none a slice bug:

- **WP2 bug found and fixed here**: `extensionsOf` (extensions applied inside a slotted model) took the
  first same-named extension in declaration order instead of the nearest folder (D03) used by
  `lookup`, so `KDS_composition` of another module silently replaced Vitalstatus' (no `status`
  rule). Fixed in `packages/compile/compile.ts`, regression test added, `compile-coverage.json`
  re-pinned (+46 rules, +34 nodes, +6 attributes).
- **D08**: `dateTimeNormalisation` is per-direction (`{ toFhir, toOpenEhr }`). The current oracle
  keeps input offsets both ways, so both `spec` and `openfhir-compat` default both sides to
  `lexical`. (A FHIR `date` still stays unpadded as a partial `DV_DATE_TIME`; see below.)
- **Builder `template_id`**: default is RM-normal (only on the COMPOSITION). `nestedTemplateId: true`
  writes it on every archetype root (the RM allows this). The slice uses the default, matching the oracle.
- **D08 date padding**: for `DV_DATE_TIME` from a FHIR `date`, the oracle writes
  `2023-09-14T00:00:00`; the codec keeps `2023-09-14` (valid partial `DV_DATE_TIME`, lexical
  default). 6 of 16 cases.
- **D34 `CODE_PHRASE.preferred_term`**: the `DV_CODED_TEXT` codec copies `Coding.display` into
  `preferred_term`, openFHIR does not. Ignored only in the `openfhir-compat` bench profile.
- **FHIR `code` terminology**: the spec requires the mapping to name the terminology; openFHIR
  derives `ValueSet/$expand?url=<binding>` from the element binding. The `spec` profile fails
  loudly (`fc-datatype-missing-hint`); `openfhir-compat` supplies it for `Observation.status`.
- `context.start_time` is wall-clock in the oracle and is ignored in the compat profile.
- No `toopenehr` golden pairs exist for the v0.0.1 blood-pressure contexts (their goldens are
  `tofhir` only), so Vitalstatus is the only measurable slice in this direction today.

**D37 in the bench.** The `openfhir-compat` engine profile sets `unresolvedName: 'skip'` (`spec` keeps `error`), so the four contexts with dangling mapping names compile in the adapter. Golden replay, `openfhir-compat`: failed 407 → 401 of 561, mean F1 0.312 → 0.314.

**D35 / D36 measured on golden replay** (`openfhir-compat` engine profile, 561 jobs, baseline mean F1 0.317501, failed 401). `missingTemplateNode: 'skip'` (D35) raises one KDS Laborauftrag `tofhir` case from F1 0.6531 to 0.6667 (precision 0.8889 → 0.9412, same recall; 18 → 17 actual leaves) and no other case changes (mean F1 0.317525). Adopted in `openfhir-compat` only; `spec` stays `keep`. `pathAxis: 'descendant'` (D36) matches the baseline on every case, so both profiles keep `child`.
