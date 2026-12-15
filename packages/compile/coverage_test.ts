import { assert, assertEquals } from "@std/assert";
import { parseMappingFile } from "@fhirconnect/model";
import type { MappingFile } from "@fhirconnect/model";
import {
  indexOptXml,
  type OpenEhrTemplateIndex,
  pathMatches,
  type TemplateNode,
} from "@fhirconnect/openehr";
import { indexStructureDefinition } from "@fhirconnect/fhir/profile";
import { compile } from "./mod.ts";
import { computeBidirectionalCoverage } from "@fhirconnect/compile/coverage";
import { combos, load as loadCombo } from "./corpus.ts";

function fakeOpenEhrIndex(
  defs: Record<string, { rmType: string; nodeId?: string; min?: number; max?: number | null }>,
): OpenEhrTemplateIndex {
  const nodes = new Map<string, TemplateNode>();
  for (const [path, d] of Object.entries(defs)) {
    nodes.set(path, {
      path,
      rmType: d.rmType,
      ...(d.nodeId !== undefined ? { nodeId: d.nodeId } : {}),
      occurrences: { min: d.min ?? 0, max: d.max === undefined ? 1 : d.max },
    });
  }
  return {
    templateId: "T_COV",
    nodes,
    resolve: (p, axis = "child") => [...nodes.values()].filter((n) => pathMatches(p, n.path, axis)),
  };
}

function loadFiles(files: Record<string, string>): MappingFile[] {
  return Object.entries(files).map(([p, text]) => {
    const r = parseMappingFile(p, text);
    assertEquals(r.diagnostics.filter((d) => d.severity === "error"), [], p);
    return r.file!;
  });
}

const ARCH = "openEHR-EHR-OBSERVATION.bp.v2";
const ROOT = `/content[${ARCH}]`;

