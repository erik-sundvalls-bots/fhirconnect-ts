/**
 * WP12 and Phase-2 spec completeness end-to-end tests (#69):
 * - LINKED compositions + PARTICIPATION participationsFunction
 * - FHIR R4B and R5 engine round-trips
 * - split.unique + openehr.create without unique + nested reverse splits + multi-resource
 * - FHIR Range <-> normal_range placement + D150 quantityPrecision from lexical decimals
 * - fhirCondition on manual rules (including `type` operator)
 * - Caret `^` operator in compile-time and runtime (D07) modes
 */
import { assert, assertEquals } from "@std/assert";
import { parseMappingFile } from "@fhirconnect/model";
import type { MappingFile } from "@fhirconnect/model";
import { compile } from "@fhirconnect/compile";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { combos, load } from "../compile/corpus.ts";
import { initEngine, toFhir, toOpenEhr } from "./mod.ts";

const cs = await combos();
const loadTpl = async (substr: string) => {
  const c = cs.find((x) => x.contextPath.includes(substr));
  if (!c) throw new Error(`missing corpus combo ${substr}`);
  return await load(c);
};

const bpTpl = await loadTpl("simple-blood-pressure");
const labTpl = await loadTpl("laborbericht");
const medTpl = await loadTpl("medikationseintrag");

await initEngine({
  resourceTypes: [
    "Bundle",
    "Composition",
    "Observation",
    "Patient",
    "Practitioner",
    "MedicationStatement",
  ],
});

const bpObs = "openEHR-EHR-OBSERVATION.blood_pressure.v2";
const labObs = "openEHR-EHR-OBSERVATION.laboratory_test_result.v1";

function buildProg(
  files: Record<string, string>,
  contextName: string,
  index: OpenEhrTemplateIndex,
  opts: Record<string, unknown> = {},
) {
  const parsed: MappingFile[] = [];
  for (const [k, v] of Object.entries(files)) {
    const res = parseMappingFile(k, v);
    assert(res.file, `parse failed for ${k}: ${JSON.stringify(res.diagnostics)}`);
    parsed.push(res.file);
  }
  const r = compile({ files: parsed }, contextName, index, {
    resolution: "first-wins",
    ...opts,
  });
  assert(
    r.program,
    `compile failed: ${JSON.stringify(r.diagnostics)}`,
  );
  return r.program;
}

const ctxYaml = (name: string, archetypes: string[], start: string, fhirVersion = "R4") =>
  `grammar: FHIRConnect/v1.0.0
type: context
metadata:
  name: ${name}
  version: 1.0.0
spec:
  system: FHIR
  version: ${fhirVersion}
context:
  template:
    id: ${bpTpl.index.templateId}
  archetypes:
${archetypes.map((a) => `    - ${a}`).join("\n")}
  start: ${start}
`;

const modelYaml = (
  name: string,
  archetype: string,
  resourceUrl: string,
  mappingsBody: string,
  fhirVersion = "R4",
) =>
  `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: ${name}
  version: 1.0.0
spec:
  system: FHIR
  version: ${fhirVersion}
  openEhrConfig:
    archetype: ${archetype}
  fhirConfig:
    structureDefinition: ${resourceUrl}
mappings:
${mappingsBody}`;

