# fhirconnect-ts

A TypeScript engine that executes [FHIRconnect](https://github.com/SevKohler/FHIRconnect-spec)
v1.0.0 YAML mappings in both directions: openEHR Composition to FHIR R4 and back. It runs in Deno
and in browsers, and is built on [ehrtslib](https://github.com/ErikSundvall/ehrtslib) and
[fhirpath.js](https://github.com/HL7/fhirpath.js). Licence: Apache-2.0.

**Status:** WP0–WP10 and the WP11 CLI are on `main`. A static browser demo lives under
[`demo/`](demo/) (GitHub Pages workflow builds it). Full-corpus F1 is still rising (see
[docs/HANDOFF.md](docs/HANDOFF.md)). The phased plan is in [docs/PLAN.md](docs/PLAN.md); the
research and divergence table are in [docs/NOTES.md](docs/NOTES.md).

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
| `demo/`              | Static browser demo + Pages build (WP11)                       |
| `fixtures/golden`    | 561 openFHIR oracle input/output pairs, REST and spec examples |
| `bench/`, `oracle/`  | Phase-0 tooling that produced the fixtures (Python, Java)      |

## Development

```sh
deno task ci          # fmt, lint, check, test, golden, bench slice, size, demo smoke
deno task demo:serve  # build demo/dist and serve on :4173
deno task cli -- help
```

Requires Deno 2.x and network access (ehrtslib is imported from a CDN at a pinned release/tag, set
in `deno.json`).

## Test data and licences

Fixtures come from public Apache-2.0 projects (see [NOTICE](NOTICE) and
[fixtures/README.md](fixtures/README.md)). Golden outputs are what openFHIR produced ("oracle
output"), not necessarily what the spec requires. No code or fixtures from BUSL-licensed projects
are included, and none may be copied in.