Deno.test("#75: CompiledRule typed introspection (parentId, ruleKind, conditions, openehrResolution, extensionChain)", () => {
  const CHILD_ARCH = "openEHR-EHR-CLUSTER.c.v1";
  const idx = fakeOpenEhrIndex({
    "/": { rmType: "COMPOSITION", nodeId: "openEHR-EHR-COMPOSITION.c.v1", min: 1, max: 1 },
    [ROOT]: { rmType: "OBSERVATION", nodeId: ARCH, min: 1, max: 1 },
    [`${ROOT}/data[at0001]`]: { rmType: "HISTORY", nodeId: "at0001", min: 1, max: 1 },
    [`${ROOT}/data[at0001]/items[at0002]`]: { rmType: "ELEMENT", nodeId: "at0002", min: 1, max: 1 },
    [`${ROOT}/data[at0001]/items[at0003]`]: { rmType: "ELEMENT", nodeId: "at0003", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0004]`]: { rmType: "ELEMENT", nodeId: "at0004", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0005]`]: { rmType: "ELEMENT", nodeId: "at0005", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0006]`]: { rmType: "ELEMENT", nodeId: "at0006", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0007]`]: { rmType: "ELEMENT", nodeId: "at0007", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[${CHILD_ARCH}]`]: {
      rmType: "CLUSTER",
      nodeId: CHILD_ARCH,
      min: 0,
      max: 1,
    },
    [`${ROOT}/data[at0001]/items[${CHILD_ARCH}]/items[at0010]`]: {
      rmType: "ELEMENT",
      nodeId: "at0010",
      min: 1,
      max: 1,
    },
  });

  const files = loadFiles({
    "m.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: M, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
mappings:
  - name: withRule
    with: { fhir: "$resource.status", openehr: "$archetype/data[at0001]/items[at0002]" }
    fhirCondition: { targetRoot: "$resource", targetAttribute: "status", operator: "one of", criteria: "final" }
    openehrCondition: { targetRoot: "$archetype/data[at0001]/items[at0003]", targetAttribute: "value", operator: "not empty" }
  - name: manualRule
    with: { fhir: "$resource.category", openehr: "$archetype/data[at0001]/items[at0003]" }
    manual:
      - name: catConst
        fhir: [{ path: "text", value: "vital-signs" }]
  - name: parentRule
    with: { fhir: "$resource.component", openehr: "$archetype/data[at0001]" }
    followedBy:
      mappings:
        - name: childBase
          with: { fhir: "$fhirRoot.code", openehr: "$openehrRoot/items[at0004]" }
  - name: slotRule
    with: { fhir: "$resource.bodySite", openehr: "$archetype/data[at0001]/items[${CHILD_ARCH}]" }
    slotArchetype: ChildModel
  - name: subCtxSlot
    with: { fhir: "$resource.note", openehr: "$archetype/data[at0001]/items[${CHILD_ARCH}]" }
    slotContext: SubCtx
  - name: refRule
    with: { fhir: "$resource.subject", openehr: "$archetype/data[at0001]/items[at0005]" }
    reference:
      resourceType: Patient
      mappings:
        - name: patId
          with: { fhir: "$resource.identifier", openehr: "$openehrRoot" }
  - name: linkRule
    with: { fhir: "$resource.basedOn", openehr: "$archetype/data[at0001]/items[at0006]" }
    link: { type: "basedOn", target: "ServiceRequest" }
  - name: codeRule
    with: { fhir: "$resource.effective", openehr: "$archetype/data[at0001]/items[at0007]" }
    mappingCode: "timingToDaily"
`,
    "child.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: ChildModel, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${CHILD_ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
mappings:
  - name: childLeaf
    with: { fhir: "$fhirRoot.text", openehr: "$archetype/items[at0010]" }
`,
    "sub_model.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: SubModel, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${CHILD_ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
mappings:
  - name: subNoteText
    with: { fhir: "$fhirRoot.text", openehr: "$archetype/items[at0010]" }
`,
    "sub_ctx.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: SubCtx, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T_COV }
  archetypes: [SubModel]
  start: SubModel
`,
    "e1.yml": `grammar: FHIRConnect/v1.0.0
type: extension
metadata: { name: E1, version: 1.0.0 }
spec: { system: FHIR, version: R4, extends: M }
mappings:
  - name: addedRule
    extension: add
    with: { fhir: "$resource.id", openehr: "$archetype/data[at0001]/items[at0005]" }
  - name: appendChild
    extension: append
    appendTo: parentRule.childBase
    followedBy:
      mappings:
        - name: appendedLeaf
          with: { fhir: "$fhirRoot.text", openehr: "$openehrRoot" }
  - name: manualRule
    extension: overwrite
    with: { fhir: "$resource.category", openehr: "$archetype/data[at0001]/items[at0003]" }
`,
    "e2.yml": `grammar: FHIRConnect/v1.0.0
type: extension
metadata: { name: E2, version: 1.0.0 }
spec: { system: FHIR, version: R4, extends: M }
mappings:
  - name: childBase
    extension: overwrite
    with: { fhir: "$fhirRoot.coding", openehr: "$openehrRoot/items[at0004]" }
`,
    "c.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T_COV }
  archetypes: [M, ChildModel]
  contexts: [SubCtx]
  extensions: [E1, E2]
  start: M
`,
  });

  const mFile = files.find((f) => f.name === "M")!;
  if (mFile.ast.kind === "model") {
    mFile.ast.spec.mappings.push({
      name: "hierRule",
      with: {
        fhir: "$resource.identifier",
        openehr: "$archetype/data[at0001]/items[at0007]/value/value",
      },
      hierarchy: { split: { fhir: { create: "resource" } } },
      extra: {},
    });
  }

  const res = compile({ files }, "C", idx);
  assertEquals(res.diagnostics.filter((d) => d.severity === "error"), []);
  const rules = res.program!.rules;
  const byName = new Map(rules.map((r) => [r.name as string, r]));

  // ruleKind across all variants
  assertEquals(byName.get("withRule")!.ruleKind, "with");
  assertEquals(byName.get("manualRule")!.ruleKind, "with"); // overwritten by e1.yml without manual
  assertEquals(byName.get("parentRule")!.ruleKind, "followedBy");
  assertEquals(byName.get("slotRule")!.ruleKind, "slotArchetype");
  assertEquals(byName.get("subCtxSlot")!.ruleKind, "slotContext");
  assertEquals(byName.get("refRule")!.ruleKind, "reference");
  assertEquals(byName.get("linkRule")!.ruleKind, "link");
  assertEquals(byName.get("codeRule")!.ruleKind, "mappingCode");
  assertEquals(byName.get("hierRule")!.ruleKind, "hierarchy");

  // Also check manual ruleKind when manual is retained
  const resBaseOnly = compile(
    {
      files: files.filter((f) => f.name !== "E1" && f.name !== "E2").map((f) =>
        f.name === "C"
          ? parseMappingFile(
            "c.yml",
            `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T_COV }
  archetypes: [M, ChildModel]
  contexts: [SubCtx]
  start: M
`,
          ).file!
          : f
      ),
    },
    "C",
    idx,
  );
  assertEquals(
    resBaseOnly.program!.rules.find((r) => r.name === "manualRule")!.ruleKind,
    "manual",
  );

  // parentId matches parent across followedBy, reference, slotArchetype, slotContext
  assertEquals(byName.get("withRule")!.parentId, undefined);
  assertEquals(byName.get("childBase")!.parentId, byName.get("parentRule")!.id);
  assertEquals(byName.get("childBase")!.parentId, byName.get("childBase")!.parent);
  assertEquals(byName.get("patId")!.parentId, byName.get("refRule")!.id);
  assertEquals(byName.get("childLeaf")!.parentId, byName.get("slotRule")!.id);
  assertEquals(byName.get("subNoteText")!.parentId, byName.get("subCtxSlot")!.id);

  // conditions normalized into { openehr?, fhir? } while preserving fhirCondition/openehrCondition
  const wr = byName.get("withRule")!;
  assertEquals(wr.conditions?.fhir?.length, 1);
  assertEquals(wr.conditions?.fhir?.[0].criterias, ["final"]);
  assertEquals(wr.conditions?.openehr?.length, 1);
  assertEquals(wr.conditions?.openehr?.[0].operator, "not empty");
  assert(wr.fhirCondition !== undefined && wr.openehrCondition !== undefined);

  // openehrResolution
  assertEquals(wr.openehrResolution?.kind, "node");
  assertEquals(byName.get("hierRule")!.openehrResolution?.kind, "attribute");
  assertEquals(byName.get("hierRule")!.openehrResolution?.remainder, "value/value");

  // extensionChain provenance: base, add, append, overwrite, base->append->overwrite
  assertEquals(wr.extensionChain, [{ file: "m.yml", yamlPath: "/mappings/0", action: "base" }]);
  assertEquals(byName.get("addedRule")!.extensionChain, [
    { file: "e1.yml", yamlPath: "/mappings/0", action: "add" },
  ]);
  assertEquals(byName.get("manualRule")!.extensionChain, [
    { file: "m.yml", yamlPath: "/mappings/1", action: "base" },
    { file: "e1.yml", yamlPath: "/mappings/2", action: "overwrite" },
  ]);
  // childBase was base -> appended to by e1.yml -> overwritten by e2.yml!
  assertEquals(byName.get("childBase")!.extensionChain, [
    { file: "m.yml", yamlPath: "/mappings/2/followedBy/mappings/0", action: "base" },
    {
      file: "e1.yml",
      yamlPath: "/mappings/1",
      action: "append",
      appendTo: "parentRule.childBase",
    },
    { file: "e2.yml", yamlPath: "/mappings/0", action: "overwrite" },
  ]);

  // Also check append without subsequent overwrite retains appended child + target append step
  const filesNoE2 = loadFiles({
    "m.yml": files.find((f) => f.source.path === "m.yml")!.source.text,
    "child.yml": files.find((f) => f.source.path === "child.yml")!.source.text,
    "sub_model.yml": files.find((f) => f.source.path === "sub_model.yml")!.source.text,
    "sub_ctx.yml": files.find((f) => f.source.path === "sub_ctx.yml")!.source.text,
    "e1.yml": files.find((f) => f.source.path === "e1.yml")!.source.text,
    "c.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T_COV }
  archetypes: [M, ChildModel]
  contexts: [SubCtx]
  extensions: [E1]
  start: M
`,
  });
  const resNoE2 = compile({ files: filesNoE2 }, "C", idx);
  const byNameNoE2 = new Map(resNoE2.program!.rules.map((r) => [r.name as string, r]));
  assertEquals(byNameNoE2.get("childBase")!.extensionChain, [
    { file: "m.yml", yamlPath: "/mappings/2/followedBy/mappings/0", action: "base" },
    {
      file: "e1.yml",
      yamlPath: "/mappings/1",
      action: "append",
      appendTo: "parentRule.childBase",
    },
  ]);
  assertEquals(byNameNoE2.get("appendedLeaf")!.extensionChain, [
    {
      file: "e1.yml",
      yamlPath: "/mappings/1/followedBy/mappings/0",
      action: "append",
      appendTo: "parentRule.childBase",
    },
  ]);
});

Deno.test("#75: computeBidirectionalCoverage openEHR unbroken mandatory rollup, direction breakdown, and 0..0 prohibitions", () => {
  const idx = fakeOpenEhrIndex({
    "/": { rmType: "COMPOSITION", nodeId: "openEHR-EHR-COMPOSITION.c.v1", min: 1, max: 1 },
    [ROOT]: { rmType: "OBSERVATION", nodeId: ARCH, min: 1, max: 1 },
    [`${ROOT}/data[at0001]`]: { rmType: "ITEM_TREE", nodeId: "at0001", min: 1, max: 1 },
    // Mapped forward only
    [`${ROOT}/data[at0001]/items[at0002]`]: { rmType: "ELEMENT", nodeId: "at0002", min: 1, max: 1 },
    // Mandatory value inside mapped ELEMENT -> should NOT alarm as unmapped mandatory
    [`${ROOT}/data[at0001]/items[at0002]/value`]: { rmType: "DV_QUANTITY", min: 1, max: 1 },
    // Unmapped mandatory element directly under active mandatory chain -> MUST flag
    [`${ROOT}/data[at0001]/items[at0003]`]: { rmType: "ELEMENT", nodeId: "at0003", min: 1, max: 1 },
    // Mapped both directions (forward + reverse rules)
    [`${ROOT}/data[at0001]/items[at0004]`]: { rmType: "ELEMENT", nodeId: "at0004", min: 0, max: 1 },
    // Mapped reverse only
    [`${ROOT}/data[at0001]/items[at0005]`]: { rmType: "ELEMENT", nodeId: "at0005", min: 0, max: 1 },
    // Unmapped optional cluster containing mandatory child -> must NOT false-alarm
    [`${ROOT}/protocol[at0010]`]: { rmType: "CLUSTER", nodeId: "at0010", min: 0, max: 1 },
    [`${ROOT}/protocol[at0010]/items[at0011]`]: {
      rmType: "ELEMENT",
      nodeId: "at0011",
      min: 1,
      max: 1,
    },
    // Mapped optional cluster containing both mapped & unmapped mandatory sibling -> unmapped sibling MUST flag!
    [`${ROOT}/state[at0020]`]: { rmType: "CLUSTER", nodeId: "at0020", min: 0, max: 1 },
    [`${ROOT}/state[at0020]/items[at0021]`]: {
      rmType: "ELEMENT",
      nodeId: "at0021",
      min: 0,
      max: 1,
    },
    [`${ROOT}/state[at0020]/items[at0022]`]: {
      rmType: "ELEMENT",
      nodeId: "at0022",
      min: 1,
      max: 1,
    },
    // Unmapped optional element containing mandatory value -> must NOT false-alarm
    [`${ROOT}/data[at0001]/items[at0030]`]: { rmType: "ELEMENT", nodeId: "at0030", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0030]/value`]: { rmType: "DV_TEXT", min: 1, max: 1 },
    // Prohibited 0..0 nodes: one mapped (bad!), one unmapped
    [`${ROOT}/data[at0001]/items[at0040]`]: { rmType: "ELEMENT", nodeId: "at0040", min: 0, max: 0 },
    [`${ROOT}/data[at0001]/items[at0041]`]: { rmType: "ELEMENT", nodeId: "at0041", min: 0, max: 0 },
  });

  const files = loadFiles({
    "m.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: M, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
mappings:
  - name: fwd
    unidirectional: openehr->fhir
    with: { fhir: "$resource.code", openehr: "$archetype/data[at0001]/items[at0002]" }
  - name: bothA
    unidirectional: openehr->fhir
    with: { fhir: "$resource.note", openehr: "$archetype/data[at0001]/items[at0004]" }
  - name: bothB
    unidirectional: fhir->openehr
    with: { fhir: "$resource.note", openehr: "$archetype/data[at0001]/items[at0004]" }
  - name: rev
    unidirectional: fhir->openehr
    with: { fhir: "$resource.status", openehr: "$archetype/data[at0001]/items[at0005]" }
  - name: optClusterChild
    with: { fhir: "$resource.method", openehr: "$archetype/state[at0020]/items[at0021]" }
  - name: mappedProhib
    with: { fhir: "$resource.value", openehr: "$archetype/data[at0001]/items[at0040]" }
`,
    "c.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T_COV }
  archetypes: [M]
  start: M
`,
  });

  const compiled = compile({ files }, "C", idx);
  assertEquals(compiled.diagnostics.filter((d) => d.severity === "error"), []);
  const report = computeBidirectionalCoverage(compiled.program!, idx);

  assertEquals(report.fhir, undefined);
  assertEquals(report.openehr.templateId, "T_COV");
  assertEquals(report.openehr.totalNodes, 17);
  assertEquals(report.openehr.mappedCount, 5);
  assertEquals(report.openehr.unmappedCount, 12);
  assertEquals(report.openehr.byDirection, {
    both: 3, // items[at0004] (fwd+rev), state/items[at0021] (both), items[at0040] (both)
    "openehr->fhir": 1, // items[at0002]
    "fhir->openehr": 1, // items[at0005]
  });

  const unmappedMandPaths = report.openehr.unmappedMandatory.map((n) => n.path);
  // Mandatory items[at0003] under mandatory tree MUST flag
  assert(unmappedMandPaths.includes(`${ROOT}/data[at0001]/items[at0003]`));
  // Mandatory items[at0022] under mapped optional state[at0020] MUST flag
  assert(unmappedMandPaths.includes(`${ROOT}/state[at0020]/items[at0022]`));
  // Mandatory items[at0002]/value under mapped ELEMENT items[at0002] must NOT flag
  assert(!unmappedMandPaths.includes(`${ROOT}/data[at0001]/items[at0002]/value`));
  // Mandatory items[at0011] under unmapped optional protocol[at0010] must NOT flag
  assert(!unmappedMandPaths.includes(`${ROOT}/protocol[at0010]/items[at0011]`));
  // Mandatory items[at0030]/value under unmapped optional element items[at0030] must NOT flag
  assert(!unmappedMandPaths.includes(`${ROOT}/data[at0001]/items[at0030]/value`));

  // 0..0 prohibited nodes
  assertEquals(report.openehr.prohibited.length, 2);
  assertEquals(report.openehr.mappedProhibited.map((n) => n.path), [
    `${ROOT}/data[at0001]/items[at0040]`,
  ]);
  assertEquals(report.openehr.unmappedProhibited.map((n) => n.path), [
    `${ROOT}/data[at0001]/items[at0041]`,
  ]);
});