Deno.test("#69: LINKED compositions (root + child) and PARTICIPATION participationsFunction round-trip", () => {
  const obsModel = modelYaml(
    "BpLinks",
    bpObs,
    "http://hl7.org/fhir/StructureDefinition/Observation",
    `  - name: val
    with:
      fhir: "$resource.value"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: rootLink
    with:
      fhir: "$resource.derivedFrom"
      openehr: "$composition/links"
      type: NONE
    link:
      meaning: "derived from"
      type: "related"
  - name: childLink
    with:
      fhir: "$resource.hasMember"
      openehr: "$archetype/links"
      type: NONE
    link:
      meaning: "has member"
      type: "related"
  - name: attender
    participationsFunction: attender
    with:
      fhir: "$resource.performer"
      openehr: "$archetype/other_participations/performer"
  - name: witness
    participationsFunction: witness
    with:
      fhir: "$resource.note[0].author.as(Reference)"
      openehr: "$archetype/other_participations/performer"
`,
  );

  const prog = buildProg(
    {
      "obs.yml": obsModel,
      "ctx.yml": ctxYaml("BpLinksCtx", ["BpLinks"], "BpLinks"),
    },
    "BpLinksCtx",
    bpTpl.index,
  );

  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        fullUrl: "urn:uuid:11111111-1111-1111-1111-111111111111",
        resource: {
          resourceType: "Observation",
          status: "final",
          code: { coding: [{ code: "8480-6" }] },
          valueQuantity: { value: 120, unit: "mm[Hg]" },
          derivedFrom: [{ reference: "Observation/parent-1" }],
          hasMember: [
            { reference: "Observation/child-1" },
            { reference: "Observation/child-2" },
          ],
          performer: [{ reference: "Practitioner/att-1", display: "Dr. Attender" }],
          note: [{
            text: "verified",
            authorReference: { reference: "Practitioner/wit-1", display: "Dr. Witness" },
          }],
        },
      },
      {
        fullUrl: "urn:uuid:22222222-2222-2222-2222-222222222222",
        resource: { resourceType: "Observation", id: "parent-1" },
      },
      {
        fullUrl: "urn:uuid:33333333-3333-3333-3333-333333333333",
        resource: { resourceType: "Observation", id: "child-1" },
      },
      {
        fullUrl: "urn:uuid:44444444-4444-4444-4444-444444444444",
        resource: { resourceType: "Observation", id: "child-2" },
      },
    ],
  };

  const oe = toOpenEhr(bundle as never, prog, bpTpl.index, {
    strictness: "warn",
    unresolvedLink: "warn",
  });
  const c = oe.canonicalJson as Record<string, unknown>;
  const rootLinks = (c.links ?? []) as {
    meaning?: { value?: string };
    target?: { value?: string };
  }[];
  assertEquals(rootLinks.length, 1);
  assertEquals(rootLinks[0].meaning?.value, "derived from");
  assertEquals(rootLinks[0].target?.value, "ehr://fhir/Observation/parent-1");

  const obs = (c.content as Record<string, unknown>[])[0];
  const obsLinks = (obs.links ?? []) as {
    meaning?: { value?: string };
    target?: { value?: string };
  }[];
  assertEquals(obsLinks.length, 2);
  assert(obsLinks.every((l) => l.meaning?.value === "has member"));

  const parts = (obs.other_participations ?? []) as {
    function?: { value?: string };
    performer?: { name?: string };
  }[];
  assertEquals(
    parts.map((p) => [p.function?.value, p.performer?.name]),
    [["attender", "Dr. Attender"], ["witness", "Dr. Witness"]],
  );

  // Reverse (openEHR -> FHIR): multiple links filtered by meaning, participations filtered by participationsFunction
  const rev = toFhir(
    {
      ...c,
      links: [
        ...(rootLinks as unknown[]),
        {
          _type: "LINK",
          meaning: { _type: "DV_TEXT", value: "unrelated" },
          type: { _type: "DV_TEXT", value: "related" },
          target: { _type: "DV_EHR_URI", value: "ehr://system/ehr/other" },
        },
      ],
    },
    prog,
    { template: bpTpl.index, strictness: "warn" },
  );
  const fObs = rev.bundle.entry!.map((e) => e.resource as Record<string, unknown>).find(
    (r) => r.resourceType === "Observation",
  )!;
  assertEquals((fObs.derivedFrom as unknown[]).length, 1);
  assertEquals((fObs.hasMember as unknown[]).length, 2);
  assertEquals((fObs.performer as { display?: string }[])[0].display, "Dr. Attender");
  assertEquals(
    (fObs.note as { authorReference?: { display?: string } }[])[0].authorReference?.display,
    "Dr. Witness",
  );
});

