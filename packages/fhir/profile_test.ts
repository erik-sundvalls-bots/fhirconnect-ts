import { assertEquals, assertExists, assertThrows } from "@std/assert";
import { FhirError, loadFhirModel } from "./mod.ts";
import type { FhirProfileIndex, FhirProfileNode } from "./mod.ts";
import { indexStructureDefinition, validateAgainstProfile } from "@fhirconnect/fhir/profile";
import { Tables } from "./tables.ts";

/** Representative HL7 FHIR R4 Blood Pressure profile snapshot (public hl7.org/fhir/R4 spec). */
const BP_PROFILE_SD: Record<string, unknown> = {
  resourceType: "StructureDefinition",
  id: "bp",
  url: "http://hl7.org/fhir/StructureDefinition/bp",
  version: "4.0.1",
  name: "observation-bp",
  status: "active",
  kind: "resource",
  abstract: false,
  type: "Observation",
  baseDefinition: "http://hl7.org/fhir/StructureDefinition/vitalsigns",
  derivation: "constraint",
  snapshot: {
    element: [
      {
        id: "Observation",
        path: "Observation",
        short: "FHIR Blood Pressure Profile",
        definition: "Blood pressure observation with systolic and diastolic components.",
        min: 0,
        max: "*",
      },
      {
        id: "Observation.status",
        path: "Observation.status",
        min: 1,
        max: "1",
        base: { path: "Observation.status", min: 1, max: "1" },
        type: [{ code: "code" }],
        mustSupport: true,
        binding: {
          strength: "required",
          valueSet: "http://hl7.org/fhir/ValueSet/observation-status|4.0.1",
        },
      },
      {
        id: "Observation.category",
        path: "Observation.category",
        slicing: {
          discriminator: [
            { type: "value", path: "coding.code" },
            { type: "value", path: "coding.system" },
          ],
          ordered: false,
          rules: "open",
        },
        min: 1,
        max: "*",
        base: { path: "Observation.category", min: 0, max: "*" },
        type: [{ code: "CodeableConcept" }],
        mustSupport: true,
      },
      {
        id: "Observation.category:VSCat",
        path: "Observation.category",
        sliceName: "VSCat",
        min: 1,
        max: "1",
        base: { path: "Observation.category", min: 0, max: "*" },
        type: [{ code: "CodeableConcept" }],
        mustSupport: true,
      },
      {
        id: "Observation.category:VSCat.coding",
        path: "Observation.category.coding",
        min: 1,
        max: "*",
        base: { path: "CodeableConcept.coding", min: 0, max: "*" },
        type: [{ code: "Coding" }],
        mustSupport: true,
      },
      {
        id: "Observation.category:VSCat.coding.system",
        path: "Observation.category.coding.system",
        min: 1,
        max: "1",
        base: { path: "Coding.system", min: 0, max: "1" },
        type: [{ code: "uri" }],
        fixedUri: "http://terminology.hl7.org/CodeSystem/observation-category",
        mustSupport: true,
      },
      {
        id: "Observation.category:VSCat.coding.code",
        path: "Observation.category.coding.code",
        min: 1,
        max: "1",
        base: { path: "Coding.code", min: 0, max: "1" },
        type: [{ code: "code" }],
        fixedCode: "vital-signs",
        mustSupport: true,
      },
      {
        id: "Observation.code",
        path: "Observation.code",
        short: "Blood pressure",
        definition: "Blood pressure panel code (LOINC 85354-9).",
        min: 1,
        max: "1",
        base: { path: "Observation.code", min: 1, max: "1" },
        type: [{ code: "CodeableConcept" }],
        patternCodeableConcept: {
          coding: [{ system: "http://loinc.org", code: "85354-9" }],
        },
        mustSupport: true,
        binding: {
          strength: "extensible",
          valueSet: "http://hl7.org/fhir/ValueSet/observation-vitalsignresult",
        },
      },
      {
        id: "Observation.subject",
        path: "Observation.subject",
        min: 1,
        max: "1",
        base: { path: "Observation.subject", min: 0, max: "1" },
        type: [{
          code: "Reference",
          targetProfile: ["http://hl7.org/fhir/StructureDefinition/Patient"],
        }],
        mustSupport: true,
      },
      {
        id: "Observation.effective[x]",
        path: "Observation.effective[x]",
        min: 1,
        max: "1",
        base: { path: "Observation.effective[x]", min: 0, max: "1" },
        type: [{ code: "dateTime" }, { code: "Period" }],
        mustSupport: true,
      },
      {
        id: "Observation.value[x]",
        path: "Observation.value[x]",
        min: 0,
        max: "0",
        base: { path: "Observation.value[x]", min: 0, max: "1" },
        type: [{ code: "Quantity" }],
      },
      {
        id: "Observation.dataAbsentReason",
        path: "Observation.dataAbsentReason",
        min: 0,
        max: "0",
        base: { path: "Observation.dataAbsentReason", min: 0, max: "1" },
        type: [{ code: "CodeableConcept" }],
      },
      {
        id: "Observation.referenceRange",
        path: "Observation.referenceRange",
        min: 0,
        max: "*",
        base: { path: "Observation.referenceRange", min: 0, max: "*" },
        type: [{ code: "BackboneElement" }],
      },
      {
        id: "Observation.referenceRange.low",
        path: "Observation.referenceRange.low",
        min: 1,
        max: "1",
        base: { path: "Observation.referenceRange.low", min: 0, max: "1" },
        type: [{ code: "Quantity" }],
      },
      {
        id: "Observation.component",
        path: "Observation.component",
        slicing: {
          discriminator: [{ type: "pattern", path: "code" }],
          ordered: false,
          rules: "open",
        },
        min: 2,
        max: "*",
        base: { path: "Observation.component", min: 0, max: "*" },
        type: [{ code: "BackboneElement" }],
        mustSupport: true,
      },
      {
        id: "Observation.component.code",
        path: "Observation.component.code",
        min: 1,
        max: "1",
        base: { path: "Observation.component.code", min: 1, max: "1" },
        type: [{ code: "CodeableConcept" }],
        mustSupport: true,
      },
      {
        id: "Observation.component.value[x]",
        path: "Observation.component.value[x]",
        min: 0,
        max: "1",
        base: { path: "Observation.component.value[x]", min: 0, max: "1" },
        type: [{ code: "Quantity" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP",
        path: "Observation.component",
        sliceName: "SystolicBP",
        min: 1,
        max: "1",
        base: { path: "Observation.component", min: 0, max: "*" },
        type: [{ code: "BackboneElement" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.code",
        path: "Observation.component.code",
        min: 1,
        max: "1",
        base: { path: "Observation.component.code", min: 1, max: "1" },
        type: [{ code: "CodeableConcept" }],
        patternCodeableConcept: {
          coding: [{ system: "http://loinc.org", code: "8480-6" }],
        },
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.value[x]",
        path: "Observation.component.value[x]",
        min: 1,
        max: "1",
        base: { path: "Observation.component.value[x]", min: 0, max: "1" },
        type: [{ code: "Quantity" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.value[x].value",
        path: "Observation.component.value[x].value",
        min: 1,
        max: "1",
        base: { path: "Quantity.value", min: 0, max: "1" },
        type: [{ code: "decimal" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.value[x].unit",
        path: "Observation.component.value[x].unit",
        min: 1,
        max: "1",
        base: { path: "Quantity.unit", min: 0, max: "1" },
        type: [{ code: "string" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.value[x].system",
        path: "Observation.component.value[x].system",
        min: 1,
        max: "1",
        base: { path: "Quantity.system", min: 0, max: "1" },
        type: [{ code: "uri" }],
        fixedUri: "http://unitsofmeasure.org",
        mustSupport: true,
      },
      {
        id: "Observation.component:SystolicBP.value[x].code",
        path: "Observation.component.value[x].code",
        min: 1,
        max: "1",
        base: { path: "Quantity.code", min: 0, max: "1" },
        type: [{ code: "code" }],
        fixedCode: "mm[Hg]",
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP",
        path: "Observation.component",
        sliceName: "DiastolicBP",
        min: 1,
        max: "1",
        base: { path: "Observation.component", min: 0, max: "*" },
        type: [{ code: "BackboneElement" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP.code",
        path: "Observation.component.code",
        min: 1,
        max: "1",
        base: { path: "Observation.component.code", min: 1, max: "1" },
        type: [{ code: "CodeableConcept" }],
        patternCodeableConcept: {
          coding: [{ system: "http://loinc.org", code: "8462-4" }],
        },
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP.value[x]",
        path: "Observation.component.value[x]",
        min: 1,
        max: "1",
        base: { path: "Observation.component.value[x]", min: 0, max: "1" },
        type: [{ code: "Quantity" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP.value[x].value",
        path: "Observation.component.value[x].value",
        min: 1,
        max: "1",
        base: { path: "Quantity.value", min: 0, max: "1" },
        type: [{ code: "decimal" }],
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP.value[x].system",
        path: "Observation.component.value[x].system",
        min: 1,
        max: "1",
        base: { path: "Quantity.system", min: 0, max: "1" },
        type: [{ code: "uri" }],
        fixedUri: "http://unitsofmeasure.org",
        mustSupport: true,
      },
      {
        id: "Observation.component:DiastolicBP.value[x].code",
        path: "Observation.component.value[x].code",
        min: 1,
        max: "1",
        base: { path: "Quantity.code", min: 0, max: "1" },
        type: [{ code: "code" }],
        fixedCode: "mm[Hg]",
        mustSupport: true,
      },
    ],
  },
};

function validBpObservation(): Record<string, unknown> {
  return {
    resourceType: "Observation",
    status: "final",
    category: [{
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/observation-category",
        code: "vital-signs",
        display: "Vital Signs",
      }],
    }],
    code: {
      coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }],
      text: "Blood pressure",
    },
    subject: { reference: "Patient/p1" },
    effectiveDateTime: "2025-02-03T10:15:00Z",
    component: [
      {
        code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic" }] },
        valueQuantity: {
          value: 120,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
      {
        code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic" }] },
        valueQuantity: {
          value: 80,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
    ],
  };
}

Deno.test("indexStructureDefinition: indexes R4 bp Observation snapshot, slices, bindings, prohibitions, and resolve()", () => {
  const idx: FhirProfileIndex = indexStructureDefinition(BP_PROFILE_SD);
  assertEquals(idx.url, "http://hl7.org/fhir/StructureDefinition/bp");
  assertEquals(idx.version, "4.0.1");
  assertEquals(idx.resourceType, "Observation");

  // Both base and slice entries preserved cleanly without overwriting base
  const compBase: FhirProfileNode | undefined = idx.nodes.get("Observation.component");
  const sysSlice = idx.nodes.get("Observation.component:SystolicBP");
  const diaSlice = idx.nodes.get("Observation.component:DiastolicBP");
  assertExists(compBase);
  assertExists(sysSlice);
  assertExists(diaSlice);
  assertEquals(compBase.min, 2);
  assertEquals(compBase.max, "*");
  assertEquals(compBase.discriminators, [{ type: "pattern", path: "code" }]);
  assertEquals(sysSlice.sliceName, "SystolicBP");
  assertEquals(sysSlice.min, 1);
  assertEquals(sysSlice.max, "1");
  assertEquals(sysSlice.mustSupport, true);

  // Category slice with multiple value discriminators and fixedUri/fixedCode
  const catBase = idx.nodes.get("Observation.category");
  assertEquals(catBase?.discriminators, [
    { type: "value", path: "coding.code" },
    { type: "value", path: "coding.system" },
  ]);
  assertEquals(
    idx.nodes.get("Observation.category:VSCat.coding.code")?.fixedOrPattern,
    "vital-signs",
  );

  // Bindings, short/definition, targetProfile, 0..0 prohibition, choice narrowing
  const codeNode = idx.nodes.get("Observation.code");
  assertEquals(codeNode?.short, "Blood pressure");
  assertEquals(codeNode?.definition, "Blood pressure panel code (LOINC 85354-9).");
  assertEquals(codeNode?.binding, {
    strength: "extensible",
    valueSet: "http://hl7.org/fhir/ValueSet/observation-vitalsignresult",
  });
  assertEquals(codeNode?.fixedOrPattern, {
    coding: [{ system: "http://loinc.org", code: "85354-9" }],
  });
  assertEquals(idx.nodes.get("Observation.subject")?.types, [{
    code: "Reference",
    targetProfile: ["http://hl7.org/fhir/StructureDefinition/Patient"],
  }]);
  assertEquals(idx.nodes.get("Observation.value[x]")?.max, "0");
  assertEquals(
    idx.nodes.get("Observation.effective[x]")?.types.map((t) => t.code),
    ["dateTime", "Period"],
  );

  // resolve(): exact path/id, relative path, slice name, slice suffix, choice suffix, unknown
  assertEquals(idx.resolve("Observation.component:SystolicBP.value[x]").length, 1);
  assertEquals(
    idx.resolve("component:SystolicBP.value[x]")[0].path,
    "Observation.component:SystolicBP.value[x]",
  );
  assertEquals(idx.resolve("SystolicBP").map((n) => n.path), ["Observation.component:SystolicBP"]);
  assertEquals(idx.resolve(":VSCat").map((n) => n.path), ["Observation.category:VSCat"]);
  assertEquals(
    idx.resolve("SystolicBP.value[x]").map((n) => n.path),
    ["Observation.component:SystolicBP.value[x]"],
  );
  assertEquals(idx.resolve("effectiveDateTime").map((n) => n.path), ["Observation.effective[x]"]);
  assertEquals(idx.resolve("Observation.nonexistent"), []);
});

Deno.test("indexStructureDefinition: extracts extensionUrl for extension slices, nested sub-extensions, opts.extensions, and primitive extensions", () => {
  const birthPlaceExtSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
    type: "Extension",
    snapshot: {
      element: [
        { id: "Extension", path: "Extension", min: 0, max: "*" },
        {
          id: "Extension.url",
          path: "Extension.url",
          min: 1,
          max: "1",
          type: [{ code: "uri" }],
          fixedUri: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
        },
        {
          id: "Extension.value[x]",
          path: "Extension.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "Address" }],
        },
      ],
    },
  };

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
          id: "Patient.extension:race",
          path: "Patient.extension",
          sliceName: "race",
          min: 1,
          max: "1",
          type: [{
            code: "Extension",
            profile: ["http://hl7.org/fhir/us/core/StructureDefinition/us-core-race"],
          }],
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
        },
        {
          id: "Patient.extension:race.extension:ombCategory.url",
          path: "Patient.extension.extension.url",
          min: 1,
          max: "1",
          type: [{ code: "uri" }],
          fixedUri: "ombCategory",
        },
        {
          id: "Patient.extension:race.extension:ombCategory.value[x]",
          path: "Patient.extension.extension.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "Coding" }],
        },
        {
          id: "Patient.extension:race.value[x]",
          path: "Patient.extension.value[x]",
          min: 0,
          max: "0",
          type: [{ code: "string" }],
        },
        {
          id: "Patient.birthDate",
          path: "Patient.birthDate",
          min: 0,
          max: "1",
          type: [{ code: "date" }],
        },
        {
          id: "Patient.birthDate.extension:birthTime",
          path: "Patient.birthDate.extension",
          sliceName: "birthTime",
          min: 0,
          max: "1",
          type: [{
            code: "Extension",
            profile: ["http://hl7.org/fhir/StructureDefinition/patient-birthTime"],
          }],
        },
      ],
    },
  };

  const idx = indexStructureDefinition(patientSd, {
    extensions: {
      "http://hl7.org/fhir/StructureDefinition/patient-birthPlace": birthPlaceExtSd,
    },
  });

  assertEquals(
    idx.nodes.get("Patient.extension:birthPlace")?.extensionUrl,
    "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
  );
  // Expanded from opts.extensions:
  assertEquals(idx.nodes.get("Patient.extension:birthPlace.value[x]")?.min, 1);
  assertEquals(idx.nodes.get("Patient.extension:birthPlace.value[x]")?.types, [{
    code: "Address",
  }]);
  assertEquals(
    idx.nodes.get("Patient.extension:race")?.extensionUrl,
    "http://hl7.org/fhir/us/core/StructureDefinition/us-core-race",
  );
  assertEquals(
    idx.nodes.get("Patient.extension:race.extension:ombCategory")?.extensionUrl,
    "ombCategory",
  );
  assertEquals(
    idx.nodes.get("Patient.birthDate.extension:birthTime")?.extensionUrl,
    "http://hl7.org/fhir/StructureDefinition/patient-birthTime",
  );

  // Valid Patient passes
  const validPatient = {
    resourceType: "Patient",
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
        valueAddress: { city: "Uppsala" },
      },
      {
        url: "http://hl7.org/fhir/us/core/StructureDefinition/us-core-race",
        extension: [
          {
            url: "ombCategory",
            valueCoding: { system: "urn:oid:2.16.840.1.113883.6.238", code: "2106-3" },
          },
        ],
      },
    ],
    birthDate: "1985-05-01",
    _birthDate: {
      extension: [
        {
          url: "http://hl7.org/fhir/StructureDefinition/patient-birthTime",
          valueDateTime: "1985-05-01T08:30:00Z",
        },
      ],
    },
  };
  assertEquals(validateAgainstProfile(validPatient, idx), []);

  // Missing required nested sub-extension + prohibited value[x] on complex extension + bad birthPlace value[x]
  const invalidPatient = {
    resourceType: "Patient",
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/patient-birthPlace",
        valueString: "Uppsala",
      },
      {
        url: "http://hl7.org/fhir/us/core/StructureDefinition/us-core-race",
        valueString: "prohibited",
      },
    ],
  };
  const diags = validateAgainstProfile(invalidPatient, idx);
  assertEquals(
    diags.some((d) => d.code === "fc-profile-type" && d.dataPath === "/extension/0/valueString"),
    true,
  );
  assertEquals(
    diags.some((d) =>
      d.code === "fc-profile-prohibited" && d.dataPath === "/extension/1/valueString"
    ),
    true,
  );
  assertEquals(
    diags.some((d) =>
      d.code === "fc-profile-slice-missing" && d.dataPath === "/extension/1/extension"
    ),
    true,
  );
});

Deno.test("indexStructureDefinition: differential-only fallback (with and without baseTables) + invalid SD errors", async () => {
  const diffOnlySd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://example.org/StructureDefinition/obs-diff",
    type: "Observation",
    differential: {
      element: [
        { path: "Observation.status", mustSupport: true },
        {
          path: "Observation.component",
          slicing: { discriminator: [{ type: "pattern", path: "code" }], rules: "open" },
          min: 1,
        },
        { path: "Observation.component", sliceName: "systolic", min: 1, max: "1" },
        {
          path: "Observation.component.code",
          patternCodeableConcept: { coding: [{ code: "8480-6" }] },
        },
        {
          path: "Observation.component.value[x]",
          min: 1,
          type: [{ code: "Quantity" }],
        },
        {
          path: "Observation.component.value[x].value",
          min: 1,
        },
      ],
    },
  };

  // Without baseTables
  const idxNoTables = indexStructureDefinition(diffOnlySd);
  assertEquals(idxNoTables.resolve("systolic.value[x]")[0]?.min, 1);
  assertEquals(idxNoTables.resolve("Observation.component.value[x]").length, 1);
  const diagsNoTables = validateAgainstProfile({
    resourceType: "Observation",
    status: "final",
    component: [{ code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: 120 } }],
  }, idxNoTables);
  assertEquals(diagsNoTables, []);

  // With baseTables: inherits Observation.code (1..1) and Quantity.value (decimal)
  const tables = new Tables("R4");
  await tables.load(["Observation"]);
  const idxWithTables = indexStructureDefinition(diffOnlySd, { baseTables: tables });
  assertEquals(idxWithTables.nodes.get("Observation.status")?.min, 1);
  assertEquals(idxWithTables.nodes.get("Observation.status")?.types, [{ code: "code" }]);
  assertEquals(idxWithTables.nodes.get("Observation.code")?.min, 1);
  assertEquals(
    idxWithTables.nodes.get("Observation.component:systolic.value[x].value")?.types,
    [{ code: "decimal" }],
  );

  // Missing Observation.code (inherited from baseTables) + wrong decimal type caught
  const diagsWithTables = validateAgainstProfile({
    resourceType: "Observation",
    status: "final",
    component: [{ code: { coding: [{ code: "8480-6" }] }, valueQuantity: { value: "bad" } }],
  }, idxWithTables);
  assertEquals(
    diagsWithTables.some((d) => d.code === "fc-profile-missing-required" && d.dataPath === "/code"),
    true,
  );
  assertEquals(
    diagsWithTables.some((d) =>
      d.code === "fc-profile-type" && d.dataPath === "/component/0/valueQuantity/value"
    ),
    true,
  );

  assertThrows(
    () => indexStructureDefinition({ resourceType: "Patient" }),
    FhirError,
    "fc-profile-invalid",
  );
  assertThrows(
    () => indexStructureDefinition({ resourceType: "StructureDefinition", type: "Observation" }),
    FhirError,
    "fc-profile-invalid",
  );
});

Deno.test("validateAgainstProfile: validates missing mandatory fields, unbroken ancestry, cardinality, 0..0 prohibitions, choice types, fixed vs pattern, and slices", () => {
  const idx = indexStructureDefinition(BP_PROFILE_SD);

  // 1. Valid BP observation produces 0 diagnostics (even with absent optional referenceRange & extra pattern coding/text)
  assertEquals(validateAgainstProfile(validBpObservation(), idx), []);

  // 2. Unbroken ancestry: present referenceRange without required `low` triggers missing-required
  const withBadRange = validBpObservation();
  withBadRange.referenceRange = [{ text: "normal" }];
  assertEquals(validateAgainstProfile(withBadRange, idx), [{
    severity: "error",
    code: "fc-profile-missing-required",
    message: "Missing required element 'Observation.referenceRange.low' (min 1)",
    dataPath: "/referenceRange/0/low",
  }]);

  // 3. Missing mandatory fields, 0..0 prohibitions, disallowed [x] choice, fixed vs pattern mismatch, slice missing
  const broken = {
    resourceType: "Observation",
    // status missing (1..1) -> fc-profile-missing-required /status
    category: [
      {
        coding: [{
          system: "http://terminology.hl7.org/CodeSystem/observation-category",
          code: "vital-signs",
        }],
      },
      {
        coding: [{
          system: "http://terminology.hl7.org/CodeSystem/observation-category",
          code: "vital-signs",
        }],
      }, // VSCat max 1 exceeded -> fc-profile-cardinality /category
    ],
    code: {
      coding: [{ system: "http://loinc.org", code: "99999-9" }], // pattern mismatch -> fc-profile-fixed-value /code
    },
    subject: { reference: "Patient/p1" },
    effectiveTiming: { code: { text: "once" } }, // disallowed [x] type -> fc-profile-type /effectiveTiming
    valueQuantity: { value: 10 }, // 0..0 prohibited -> fc-profile-prohibited /valueQuantity
    dataAbsentReason: { text: "unknown" }, // 0..0 prohibited -> fc-profile-prohibited /dataAbsentReason
    component: [
      {
        code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
        valueString: "120", // disallowed [x] type -> fc-profile-type /component/0/valueString
      },
      // DiastolicBP slice missing & component only has 1 item (min 2)
    ],
  };

  const diags = validateAgainstProfile(broken, idx);
  const has = (code: string, dataPath: string) =>
    diags.some((d) => d.code === code && d.dataPath === dataPath);

  assertEquals(has("fc-profile-missing-required", "/status"), true);
  assertEquals(has("fc-profile-cardinality", "/category"), true);
  assertEquals(has("fc-profile-fixed-value", "/code"), true);
  assertEquals(has("fc-profile-type", "/effectiveTiming"), true);
  assertEquals(has("fc-profile-prohibited", "/valueQuantity"), true);
  assertEquals(has("fc-profile-prohibited", "/dataAbsentReason"), true);
  assertEquals(has("fc-profile-type", "/component/0/valueString"), true);
  assertEquals(has("fc-profile-cardinality", "/component"), true);
  assertEquals(has("fc-profile-slice-missing", "/component"), true);

  // 4. fixed[x] exactness vs pattern[x] partiality: fixedCode/fixedUri rejects wrong value
  const badFixedUnit = validBpObservation();
  (badFixedUnit.component as Record<string, unknown>[])[0] = {
    code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
    valueQuantity: {
      value: 120,
      unit: "kPa",
      system: "http://wrong.org",
      code: "kPa",
    },
  };
  const fixedDiags = validateAgainstProfile(badFixedUnit, idx);
  assertEquals(
    fixedDiags.some((d) =>
      d.code === "fc-profile-fixed-value" && d.dataPath === "/component/0/valueQuantity/system"
    ),
    true,
  );
  assertEquals(
    fixedDiags.some((d) =>
      d.code === "fc-profile-fixed-value" && d.dataPath === "/component/0/valueQuantity/code"
    ),
    true,
  );
});

Deno.test("validateAgainstProfile: supports fixed[x] object exactness, closed slicing, and type-sliced [x]", () => {
  const kdsSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url:
      "https://www.medizininformatik-initiative.de/fhir/core/modul-diagnose/StructureDefinition/Diagnose",
    type: "Condition",
    snapshot: {
      element: [
        { id: "Condition", path: "Condition", min: 0, max: "*" },
        {
          id: "Condition.code",
          path: "Condition.code",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
        },
        {
          id: "Condition.code.coding",
          path: "Condition.code.coding",
          slicing: {
            discriminator: [{ type: "value", path: "system" }],
            rules: "closed",
          },
          min: 1,
          max: "*",
          type: [{ code: "Coding" }],
        },
        {
          id: "Condition.code.coding:icd10-gm",
          path: "Condition.code.coding",
          sliceName: "icd10-gm",
          min: 1,
          max: "1",
          type: [{ code: "Coding" }],
          fixedCoding: {
            system: "http://fhir.de/CodeSystem/bfarm/icd-10-gm",
            code: "I10.00",
          },
        },
        {
          id: "Condition.onset[x]",
          path: "Condition.onset[x]",
          slicing: { discriminator: [{ type: "type", path: "$this" }], rules: "closed" },
          min: 1,
          max: "1",
          type: [{ code: "dateTime" }, { code: "Period" }],
        },
        {
          id: "Condition.onset[x]:onsetDateTime",
          path: "Condition.onset[x]",
          sliceName: "onsetDateTime",
          min: 1,
          max: "1",
          type: [{ code: "dateTime" }],
        },
      ],
    },
  };

  const idx = indexStructureDefinition(kdsSd);

  // Exact fixedCoding match passes
  assertEquals(
    validateAgainstProfile({
      resourceType: "Condition",
      code: {
        coding: [{
          system: "http://fhir.de/CodeSystem/bfarm/icd-10-gm",
          code: "I10.00",
        }],
      },
      onsetDateTime: "2024-05-01",
    }, idx),
    [],
  );

  // Extra property on fixedCoding fails exact equality; closed slicing rejects unmatched Coding & onsetPeriod
  const diags = validateAgainstProfile({
    resourceType: "Condition",
    code: {
      coding: [{
        system: "http://fhir.de/CodeSystem/bfarm/icd-10-gm",
        code: "I10.00",
        display: "extra property forbidden by fixedCoding",
      }],
    },
    onsetPeriod: { start: "2024-05-01" },
  }, idx);

  assertEquals(
    diags.some((d) =>
      (d.code === "fc-profile-fixed-value" || d.code === "fc-profile-prohibited") &&
      d.dataPath === "/code/coding/0"
    ),
    true,
  );
  assertEquals(
    diags.some((d) => d.code === "fc-profile-type" && d.dataPath === "/onsetPeriod"),
    true,
  );
  assertEquals(
    diags.some((d) => d.code === "fc-profile-slice-missing" && d.dataPath === "/onset[x]"),
    true,
  );
});

Deno.test("validateAgainstProfile: validates Bundles (including FhirBuilder & golden Vitalstatus toFhir output) with /entry/<i>/resource pointers", async () => {
  const bpIdx = indexStructureDefinition(BP_PROFILE_SD);

  // Build a valid Bundle with Patient + BP Observation using FhirBuilder
  const model = await loadFhirModel({ resourceTypes: ["Patient", "Observation"] });
  const b = model.builder({ idStrategy: "deterministic", idSeed: "issue-73" });
  const pat = b.create("Patient");
  b.set(pat, "active", true);
  const obs = b.create("Observation", "http://hl7.org/fhir/StructureDefinition/bp");
  b.set(obs, "status", "final");
  b.set(
    obs,
    "category.where(coding.system = 'http://terminology.hl7.org/CodeSystem/observation-category' and coding.code = 'vital-signs').coding.code",
    "vital-signs",
  );
  b.set(obs, "code.coding[0].system", "http://loinc.org");
  b.set(obs, "code.coding[0].code", "85354-9");
  b.link(obs, "subject", pat);
  b.set(obs, "effective.ofType(dateTime)", "2025-02-03T10:15:00Z");
  b.set(
    obs,
    "component.where(code.coding.code = '8480-6' and code.coding.system = 'http://loinc.org').value.ofType(Quantity).value",
    120,
  );
  b.set(obs, "component.where(code.coding.code = '8480-6').value.ofType(Quantity).unit", "mm[Hg]");
  b.set(
    obs,
    "component.where(code.coding.code = '8480-6').value.ofType(Quantity).system",
    "http://unitsofmeasure.org",
  );
  b.set(obs, "component.where(code.coding.code = '8480-6').value.ofType(Quantity).code", "mm[Hg]");
  b.set(
    obs,
    "component.where(code.coding.code = '8462-4' and code.coding.system = 'http://loinc.org').value.ofType(Quantity).value",
    80,
  );
  b.set(
    obs,
    "component.where(code.coding.code = '8462-4').value.ofType(Quantity).system",
    "http://unitsofmeasure.org",
  );
  b.set(obs, "component.where(code.coding.code = '8462-4').value.ofType(Quantity).code", "mm[Hg]");

  const validBundle = b.bundle("collection");
  assertEquals(validateAgainstProfile(validBundle, bpIdx), []);

  // Bundle with Patient at entry 0, invalid Observation at entry 1, valid Observation at entry 2
  const mixedBundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      { resource: { resourceType: "Patient", active: true } },
      {
        resource: {
          resourceType: "Observation",
          status: "final",
          category: [{
            coding: [{
              system: "http://terminology.hl7.org/CodeSystem/observation-category",
              code: "vital-signs",
            }],
          }],
          code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
          subject: { reference: "Patient/1" },
          effectiveDateTime: "2025-02-03T10:15:00Z",
          component: [
            {
              code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
              valueString: "not-a-quantity",
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] },
              valueQuantity: { value: 80, system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
          ],
        },
      },
      { resource: validBpObservation() },
    ],
  };

  const bundleDiags = validateAgainstProfile(mixedBundle, bpIdx);
  assertEquals(bundleDiags.length, 1);
  assertEquals(bundleDiags[0].code, "fc-profile-type");
  assertEquals(bundleDiags[0].dataPath, "/entry/1/resource/component/0/valueString");

  // Validate a golden toFhir output Bundle (KDS Vitalstatus) against a Vitalstatus Observation profile
  const vitalGolden = JSON.parse(
    await Deno.readTextFile(
      new URL(
        "../../fixtures/golden/core/ds_core_projects_org_highmed_KDS_vitalstatus_KDS_Vitalstatus_context_y/tofhir/000/oracle-output.json",
        import.meta.url,
      ),
    ),
  );
  const vitalSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url:
      "https://www.medizininformatik-initiative.de/fhir/core/modul-person/StructureDefinition/Vitalstatus",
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
        },
        {
          id: "Observation.category",
          path: "Observation.category",
          slicing: { discriminator: [{ type: "pattern", path: "$this" }], rules: "open" },
          min: 1,
          max: "*",
          type: [{ code: "CodeableConcept" }],
        },
        {
          id: "Observation.category:survey",
          path: "Observation.category",
          sliceName: "survey",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
          patternCodeableConcept: {
            coding: [{
              system: "http://terminology.hl7.org/CodeSystem/observation-category",
              code: "survey",
            }],
          },
        },
        {
          id: "Observation.code",
          path: "Observation.code",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
          patternCodeableConcept: {
            coding: [{ system: "http://loinc.org", code: "67162-8" }],
          },
        },
        {
          id: "Observation.value[x]",
          path: "Observation.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "CodeableConcept" }],
        },
      ],
    },
  };
  const vitalIdx = indexStructureDefinition(vitalSd);
  assertEquals(validateAgainstProfile(vitalGolden, vitalIdx), []);
});

