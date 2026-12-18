# Formal Verification Architecture (`@fhirconnect/verify`, Planned)

> **Status:** Architectural design (no verification code merged yet). Coordinates with
> [`ErikSundvall/ehrtslib` (`ehrtslib/verification-smt`)](https://github.com/ErikSundvall/ehrtslib/blob/main/docs/maintainers/formal-verification-z3.md),
> [`regionstockholm/intehrgrator#41`](https://github.com/regionstockholm/intehrgrator/issues/41),
> [`regionstockholm/z3-wasm-singlethread`](https://github.com/regionstockholm/z3-wasm-singlethread),
> and the planned [`web/fhirconnect.html` companion workbench](https://github.com/regionstockholm/intehrgrator/blob/main/docs/design/fhirconnect-webapp-plan.html) ([regionstockholm/intehrgrator#413](https://github.com/regionstockholm/intehrgrator/issues/413), [#414](https://github.com/regionstockholm/intehrgrator/issues/414)).

## 1. Goals & Bundle Budget Packaging

Core `@fhirconnect/*` exports are governed by strict gzip/raw size budgets in
[`size-budget.json`](../size-budget.json) (`schema`: 20 KB, `model`: 80 KB,
`compile`: 80 KB, `engine`: 250 KB). Accordingly:

1. **Additive subpath only:** Formal verification lives exclusively in a new
   opt-in subpath export `@fhirconnect/verify` (`packages/verify/`), with zero
   imports from `@fhirconnect/schema`, `@fhirconnect/model`,
   `@fhirconnect/compile`, or `@fhirconnect/engine`.
2. **Pinned single-threaded WASM solver:** `@fhirconnect/verify` drives
   [`regionstockholm/z3-wasm-singlethread`](https://github.com/regionstockholm/z3-wasm-singlethread)
   `v0.1.0` (`z3-built.wasm`, SHA-256 `228258f7523f47b9d50486736a98f3902b7851478056f646a1602b6341453f84`),
   loaded dynamically on demand via a module Web Worker (`src/browser.mjs`) in
   browsers (no COOP/COEP headers required — compatible with GitHub Pages) or
   `src/index.mjs` in Deno/Node CLI and test runs.
3. **Composable openEHR target SMT:** Rather than re-implementing openEHR
   template, archetype rule, or Reference Model invariants inside `fhirconnect-ts`,
   `@fhirconnect/verify` consumes `ehrtslib/verification-smt` (pure TS → SMT-LIB
   emitter in `ErikSundvall/ehrtslib`) for openEHR target constraints and combines
   them with FHIR StructureDefinition constraints from `FhirProfileIndex`.

---

## 2. Inputs & Shared Solver Protocol

| Input Artifact | Source in `fhirconnect-ts` | Role in SMT Encoding |
|---|---|---|
| Mapping IR | `CompiledProgram` (`packages/compile/types.ts`: `rules[]`, `conditions`, `extensionChain`, `splits[]`) | Symbolic transformation \(M(s)\) from source paths to target fields |
| Bidirectional Datatype Codecs | `CodecRegistry` (`packages/datatypes/registry.ts`, `quantity.ts`, `structured.ts`, etc.) | Explicit field projections, `R01..R11` declared lossy steps, and `Dxx` divergence branches |
| FHIR Constraints | `FhirProfileIndex` (`packages/fhir/profile_index.ts`: `min`, `max`, `mustSupport`, `types`, `fixedOrPattern`, `discriminators`, `slicingRules`, `extensionUrl`, `binding`) | Source preconditions (in `toOpenEhr`) or target postconditions (in `toFhir`) |
| openEHR Constraints | `ehrtslib/verification-smt` + `TemplateIndex` (`packages/openehr/template_index.ts`) | Source preconditions (in `toFhir`) or target postconditions (in `toOpenEhr`: OPT occurrences, `C_DV_QUANTITY` tuples, `DV_ORDINAL` `ordinalValue`, `DV_INTERVAL`, BMM invariants) |
| Engine Profiles & Oracles | `EngineOptions` (`spec` vs `openfhir-compat`), `toFhir`, `toOpenEhr`, `validateAgainstProfile`, `TemplateValidator`, `validateRoundTrip` | Profile-parameterized queries plus mandatory concrete replay of every `sat` witness |

### Single-Context Batching for `evalSmtlib2`

`z3-wasm-singlethread v0.1.0` executes each `evalSmtlib2(text)` call in a fresh
`Z3_context` (`z3w_eval_smtlib2`), so state does not persist across calls. To
amortize WASM invocation overhead while keeping browser checks responsive:

- Encode shared sort declarations (`JsonVal`, `FhirVal`, `OpenEhrVal`) and base
  template/profile background axioms once per program batch, bracketing
  individual property checks with `(push 1)` / `(check-sat)` / `(pop 1)` and
  structured `(echo "<id>")` markers.
- **Two-pass extraction:** Pass 1 collects `sat` / `unsat` / `unknown` across
  batched properties under bounded resource limits (`rlimit` / timeout). Pass 2
  re-runs only `sat` obligations with `(get-value ...)` to extract minimal
  counterexamples and `unsat` core obligations with named assertions (`:named`)
  + `(get-unsat-core)` for conflict diagnostics.

---

## 3. Six Verification Capabilities

### 3.1 Condition & Slice Guard Satisfiability

Encodes `fhirCondition` and `openehrCondition` predicates (`one of`, `not of`,
`empty`, `not empty`, `type` in `packages/engine/conditions.ts`),
`preprocessor.fhirCondition`, slicing metadata (`discriminators`, `slicingRules`,
`extensionUrl`, `fixedOrPattern`), `stampWhere`, and `extension` merges against
`FhirProfileIndex` + `ehrtslib/verification-smt`:

- Detects **dead (unsatisfiable) rules** whose guard contradicts base archetype
  or profile constraints (or an inherited `extensionChain` base rule).
- Detects **overlapping sibling slice triggers** where two mutually exclusive
  FHIR slices can be satisfied by the same openEHR source payload.
- Flags **`stampWhere` vs profile discriminator mismatches** (e.g., stamping a
  fixed value that violates the profile's closed slice discriminator).

### 3.2 Universal Target Postcondition Proofs (`∀ s ∈ S_in : m(s) ∈ S_out`)

Models input source domains \(S_{in}\) and asserts \(\neg(m(s) \in S_{out})\) so
`unsat` proves target conformance across the modeled fragment and `sat` yields a
concrete violating instance:

- **`toFhir` direction** (verified against `FhirProfileIndex`): checks required
  elements (`min ≥ 1`), `mustSupport` population under conditional paths,
  prohibited elements (`max == 0` / `0..0`), `fixedOrPattern` conformance,
  `[x]` choice-type exclusivity, closed slicing completeness, and bound
  `ValueSet` code membership.
- **`toOpenEhr` direction** (verified against `ehrtslib/verification-smt`):
  checks OPT mandatory nodes and max occurrences, `C_DV_QUANTITY` magnitude and
  unit tuple alignment, `DV_ORDINAL` `ordinalValue` bounds, `DV_INTERVAL` limit
  consistency, fractional values routed into `DV_COUNT` (`D43`), missing
  terminology bindings (`D39` / `D42`), and `textWithoutDisplay` edge cases (`D38`).
- **Mandatory witness replay:** Every `sat` counterexample is instantiated as a
  concrete payload and executed through the real `toFhir` / `toOpenEhr` engine
  plus `validateAgainstProfile` / `TemplateValidator` before being surfaced to
  users (eliminating false positives from over-approximated string/XPath/FhirPath
  fragments).

### 3.3 Bidirectional Algebraic Round-Trip & Injectivity Proofs

Encodes `CodecRegistry` field projections alongside the declared loss classes
(`R01..R11` and divergence behaviors) used by `@fhirconnect/engine/roundtrip`
(`semanticDiff`, `validateRoundTrip`):

- Attempts to satisfy a witness \(x \in S_{in}\) whose round-trip delta produces
  an `"unexpected-loss"` classification in
  `"exact" | "expected-unidirectional" | "unmapped-input" | "known-divergence" | "unexpected-loss"`
  — proving (`unsat`) that round-tripping loses at most explicitly declared
  `R01..R11` / `Dxx` information.
- Checks pairwise injectivity over modeled discrete fields
  (\(x_1 \neq x_2 \land M(x_1) = M(x_2)\)) to expose accidental collisions where
  distinct clinical codes or qualifiers collapse onto the same target value.

### 3.4 Extension Overlay Safety & `spec` vs `openfhir-compat` Equivalence

Parameterizes a `CompiledProgram` by engine profile (`spec` vs
`openfhir-compat`) and asserts \(M_{\text{spec}}(s) \neq M_{\text{compat}}(s)\):

- Either proves behavioral equivalence (`unsat`) for a mapping under both
  profiles, or synthesizes the minimal concrete input payload demonstrating
  where `spec` and `openfhir-compat` diverge, tagged with the responsible
  divergence ID (such as `D08`, `D09`, `D38`, `D39`, `D42`, `D43`, `D63`,
  `D67`, `D69`, `D70`, `D71`, `D74`, `D150`).
- Verifies extension overlay preservation (`extension` / `extensionChain`): checks
  whether local overrides break mandatory base profile/OPT guarantees or silently
  shadow base rules.

### 3.5 `CompiledSplit` (`hierarchy` / `unique`) Conflict Detection

Encodes key expressions and predicates across `CompiledProgram.splits[]`
(`hierarchy` and `unique` split modes) to detect overlapping grouping keys or
unsatisfiable `unique` key constraints before Bundle or Composition assembly.

### 3.6 Automated Covering Test-Case Synthesis

Uses Z3 path-condition solving to generate a compact parameterised input corpus
(`Case 1..K`) covering reachable rule branches, `one of` / `not of` code sets,
slice discriminators, `empty` / optional source boundaries, and `sat`
counterexample witnesses. Synthesized cases feed both CI regression suites and
interactive test tabs (`Case N ⚠`) in `web/fhirconnect.html`.

---

## 4. Scope Boundaries & Interactive Workbench Integration

- **Sound abstraction & replay boundary:** Arbitrary open-ended FHIRPath strings
  or unbounded hierarchical loops outside the decidable condition/codec fragment
  are marked `unknown` / unverified (never silently treated as `unsat`), backed
  by property-based generation (`fast-check`) and runtime oracle replay.
- **Companion webapp (`web/fhirconnect.html`) & MCP loop:**
  - Shares the same staged `z3-wasm-singlethread v0.1.0` worker and lazy Service
    Worker cache bucket (`intehrgrator-z3-runtime-v0.1.0`) as `web/index.html` so
    the ~21.9 MB (~6.1 MB gzipped) binary loads once on first verification and
    never delays initial page load.
  - Acts as a fast per-rule / per-cluster sanity gate inside Alt A2's AI
    candidate audition (`◀ ✦ 1/N ▶`) and external MCP authoring workflows before
    proposing `extension.yml` diffs, turning any `sat` counterexample into an
    inspectable `Case N ⚠` test tab synced across FHIR, openEHR, and round-trip
    views.
