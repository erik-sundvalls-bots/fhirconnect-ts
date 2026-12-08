# @fhirconnect/engine (WP7 vertical slice)

`toFhir` interprets `CompiledProgram.rules`: openEHR values are read with the WP4
`CompositionSource`, converted by the WP6 codecs and written with the WP5 FHIR builder.

```ts
await initEngine({ resourceTypes: ["Observation"] }); // loads FHIR element tables (async)
const { bundle, diagnostics } = toFhir(compositionCanonicalJson, program, { profile: "spec" });
```

## Status

- Reads the WP2 `CompiledProgram` (absolute openEHR/FHIR paths): leaf value rules (choice type
  picked through the codec registry), `manual` rules gated on their openEHR path.
- Reported, not silently dropped (`fc-engine-unsupported-rule`, `fc-engine-no-codec`,
  `fc-engine-fhir-element` for mapping targets that do not exist in R4): `link`, `reference`,
  conditions, `hierarchy`, only the first of several matches (D14).
- Divergence D32: `inventCodingDisplay: 'omit' | 'value'` — openFHIR sets
  `Coding.display = DV_CODED_TEXT.value` when no `preferred_term` exists (`value` in
  `openfhir-compat`).
- `toFhir` is synchronous (frozen interface) but FHIR tables load asynchronously: call `initEngine`
  once first (`fc-engine-not-initialised` otherwise).
- WP10 REST: `handleToFhir` / `handleToOpenEhr` in `rest.ts` (Parameters + direct payload, D30, D12
  Provenance).
- Pass `options.template` for FLAT input and path-aware reading.