Deno.test("validateAgainstProfile: contentReference, required primitive extensions, 0..0 slice prohibition, exists discriminator, and Bundle profile", () => {
  // 1. contentReference + 0..0 slice prohibition + exists discriminator
  const advSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://example.org/StructureDefinition/adv-obs",
    type: "Observation",
    snapshot: {
      element: [
        { id: "Observation", path: "Observation", min: 0, max: "*" },
        {
          id: "Observation.category",
          path: "Observation.category",
          slicing: { discriminator: [{ type: "value", path: "coding.code" }], rules: "open" },
          min: 0,
          max: "*",
          type: [{ code: "CodeableConcept" }],
        },
        {
          id: "Observation.category:forbidden",
          path: "Observation.category",
          sliceName: "forbidden",
          min: 0,
          max: "0",
          type: [{ code: "CodeableConcept" }],
        },
        {
          id: "Observation.category:forbidden.coding.code",
          path: "Observation.category.coding.code",
          min: 1,
          max: "1",
          type: [{ code: "code" }],
          fixedCode: "deprecated-cat",
        },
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
        {
          id: "Observation.component",
          path: "Observation.component",
          slicing: { discriminator: [{ type: "exists", path: "value[x]" }], rules: "open" },
          min: 0,
          max: "*",
          type: [{ code: "BackboneElement" }],
        },
        {
          id: "Observation.component:withValue",
          path: "Observation.component",
          sliceName: "withValue",
          min: 1,
          max: "*",
          type: [{ code: "BackboneElement" }],
        },
        {
          id: "Observation.component:withValue.value[x]",
          path: "Observation.component.value[x]",
          min: 1,
          max: "1",
          type: [{ code: "Quantity" }],
        },
        {
          id: "Observation.component.referenceRange",
          path: "Observation.component.referenceRange",
          min: 0,
          max: "*",
          contentReference: "#Observation.referenceRange",
        },
      ],
    },
  };
  const advIdx = indexStructureDefinition(advSd);
  const advDiags = validateAgainstProfile({
    resourceType: "Observation",
    category: [{ coding: [{ code: "deprecated-cat" }] }],
    component: [{
      code: { text: "panel" },
      referenceRange: [{ text: "missing low" }],
    }],
  }, advIdx);
  assertEquals(
    advDiags.some((d) => d.code === "fc-profile-prohibited" && d.dataPath === "/category/0"),
    true,
  );
  assertEquals(
    advDiags.some((d) =>
      d.code === "fc-profile-missing-required" && d.dataPath === "/component/0/referenceRange/0/low"
    ),
    true,
  );
  assertEquals(
    advDiags.some((d) => d.code === "fc-profile-slice-missing" && d.dataPath === "/component"),
    true,
  );

  // 2. Required primitive extension missing when primitive value is present without _birthDate
  const primExtSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://example.org/StructureDefinition/pat-birthtime",
    type: "Patient",
    snapshot: {
      element: [
        { id: "Patient", path: "Patient", min: 0, max: "*" },
        {
          id: "Patient.birthDate",
          path: "Patient.birthDate",
          min: 1,
          max: "1",
          type: [{ code: "date" }],
        },
        {
          id: "Patient.birthDate.extension:birthTime",
          path: "Patient.birthDate.extension",
          sliceName: "birthTime",
          min: 1,
          max: "1",
          type: [{
            code: "Extension",
            profile: ["http://hl7.org/fhir/StructureDefinition/patient-birthTime"],
          }],
        },
      ],
    },
  };
  const primIdx = indexStructureDefinition(primExtSd);
  assertEquals(
    validateAgainstProfile({ resourceType: "Patient", birthDate: "1990-01-01" }, primIdx),
    [{
      severity: "error",
      code: "fc-profile-slice-missing",
      message: "Missing required slice 'birthTime' at /_birthDate/extension",
      dataPath: "/_birthDate/extension",
    }],
  );

  // 3. Bundle-targeted profile & invalid top-level inputs
  const bundleSd: Record<string, unknown> = {
    resourceType: "StructureDefinition",
    url: "http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips",
    type: "Bundle",
    snapshot: {
      element: [
        { id: "Bundle", path: "Bundle", min: 0, max: "*" },
        {
          id: "Bundle.type",
          path: "Bundle.type",
          min: 1,
          max: "1",
          type: [{ code: "code" }],
          fixedCode: "document",
        },
        {
          id: "Bundle.timestamp",
          path: "Bundle.timestamp",
          min: 1,
          max: "1",
          type: [{ code: "instant" }],
        },
      ],
    },
  };
  const bundleIdx = indexStructureDefinition(bundleSd);
  assertEquals(
    validateAgainstProfile({ resourceType: "Bundle", type: "collection" }, bundleIdx).map((d) => [
      d.code,
      d.dataPath,
    ]),
    [
      ["fc-profile-fixed-value", "/type"],
      ["fc-profile-missing-required", "/timestamp"],
    ],
  );

  assertEquals(validateAgainstProfile(null, bundleIdx)[0].code, "fc-profile-invalid-resource");
  assertEquals(validateAgainstProfile({}, bundleIdx)[0].code, "fc-profile-invalid-resource");
  assertEquals(
    validateAgainstProfile({ resourceType: "Patient" }, bundleIdx)[0].code,
    "fc-profile-type",
  );
  // Bundle with zero matching entries for an Observation profile returns []
  assertEquals(
    validateAgainstProfile(
      {
        resourceType: "Bundle",
        type: "collection",
        entry: [{ resource: { resourceType: "Patient" } }],
      },
      advIdx,
    ),
    [],
  );
});
