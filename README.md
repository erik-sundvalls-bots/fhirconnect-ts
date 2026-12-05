# fhirconnect-ts

A TypeScript engine that executes [FHIRconnect](https://github.com/SevKohler/FHIRconnect-spec)
v1.0.0 YAML mappings in both directions: openEHR Composition to FHIR R4 and back. It runs in Deno
and in browsers, and is built on [ehrtslib](https://github.com/ErikSundvall/ehrtslib) and
[fhirpath.js](https://github.com/HL7/fhirpath.js). Licence: Apache-2.0.

**Status:** WP0–WP6 (except a few leftover datatypes), the WP2 compiler, the WP9 harness and the
D01–D30 option profiles are on `main`. `toFhir()` and `toOpenEhr()` are still stubs on `main`
(vertical slices are in open PRs). See [docs/HANDOFF.md](docs/HANDOFF.md) for the 2026-12-05
snapshot (what landed, open PRs, decisions, suggested split for next week),
[docs/PLAN.md](docs/PLAN.md) for the work packages, and [docs/NOTES.md](docs/NOTES.md) for the
research behind them.

## Intended API

```ts
import { compile } from "@fhirconnect/compile";
import { toFhir, toOpenEhr } from "@fhirconnect/engine";

const { program } = compile(mappingSet, "my.context", templateIndex);
const { bundle, diagnostics } = toFhir(composition, program!, { profile: "spec" });
const { canonicalJson } = toOpenEhr(bundle, program!, templateIndex);
```

Behaviour that differs between implementations (or where the spec is silent) is a named option; the
defaults follow the spec. `profile: "openfhir-compat"` switches those options to match openFHIR.

## Layout

| Path                 | Purpose                                                        |
| -------------------- | -------------------------------------------------------------- |
| `packages/model`     | mapping AST, YAML loader, schema validation (WP1)              |
| `packages/compile`   | resolver and compiler to an immutable program (WP2)            |
| `packages/openehr`   | template index, reader and builder over ehrtslib (WP3, WP4)    |
| `packages/fhir`      | FHIR reader (fhirpath.js), builder, Bundle assembly (WP5)      |
| `packages/datatypes` | openEHR data type <-> FHIR type codecs (WP6)                   |
| `packages/engine`    | `toFhir`, `toOpenEhr`, options, hooks (WP7, WP8, WP10)         |
| `packages/bench`     | differential benchmark harness (WP9)                           |
| `packages/cli`       | Deno CLI (WP11)                                                |
| `fixtures/golden`    | 561 openFHIR oracle input/output pairs, REST and spec examples |
| `bench/`, `oracle/`  | Phase-0 tooling that produced the fixtures (Python, Java)      |

## Development

```sh
deno task ci        # fmt --check, lint, check, test, size
deno task golden:check
```

Requires Deno 2.x and network access (ehrtslib is imported from a CDN tag, pinned in `deno.json`).

## Test data and licences

Fixtures come from public Apache-2.0 projects (see [NOTICE](NOTICE) and
[fixtures/README.md](fixtures/README.md)). Golden outputs are what openFHIR produced ("oracle
output"), not necessarily what the spec requires. No code or fixtures from BUSL-licensed projects
are included, and none may be copied in.
