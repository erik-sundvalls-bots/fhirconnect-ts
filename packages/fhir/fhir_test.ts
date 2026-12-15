import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  createSource,
  FhirError,
  fhirpathTypeBase,
  loadFhirModel,
  parsePath,
  RESOURCE_TYPES,
  splitParentSteps,
} from "./mod.ts";

const model = await loadFhirModel({ resourceTypes: ["Observation", "Patient", "Bundle"] });

Deno.test("builder: choice types, slices by where(), extensions, discriminator stamping", () => {
  const b = model.builder({ idStrategy: "none" });
  const o = b.create("Observation", "http://example.org/StructureDefinition/bp");
  b.set(o, "status", "final");
  b.set(
    o,
    "component.where(code.coding.code = '8480-6' and code.coding.system = 'http://loinc.org').value.ofType(Quantity).value",
    120,
  );
  b.set(o, "component.where(code.coding.code = '8480-6').value.ofType(Quantity).unit", "mm[Hg]");
  b.set(o, "component.where(code.coding.code = '8462-4').value.ofType(Quantity).value", 80);
  b.set(o, "effective.ofType(dateTime)", "2024-01-01T10:00:00+01:00");
  b.set(o, "extension('http://example.org/ext').value.ofType(string)", "hello");
  b.set(o, "category[0].coding[0].code", "vital-signs");
  assertEquals(
    b.resources()[0],
    {
      resourceType: "Observation",
      meta: { profile: ["http://example.org/StructureDefinition/bp"] },
      status: "final",
      effectiveDateTime: "2024-01-01T10:00:00+01:00",
      category: [{ coding: [{ code: "vital-signs" }] }],
      extension: [{ url: "http://example.org/ext", valueString: "hello" }],
      component: [
        {
          code: { coding: [{ code: "8480-6", system: "http://loinc.org" }] },
          valueQuantity: { value: 120, unit: "mm[Hg]" },
        },
        { code: { coding: [{ code: "8462-4" }] }, valueQuantity: { value: 80 } },
      ],
    } as unknown as ReturnType<typeof b.resources>[0],
  );
});

Deno.test("builder: explicit suffix form and occurrence", () => {
  const b = model.builder({ idStrategy: "none" });
  const o = b.create("Observation");
  b.set(o, "valueQuantity.value", 1);
  const n1 = b.ensure(o, "note", [0]);
  b.set(n1, "text", "a");
  const n2 = b.ensure(o, "note", [1]);
  b.set(n2, "text", "b");
  assertEquals(b.resources()[0].note, [{ text: "a" }, { text: "b" }]);
  assertThrows(() => b.ensure(o, "note", [5]), FhirError, "fc-fhir-occurrence");
});

Deno.test("builder: extensions on primitive elements use the _field container", () => {
  const b = model.builder({ idStrategy: "none" });
  const p = b.create("Patient");
  b.set(p, "gender", "other");
  b.set(p, "gender.extension.url", "http://fhir.de/StructureDefinition/gender-amtlich-de");
  b.set(
    p,
    "gender.extension.value.ofType(Coding).system",
    "http://fhir.de/CodeSystem/gender-amtlich-de",
  );
  b.set(p, "gender.extension.value.ofType(Coding).code", "D");
  assertEquals(
    (b.resources()[0] as Record<string, unknown>).gender,
    "other",
  );
  assertEquals(
    (b.resources()[0] as Record<string, unknown>)._gender,
    {
      extension: [{
        url: "http://fhir.de/StructureDefinition/gender-amtlich-de",
        valueCoding: {
          system: "http://fhir.de/CodeSystem/gender-amtlich-de",
          code: "D",
        },
      }],
    },
  );
});

Deno.test("builder: where() on a single element, ofType() after where()", () => {
  const b = model.builder({ idStrategy: "none" });
  const o = b.create("Observation");
  b.set(o, "bodySite.where(text = 'arm').coding.code", "368209003");
  b.set(o, "bodySite.where(text = 'arm').coding.system", "http://snomed.info/sct");
  b.set(o, "value.where(unit = 'mm[Hg]').ofType(Quantity).value", 120);
  const r = b.resources()[0] as Record<string, unknown>;
  assertEquals(r.bodySite, {
    text: "arm",
    coding: [{ code: "368209003", system: "http://snomed.info/sct" }],
  });
  assertEquals(r.valueQuantity, { unit: "mm[Hg]", value: 120 });
});