Deno.test("#69: R4B and R5 end-to-end engine conversion (toFhir + toOpenEhr)", async () => {
  await initEngine({ fhirVersion: "R4B", resourceTypes: ["Bundle", "Ingredient"] });
  await initEngine({
    fhirVersion: "R5",
    resourceTypes: ["Bundle", "Observation", "MedicationRequest", "Condition"],
  });

  const prog4b = buildProg(
    {
      "m.yml": modelYaml(
        "IngR4B",
        bpObs,
        "http://hl7.org/fhir/StructureDefinition/Ingredient",
        `  - name: substCode
    with:
      fhir: "$resource.substance.code.concept"
      openehr: "$archetype/protocol[at0011]/items[at0014]"
`,
        "R4B",
      ),
      "c.yml": ctxYaml("Ctx4B", ["IngR4B"], "IngR4B", "R4B"),
    },
    "Ctx4B",
    bpTpl.index,
  );
  const oe4b = toOpenEhr(
    {
      resourceType: "Ingredient",
      status: "active",
      role: { coding: [{ code: "100000072072" }] },
      substance: {
        code: {
          concept: {
            coding: [{ system: "http://snomed.info/sct", code: "387207008", display: "Aspirin" }],
          },
        },
      },
    } as never,
    prog4b,
    bpTpl.index,
  );
  const f4b = toFhir(oe4b.canonicalJson, prog4b, { fhirVersion: "R4B", template: bpTpl.index });
  const ingOut = f4b.bundle.entry![0].resource as Record<string, unknown>;
  assertEquals(ingOut.resourceType, "Ingredient");
  assertEquals(
    ((ingOut.substance as Record<string, unknown>).code as {
      concept: { coding: { code: string }[] };
    }).concept.coding[0].code,
    "387207008",
  );

  const prog5 = buildProg(
    {
      "m.yml": modelYaml(
        "ObsR5",
        bpObs,
        "http://hl7.org/fhir/StructureDefinition/Observation",
        `  - name: trigType
    with:
      fhir: "$resource.triggeredBy[0].type"
      openehr: "$archetype/data[at0001]/events[at0006]/state[at0007]/items[at0008]"
  - name: trigReason
    with:
      fhir: "$resource.triggeredBy[0].reason"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0033]"
`,
        "R5",
      ),
      "c.yml": ctxYaml("Ctx5", ["ObsR5"], "ObsR5", "R5"),
    },
    "Ctx5",
    bpTpl.index,
  );
  const oe5 = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      code: { coding: [{ code: "85354-9" }] },
      triggeredBy: [{
        observation: { reference: "Observation/prev" },
        type: "reflex",
        reason: "Out of range",
      }],
    } as never,
    prog5,
    bpTpl.index,
    { codeTerminology: "template", codeTerminologyFallback: "local" },
  );
  const f5 = toFhir(oe5.canonicalJson, prog5, { fhirVersion: "R5", template: bpTpl.index });
  const obs5 = f5.bundle.entry![0].resource as Record<string, unknown>;
  assertEquals(obs5.triggeredBy, [{ type: "reflex", reason: "Out of range" }]);
});