Deno.test("#75: computeBidirectionalCoverage FHIR integration with indexStructureDefinition (mustSupport, 0..0, slices, rollup)", () => {
  const bpSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://hl7.org/fhir/StructureDefinition/bp",
    type: "Observation",
    snapshot: {
      element: [
        { id: "Observation", path: "Observation", min: 0, max: "*" },
        {
          id: "Observation.status",
          path: "Observation.status",
          min: 1,
          max: "1",
          type: [{ code: "code" }],
          mustSupport: true,
        },
        {
          id: "Observation.code",
          path: "Observation.code",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
          mustSupport: true,
        },
        {
          id: "Observation.code.coding",
          path: "Observation.code.coding",
          min: 1,
          max: "*",
          type: [{ code: "Coding" }],
          mustSupport: true,
        },
        {
          id: "Observation.subject",
          path: "Observation.subject",
          min: 1,
          max: "1",
          type: [{ code: "Reference" }],
          mustSupport: true,
        },
        {
          id: "Observation.effective[x]",
          path: "Observation.effective[x]",
          min: 0,
          max: "1",
          type: [{ code: "dateTime" }, { code: "Period" }],
          mustSupport: true,
        },
        {
          id: "Observation.value[x]",
          path: "Observation.value[x]",
          min: 0,
          max: "0",
          type: [{ code: "Quantity" }],
        },
        {
          id: "Observation.dataAbsentReason",
          path: "Observation.dataAbsentReason",
          min: 0,
          max: "0",
          type: [{ code: "CodeableConcept" }],
        },
        // Optional BackboneElement with mandatory child: must NOT alarm when unmapped
        {
          id: "Observation.referenceRange",
          path: "Observation.referenceRange",
          min: 0,
          max: "*",
          type: [{ code: "BackboneElement" }],
        },
        {
          id: "Observation.referenceRange.low",
          path: "Observation.referenceRange.low",
          min: 1,
          max: "1",
          type: [{ code: "Quantity" }],
        },
        // Mapped optional BackboneElement with unmapped mandatory sibling: MUST alarm
        {
          id: "Observation.performer",
          path: "Observation.performer",
          min: 0,
          max: "*",
          type: [{ code: "Reference" }],
          mustSupport: false,
        },
        // Component slices
        {
          id: "Observation.component",
          path: "Observation.component",
          slicing: { discriminator: [{ type: "pattern", path: "code" }], rules: "open" },
          min: 2,
          max: "*",
          type: [{ code: "BackboneElement" }],
          mustSupport: true,
        },
        {
          id: "Observation.component.code",
          path: "Observation.component.code",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
          mustSupport: true,
        },
        {
          id: "Observation.component:SystolicBP",
          path: "Observation.component",
          sliceName: "SystolicBP",
          min: 1,
          max: "1",
          type: [{ code: "BackboneElement" }],
          mustSupport: true,
        },
        {
          id: "Observation.component:SystolicBP.code",
          path: "Observation.component.code",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
          patternCodeableConcept: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
          mustSupport: true,
        },
        {
          id: "Observation.component:SystolicBP.value[x]",
          path: "Observation.component.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "Quantity" }],
          mustSupport: true,
        },
        {
          id: "Observation.component:SystolicBP.value[x].value",
          path: "Observation.component.value[x].value",
          min: 1,
          max: "1",
          type: [{ code: "decimal" }],
          mustSupport: true,
        },
      ],
    },
  };

  const fhirIdx = indexStructureDefinition(bpSd);
  const oeIdx = fakeOpenEhrIndex({
    "/": { rmType: "COMPOSITION", nodeId: "openEHR-EHR-COMPOSITION.c.v1", min: 1, max: 1 },
    [ROOT]: { rmType: "OBSERVATION", nodeId: ARCH, min: 1, max: 1 },
    [`${ROOT}/data[at0001]`]: { rmType: "HISTORY", nodeId: "at0001", min: 1, max: 1 },
    [`${ROOT}/data[at0001]/items[at0004]`]: { rmType: "ELEMENT", nodeId: "at0004", min: 1, max: 1 },
    [`${ROOT}/data[at0001]/items[at0005]`]: { rmType: "ELEMENT", nodeId: "at0005", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0006]`]: { rmType: "ELEMENT", nodeId: "at0006", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0007]`]: { rmType: "ELEMENT", nodeId: "at0007", min: 0, max: 1 },
  });

  const files = loadFiles({
    "m.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: M, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
mappings:
  - name: status
    unidirectional: fhir->openehr
    with: { fhir: "$resource.status", openehr: "$archetype/data[at0001]/items[at0005]" }
  - name: code
    unidirectional: openehr->fhir
    with: { fhir: "$resource.code", openehr: "$archetype/data[at0001]/items[at0006]" }
  - name: systolic
    with: { fhir: "$resource.component", openehr: "$archetype/data[at0001]" }
    fhirCondition: { targetRoot: "$fhirRoot", targetAttribute: "code.coding.code", operator: "one of", criteria: "8480-6" }
    followedBy:
      mappings:
        - name: sysVal
          with: { fhir: "$fhirRoot.value.as(Quantity)", openehr: "$openehrRoot/items[at0004]" }
  - name: prohibitedMap
    with: { fhir: "$resource.value", openehr: "$archetype/data[at0001]/items[at0007]" }
`,
    "c.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://hl7.org/fhir/StructureDefinition/bp }
  template: { id: T_COV }
  archetypes: [M]
  start: M
`,
  });

  const compiled = compile({ files }, "C", oeIdx);
  const report = computeBidirectionalCoverage(compiled.program!, oeIdx, fhirIdx);
  assert(report.fhir);
  const fhir = report.fhir;

  assertEquals(fhir.url, "http://hl7.org/fhir/StructureDefinition/bp");
  assertEquals(fhir.resourceType, "Observation");
  assertEquals(fhir.byDirection, {
    both: 3, // Observation.component:SystolicBP, Observation.component:SystolicBP.value[x], Observation.value[x]
    "openehr->fhir": 1, // Observation.code
    "fhir->openehr": 1, // Observation.status
  });

  const unmappedMand = fhir.unmappedMandatory.map((n) => n.path);
  // Observation.subject (1..1) must flag
  assert(unmappedMand.includes("Observation.subject"));
  // Observation.component:SystolicBP.code (1..1 under mapped slice) must flag
  assert(unmappedMand.includes("Observation.component:SystolicBP.code"));
  // Observation.code.coding (1..* inside mapped CodeableConcept Observation.code) must NOT flag
  assert(!unmappedMand.includes("Observation.code.coding"));
  // Observation.component:SystolicBP.value[x].value (inside mapped Quantity) must NOT flag
  assert(!unmappedMand.includes("Observation.component:SystolicBP.value[x].value"));
  // Observation.referenceRange.low (1..1 under unmapped optional referenceRange) must NOT flag
  assert(!unmappedMand.includes("Observation.referenceRange.low"));

  const unmappedMs = fhir.unmappedMustSupport.map((n) => n.path);
  // Optional effective[x] has mustSupport: true and is unmapped -> MUST flag
  assert(unmappedMs.includes("Observation.effective[x]"));
  assert(unmappedMs.includes("Observation.subject"));
  assert(unmappedMs.includes("Observation.component:SystolicBP.code"));
  // Mapped status & code & covered children must NOT flag
  assert(!unmappedMs.includes("Observation.status"));
  assert(!unmappedMs.includes("Observation.code"));
  assert(!unmappedMs.includes("Observation.code.coding"));

  // 0..0 prohibitions
  assertEquals(fhir.mappedProhibited.map((n) => n.path), ["Observation.value[x]"]);
  assertEquals(fhir.unmappedProhibited.map((n) => n.path), ["Observation.dataAbsentReason"]);
});

