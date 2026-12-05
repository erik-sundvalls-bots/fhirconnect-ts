# WP1: mapping model, loader, schema validation

`parseMappingFile(path, text, opts)` (package `@fhirconnect/model`) turns one YAML file into a typed
AST for the four kinds `context`, `model`, `extension` and `operational` (a `type: model` without
`openEhrConfig`, as the spec defines it). `checkMappingSet(files)` adds the cross-file checks.
Everything is in memory; no file system access.

```ts
const { file, diagnostics } = parseMappingFile("vital.yml", text, { schema: "source-patched" });
file?.locate?.("/mappings/3/with/fhir"); // { line, column }
const more = checkMappingSet(allFiles, { resolution: "strict", knownMappingCodes: new Set([...]) });
```

`file` is missing only on fatal problems (YAML syntax, empty document, root not a mapping, unknown
`type`). Schema and semantic problems are diagnostics and the AST is still returned, so tools can
show everything in one pass. Every diagnostic has a stable `fc-...` code and line/column when known.

## Options and divergences

| Option (default) | Id | Effect |
|---|---|---|
| `schema: "source-patched"` | D01, D21 | `published` = vendored schemas verbatim (pinned to FHIRconnect-spec `5046a6d`, SHA-256 checked in tests); `source-patched` adds what the mapping library uses but the schema omits (`link`, `mappingCode`, `participationsFunction`, `terminology`, `mappings: null`, other FHIR versions); `strict` also rejects unknown keys at document level. Schema diagnostics name the profile and commit. |
| `keywordCase: "insensitive"` | D02 | `unidirectional` values and `$openEHRRoot`-style variables are normalised with a warning; `exact` makes them errors. |
| `acceptSingularConditionKeys: true` | D04 | `targetAttribute`/`criteria` become one-element `targetAttributes`/`criterias`; `false` makes them errors. |
| `acceptRootUnidirectional: false` | D05 | `unidirectional` belongs under `spec`. |
| `rejectLegacySyntax: true` | D26 | `alwaysBundled` and rule-level `format` give `fc-model-legacy-syntax`. `fhirConfig`, `openEhrConfig` and `type: NONE` stay valid. |
| `tolerantComments: true` | D31 (new) | `"value"#comment` (no space before `#`) is rejected by YAML 1.2 but accepted by openFHIR's parser; we insert the space, warn, and keep the source text untouched. |
| `resolution: "strict"` (set check) | D03 | duplicate `metadata.name` in a set is an error; `lenient` makes it a warning. |

The schema validator is a small interpreter over the schema JSON (no code generation, no `eval`),
and a test asserts it agrees with Ajv on every corpus file in all three profiles.
