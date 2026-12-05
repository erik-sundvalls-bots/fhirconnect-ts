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

## G. Divergence verification (D21–D30 & keywords)

Gemini report *G - Divergence verification* (2026-12-05, Google Doc
`1oTnByfM4nKLkDyPB7Rr0Ycb7tfOS8e_pYFYZCUSXDgk`), **external**; we re-checked every
claim against our `FHIRconnect-spec` clone (`5046a6d`), the mapping library
(`2ba7cf5`), and GitHub. Updated rows in `NOTES.md` §6. No new D-ids in this change (D31–D36 were already taken;
D37 landed on `main` in #21; the uniqueness test still applies).

| Item | Result |
|---|---|
| Issue-number conflation (`#93`, `#94`, `#100`, `#856` mixed across FerroBRIDGE and `FHIRconnect-spec`) | **Confirmed and corrected.** Spec PR #93 is the REST API chapter (`rest-api.adoc`); FerroBRIDGE #93 is a data-type lens matrix. Spec PR #100 is sub-contexts/`slotContext`; FerroBRIDGE #94/#100/#856 are engine/process issues. D28/D29 no longer say "upstream #93/#94". |
| `spec.fhirConfig`, `spec.openEhrConfig`, `type: NONE` are valid in v1.0.0; only *top-level* placement + `alwaysBundled` + `format` are Better v0.x | **Confirmed** (already observed in A/B cross-check and lib counts 62 / 60 / 32; `alwaysBundled` still 0). `path_operators.adoc` also uses `type: NONE`. |
| D21 schemas edited in place under rendered v1.0.0 | **Confirmed (with the reported nuance).** At pin `5046a6d`, source schemas have `slotContext`; the rendered `build/site/FHIRconnect/v1.0.0/_attachments/` copies do not. A force-pushed git tag `v1.0.0` was not verified (shallow clone, no tags). |
| D22 `meta.url` is not a FHIR R4 element | **Confirmed**, including the exact lines Gemini could not retrieve: `concept-mappings.adoc:67-68` and `context-mappings.adoc:26`. `../` / `^` wording is in `path_operators.adoc`; the claim that `../` is "used in openEHR like the command line" is a prose defect. |
| D23 `append` drops `manual` / `reference` / `conceptmap` / `unidirectional` | **Still unverified** for that attribute list. The spec (`extension-methods.adoc`) only says `append` adds a `followedBy`. FerroBRIDGE #177 is an engine finding, not a quoted spec gap. Our "preserve all attributes" option stands. |
| D24 slotted `preprocessor` failure scope | **Confirmed silent.** `preprocessor.adoc` is 22 lines and lists only allowed constructs; `SlotArchetypes.adoc` has no failure-scope wording. openFHIR docs about skipping a failed FHIRPath condition are a different topic. |
| D25 `followedBy` over nested repetition | **Confirmed as per-parent, not a cross-product.** `FollowedBy.adoc` and `recurrence/PopulatingAnEntry.adoc` ("Example of double nesting") keep child lists grouped under their parent. Residual ambiguity is low; the option stays. |
| D26 legacy syntax still accepted | **Partly over-broad in G.** Legacy *REST paths* in openFHIR 3.0.3 (`/openfhir/tofhir`) are real but are API compatibility, not mapping syntax. Mapping-syntax findings stand as in the existing D26 row. FerroBRIDGE's "10/129 pass" is their strict validator; our own figures remain 101/128 schema-valid and 32 linter errors. |
| D27 coded-text / `CODE_PHRASE` gaps (`FHIRconnect-spec` #69) | **Confirmed.** #69 is still **open** (opened 2025-10-08 by SevKohler, tagged `bug`, no comments). `CODE_PHRASE.adoc` still maps `Coding.display` → `value`, leaves `userSelected` / `preferred_term` unpaired, and has no `match` row. |
| D28 `DV_INTERVAL` / `DV_PARSABLE` | **Confirmed incomplete, not missing.** `DV_INTERVAL.adoc` only specifies Range (included/unbounded hard-coded); there is no `DV_INTERVAL<DV_DATE_TIME>` → `Period` table. `DV_PARSABLE.adoc` exists (Attachment, typo "Attachement", many unmatched fields). G's residual uncertainty on `DV_PARSABLE` is resolved: the page is thin, not absent. |
| D29 cycles and Bundle splitting | **Partly corrected.** Splitting by context profile URLs **is** specified (`bundles.adoc`); it is not merely "engine design". Cycle handling is only a one-sentence "should" in `references.adoc`. |
| D30 unknown REST context parameters | **Confirmed** in `rest-api.adoc:322-323` (`$tofhir`): engines MUST reject a call that supplies a context field outside the fixed list. The `$toopenehr` section does not repeat that sentence. openFHIR's enforcement remains unpublished. |

## H. Extra oracles and public corpora

Gemini report *H - Extra oracles and corpora* (2026-12-05, Google Doc
`1KyqN1ZaaJ_RX2GJRaE4monMSld_lg2JuryCHXgTqDzI`), **external**; verified against
GitHub and our existing clones. No new D-ids in this change. No new corpus is being vendored
in this change.

| Item | Result |
|---|---|
| Atlas sandbox exposes `$tofhir` / `$toopenehr` (and legacy `/openfhir/*`) | **Confirmed** in public docs/Swagger. **Also confirmed:** calls are not anonymous (our probe 401). Credentials via `open-fhir.com#access`, OAuth2 `client_credentials` at the sandbox Keycloak. Testing/evaluation only; state may be cleared without notice. **Do not use as a CI oracle** without written permission; keep the local Apache-2.0 openFHIR oracle. |
| Other public openFHIR conversion endpoints | None found (agrees with H). |
| `RSO-Zuid-Limburg/RSO-ZL-clinical-models` location | **Confirmed:** public repo, `local/fhirconnect/` exists on `main`. |
| RSO licence | **Confirmed: none.** GitHub `license` is null; root has no `LICENSE` file (only `.gitignore`, `README.md`, `local/`). A conference PDF mentioning Creative Commons is not a repo licence. **Do not import.** |
| Official lib / spec examples / openFHIR tests | Already in use, Apache-2.0. No change. |
| FerroBRIDGE fixtures | BUSL-1.1 (vendored upstream fixtures may retain upstream licences). Local differential runs only; **never copy** into this Apache-2.0 repo. |
| `better-care/fhir-connect-mapping-spec` | **Apache-2.0** (verified `LICENSE.txt`). Archived v0.x examples only — negative/legacy tests, not a v1.0.0 corpus. |
| `ITCAdvies/openehr-questionnaires` | **Not verified / not reachable** (unauthenticated GitHub API 404; Cursor GitHub App has no access). Do not import. |
| Interoplab `nl-core-BloodPressure` tutorial | Blog post, no code licence. Reference only. |
| `openFHIR/ZIBs-on-openEHR` | **CC BY-SA 3.0** (`LICENSE`; GitHub SPDX `NOASSERTION` / "Other"). Not Apache-2.0 compatible, and the tree is archetypes / ZIB mappings, not FHIRconnect YAML. Not a usable FHIRconnect corpus. |
| `Marcvanaalten/fhirconnect-mappings` (already cloned, NOTES §2 row 11) | No `LICENSE` file in the clone. Do not vendor. |

**Bottom line:** there is no new public, open-licence FHIRconnect mapping corpus worth adding this week. The only *candidate* third corpus (RSO-ZL) is blocked on a licence. If Erik wants it in the benchmark, ask RSO Zuid-Limburg for an Apache-2.0 (or other Apache-compatible) grant first.
