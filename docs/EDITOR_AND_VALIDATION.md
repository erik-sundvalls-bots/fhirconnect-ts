# Editor, Profile Validation, Trace, Coverage & Round-Trip APIs

`fhirconnect-ts` exposes five additive subpaths and introspection additions alongside the seven core packages. Subpaths live in separate modules so core runtime bundles stay within `size-budget.json`.

## 1. Comment-preserving YAML edits (`@fhirconnect/model/edit`)

Pass `keepDocument: true` to `parseMappingFile` or call `parseEditableMappingFile(text, filename, opts?)` to retain `yaml`'s CST `Document.Parsed` alongside `MappingAst` and `locate(yamlPath, key?)`. Surgical rule patchers keep unrelated formatting and YAML comments intact:

```ts
import {
  parseEditableMappingFile,
  removeRule,
  scaffoldMappingFile,
  setRuleDirection,
  upsertCondition,
  upsertRule,
} from "@fhirconnect/model/edit";

const file = parseEditableMappingFile(yamlText, "KDS_vitalsigns.yml");
const next = upsertRule(file, "/spec/mappings/0/followedBy/mappings", {
  name: "diastolicBp",
  extension: "add",
  with: {
    fhir: "$fhirRoot.component.where(code.coding.code='8462-4').value.as(Quantity)",
    openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0005]",
  },
});
// Also available: removeRule(file, ruleYamlPath), setRuleDirection(file, ruleYamlPath, dir),
// upsertCondition(file, ruleYamlPath, "openehr" | "fhir", cond), scaffoldMappingFile(kind, init)
```

## 2. StructureDefinition indexing & validation (`@fhirconnect/fhir/profile`)

Builds a `FhirProfileIndex` from FHIR R4, R4B, or R5 `StructureDefinition` JSON (snapshot or differential) without a JVM:

```ts
import { indexStructureDefinition, validateAgainstProfile } from "@fhirconnect/fhir/profile";

const profileIndex = indexStructureDefinition(structureDefJson);
const node = profileIndex.resolve("Observation.component:systolic.value[x]");
const profileDiagnostics = validateAgainstProfile(bundleOrResource, profileIndex);
```

Each `FhirProfileNode` carries `path`, `id`, `sliceName`, `discriminators`, `types`, `min`, `max`, `mustSupport`, `fixedOrPattern`, `extensionUrl`, `short`, `definition`, and `binding`.

## 3. Execution trace & provenance (`@fhirconnect/engine/trace`)

Set `trace: true` in `EngineOptions` on `toFhir` or `toOpenEhr` (zero extra allocation when omitted or `false`):

```ts
import { toFhir } from "@fhirconnect/engine";
import { rulesForOutputPointer } from "@fhirconnect/engine/trace";

const res = toFhir(composition, program, { template: opt, trace: true });
const writers = rulesForOutputPointer(res.trace ?? [], "/entry/0/component/0/valueQuantity");
```

Each `RuleTraceEntry` records `ruleId`, `origin: { file, yamlPath }`, `direction`, `outcome` (`"applied" | "skipped-condition" | "skipped-empty" | "skipped-direction" | "error"`), `conditionVerdicts`, `readPaths`, RFC 6901 `writtenPointers` (plus FLAT keys when `emitFlat: true`), and `codec`.

## 4. Compiler introspection, labels & bidirectional coverage (`@fhirconnect/compile/coverage`)

- **`CompiledRule` metadata (`@fhirconnect/compile`):** Exposes `parentId`, `ruleKind`, `openehrResolution`, `conditions`, and `extensionChain: ReadonlyArray<ExtensionProvenanceStep>`.
- **Localized openEHR ontology labels (`@fhirconnect/openehr`):** `TemplateNode` provides `label`, `description`, and multilingual `labels`.
- **Datatype pairing lookup (`@fhirconnect/datatypes`):** `CodecRegistry.openehrTypesFor(fhirType)` and `CodecRegistry.isCompatiblePair(openehrType, fhirType)` support type-gated candidate discovery.
- **Bidirectional coverage report (`@fhirconnect/compile/coverage`):** `computeBidirectionalCoverage(program, optIndex, fhirProfileIndex?)` returns mapped nodes, direction breakdowns (`both`, `openehr->fhir`, `fhir->openehr`), `unmappedMandatory`, `unmappedMustSupport`, and mapped/unmapped prohibited (`max: 0`) slots.

## 5. Semantic round-trip diff (`@fhirconnect/engine/roundtrip`)

Browser-safe semantic diffing and round-trip loss classification built on `EngineOptions.trace` and `rulesForOutputPointer`:

```ts
import { semanticDiff, validateRoundTrip } from "@fhirconnect/engine/roundtrip";

const report = validateRoundTrip(composition, "from-openehr", program, opt, {
  profile: "spec",
});
// LossClassification: "exact" | "expected-unidirectional" | "unmapped-input"
//                   | "known-divergence" | "unexpected-loss"
```

## 6. Planned Z3 formal verification (`@fhirconnect/verify`)

To prove condition/slice satisfiability, target OPT/profile postconditions,
codec round-trip preservation, and `spec` vs `openfhir-compat` equivalence across
all modeled inputs (beyond individual test cases), an additive subpath
`@fhirconnect/verify` is planned outside the core bundle budget
([`size-budget.json`](../size-budget.json)) using
[`ehrtslib/verification-smt`](https://github.com/ErikSundvall/ehrtslib/blob/main/docs/maintainers/formal-verification-z3.md)
and [`regionstockholm/z3-wasm-singlethread`](https://github.com/regionstockholm/z3-wasm-singlethread).

See [FORMAL_VERIFICATION.md](FORMAL_VERIFICATION.md) for the full design.
