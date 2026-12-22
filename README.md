# fhirconnect-ts

TypeScript engine for bidirectional openEHR ↔ FHIR (R4, R4B, R5) conversion driven by
[FHIRconnect](https://github.com/SevKohler/FHIRconnect-spec) v1.0.0 YAML mappings. Runs under Deno
2.x and in the browser. Apache-2.0.

**Status:** Library, CLI, browser demo, and editor/validator hooks are on `main`. Against live
`openFHIR/openfhir` `develop@30e9efe` (555/555 OK jobs; 6 `EEHRxF_lab_bundle` jobs error in openFHIR
on `context/start_time/null_flavour`), `spec` scores mean F1 **0.825** (semdiff `spec`, up from
0.812 on `554a83b`) and `openfhir-compat` (now targeting `develop@30e9efe`) scores **0.952** (recall
0.979, precision 0.937). Against the 561 committed `554a83b` goldens, `spec` scores **0.822**
(semdiff `openfhir-compat`) and `openfhir-compat` scores **0.936** (**0.951** with `<= 3.0.x`
overrides). Remaining gaps are documented divergences, not silent skips. Live demo:
[erik-sundvalls-bots.github.io/fhirconnect-ts](https://erik-sundvalls-bots.github.io/fhirconnect-ts/).

Highlights:

- Bidirectional conversion across FHIR **R4, R4B, and R5**, including `LINK`ed compositions,
  `PARTICIPATION` / `participationsFunction`, `split.unique` & reverse splits, `Range` ↔
  `normal_range`, and compile-time/runtime `^` caret operators (`D07`, `D01`–`D150`).
- Index openEHR templates from OPT XML (`indexOptXml`) or WebTemplates (`indexWebTemplate`, with
  localized `TemplateNode` labels/descriptions via `ehrtslib` `v0.23`) and FHIR
  `StructureDefinition` profiles (`indexStructureDefinition` / `validateAgainstProfile`).
- Comment-preserving CST YAML editing (`@fhirconnect/model/edit`), opt-in execution trace & output
  provenance (`EngineOptions.trace`, `rulesForOutputPointer`), bidirectional coverage analysis
  (`@fhirconnect/compile/coverage`), and browser-safe semantic round-trip diffing
  (`@fhirconnect/engine/roundtrip`).
- Configure FLAT generation and parsing with `FlatOptions` (`treeRootId`, `flavor`, `cdrProfile`,
  `locatableName`).
- Sync and async terminology hooks (`TerminologyHook`, `createPrefetchTerminology`, `toFhirAsync`,
  `toOpenEhrAsync`).
- Upstream dependency findings and draft reports:
  [docs/UPSTREAM_ISSUES.md](docs/UPSTREAM_ISSUES.md).

## Install

Nothing is published to npm or JSR. Use the GitHub tree (clone or a Deno import map):

```sh
git clone https://github.com/erik-sundvalls-bots/fhirconnect-ts
cd fhirconnect-ts
```

Or point an import map at the repo (pin a commit SHA in production):

```json
{
  "imports": {
    "@fhirconnect/engine": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/engine/mod.ts",
    "@fhirconnect/engine/trace": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/engine/trace.ts",
    "@fhirconnect/engine/roundtrip": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/engine/roundtrip.ts",
    "@fhirconnect/compile": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/compile/mod.ts",
    "@fhirconnect/compile/coverage": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/compile/coverage.ts",
    "@fhirconnect/model": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/model/mod.ts",
    "@fhirconnect/model/edit": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/model/edit.ts",
    "@fhirconnect/openehr": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/openehr/mod.ts",
    "@fhirconnect/fhir": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/fhir/mod.ts",
    "@fhirconnect/fhir/profile": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/fhir/profile.ts",
    "@fhirconnect/datatypes": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/datatypes/mod.ts",
    "@fhirconnect/schema": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/schema/mod.ts"
  }
}
```

## Quickstart

```ts
import { parseMappingFile } from "@fhirconnect/model";
import { compile } from "@fhirconnect/compile";
import { indexOptXml } from "@fhirconnect/openehr";
import { initEngine, toFhir, toOpenEhr } from "@fhirconnect/engine";

const opt = indexOptXml(await Deno.readTextFile("template.opt"));
const files = [/* parseMappingFile(path, yaml) for every mapping in the set */];
const { program, diagnostics } = compile({ files }, "my.context", opt);
await initEngine({ resourceTypes: "*" }); // once per process

const fhir = toFhir(composition, program!, { profile: "spec", template: opt });
const openEhr = toOpenEhr(fhir.bundle, program!, opt, { profile: "spec" });
```

## Editor, profile, trace & round-trip APIs

Separate subpath entry points keep core engine bundles small while supporting IDE/UI tooling:

```ts
import { parseEditableMappingFile, upsertRule } from "@fhirconnect/model/edit";
import { indexStructureDefinition, validateAgainstProfile } from "@fhirconnect/fhir/profile";
import { computeBidirectionalCoverage } from "@fhirconnect/compile/coverage";
import { rulesForOutputPointer } from "@fhirconnect/engine/trace";
import { validateRoundTrip } from "@fhirconnect/engine/roundtrip";

const editable = parseEditableMappingFile(yamlText, "vital_status.yml");
const edited = upsertRule(editable, "/spec/mappings", {
  name: "systolic",
  with: {
    fhir: "$fhirRoot.value",
    openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]",
  },
});

const profileIdx = indexStructureDefinition(profileJson);
const coverage = computeBidirectionalCoverage(program!, opt, profileIdx);
const traced = toFhir(composition, program!, { template: opt, trace: true });
const provenance = rulesForOutputPointer(traced.trace ?? [], "/entry/0/resource/valueQuantity");
const profileIssues = validateAgainstProfile(traced.bundle, profileIdx);
const roundTrip = validateRoundTrip(composition, "from-openehr", program!, opt, {
  profile: "spec",
});
```

Full API summary: [docs/EDITOR_AND_VALIDATION.md](docs/EDITOR_AND_VALIDATION.md).

## Profiles, options, divergences

- **`spec`** (default): follow the published mapping grammar; missing data is an error.
- **`openfhir-compat`**: same engine with documented lenient defaults for oracle comparison.

Every silent/ambiguous point in the grammar is a named option (D-ids). Profiles only flip those
knobs; you can override any option per call. Full table (generated, CI-checked):
[docs/divergences.md](docs/divergences.md). Profile overview: [docs/profiles.md](docs/profiles.md).
HTML versions on GitHub Pages:
[profiles](https://erik-sundvalls-bots.github.io/fhirconnect-ts/profiles.html) ·
[divergence table](https://erik-sundvalls-bots.github.io/fhirconnect-ts/divergences.html).

## CLI and demo

```sh
deno task cli -- check --models DIR --context FILE --opt FILE
deno task cli -- run --direction toopenehr --models DIR --context FILE --opt FILE --input in.json
deno task demo:serve   # local UI on :4173
deno task demo:e2e     # Playwright browser verification of the built demo
```

Demo: https://erik-sundvalls-bots.github.io/fhirconnect-ts/

## Development

```sh
deno task ci              # fmt, lint, check, test, golden, bench, size, demo, divergences
deno task divergences     # regenerate docs/divergences.md
deno task bench:perf      # warm/cold ms + engine bundle gzip (no gate)
```

Requires Deno 2.x. Fixtures are public Apache-2.0 data only (see [NOTICE](NOTICE)).