Deno.test("#75: computeBidirectionalCoverage on public KDS_Vitalstatus corpus OPT + compiled program", async () => {
  const c = (await combos()).find((x) =>
    x.contextPath.includes("KDS_Vitalstatus") && x.corpus === "core"
  )!;
  const loaded = await loadCombo(c);
  const res = compile({ files: loaded.files }, loaded.contextName, loaded.index, {
    resolution: "first-wins",
  });
  const program = res.program!;
  const report = computeBidirectionalCoverage(program, loaded.index);
  assertEquals(report.templateId, "KDS_Vitalstatus");
  assertEquals(report.openehr.totalNodes, loaded.index.nodes.size);
  assert(report.openehr.mappedCount >= 5);
  assertEquals(
    report.openehr.byDirection.both +
      report.openehr.byDirection["openehr->fhir"] +
      report.openehr.byDirection["fhir->openehr"],
    report.openehr.mappedCount,
  );
  // Mandatory value children of mapped ELEMENTs (e.g. items[at0013]/value) must not alarm
  const unmappedPaths = report.openehr.unmappedMandatory.map((n) => n.path);
  assert(
    !unmappedPaths.includes(
      "/content[openEHR-EHR-EVALUATION.vital_status.v1]/data[at0001]/items[at0013]/value",
    ),
  );
  // Real OPT indexOptXml also yields label on mapped entries
  const vitalItem = report.openehr.mapped.find((n) => n.path.endsWith("/items[at0006]"));
  assertEquals(vitalItem?.label, "Vitalstatus");
  // Ensure indexOptXml keeps working on direct import
  assert(typeof indexOptXml === "function");
});

