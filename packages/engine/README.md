# @fhirconnect/engine (WP7 vertical slice)

`toFhir` interprets `CompiledProgram.rules`: openEHR values are read with the WP4
`CompositionSource`, converted by the WP6 codecs and written with the WP5 FHIR builder.

```ts
await initEngine({ resourceTypes: ["Observation"] }); // loads FHIR element tables (async)
const { bundle, diagnostics } = toFhir(compositionCanonicalJson, program, { profile: "spec" });
```

## Status

- Works: `with` value rules (choice-type selection through the codec registry), `manual` blocks,
  `followedBy` children of manual rules, composition slots, `extension: add`, `$composition` and
  `$archetype` paths.
- Reported, not silently dropped: `link`, `reference`, `hierarchy`, `type: NONE` + `followedBy`,
  other slots (`fc-engine-unsupported-rule`, warning).
- `internal/mini_compile.ts` is a **temporary adapter** for the WP2 compiler (TODO: replace with
  `@fhirconnect/compile`); it produces rules that satisfy the frozen `CompiledProgram` interface
  plus a `resourceType`/`kind`/`archetype` extension used by the executor.
- Divergence D32 (new): openFHIR sets `Coding.display = DV_CODED_TEXT.value` when no
  `preferred_term` exists; only the `openfhir-compat` profile does the same.
- `toFhir` is synchronous (frozen interface) but FHIR tables load asynchronously: call `initEngine`
  once first (`fc-engine-not-initialised` otherwise).
