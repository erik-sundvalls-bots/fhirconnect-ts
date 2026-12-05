# Staged mappings and OPTs

Copied from public Apache-2.0 sources (see NOTICE):

- [openFHIR/openfhir](https://github.com/openFHIR/openfhir) commit `554a83b`
  — `core/src/test/resources` YAML mappings and referenced OPTs → `fixtures/stage/core/`
- [SevKohler/FHIRconnect-mapping-lib](https://github.com/SevKohler/FHIRconnect-mapping-lib) commit `2ba7cf5`
  — `model/` + project YAML and referenced OPTs → `fixtures/stage/lib/`

Example FHIR/openEHR JSON is not copied (already in `fixtures/golden/*/input.json`).
Re-run with `deno task bench:stage` when `$FC_WORK` points at those checkouts.

Staged files this run: 442. Rewritten meta.json: 561.
All referenced modelsDir / opt / context paths were resolved.
