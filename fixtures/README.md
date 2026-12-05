# Fixtures

## `golden/`

561 input/output pairs captured with an in-process openFHIR engine (`oracle/`), commit `554a83b`
of https://github.com/openFHIR/openfhir (Apache-2.0), using mappings, templates and example data
from openFHIR's test resources (`core`) and from the FHIRconnect mapping library at commit
`2ba7cf5` (`lib`), both Apache-2.0.

```
golden/<core|lib>/<context>/<tofhir|toopenehr>/NNN/{input.json, oracle-output.json, meta.json}
golden/manifest.json   all pairs (dir, direction, context, input)
golden/STATS.tsv       ok/error counts per context and direction
golden/ERRORS.tsv      why the other 75 of 636 jobs failed in openFHIR
golden/spec-rest-api/  the spec's own REST example payloads, verbatim
golden/http-rest-openfhir-bp/  real REST calls against a running openFHIR (blood pressure)
```

**These are oracle outputs, not truth.** openFHIR deviates from the spec in places (for example
`Observation.id = "#<uuid>"`, `territory = DE`); every known deviation has an id (D01-D20) in
[docs/NOTES.md](../docs/NOTES.md) section 6. Use them for differential testing and expect to
document each remaining difference.

Some inputs are JSON with whole-line `//` comments (as in upstream); strip them before parsing
(`stripLineComments` in `packages/bench/check_fixtures.ts`).

`meta.json` paths (`modelsDir`, `opt`, `context`) are repo-relative under
`fixtures/stage/core/` (openFHIR test resources) and `fixtures/stage/lib/`
(FHIRconnect-mapping-lib). The original working-area paths are kept in
`meta.upstream`. `meta.input` points at this fixture's `input.json`. Refresh
the staged tree with `deno task bench:stage` (see [docs/BENCH.md](../docs/BENCH.md)
and [stage/SOURCES.md](stage/SOURCES.md)).

## Not included

Anything produced by or copied from BUSL-licensed tools (FerroBRIDGE) is excluded on purpose.
