# Mapping corpora (YAML only)

Verbatim copies of mapping files used by the WP1 loader tests. Both sources are Apache-2.0.

- `lib/`: https://github.com/SevKohler/FHIRconnect-mapping-lib at commit `2ba7cf5` (129 YAML files, one of them has no document).
- `openfhir-core/`: `core/src/test/resources` of https://github.com/openFHIR/openfhir at commit `554a83b` (281 YAML files).

`expected.json` pins loader results over these corpora (schema-invalid set under the `published`
profile, duplicate names, dangling references, unregistered `mappingCode`s). The FerroBRIDGE linter
verdicts are recorded by **name only**; no text or fixtures from that BUSL-licensed project are
used.
