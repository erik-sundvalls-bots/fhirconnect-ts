# fhirconnect-ts

TypeScript engine for bidirectional openEHR ↔ FHIR R4 conversion driven by
[FHIRconnect](https://github.com/SevKohler/FHIRconnect-spec) v1.0.0 YAML mappings. Runs under Deno
2.x and in the browser. Apache-2.0.

**Status:** Library, CLI, and browser demo are on `main`. Against 561 public golden pairs, the
`spec` profile scores mean F1 **0.822** (recall 0.834, precision 0.838); `openfhir-compat` scores
**0.951** (recall 0.979, precision 0.934). Remaining gaps are documented divergences, not silent
skips. Live demo:
[erik-sundvalls-bots.github.io/fhirconnect-ts](https://erik-sundvalls-bots.github.io/fhirconnect-ts/).

Highlights:

- Index templates from OPT XML (`indexOptXml`) or openEHR WebTemplates (`indexWebTemplate`,
  `openEhrModel.index({ webTemplate })`).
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
    "@fhirconnect/compile": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/compile/mod.ts",
    "@fhirconnect/model": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/model/mod.ts",
    "@fhirconnect/openehr": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/openehr/mod.ts",
    "@fhirconnect/fhir": "https://cdn.jsdelivr.net/gh/erik-sundvalls-bots/fhirconnect-ts@main/packages/fhir/mod.ts",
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
