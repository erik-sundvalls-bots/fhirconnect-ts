# Handoff for Erik (week of 2026-12-07)

Written 2026-12-05, Europe/Stockholm, for you to decide where next week's effort goes, and for any agent (including Google Antigravity) working from this repo alone. The living plan and divergence table stay in [PLAN.md](PLAN.md) and [NOTES.md](NOTES.md). This file is a snapshot of what actually landed.

**Last GitHub check: 10:57 Europe/Stockholm** (will be refreshed at 11:16). `main` includes through [#11](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/11). If a PR has merged or failed after the refresh, trust GitHub over this file.

Repo: [erik-sundvalls-bots/fhirconnect-ts](https://github.com/erik-sundvalls-bots/fhirconnect-ts) (Apache-2.0). Nothing has been published to npm or JSR.

## Status by work package

| WP | On `main` | In flight (11:16) | What's left |
|---|---|---|---|
| **WP0** scaffold | [#1](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/1) | done | README status line is refreshed in the handoff PR; expand the API example once `toFhir`/`toOpenEhr` are on `main`. |
| **WP1** mapping loader | [#5](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/5), [WP1.md](WP1.md) | done | 128 lib files load under `source-patched`. Keep the published-schema "27 invalid" pin up to date. |
| **WP2** compiler | **[#11](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/11)** merged 10:56 | done for the compiler core | 32/36 oracle (context, OPT) combos compile (5283 rules). 4 fail on dangling refs already known from NOTES. Still to do: openFHIR merger snapshots, `//` and predicate paths, compile-time `manual`/`hierarchy`, D07 caret. WP7/WP8 PRs still carry a temporary mini-compiler — swap to `compile()` after they rebase. |
| **WP3** template index + canonical JSON | [#3](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/3) | done enough | Implied `_type` is a deserializer config, not an ehrtslib change. Still open: FLAT dialect, browser terminology hook, `{ webTemplate }` input, and [ehrtslib #341](https://github.com/ErikSundvall/ehrtslib/issues/341) (strict mode vs untagged `DV_TEXT`). |
| **WP4** openEHR source + builder | [#8](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/8) | done | Path engine is in use by the WP7/WP8 slices. |
| **WP5** FHIR model | [#6](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/6) | done | R4 element tables, fhirpath.js reader, creation-path builder. |
| **WP6** datatype codecs | [#4](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/4), [DATATYPES.md](DATATYPES.md) | done for the typelist in #4 | Not yet: `PARTICIPATION`, `PARTY_SELF`/`PARTY_RELATED`, `EVENT`/`HISTORY`, Timing. CodecCtx named fields landed in [#9](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/9). |
| **WP7** `toFhir` | stub on `main` | **[#10](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/10)** (CI green, MERGEABLE at 10:57) | KDS Vitalstatus: **core 8/8 and lib 3/3, F1 = 1.000** in `openfhir-compat`; `spec` ≈ 0.96 because openFHIR invents `coding.display` from `DV_CODED_TEXT.value` (proposed **D32**). Blood pressure and the rest of the 192 `tofhir` goldens still need `reference`, `hierarchy`, conditions, Bundle assembly, Provenance. |
| **WP8** `toOpenEhr` | stub on `main` | **[#12](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/12)** | KDS Vitalstatus: **16 cases, F1 97.8 %** (recall 99.1 %, precision 96.6 %). All 369 `toopenehr` pairs: F1 24.5 % (unsupported rules skipped). P3 gate (≥ 99 % F1) is not met. Watch a **D-id clash**: #12 talks about a new "D31 `preferred_term`"; WP1 already used **D31** for YAML `#` comments. |
| **WP9** bench harness | [#7](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/7), [BENCH.md](BENCH.md) | done for CI | `deno task bench` runs without a JVM. Adapters for local openFHIR and .NET exist; no FerroBRIDGE adapter (BUSL). Atlas and extra corpora are evaluated, not staged. |
| **#9** engine profiles | [#9](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/9) | done | `SPEC_DEFAULTS` / `OPENFHIR_COMPAT` cover D01–D30. WP7/WP8 should call `defaultsFor()` and fill `CodecCtx`. |
| **WP10** conformance + REST | options only (#9) | not started | Per-D tests (spec vs compat), `$tofhir` / `$toopenehr` Parameters handler, D30 unknown context params. |
| **WP11** CLI, browser bundle, docs | not started | — | After the executors exist. Still no npm/JSR publish. |
| **WP12** R4B/R5, FLAT, LINKED, … | not started | — | Phase 2. |

Research cross-check: [#2](https://github.com/erik-sundvalls-bots/fhirconnect-ts/pull/2).

## Tests and bench numbers

- **On `main` after #11:** `deno task test` is **107 passed, 0 failed** (about 11 s). The engine functions are still stubs, so bench F1 stays at 0. #12 claims 104 tests on its branch (re-count after it merges).
- **Goldens:** 561 committed oracle pairs (192 `tofhir`, 369 `toopenehr`) plus spec REST examples. These are openFHIR outputs, not the spec.
- **Harness on `main`:** every golden fails with `fc-not-implemented`, so **F1 = 0.000** (561/561 failed, precision 1.000 because there is no output to over-generate). That is expected until #10/#12 land.
- **openFHIR self-round-trip bar** (NOTES §3.3, stored in `packages/bench/thresholds.ts`, only ever raised): mean recall **90.3 %**, median **96.3 %**, mean precision **99.1 %**, on 165/172 canonical compositions.
- **Slice numbers (open PRs, not on `main`):** see WP7 and WP8 above.
- Gates from the plan, still ahead: P2 `toFhir` ≥ 99 % F1 in `openfhir-compat` on the `tofhir` goldens; P3 same for `toOpenEhr`.

## Critical path

`WP2 compile` → `WP7 toFhir` → `WP8 toOpenEhr` → WP10/WP11.

WP2 is on `main`. WP7 and WP8 were being finished by other workers with an 11:15 stop. At 10:57 they were **open PRs #10 and #12**, both CI green and MERGEABLE. They still contain a temporary rule loader written before #11 merged; a follow-up should call `compile()`. You can squash-merge them in either order once you are happy, or wait for a rebase onto #11. Do not jump the queue unless you explicitly ask an agent to merge.

## Decisions for you

1. **openFHIR Atlas credentials.** [sandbox.open-fhir.com/atlas](https://sandbox.open-fhir.com/atlas/) has a public OpenAPI document (`/$tofhir`, `/$toopenehr`), but every conversion call returns 401. With a demo account it becomes a second oracle. Without one, we stay on the local JVM `oracle/run.sh`. Details: [BENCH.md](BENCH.md).
2. **[ehrtslib #341](https://github.com/ErikSundvall/ehrtslib/issues/341)** (your issue, still `needs-triage`). Strict `JsonConfigurableDeserializer` rejects an untagged concrete slot that has subtypes (e.g. `COMPOSITION.name`: `DV_TEXT`). The public corpus happens not to hit it, so fhirconnect-ts is not blocked. A reference branch is on `erik-sundvalls-bots/ehrtslib:ref/lean-canonical-implied-type`. Do you want a proper PR into `ErikSundvall/ehrtslib`?
3. **FerroBRIDGE / BUSL.** Standing rule: observe behaviour only, never copy code or fixtures. Confirm we keep that, even if it means FerroBRIDGE stays out of the CI matrix.
4. **D-id allocation.** WP1 already took **D31** (tolerant YAML comments). WP7 proposes **D32** (openFHIR invents `Coding.display`). WP8's text reuses "D31" for `preferred_term` — that should become **D33** (or similar) before it is written into NOTES.md.
5. **Publishing.** Still no npm/JSR, as agreed. WP11 can do a dry-run only.
6. **Extra corpora.** IPS / EU lab / Synthea etc. are licence-checked in BENCH.md and not staged. RSO Zuid-Limburg has no licence and must not be copied. Say if you want any of the CC0/Apache candidates added later.

## Suggested split for next week

### Good for Antigravity (repo-only, no JVM)

These can be done from a clone of `main` plus the golden fixtures already in git. Paste the brief in the next section. Prefer **one WP per agent**, branch off latest `main`, rebase before the PR.

| Order | WP | Why it is self-contained |
|---|---|---|
| Any time | **WP2 leftovers** | Snapshots and path predicates; fixtures already staged. Compiler core is on `main`. |
| After #10/#12 merge | **WP7 / WP8 next slices** (blood pressure, then more contexts) | Score with `packages/bench` against `fixtures/golden`. No need to regenerate the oracle. Swap the mini-compiler for `compile()`. |
| Parallel, any time | **WP6 remainders** | `PARTICIPATION`, `PARTY_*`, `EVENT`/`HISTORY`; same pattern as #4. |
| After executors exist | **WP10** | Options already named in #9; add per-D tests and a thin REST Parameters handler. |
| After a `toFhir`/`toOpenEhr` slice is on `main` | **WP11** (CLI + brief docs + browser demo, no publish) | Uses public fixtures only. |
| Optional, your call | **ehrtslib #341** on the bot fork, PR to you for upstream | Isolated TypeScript, existing reference branch. |

### Keep on a Grok Bot box (needs local binaries)

- Regenerate goldens (`bench --regen` / `oracle/run.sh`) against openFHIR (`openfhir@554a83b`).
- impl×impl runs: fhirconnect-ts vs local openFHIR vs the .NET CLI.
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

WP = <WP2 leftovers | WP6 remainders | WP7 next slice | WP8 next slice | WP10 | WP11>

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
any new divergence ids (D31 is already YAML comments; D32 is reserved for openFHIR
inventing Coding.display if that lands).
```

For a **WP7 next slice**, add: start from blood-pressure goldens; implement `reference`, `hierarchy` (one Observation per event), conditions and Bundle assembly; keep exact F1 assertions. For **WP8**, add: raise KDS Vitalstatus from 97.8 % toward the 99 % gate, then add slots / `followedBy` / `manual` / links; outputs should pass ehrtslib `TemplateValidator`. For **WP6 remainders**, add: docs/DATATYPES.md and the spec pages under the FHIRconnect-spec clone (or the tables already quoted in NOTES.md); emit `fc-datatype-lossy` for R-class losses.

## How to run what is already here

```sh
deno task ci          # fmt, lint, typecheck, tests, golden:check, size
deno task bench       # fhirconnect-ts adapter, no JVM
```

Mappings and OPTs used by the harness live in `fixtures/stage/` (rewritten from the Apache-2.0 pins in NOTICE). Regenerating them or the oracle needs `$FC_WORK` and the Java stack, which is box work, not Antigravity work.