Deno.test("#69: openehr.create without unique, nested reverse split, and multi-resource + uniqueSplit composition", () => {
  // 1) openehr.create without unique (Observation.component -> two POINT_EVENTs)
  const evSplitProg = buildProg(
    {
      "m.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: BpEvSplit, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${bpObs} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
preprocessor:
  hierarchy:
    with:
      fhir: "$resource.component"
      openehr: "$archetype/data[at0001]/events[at0006]"
    split:
      openehr:
        create: event
        path: "$archetype/data[at0001]/events[at0006]"
mappings:
  - name: comp
    with:
      fhir: "$resource.component"
      openehr: "$archetype/data[at0001]/events[at0006]"
    followedBy:
      mappings:
        - name: sys
          with:
            fhir: "value.ofType(Quantity)"
            openehr: "data[at0003]/items[at0004]"
`,
      "c.yml": ctxYaml("BpEvSplitCtx", ["BpEvSplit"], "BpEvSplit"),
    },
    "BpEvSplitCtx",
    bpTpl.index,
  );
  const evOe = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      code: { coding: [{ code: "85354-9" }] },
      component: [
        { code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: 118, unit: "mm[Hg]" } },
        { code: { coding: [{ code: "8462-4" }] }, valueQuantity: { value: 124, unit: "mm[Hg]" } },
      ],
    },
    evSplitProg,
    bpTpl.index,
  );
  const evList = ((evOe.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: { value: { magnitude: number } }[] } }[] };
  }[])[0].data.events;
  assertEquals(evList.length, 2);
  assertEquals(evList.map((e) => e.data.items[0].value.magnitude), [118, 124]);

  // 2) Nested reverse split inside a slotArchetype (split.id contains `>` and sets slotRuleId)
  const nestedProg = buildProg(
    {
      "lab.yml": modelYaml(
        "LabParent",
        labObs,
        "http://hl7.org/fhir/StructureDefinition/Observation",
        `  - name: analyteSlot
    with:
      fhir: "$resource"
      openehr: "$archetype/data[at0001]/events[at0002]/data[at0003]/items[openEHR-EHR-CLUSTER.laboratory_test_analyte.v1]"
    slotArchetype: LabAnalyte
`,
      ),
      "analyte.yml": `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: LabAnalyte, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: openEHR-EHR-CLUSTER.laboratory_test_analyte.v1 }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
preprocessor:
  hierarchy:
    with:
      fhir: "$resource.component"
      openehr: "$archetype"
    split:
      openehr:
        create: cluster
        path: "$archetype"
mappings:
  - name: analyteSplit
    with:
      fhir: "$resource.component"
      openehr: "$archetype"
    followedBy:
      mappings:
        - name: qty
          with:
            fhir: "value.ofType(Quantity)"
            openehr: "items[at0001]"
`,
      "ctx.yml": `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: LabNestedCtx, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  template: { id: ${labTpl.index.templateId} }
  archetypes: [LabParent, LabAnalyte]
  start: LabParent
`,
    },
    "LabNestedCtx",
    labTpl.index,
  );
  const nestedSplit = nestedProg.splits?.find((s) => s.id.includes(">"));
  assert(nestedSplit?.slotRuleId, "expected nested split with slotRuleId");
  assertEquals(nestedSplit.openehrCreate, "cluster");
  const nestedOe = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      code: { coding: [{ code: "11502-2" }] },
      component: [
        { code: { coding: [{ code: "a" }] }, valueQuantity: { value: 4.5, unit: "mmol/L" } },
        { code: { coding: [{ code: "b" }] }, valueQuantity: { value: 5.1, unit: "mmol/L" } },
      ],
    },
    nestedProg,
    labTpl.index,
  );
  const items = ((nestedOe.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: unknown[] } }[] };
  }[])[0].data.events[0].data.items;
  assertEquals(items.length, 2);

  // 3) Multi-resource + uniqueSplit composition (two MedicationStatements, first has 2 routes)
  const medProg = compile({ files: medTpl.files }, medTpl.contextName, medTpl.index, {
    resolution: "first-wins",
    missingTemplateNode: "skip",
  }).program!;
  const medSplit = medProg.splits?.find((s) => !s.id.includes(">") && s.openehrUnique?.length);
  assert(medSplit);
  const medBundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        resource: {
          resourceType: "MedicationStatement",
          status: "active",
          medicationCodeableConcept: { text: "Aspirin" },
          dosage: [
            {
              route: {
                coding: [{ system: "http://snomed.info/sct", code: "26643006", display: "Oral" }],
              },
              text: "oral",
            },
            {
              route: {
                coding: [{ system: "http://snomed.info/sct", code: "47625008", display: "IV" }],
              },
              text: "iv",
            },
          ],
        },
      },
      {
        resource: {
          resourceType: "MedicationStatement",
          status: "active",
          medicationCodeableConcept: { text: "Heparin" },
          dosage: [
            {
              route: {
                coding: [{ system: "http://snomed.info/sct", code: "34206005", display: "Subcut" }],
              },
              text: "sc",
            },
          ],
        },
      },
    ],
  };
  const medOe = toOpenEhr(medBundle as never, medProg, medTpl.index, {
    uniqueSplit: "group",
    strictness: "warn",
  });
  const countEvents = (x: unknown): number => {
    if (!x || typeof x !== "object") return 0;
    if (Array.isArray(x)) return x.reduce((n: number, y) => n + countEvents(y), 0);
    const o = x as Record<string, unknown>;
    if (Array.isArray(o.events)) return o.events.length;
    return Object.values(o).reduce((n: number, y) => n + countEvents(y), 0);
  };
  assertEquals(countEvents(medOe.canonicalJson), 3);
});

Deno.test("#69 / D150: Range <-> normal_range placement & quantityPrecision lexical decimals", () => {
  // Put referenceRange BEFORE valueQuantity to also verify valueQuantity write doesn't clobber normal_range
  const prog = buildProg(
    {
      "m.yml": modelYaml(
        "BpRange",
        bpObs,
        "http://hl7.org/fhir/StructureDefinition/Observation",
        `  - name: refRange
    with:
      fhir: "$resource.referenceRange[0]"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]/normal_range"
  - name: qty
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
`,
      ),
      "c.yml": ctxYaml("BpRangeCtx", ["BpRange"], "BpRange"),
    },
    "BpRangeCtx",
    bpTpl.index,
  );

  const rawJson = JSON.stringify({
    resourceType: "Observation",
    status: "final",
    code: { coding: [{ code: "8480-6" }] },
    valueQuantity: { value: 120.5, unit: "mm[Hg]", code: "mm[Hg]" },
    referenceRange: [{
      low: { value: 90, unit: "mm[Hg]", code: "mm[Hg]" },
      high: { value: 130, unit: "mm[Hg]", code: "mm[Hg]" },
      text: "Normal adult systolic",
    }],
  }).replace("120.5", "120.50");

  // Default spec mode omits precision; D150 lexical mode captures precision=2 from `"120.50"`
  const oeSpec = toOpenEhr(rawJson, prog, bpTpl.index);
  const elSpec = ((oeSpec.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: { value: Record<string, unknown> }[] } }[] };
  }[])[0].data.events[0].data.items[0].value;
  assertEquals(elSpec.magnitude, 120.5);
  assertEquals(elSpec.precision, undefined);
  assertEquals((elSpec.normal_range as { lower: { magnitude: number } }).lower.magnitude, 90);
  assertEquals((elSpec.normal_range as { upper: { magnitude: number } }).upper.magnitude, 130);
  assert(
    oeSpec.diagnostics.some((d) =>
      d.severity === "info" && d.message.includes("referenceRange.text")
    ),
  );

  const oeLex = toOpenEhr(rawJson, prog, bpTpl.index, { quantityPrecision: "lexical" });
  const elLex = ((oeLex.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: { value: Record<string, unknown> }[] } }[] };
  }[])[0].data.events[0].data.items[0].value;
  assertEquals(elLex.precision, 2);

  // Reverse (openEHR -> FHIR) writes both valueQuantity and referenceRange[0]
  const back = toFhir(oeLex.canonicalJson, prog, { template: bpTpl.index });
  const fObs = back.bundle.entry![0].resource as Record<string, unknown>;
  assertEquals((fObs.valueQuantity as { value: number }).value, 120.5);
  assertEquals(
    fObs.referenceRange,
    [{
      low: { value: 90, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
      high: { value: 130, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
    }],
  );
});

Deno.test("#69: fhirCondition on manual rules (rule-level & entry-level, including type operator)", () => {
  const prog = buildProg(
    {
      "m.yml": modelYaml(
        "BpManual",
        bpObs,
        "http://hl7.org/fhir/StructureDefinition/Observation",
        `  - name: typedManual
    fhirCondition:
      targetRoot: "$resource.category.coding"
      targetAttribute: "code"
      operator: "one of"
      criteria: [vital]
    with:
      fhir: "$resource.value"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0033]"
    manual:
      - name: whenQty
        fhirCondition:
          targetRoot: "$fhirRoot"
          operator: "type"
          criteria: [Quantity]
        openehr:
          - path: "value"
            value: "value-was-quantity"
        fhir:
          - path: "$resource.valueString"
            value: "stamping-on-openehr-match"
      - name: whenStr
        fhirCondition:
          targetRoot: "$fhirRoot"
          operator: "type"
          criteria: [string]
        openehr:
          - path: "value"
            value: "value-was-string"
`,
      ),
      "c.yml": ctxYaml("BpManualCtx", ["BpManual"], "BpManual"),
    },
    "BpManualCtx",
    bpTpl.index,
  );

  // Category matches [vital] AND value is string -> selects entry 2 ("value-was-string")
  const oeStr = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      category: [{ coding: [{ code: "vital" }] }],
      code: { coding: [{ code: "8480-6" }] },
      valueString: "sitting",
    },
    prog,
    bpTpl.index,
  );
  const strItem = ((oeStr.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: { value: { value: string } }[] } }[] };
  }[])[0].data.events[0].data.items[0];
  assertEquals(strItem.value.value, "value-was-string");

  // Category does not match -> rule-level fhirCondition suppresses manual writes
  const oeSkip = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      category: [{ coding: [{ code: "lab" }] }],
      code: { coding: [{ code: "8480-6" }] },
      valueString: "sitting",
    },
    prog,
    bpTpl.index,
  );
  const skipEvents = ((oeSkip.canonicalJson as Record<string, unknown>).content as {
    data: { events: { data: { items: unknown[] } }[] };
  }[] | undefined)?.[0]?.data?.events;
  assert(!skipEvents?.some((e) => e.data?.items?.length));

  // Reverse (openEHR -> FHIR) evaluates rule-level fhirCondition stamp + manual.fhir entry
  const backFhir = toFhir(oeStr.canonicalJson, prog, { template: bpTpl.index });
  const obsOut = backFhir.bundle.entry![0].resource as Record<string, unknown>;
  assertEquals(
    (obsOut.category as { coding: { code: string }[] }[])[0].coding[0].code,
    "vital",
  );
});

Deno.test("#69 / D07: caret '^' operator in compile-time and runtime modes in both directions", () => {
  // Use a real two-step openEHR `^`: child under items[at0004] climbs `^` back to data[at0003]/items[at0033]
  const realCaretModel = modelYaml(
    "BpCaretReal",
    bpObs,
    "http://hl7.org/fhir/StructureDefinition/Observation",
    `  - name: comp
    with:
      fhir: "$resource.component[0]"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
    followedBy:
      mappings:
        - name: sysQty
          with:
            fhir: "value.ofType(Quantity)"
            openehr: "$openehrRoot"
        - name: upNote
          with:
            fhir: "^.note[0].text"
            openehr: "^/items[at0033]"
`,
  );

  const compileProg = buildProg(
    {
      "m.yml": realCaretModel,
      "c.yml": ctxYaml("BpCaretCtx", ["BpCaretReal"], "BpCaretReal"),
    },
    "BpCaretCtx",
    bpTpl.index,
    { caretSemantics: "compile-time" },
  );
  const runtimeProg = buildProg(
    {
      "m.yml": realCaretModel,
      "c.yml": ctxYaml("BpCaretCtx", ["BpCaretReal"], "BpCaretReal"),
    },
    "BpCaretCtx",
    bpTpl.index,
    { caretSemantics: "runtime" },
  );

  const upRuleRt = runtimeProg.rules.find((r) => r.name === "upNote")!;
  assert(
    upRuleRt.fhirPath.startsWith("^"),
    `expected runtime ^ fhirPath, got ${upRuleRt.fhirPath}`,
  );
  assert(
    upRuleRt.openehrPath.startsWith("^"),
    `expected runtime ^ openehrPath, got ${upRuleRt.openehrPath}`,
  );

  const fhirInput = {
    resourceType: "Observation",
    status: "final",
    code: { coding: [{ code: "85354-9" }] },
    note: [{ text: "Measured standing" }],
    component: [{
      code: { coding: [{ code: "8480-6" }] },
      valueQuantity: { value: 122, unit: "mm[Hg]", code: "mm[Hg]" },
    }],
  };

  const oeCompile = toOpenEhr(fhirInput, compileProg, bpTpl.index, {
    caretSemantics: "compile-time",
  });
  const oeRuntime = toOpenEhr(fhirInput, runtimeProg, bpTpl.index, { caretSemantics: "runtime" });

  const itemsCompile = ((oeCompile.canonicalJson as Record<string, unknown>).content as {
    data: {
      events: {
        data: { items: { archetype_node_id: string; value: Record<string, unknown> }[] };
      }[];
    };
  }[])[0].data.events[0].data.items;
  const itemsRuntime = ((oeRuntime.canonicalJson as Record<string, unknown>).content as {
    data: {
      events: {
        data: { items: { archetype_node_id: string; value: Record<string, unknown> }[] };
      }[];
    };
  }[])[0].data.events[0].data.items;

  assertEquals(itemsCompile.find((i) => i.archetype_node_id === "at0033")?.value, {
    _type: "DV_TEXT",
    value: "Measured standing",
  });
  assertEquals(itemsRuntime.find((i) => i.archetype_node_id === "at0033")?.value, {
    _type: "DV_TEXT",
    value: "Measured standing",
  });

  const fhirCompile = toFhir(oeCompile.canonicalJson, compileProg, {
    template: bpTpl.index,
    caretSemantics: "compile-time",
  });
  const fhirRuntime = toFhir(oeRuntime.canonicalJson, runtimeProg, {
    template: bpTpl.index,
    caretSemantics: "runtime",
  });
  assertEquals(
    (fhirCompile.bundle.entry![0].resource as Record<string, unknown>).note,
    [{ text: "Measured standing" }],
  );
  assertEquals(
    (fhirRuntime.bundle.entry![0].resource as Record<string, unknown>).note,
    [{ text: "Measured standing" }],
  );
});