Deno.test("builder: fails loudly", () => {
  const b = model.builder({ idStrategy: "none" });
  const o = b.create("Observation");
  assertThrows(() => b.set(o, "value.value", 1), FhirError, "fc-fhir-choice-ambiguous");
  assertThrows(() => b.set(o, "bogus", "x"), FhirError, "fc-fhir-unknown-element");
  assertThrows(() => b.set(o, "status", 5), FhirError, "fc-fhir-value-type");
  assertThrows(() => b.set(o, "valueQuantity.value", "5"), FhirError, "fc-fhir-value-type");
  assertThrows(() => b.set(o, "value.ofType(Address)", 1), FhirError, "fc-fhir-choice-type");
  assertThrows(
    () => b.set(o, "component.where(a.exists())", "x"),
    FhirError,
    "fc-fhir-path-unsupported",
  );
  assertThrows(() => b.set(o, "^.code", "x"), FhirError, "fc-fhir-path");
  assertThrows(() => b.create("Medication"), FhirError, "fc-fhir-table-not-loaded");
  assertThrows(() => b.create("Nope"), FhirError);
});

Deno.test("builder: markdown Annotation.text accepts ofType(string)", async () => {
  const m = await loadFhirModel({ resourceTypes: ["Procedure"] });
  const b = m.builder({ idStrategy: "none" });
  const p = b.create("Procedure");
  b.set(p, "note.text.ofType(string)", "post-op note");
  assertEquals(
    ((b.resources()[0] as unknown) as { note: { text: string }[] }).note[0].text,
    "post-op note",
  );
});

Deno.test("builder: ids (D13) and links", () => {
  const mk = (o: Parameters<typeof model.builder>[0]) => {
    const b = model.builder(o);
    const p = b.create("Patient");
    const ob = b.create("Observation");
    b.link(ob, "subject", p);
    b.set(p, "active", true);
    return b;
  };
  const a = mk({ idSeed: "s1" });
  const a2 = mk({ idSeed: "s1" });
  const c = mk({ idSeed: "s2" });
  const ids = (b: ReturnType<typeof mk>) => b.resources().map((r) => r.id);
  assertEquals(ids(a), ids(a2));
  assertEquals(ids(a) !== ids(c), true);
  for (const id of ids(a)) assertEquals(/^[0-9a-f-]{36}$/.test(id as string), true); // never "#…"
  const bu = a.bundle("transaction");
  assertEquals(bu.entry![1].resource!.subject, { reference: bu.entry![0].fullUrl });
  assertEquals(bu.entry![0].request, { method: "POST", url: "Patient" });
  const none = mk({ idStrategy: "none" });
  assertEquals(none.resources()[0].id, undefined);
  assertEquals(none.resources()[1].subject !== undefined, true);
  const u = mk({ idStrategy: "uuid" });
  assertEquals(u.resources()[0].id !== mk({ idStrategy: "uuid" }).resources()[0].id, true);
});

Deno.test("builder: nested resources via ofType", () => {
  const b = model.builder({ idStrategy: "none" });
  const bu = b.create("Bundle");
  b.set(bu, "type", "collection");
  b.set(bu, "entry[0].resource.ofType(Patient).active", true);
  assertEquals(
    b.resources()[0],
    {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Patient", active: true } }],
    } as unknown as ReturnType<typeof b.resources>[0],
  );
});

Deno.test("path parser", () => {
  assertEquals(parsePath("component.where(code.coding.code='a.b').value.as(Quantity)").length, 4);
  assertEquals(splitParentSteps("^.^.code"), { up: 2, rest: "code" });
  assertThrows(() => parsePath("a.b("), FhirError);
});

Deno.test("source: as(DateTime) / ofType(DateTime) match FHIR choice primitives", () => {
  // Spec and openFHIR mappings write PascalCase; fhirpath.js wants camelCase
  const src = createSource();
  const proc = {
    resourceType: "Procedure",
    performedDateTime: "2024-08-20T14:00:00Z",
    status: "completed",
  };
  assertEquals(src.select(proc, "performed.as(DateTime)"), ["2024-08-20T14:00:00Z"]);
  assertEquals(src.select(proc, "performed.as(DateTimeType)"), ["2024-08-20T14:00:00Z"]);
  assertEquals(src.select(proc, "performed.as(Period)"), []);
  const obs = {
    resourceType: "Observation",
    effectivePeriod: { start: "2024-01-01", end: "2024-01-02" },
  };
  assertEquals(src.select(obs, "effective.as(Period).start"), ["2024-01-01"]);
  assertEquals(src.select(obs, "effective.ofType(DateTime)"), []);
});