Deno.test("#75: computeBidirectionalCoverage FHIR mapped optional container boundary and extension slices", () => {
  const patientSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://example.org/StructureDefinition/ips-patient",
    type: "Patient",
    snapshot: {
      element: [
        { id: "Patient", path: "Patient", min: 0, max: "*" },
        {
          id: "Patient.extension",
          path: "Patient.extension",
          slicing: { discriminator: [{ type: "value", path: "url" }], rules: "open" },
          min: 0,
          max: "*",
          type: [{ code: "Extension" }],
        },
        {
          id: "Patient.extension:birthPlace",
          path: "Patient.extension",
          sliceName: "birthPlace",
          min: 0,
          max: "1",
          type: [{
            code: "Extension",
            profile: ["http://hl7.org/fhir/StructureDefinition/patient-birthPlace"],
          }],
        },
        {
          id: "Patient.extension:birthPlace.url",
          path: "Patient.extension.url",
          min: 1,
          max: "1",
          type: [{ code: "uri" }],
          fixedUri: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
        },
        {
          id: "Patient.extension:birthPlace.value[x]",
          path: "Patient.extension.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "Address" }],
        },
        {
          id: "Patient.extension:race",
          path: "Patient.extension",
          sliceName: "race",
          min: 1,
          max: "1",
          type: [{
            code: "Extension",
            profile: ["http://hl7.org/fhir/us/core/StructureDefinition/us-core-race"],
          }],
          mustSupport: true,
        },
        {
          id: "Patient.extension:race.extension",
          path: "Patient.extension.extension",
          slicing: { discriminator: [{ type: "value", path: "url" }], rules: "open" },
          min: 0,
          max: "*",
          type: [{ code: "Extension" }],
        },
        {
          id: "Patient.extension:race.extension:ombCategory",
          path: "Patient.extension.extension",
          sliceName: "ombCategory",
          min: 1,
          max: "*",
          type: [{ code: "Extension" }],
          mustSupport: true,
        },
        {
          id: "Patient.extension:race.value[x]",
          path: "Patient.extension.value[x]",
          min: 0,
          max: "0",
          type: [{ code: "string" }],
        },
        {
          id: "Patient.contact",
          path: "Patient.contact",
          min: 0,
          max: "*",
          type: [{ code: "BackboneElement" }],
        },
        {
          id: "Patient.contact.relationship",
          path: "Patient.contact.relationship",
          min: 1,
          max: "*",
          type: [{ code: "CodeableConcept" }],
        },
        {
          id: "Patient.contact.name",
          path: "Patient.contact.name",
          min: 0,
          max: "1",
          type: [{ code: "HumanName" }],
        },
      ],
    },
  };

  const fhirIdx = indexStructureDefinition(patientSd);
  const oeIdx = fakeOpenEhrIndex({
    "/": { rmType: "COMPOSITION", nodeId: "openEHR-EHR-COMPOSITION.c.v1", min: 1, max: 1 },
    [ROOT]: { rmType: "OBSERVATION", nodeId: ARCH, min: 1, max: 1 },
    [`${ROOT}/data[at0001]`]: { rmType: "HISTORY", nodeId: "at0001", min: 1, max: 1 },
    [`${ROOT}/data[at0001]/items[at0004]`]: { rmType: "ELEMENT", nodeId: "at0004", min: 0, max: 1 },
    [`${ROOT}/data[at0001]/items[at0005]`]: { rmType: "ELEMENT", nodeId: "at0005", min: 0, max: 1 },
  });

  const files = loadFiles({
    "m.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: M, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${ARCH} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Patient" }
mappings:
  - name: birthPlace
    with: { fhir: "$resource.extension.where(url='http://hl7.org/fhir/StructureDefinition/patient-birthPlace').value", openehr: "$archetype/data[at0001]/items[at0004]" }
  - name: contactName
    with: { fhir: "$resource.contact.name", openehr: "$archetype/data[at0001]/items[at0005]" }
`,
    "c.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: C, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://example.org/StructureDefinition/ips-patient }
  template: { id: T_COV }
  archetypes: [M]
  start: M
`,
  });

  const compiled = compile({ files }, "C", oeIdx);
  const report = computeBidirectionalCoverage(compiled.program!, oeIdx, fhirIdx);
  const fhir = report.fhir!;

  assertEquals(
    fhir.mapped.map((n) => n.path).sort(),
    ["Patient.contact.name", "Patient.extension:birthPlace.value[x]"],
  );

  const mand = fhir.unmappedMandatory.map((n) => n.path);
  // Patient.contact is mapped via contact.name -> mandatory sibling contact.relationship MUST flag!
  assert(mand.includes("Patient.contact.relationship"));
  // Patient.extension:race and nested race.extension:ombCategory are mandatory & unmapped -> MUST flag!
  assert(mand.includes("Patient.extension:race"));
  assert(mand.includes("Patient.extension:race.extension:ombCategory"));
  // birthPlace.url has fixedUri on mapped extension -> must NOT false-alarm!
  assert(!mand.includes("Patient.extension:birthPlace.url"));
  // Prohibited race.value[x] (0..0) reported as unmapped prohibited
  assertEquals(fhir.unmappedProhibited.map((n) => n.path), ["Patient.extension:race.value[x]"]);
});