Deno.test("source: fhirpath.js reads incl. where/ofType/extension and typed fragments", () => {
  const src = model.source();
  const obs = {
    resourceType: "Observation",
    extension: [{ url: "http://e/x", valueString: "v" }],
    component: [{ code: { coding: [{ code: "a" }] }, valueQuantity: { value: 5, unit: "mm" } }],
  };
  assertEquals(
    src.select(obs, "component.where(code.coding.code='a').value.ofType(Quantity).value"),
    [5],
  );
  assertEquals(src.select(obs, "extension('http://e/x').value"), ["v"]);
  assertEquals(src.test(obs, "component.value.ofType(Quantity).value > 3"), true);
  assertEquals(src.test(obs, "component.where(code.coding.code='zz').exists()"), false);
  assertEquals(src.test(obs, "component.code"), true);
  assertEquals(
    src.select(obs.component[0], "value.ofType(Quantity).unit", "Observation.component"),
    ["mm"],
  );
  assertThrows(() => src.select(obs.component[0], "value"), FhirError, "fc-fhir-base-required");
  assertThrows(() => src.test(obs, "component.code.coding.code | extension.url"), FhirError);
});

Deno.test("source: deep *.extension bases type Extension.value[x] (Diagnosesicherheit)", () => {
  // fhirpath.js rejects Condition.code.coding.extension as a type base; any .extension is Extension
  assertEquals(fhirpathTypeBase("Condition.code.coding.extension"), "Extension");
  assertEquals(fhirpathTypeBase("Patient.gender.extension"), "Extension");
  assertEquals(fhirpathTypeBase("Coding.extension"), "Extension");
  assertEquals(fhirpathTypeBase("Observation.component"), "Observation.component");
  const src = createSource();
  const ext = {
    url: "http://fhir.de/StructureDefinition/icd-10-gm-diagnosesicherheit",
    valueCoding: {
      code: "G",
      system: "https://fhir.kbv.de/CodeSystem/KBV_CS_SFHIR_ICD_DIAGNOSESICHERHEIT",
      display: "gesicherte Diagnose",
    },
  };
  assertEquals(
    src.select(ext, "value", "Condition.code.coding.extension"),
    [ext.valueCoding],
  );
  assertEquals(
    src.select(ext, "value.as(Coding)", "Condition.code.coding.extension"),
    [ext.valueCoding],
  );
});

Deno.test("source: *.doseAndRate bases as Dosage.doseAndRate (Medikationseintrag dose)", () => {
  assertEquals(
    fhirpathTypeBase("MedicationStatement.dosage.doseAndRate"),
    "Dosage.doseAndRate",
  );
  assertEquals(fhirpathTypeBase("Dosage.doseAndRate"), "Dosage.doseAndRate");
  const src = createSource();
  const dar = {
    doseQuantity: {
      value: 50,
      unit: "mg/kg",
      system: "http://unitsofmeasure.org",
      code: "mg/kg",
    },
  };
  assertEquals(src.select(dar, "dose.as(Quantity)", "MedicationStatement.dosage.doseAndRate"), [
    dar.doseQuantity,
  ]);
});

Deno.test("tables: all 146 R4 resources load and the closure is small", async () => {
  assertEquals(RESOURCE_TYPES.length, 146);
  const m = await loadFhirModel({ resourceTypes: "*" });
  assertEquals(typeof m.builder, "function");
  await assertRejects(
    () => loadFhirModel({ resourceTypes: ["Nope"] }),
    FhirError,
    "fc-fhir-unknown-type",
  );
});

Deno.test("uuid v5 matches the Python uuid5 reference value", async () => {
  const { uuidV5 } = await import("./sha1.ts");
  const dns = Uint8Array.from(
    "6ba7b8109dad11d180b400c04fd430c8".match(/../g)!.map((h) => parseInt(h, 16)),
  );
  assertEquals(uuidV5("www.example.com", dns), "2ed6657d-e927-568b-95e1-2665a8aea6a2");
});

Deno.test("isRequired checks R4 min cardinality along a FHIR path", async () => {
  const m = await loadFhirModel({
    resourceTypes: ["Observation", "MedicationStatement", "Composition"],
  });
  assertEquals(m.isRequired?.("Observation", "status"), true);
  assertEquals(m.isRequired?.("Observation", "code"), true);
  assertEquals(m.isRequired?.("Observation", "valueQuantity"), false);
  // component is 0..*, so component.code is optional overall even though required within a component
  assertEquals(m.isRequired?.("Observation", "component.code"), false);
  assertEquals(m.isRequired?.("MedicationStatement", "subject"), true);
  assertEquals(m.isRequired?.("MedicationStatement", "dosage.timing.repeat"), false);
  assertEquals(m.isRequired?.("Composition", "section.text"), false);
  assertEquals(m.isRequired?.("Observation", "Observation"), false);
});

Deno.test("#69: R4B and R5 element tables, integer64 primitive, Builder, and FHIRPath R5 context", async () => {
  const { isPrimitive } = await import("./tables.ts");
  assertEquals(isPrimitive("integer64", "R4"), false);
  assertEquals(isPrimitive("integer64", "R5"), true);

  const r4b = await loadFhirModel({
    fhirVersion: "R4B",
    resourceTypes: [
      "Bundle",
      "AdministrableProductDefinition",
      "Citation",
      "Ingredient",
      "SubscriptionStatus",
    ],
  });
  const b4b = r4b.builder({ idStrategy: "none" });
  const ing = b4b.create("Ingredient");
  b4b.set(ing, "status", "active");
  b4b.set(ing, "role.coding[0].code", "100000072072");
  b4b.set(ing, "substance.code.concept.coding[0].code", "387207008");
  const bun = b4b.create("Bundle");
  b4b.set(bun, "type", "collection");
  b4b.set(bun, "issues.issue[0].severity", "information");
  assertEquals(
    b4b.resources()[0],
    {
      resourceType: "Ingredient",
      status: "active",
      role: { coding: [{ code: "100000072072" }] },
      substance: { code: { concept: { coding: [{ code: "387207008" }] } } },
    } as unknown as ReturnType<typeof b4b.resources>[0],
  );
  assertEquals(
    ((b4b.resources()[1] as unknown as Record<string, unknown>).issues as { issue: unknown[] })
      .issue.length,
    1,
  );

  const r5 = await loadFhirModel({
    fhirVersion: "R5",
    resourceTypes: ["Observation", "Condition", "MedicationRequest", "DiagnosticReport", "Bundle"],
  });
  assertEquals(r5.isRequired?.("Observation", "triggeredBy.observation"), false);
  assertEquals(r5.isRequired?.("Observation", "status"), true);
  assertEquals(r5.isRequired?.("MedicationRequest", "medication"), true);
  const b5 = r5.builder({ idStrategy: "none" });
  const obs5 = b5.create("Observation");
  b5.set(obs5, "status", "final");
  b5.set(obs5, "triggeredBy[0].type", "reflex");
  b5.set(obs5, "triggeredBy[0].observation.reference", "Observation/prev");
  const cond5 = b5.create("Condition");
  b5.set(cond5, "participant[0].actor.reference", "Practitioner/p1");
  const mr5 = b5.create("MedicationRequest");
  b5.set(mr5, "status", "active");
  b5.set(mr5, "medication.concept.coding[0].code", "372687004");
  const dr5 = b5.create("DiagnosticReport");
  b5.set(dr5, "status", "final");
  b5.set(dr5, "note[0].text", "Reviewed");

  const src5 = createSource("R5");
  assertEquals(src5.select(b5.resources()[0], "triggeredBy.type", "Observation"), ["reflex"]);
  assertEquals(
    src5.select(b5.resources()[1], "participant.actor.reference", "Condition"),
    ["Practitioner/p1"],
  );
  assertEquals(
    src5.select(b5.resources()[2], "medication.concept.coding.code", "MedicationRequest"),
    ["372687004"],
  );
  assertEquals(
    src5.select(b5.resources()[3], "note.text", "DiagnosticReport"),
    ["Reviewed"],
  );
});
