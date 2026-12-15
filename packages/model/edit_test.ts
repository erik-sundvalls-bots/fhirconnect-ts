import { assert, assertEquals, assertMatch, assertThrows } from "@std/assert";
import { parse } from "yaml";
import { validateMappingDocument } from "@fhirconnect/schema";
import {
  type EditableMappingFile as ModEditableMappingFile,
  type EditResult as ModEditResult,
  type MappingRule,
  parseMappingFile,
} from "@fhirconnect/model";
import {
  type EditableMappingFile,
  type EditResult,
  parseEditableMappingFile,
  removeRule,
  scaffoldMappingFile,
  setRuleDirection,
  upsertCondition,
  upsertRule,
} from "@fhirconnect/model/edit";

const FIXTURES = new URL("../../fixtures/mappings/", import.meta.url);
async function readFixture(rel: string): Promise<string> {
  return await Deno.readTextFile(new URL(rel, FIXTURES));
}

function assertValidSchema(text: string, kind: "context" | "model" = "model") {
  const parsed = parseMappingFile("test.yml", text, { schema: "source-patched" });
  assert(parsed.file, `expected parsed file, got ${JSON.stringify(parsed.diagnostics)}`);
  assertEquals(parsed.file.kind === "context" ? "context" : "model", kind);
  assertEquals(
    parsed.diagnostics.filter((d) => d.code === "fc-schema-violation"),
    [],
  );
  if (parsed.diagnostics.some((d) => d.code === "fc-yaml-comment-spacing")) return;
  const doc = parse(text);
  const violations = validateMappingDocument("source-patched", kind, doc);
  assertEquals(violations, []);
}

function lineTextAt(text: string, line1Based: number): string {
  return text.split("\n")[line1Based - 1] ?? "";
}

const SAMPLE_MODEL = `# Header license comment
# Line 2 of header

grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name:  OBSERVATION.sample.v1
  version: 0.0.1-alpha
  customMeta: keep-meta-extra
spec: # inline spec comment
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.sample.v1
  fhirConfig:
    structureDefinition: http://hl7.org/fhir/StructureDefinition/Observation


mappings:
  # comment above rule 0
  - name: "first" # inline name comment
    with:
      fhir: "$resource.code" # inline fhir comment
      openehr: "$archetype/data[at0001]/items[at0002]"
    fhirCondition:
      # condition comment
      targetRoot: "$resource"               # aligned comment
      targetAttribute: "status"
      operator: "one of"
      criteria: "final"
#    openehrCondition:
#      targetRoot: "$archetype"
#      targetAttribute: "items[at0003]"
#      operator: "not empty"

  - name: 'second'
    unidirectional: "openehr->fhir" # direction comment
    with: { fhir: $resource.value, openehr: "$archetype/data[at0001]/items[at0004]" }
    followedBy:
      mappings:
        - name: childZero
          with:
            fhir: coding
            openehr: defining_code
`;

Deno.test("keepDocument option: omitted preserves JSON/structuredClone, true retains CST Document.Parsed", () => {
  const plain = parseMappingFile("m.yml", SAMPLE_MODEL);
  assert(plain.file);
  assertEquals("doc" in plain.file, false);
  assertEquals(plain.file.doc, undefined);
  const cloneable = { ...plain.file, locate: undefined };
  assertEquals(structuredClone(cloneable).name, "OBSERVATION.sample.v1");
  assertEquals(JSON.parse(JSON.stringify(plain.file)).doc, undefined);

  const retained = parseMappingFile("m.yml", SAMPLE_MODEL, { keepDocument: true });
  assert(retained.file?.doc);
  assertEquals(retained.file.doc.getIn(["metadata", "name"]), "OBSERVATION.sample.v1");

  const editable: EditableMappingFile = parseEditableMappingFile(SAMPLE_MODEL, "m.yml");
  const modTyped: ModEditableMappingFile = editable;
  assertEquals(modTyped.name, "OBSERVATION.sample.v1");
  assert(editable.doc.contents);

  assertThrows(
    () =>
      parseEditableMappingFile(
        "grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata: [bad\n",
        "bad.yml",
      ),
    Error,
  );
  assertThrows(
    () => parseEditableMappingFile("# empty\n", "empty.yml"),
    Error,
  );
});

Deno.test("byte-for-byte preservation of comments, blank lines, scalar styles, key order, and extra fields", () => {
  const f = parseEditableMappingFile(SAMPLE_MODEL, "sample.yml");

  // Patch rule 1 direction from openehr->fhir to fhir->openehr: double quotes and inline comment must survive
  const dirRes: EditResult = setRuleDirection(f, "/mappings/1", "fhir->openehr");
  const modDirRes: ModEditResult = dirRes;
  assertEquals(modDirRes.changed, true);
  assertEquals(dirRes.diagnostics, []);
  assertValidSchema(dirRes.text);

  // Everything before rule 1's unidirectional line and everything after it must be byte-for-byte identical
  const needleOld = '    unidirectional: "openehr->fhir" # direction comment\n';
  const needleNew = '    unidirectional: "fhir->openehr" # direction comment\n';
  assertEquals(dirRes.text, SAMPLE_MODEL.replace(needleOld, needleNew));

  // Commented-out lines and metadata extra remain intact
  assert(dirRes.text.includes("#    openehrCondition:"));
  assert(dirRes.text.includes("customMeta: keep-meta-extra"));
  assertEquals(dirRes.file.ast.kind, "model");
  if (dirRes.file.ast.kind === "model") {
    assertEquals(dirRes.file.ast.metadata.customMeta, "keep-meta-extra");
    assertEquals(dirRes.file.ast.spec.mappings[1].unidirectional, "fhir->openehr");
  }

  // Setting same direction again is a no-op (changed: false)
  const noopDir = setRuleDirection(dirRes.file, "/mappings/1", "fhir->openehr");
  assertEquals(noopDir.changed, false);
  assertEquals(noopDir.text, dirRes.text);

  // Setting direction to "both" deletes only the unidirectional line
  const bothRes = setRuleDirection(dirRes.file, "/mappings/1", "both");
  assertEquals(bothRes.changed, true);
  assertEquals(bothRes.text, SAMPLE_MODEL.replace(needleOld, ""));
  assertValidSchema(bothRes.text);

  // Setting "both" when already absent is a no-op
  const noopBoth = setRuleDirection(bothRes.file, "/mappings/1", "both");
  assertEquals(noopBoth.changed, false);
  assertEquals(noopBoth.text, bothRes.text);
});

Deno.test("upsertRule: insert at start/middle/end, nested followedBy/reference, and in-place replace", () => {
  const f = parseEditableMappingFile(SAMPLE_MODEL, "sample.yml");

  // 1. Insert at end of /mappings
  const rEnd = upsertRule(f, "/mappings", {
    name: "third",
    with: { fhir: "$resource.status", openehr: "$archetype/status" },
  });
  assertEquals(rEnd.changed, true);
  assertValidSchema(rEnd.text);
  assert(rEnd.text.startsWith(SAMPLE_MODEL));
  assert(rEnd.file.ast.kind === "model" && rEnd.file.ast.spec.mappings.length === 3);
  assertEquals(rEnd.file.ast.spec.mappings[2].name, "third");

  // Check locate() synchronization on inserted rule
  const locThird = rEnd.file.locate?.("/mappings/2/name");
  assert(locThird);
  assert(lineTextAt(rEnd.text, locThird.line).includes("third"));

  // 2. Insert at index 1 (between rule 0 and rule 1)
  const rMid = upsertRule(rEnd.file, "/mappings", {
    name: "insertedMid",
    type: "NONE",
    with: { fhir: "$resource.category" },
  }, { mode: "insert", index: 1 });
  assertEquals(rMid.changed, true);
  assertValidSchema(rMid.text);
  if (rMid.file.ast.kind === "model") {
    assertEquals(rMid.file.ast.spec.mappings.map((m) => m.name), [
      "first",
      "insertedMid",
      "second",
      "third",
    ]);
  }
  // Commented-out openehrCondition above original rule 1 stays intact
  assert(rMid.text.includes("#    openehrCondition:\n#      targetRoot:"));
  const locMid = rMid.file.locate?.("/mappings/1/with/fhir");
  assert(locMid);
  assert(lineTextAt(rMid.text, locMid.line).includes("$resource.category"));

  // 3. In-place replace via rule yamlPath preserving untouched keys and comments
  const rPatch = upsertRule(rMid.file, "/mappings/0", {
    with: { fhir: "$resource.code.coding" },
    slotContext: "sub.context",
  }, { mode: "replace" });
  assertEquals(rPatch.changed, true);
  assertValidSchema(rPatch.text);
  // Inline comment on with.fhir, untouched with.openehr, and fhirCondition comments survive!
  assert(rPatch.text.includes('fhir: "$resource.code.coding" # inline fhir comment'));
  assert(rPatch.text.includes('openehr: "$archetype/data[at0001]/items[at0002]"'));
  assert(rPatch.text.includes("# aligned comment"));
  assert(rPatch.text.includes("slotContext: sub.context"));

  // Same patch again -> no-op
  const rPatchNoop = upsertRule(rPatch.file, "/mappings/0", {
    with: { fhir: "$resource.code.coding" },
    slotContext: "sub.context",
  });
  assertEquals(rPatchNoop.changed, false);

  // 4. Replace via parent path + index and via parent path + name
  const rByIdx = upsertRule(rPatch.file, "/mappings", {
    with: { fhir: "$resource.valueQuantity" },
  }, { mode: "replace", index: 2 });
  assertEquals(rByIdx.changed, true);
  if (rByIdx.file.ast.kind === "model") {
    assertEquals(rByIdx.file.ast.spec.mappings[2].with?.fhir, "$resource.valueQuantity");
    // flow map untouched openehr survived!
    assertEquals(
      rByIdx.file.ast.spec.mappings[2].with?.openehr,
      "$archetype/data[at0001]/items[at0004]",
    );
  }

  const rByName = upsertRule(rByIdx.file, "/mappings", {
    name: "third",
    unidirectional: "openehr->fhir",
  }, { mode: "replace" });
  assertEquals(rByName.changed, true);
  if (rByName.file.ast.kind === "model") {
    assertEquals(rByName.file.ast.spec.mappings[3].unidirectional, "openehr->fhir");
  }

  // 5. Insert into existing nested followedBy/mappings AND create followedBy when absent
  const rChild = upsertRule(rByName.file, "/mappings/2/followedBy/mappings", {
    name: "childOne",
    with: { fhir: "system", openehr: "terminology_id" },
  }, { index: 0 });
  assertEquals(rChild.changed, true);
  assertValidSchema(rChild.text);
  if (rChild.file.ast.kind === "model") {
    assertEquals(
      rChild.file.ast.spec.mappings[2].followedBy?.mappings.map((c) => c.name),
      ["childOne", "childZero"],
    );
  }
  const locChild = rChild.file.locate?.("/mappings/2/followedBy/mappings/1/name");
  assert(locChild);
  assert(lineTextAt(rChild.text, locChild.line).includes("childZero"));

  const rCreateFollowed = upsertRule(rChild.file, "/mappings/3/followedBy/mappings", {
    name: "newChild",
    with: { fhir: "text", openehr: "value" },
  });
  assertEquals(rCreateFollowed.changed, true);
  assertValidSchema(rCreateFollowed.text);
  if (rCreateFollowed.file.ast.kind === "model") {
    assertEquals(
      rCreateFollowed.file.ast.spec.mappings[3].followedBy?.mappings[0].name,
      "newChild",
    );
  }

  // 6. Accepting full MappingRule (with line, column, extra) works at type and runtime levels
  if (rCreateFollowed.file.ast.kind === "model") {
    const existing: MappingRule = rCreateFollowed.file.ast.spec.mappings[0];
    const clonedPatch: MappingRule = {
      ...existing,
      name: "firstRenamed",
      extra: { ...existing.extra, anotherExtra: "v" },
    };
    const rFull = upsertRule(rCreateFollowed.file, "/mappings/0", clonedPatch, { mode: "replace" });
    assertEquals(rFull.changed, true);
    assert(!rFull.text.includes("\n    line:"));
    assert(!rFull.text.includes("\n    column:"));
    assert(rFull.text.includes("anotherExtra: v"));
  }
});

Deno.test("upsertRule supports /spec/mappings paths and empty/missing mappings containers", () => {
  const specMapped = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: spec_mappings_test
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
  mappings:
    - name: r0
      with:
        fhir: $resource.code
        openehr: $archetype/data
      followedBy:
        mappings:
          - name: fb0
            with:
              fhir: coding
              openehr: defining_code
`;
  const f = parseEditableMappingFile(specMapped, "spec.yml");
  const patched = setRuleDirection(f, "/spec/mappings/0/followedBy/mappings/0", "fhir->openehr");
  assertEquals(patched.changed, true);
  assert(patched.file.ast.kind === "model");
  assertEquals(
    patched.file.ast.spec.mappings[0].followedBy?.mappings[0].unidirectional,
    "fhir->openehr",
  );
  const loc = patched.file.locate?.("/spec/mappings/0/followedBy/mappings/0/unidirectional");
  assert(loc);
  assert(lineTextAt(patched.text, loc.line).includes("fhir->openehr"));

  // Also works via `/mappings/...` (matching CompiledRule.origin.yamlPath)
  const viaAlias = upsertRule(patched.file, "/mappings/0/followedBy/mappings", {
    name: "fb1",
    with: { fhir: "text", openehr: "value" },
  });
  assertEquals(viaAlias.changed, true);
  assert(viaAlias.file.ast.kind === "model");
  assertEquals(viaAlias.file.ast.spec.mappings[0].followedBy?.mappings.length, 2);

  // Empty mappings: [] and null mappings: and missing mappings
  for (
    const base of [
      `grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata:\n  name: m\n  version: 1.0.0\nspec:\n  system: FHIR\n  version: R4\n  openEhrConfig:\n    archetype: openEHR-EHR-OBSERVATION.m.v1\nmappings: [] # keep empty comment\n`,
      `grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata:\n  name: m\n  version: 1.0.0\nspec:\n  system: FHIR\n  version: R4\n  openEhrConfig:\n    archetype: openEHR-EHR-OBSERVATION.m.v1\nmappings:\n`,
      `grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata:\n  name: m\n  version: 1.0.0\nspec:\n  system: FHIR\n  version: R4\n  openEhrConfig:\n    archetype: openEHR-EHR-OBSERVATION.m.v1\n`,
    ]
  ) {
    const ef = parseEditableMappingFile(base, "m.yml");
    const added = upsertRule(ef, "/mappings", {
      name: "only",
      with: { fhir: "$resource.id", openehr: "$archetype/uid" },
    });
    assertEquals(added.changed, true);
    assertValidSchema(added.text);
    assert(added.file.ast.kind === "model");
    assertEquals(added.file.ast.spec.mappings.length, 1);
    if (base.includes("# keep empty comment")) {
      assert(added.text.includes("# keep empty comment"));
    }
  }
});

Deno.test("removeRule: removes first/middle/last/nested rules and keeps mappings: [] valid", () => {
  const f = parseEditableMappingFile(SAMPLE_MODEL, "sample.yml");

  // Remove nested child
  const r1 = removeRule(f, "/mappings/1/followedBy/mappings/0");
  assertEquals(r1.changed, true);
  assertValidSchema(r1.text);
  assert(r1.file.ast.kind === "model");
  assertEquals(r1.file.ast.spec.mappings[1].followedBy?.mappings, []);

  // Remove out-of-range index -> no-op
  const rNoop = removeRule(r1.file, "/mappings/99");
  assertEquals(rNoop.changed, false);
  assertEquals(rNoop.text, r1.text);

  // Remove rule 0 -> rule 1 becomes index 0, rule 1 bytes preserved
  const r2 = removeRule(r1.file, "/mappings/0");
  assertEquals(r2.changed, true);
  assertValidSchema(r2.text);
  assert(r2.file.ast.kind === "model" && r2.file.ast.spec.mappings.length === 1);
  assertEquals(r2.file.ast.spec.mappings[0].name, "second");
  assert(r2.text.includes("# Header license comment"));

  // Remove final remaining rule -> mappings: [] passes published and source-patched schemas
  const r3 = removeRule(r2.file, "/mappings/0");
  assertEquals(r3.changed, true);
  assertValidSchema(r3.text);
  assertEquals(validateMappingDocument("published", "model", parse(r3.text)), []);
  assert(r3.file.ast.kind === "model" && r3.file.ast.spec.mappings.length === 0);
});

Deno.test("upsertCondition: insert, in-place patch, singular<->plural mutual exclusion, array conditions", () => {
  const f = parseEditableMappingFile(SAMPLE_MODEL, "sample.yml");

  // Patch existing fhirCondition on rule 0: inline aligned comment on targetRoot survives!
  const c1 = upsertCondition(f, "/mappings/0", "fhir", {
    targetAttribute: "intent",
    criteria: "order",
  });
  assertEquals(c1.changed, true);
  assertValidSchema(c1.text);
  assert(c1.text.includes("# condition comment"));
  assert(c1.text.includes('targetRoot: "$resource"               # aligned comment'));
  assert(c1.text.includes('targetAttribute: "intent"'));
  assert(c1.text.includes('criteria: "order"'));

  // Insert openehrCondition on rule 0 (absent)
  const c2 = upsertCondition(c1.file, "/mappings/0", "openehr", {
    targetRoot: "$archetype",
    targetAttribute: "items[at0001]",
    operator: "not empty",
  });
  assertEquals(c2.changed, true);
  assertValidSchema(c2.text);
  assert(c2.file.ast.kind === "model");
  assertEquals(c2.file.ast.spec.mappings[0].openehrCondition, {
    targetRoot: "$archetype",
    targetAttributes: ["items[at0001]"],
    operator: "not empty",
  });

  // Switch openehrCondition from singular targetAttribute to plural targetAttributes + criterias (oneOf schema!)
  const c3 = upsertCondition(c2.file, "/mappings/0", "openehr", {
    targetAttributes: ["items[at0001]", "items[at0002]"],
    operator: "one of",
    criterias: ["a", "b"],
  });
  assertEquals(c3.changed, true);
  assertValidSchema(c3.text);
  assert(!c3.text.includes('targetAttribute: "items[at0001]"'));
  assert(c3.text.includes("targetAttributes:"));

  // Array of conditions
  const c4 = upsertCondition(c3.file, "/mappings/1", "fhir", [
    { targetRoot: "$resource", targetAttribute: "status", operator: "one of", criteria: "final" },
    { targetRoot: "$resource", targetAttribute: "code", operator: "not empty" },
  ]);
  assertEquals(c4.changed, true);
  assert(c4.file.ast.kind === "model");
  assert(Array.isArray(c4.file.ast.spec.mappings[1].fhirCondition));
  assertEquals((c4.file.ast.spec.mappings[1].fhirCondition as unknown[]).length, 2);
});

Deno.test("upsertRule mode appendToExtension handles add, append, and overwrite delta rules", () => {
  const extYaml = scaffoldMappingFile("extension", {
    name: "custom_ext.v1",
    version: "1.0.0",
    extends: "EVALUATION.problem_diagnosis.v1",
  });
  const f = parseEditableMappingFile(extYaml, "ext.yml");

  // add
  let res = upsertRule(f, "/mappings", {
    name: "addedRule",
    extension: "add",
    with: { fhir: "$resource.note", openehr: "$archetype/data[at0001]/items[at0069]" },
  }, { mode: "appendToExtension" });
  assertEquals(res.changed, true);
  assertValidSchema(res.text);

  // append (with appendTo + followedBy)
  res = upsertRule(res.file, "/mappings", {
    name: "appendedRule",
    extension: "append",
    appendTo: "problemDiagnose",
    followedBy: {
      mappings: [{
        name: "codingExt",
        with: { fhir: "extension", openehr: "$openehrRoot" },
      }],
    },
  }, { mode: "appendToExtension" });
  assertEquals(res.changed, true);
  assertValidSchema(res.text);

  // overwrite
  res = upsertRule(res.file, "/mappings", {
    name: "dateTime",
    extension: "overwrite",
    with: { fhir: "$resource.onsetDateTime", openehr: "$archetype/data[at0001]/items[at0077]" },
  }, { mode: "appendToExtension" });
  assertEquals(res.changed, true);
  assertValidSchema(res.text);

  // Upsert existing delta rule by name updates in place
  res = upsertRule(res.file, "/mappings", {
    name: "addedRule",
    extension: "add",
    unidirectional: "openehr->fhir",
  }, { mode: "appendToExtension" });
  assertEquals(res.changed, true);
  assertValidSchema(res.text);
  assert(res.file.ast.kind === "extension");
  assertEquals(res.file.ast.spec.mappings.length, 3);
  assertEquals(res.file.ast.spec.mappings[0].unidirectional, "openehr->fhir");
  assertEquals(res.file.ast.spec.mappings[0].with?.fhir, "$resource.note");
  assertEquals(res.file.ast.spec.mappings[1].extension, "append");
  assertEquals(res.file.ast.spec.mappings[1].appendTo, "problemDiagnose");
  assertEquals(res.file.ast.spec.mappings[2].extension, "overwrite");

  // Reject non-extension file or append without appendTo
  const modelFile = parseEditableMappingFile(
    scaffoldMappingFile("model", { name: "base" }),
    "base.yml",
  );
  assertThrows(
    () => upsertRule(modelFile, "/mappings", { name: "x" }, { mode: "appendToExtension" }),
    Error,
  );
  assertThrows(
    () =>
      upsertRule(res.file, "/mappings", { name: "badAppend", extension: "append" }, {
        mode: "appendToExtension",
      }),
    Error,
  );
});

Deno.test("scaffoldMappingFile generates canonical FHIRConnect/v1.0.0 YAML for all four kinds", () => {
  // 1. model
  const modelText = scaffoldMappingFile("model", {
    name: "OBSERVATION.vitals.v1",
    version: "1.2.3",
    archetype: "openEHR-EHR-OBSERVATION.vitals.v1",
    structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation",
    preprocessor: {
      fhirCondition: {
        targetRoot: "$resource",
        targetAttribute: "status",
        operator: "one of",
        criteria: "final",
      },
    },
  });
  const keysModel = Object.keys(parse(modelText) as Record<string, unknown>);
  assertEquals(keysModel, ["grammar", "type", "metadata", "spec", "preprocessor", "mappings"]);
  assertMatch(modelText, /^grammar: FHIRConnect\/v1\.0\.0/);
  assertValidSchema(modelText, "model");
  const parsedModel = parseEditableMappingFile(modelText, "vitals.yml");
  assertEquals([parsedModel.kind, parsedModel.name, parsedModel.version], [
    "model",
    "OBSERVATION.vitals.v1",
    "1.2.3",
  ]);

  // 2. extension
  const extText = scaffoldMappingFile("extension", {
    name: "my_ext.v1",
    extends: "OBSERVATION.vitals.v1",
  });
  assertEquals(Object.keys(parse(extText) as Record<string, unknown>), [
    "grammar",
    "type",
    "metadata",
    "spec",
    "mappings",
  ]);
  assertValidSchema(extText, "model");
  const parsedExt = parseEditableMappingFile(extText, "ext.yml");
  assertEquals(parsedExt.kind, "extension");
  assert(parsedExt.ast.kind === "extension");
  assertEquals(parsedExt.ast.spec.extends, "OBSERVATION.vitals.v1");

  // 3. operational (type: model without openEhrConfig)
  const opText = scaffoldMappingFile("operational", {
    name: "provenance",
    structureDefinition: "http://hl7.org/fhir/StructureDefinition/Provenance",
  });
  assertEquals(Object.keys(parse(opText) as Record<string, unknown>), [
    "grammar",
    "type",
    "metadata",
    "spec",
    "mappings",
  ]);
  assertValidSchema(opText, "model");
  const parsedOp = parseEditableMappingFile(opText, "op.yml");
  assertEquals(parsedOp.kind, "operational");

  // 4. context
  const ctxText = scaffoldMappingFile("context", {
    name: "my_context",
    version: "0.1.0",
    archetypes: ["COMPOSITION.encounter.v1", "OBSERVATION.vitals.v1"],
    extensions: ["my_ext.v1"],
    start: "COMPOSITION.encounter.v1",
  });
  assertEquals(Object.keys(parse(ctxText) as Record<string, unknown>), [
    "grammar",
    "type",
    "metadata",
    "spec",
    "context",
  ]);
  assertValidSchema(ctxText, "context");
  const parsedCtx = parseEditableMappingFile(ctxText, "ctx.yml");
  assertEquals(parsedCtx.kind, "context");
  assert(parsedCtx.ast.kind === "context");
  assertEquals(parsedCtx.ast.context.archetypes, [
    "COMPOSITION.encounter.v1",
    "OBSERVATION.vitals.v1",
  ]);
});

Deno.test("public fixtures round-trip with byte-for-byte comment/layout preservation, schema validity, and locate()", async () => {
  // 1. problem_diagnosis.v1.yml (triple blank lines, inline comments, nested followedBy)
  const pdText = await readFixture("lib/model/evaluation/org.openehr/problem_diagnosis.v1.yml");
  const pdFile = parseEditableMappingFile(pdText, "problem_diagnosis.v1.yml");
  const pdEdited = setRuleDirection(pdFile, "/mappings/3/followedBy/mappings/0", "openehr->fhir");
  assertEquals(pdEdited.changed, true);
  assertEquals(pdEdited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(pdEdited.text);
  // Triple blank lines before preprocessor & inline comments on other rules remain byte-for-byte identical
  assert(pdEdited.text.includes("StructureDefinition/Condition\n\n\n\npreprocessor:"));
  assert(pdEdited.text.includes("# reference to party_identified NOT SUPPORTED"));
  const pdLoc = pdEdited.file.locate?.("/mappings/3/followedBy/mappings/0/unidirectional");
  assert(pdLoc);
  assert(lineTextAt(pdEdited.text, pdLoc.line).includes("unidirectional: openehr->fhir"));

  // 2. blood-pressure.model.yml (copyright header, double spaces, aligned inline comments)
  const bpText = await readFixture("openfhir-core/blood_pressure/blood-pressure.model.yml");
  const bpFile = parseEditableMappingFile(bpText, "blood-pressure.model.yml");
  const bpEdited = upsertCondition(bpFile, "/mappings/1", "fhir", { criteria: "8462-4-alt" });
  assertEquals(bpEdited.changed, true);
  assertEquals(bpEdited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(bpEdited.text);
  // Exact single line diff only (diastolic criteria changed, everything else preserved byte-for-byte!)
  assertEquals(
    bpEdited.text,
    bpText.replace(
      '      targetAttribute: "code.coding.code" # Actual attribute to check for \'condition\'\n      operator: "one of"\n      criteria: "8462-4"',
      '      targetAttribute: "code.coding.code" # Actual attribute to check for \'condition\'\n      operator: "one of"\n      criteria: "8462-4-alt"',
    ),
  );

  // 3. KDS_structured_name (extension with overwrite + column-0 commented-out YAML)
  const snText = await readFixture(
    "lib/projects/org.highmed/KDS/person/KDS_structured_name.v1.person_name-structured_name.yml",
  );
  const snFile = parseEditableMappingFile(snText, "KDS_structured_name.yml");
  const snEdited = upsertRule(snFile, "/mappings", {
    name: "givenName",
    extension: "add",
    with: { fhir: "$resource.given", openehr: "$archetype/items[at0002]" },
  }, { mode: "appendToExtension" });
  assertEquals(snEdited.changed, true);
  assertEquals(snEdited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(snEdited.text);
  assert(snEdited.text.includes('#          fhirCondition:\n#            targetRoot: "$fhirRoot"'));
  const snLoc = snEdited.file.locate?.("/mappings/2/name");
  assert(snLoc);
  assert(lineTextAt(snEdited.text, snLoc.line).includes("givenName"));

  // 4. KDS_medication.yml (extension with add, overwrite, append + appendTo)
  const medText = await readFixture(
    "openfhir-core/kds/core/projects/org.highmed/KDS/medikationseintrag/KDS_medication.yml",
  );
  const medFile = parseEditableMappingFile(medText, "KDS_medication.yml");
  const medEdited = upsertRule(medFile, "/mappings/3/followedBy/mappings", {
    name: "extraSubRule",
    with: { fhir: "valueString", openehr: "items[at0143]" },
  });
  assertEquals(medEdited.changed, true);
  assertEquals(medEdited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(medEdited.text);
  assert(medEdited.text.includes("#because in kds template, at0132 is a string"));
  const medLoc = medEdited.file.locate?.("/mappings/3/followedBy/mappings/1/name");
  assert(medLoc);
  assert(lineTextAt(medEdited.text, medLoc.line).includes("extraSubRule"));

  // 5. KDS_problem_diagnose.yml (D31 `"extensionValue"#TODO` no-space comment!)
  const d31Text = await readFixture(
    "openfhir-core/kds/core/projects/org.highmed/KDS/diagnose/KDS_problem_diagnose.yml",
  );
  const d31File = parseEditableMappingFile(d31Text, "KDS_problem_diagnose.yml");
  // Edit a rule AFTER line 100 (e.g. rule 4 "dateTime" / mappings[4] or last rule mappings[6])
  const d31Edited = setRuleDirection(d31File, "/mappings/6", "openehr->fhir");
  assertEquals(d31Edited.changed, true);
  assertEquals(d31Edited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(d31Edited.text);
  // Untouched D31 line 100 survives byte-for-byte!
  assert(
    d31Edited.text.includes('- name: "extensionValue"#TODO Bugfix since Coding maps no display'),
  );
  assert(d31Edited.diagnostics.some((d) => d.code === "fc-yaml-comment-spacing"));

  // 6. nl_clinical_evidence.yml (reference.mappings)
  const nlText = await readFixture("openfhir-core/problemlist/nl_clinical_evidence.yml");
  const nlFile = parseEditableMappingFile(nlText, "nl_clinical_evidence.yml");
  const nlEdited = upsertRule(nlFile, "/mappings/1/followedBy/mappings/0/reference/mappings", {
    name: "extraRefChild",
    with: { fhir: "status", openehr: "$archetype/status" },
  });
  assertEquals(nlEdited.changed, true);
  assertEquals(nlEdited.diagnostics.filter((d) => d.severity === "error"), []);
  assertValidSchema(nlEdited.text);
  assert(nlEdited.text.includes("# NL Clinical Evidence extension"));
});

Deno.test("edge cases: extra fields, no-trailing-newline EOF, flow rules, dash-line keys, ParseOptions, errors", () => {
  // 1. Unknown extra fields on rule, with.*, and root survive byte-for-byte across edits
  const withExtras = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: extras
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
customRoot: keep-root-extra
mappings:
  - name: r0
    customRuleExtra: keep-rule-extra
    with:
      fhir: $resource.code
      customWithHint: keep-with-extra
`;
  const ef = parseEditableMappingFile(withExtras, "extras.yml");
  const efEdited = upsertRule(ef, "/mappings/0", {
    with: { fhir: "$resource.status" },
  }, { mode: "replace" });
  assertEquals(efEdited.changed, true);
  assert(efEdited.text.includes("customRoot: keep-root-extra"));
  assert(efEdited.text.includes("customRuleExtra: keep-rule-extra"));
  assert(efEdited.text.includes("customWithHint: keep-with-extra"));
  assert(efEdited.file.ast.kind === "model");
  assertEquals(efEdited.file.ast.spec.mappings[0].extra, {
    customRuleExtra: "keep-rule-extra",
    "with.customWithHint": "keep-with-extra",
  });

  // 2. Files with NO trailing newline at EOF
  const noNl = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: nonl
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
mappings:
  - name: r0
    with:
      fhir: $resource.code`;
  assert(!noNl.endsWith("\n"));
  const noNlFile = parseEditableMappingFile(noNl, "nonl.yml");
  const noNlAdd = upsertRule(noNlFile, "/mappings", {
    name: "r1",
    with: { fhir: "$resource.status" },
  });
  assertEquals(noNlAdd.changed, true);
  assertValidSchema(noNlAdd.text);
  assert(noNlAdd.file.ast.kind === "model");
  assertEquals(noNlAdd.file.ast.spec.mappings.map((m) => m.name), ["r0", "r1"]);

  const noNlDir = setRuleDirection(noNlFile, "/mappings/0", "openehr->fhir");
  assertEquals(noNlDir.changed, true);
  assertValidSchema(noNlDir.text);
  const noNlCleared = setRuleDirection(noNlDir.file, "/mappings/0", "both");
  assertEquals(noNlCleared.changed, true);
  assertValidSchema(noNlCleared.text);

  // 3. Flow-map rule and unidirectional on dash line
  const flowAndDash = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: flow
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
mappings:
  - { name: flowRule, unidirectional: "openehr->fhir", with: { fhir: "$resource.x" } }
  - unidirectional: fhir->openehr
    name: dashUni
    with:
      fhir: $resource.y
`;
  const fd = parseEditableMappingFile(flowAndDash, "flow.yml");
  const fd1 = setRuleDirection(fd, "/mappings/0", "both");
  assertEquals(fd1.changed, true);
  assertValidSchema(fd1.text);
  const fd2 = setRuleDirection(fd1.file, "/mappings/1", "both");
  assertEquals(fd2.changed, true);
  assertValidSchema(fd2.text);
  assert(fd2.file.ast.kind === "model");
  assertEquals(fd2.file.ast.spec.mappings[1].name, "dashUni");
  assertEquals(fd2.file.ast.spec.mappings[1].unidirectional, undefined);

  // 4. ParseOptions are preserved across edits
  const strictCase = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: strictcase
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
mappings:
  - name: a
    unidirectional: openEHR->fhir
    with: { fhir: $resource.id }
`;
  const scFile = parseEditableMappingFile(strictCase, "sc.yml", { keywordCase: "exact" });
  const scEdited = upsertRule(scFile, "/mappings", { name: "b", with: { fhir: "$resource.code" } });
  assert(
    scEdited.diagnostics.some((d) => d.severity === "error" && d.code === "fc-model-keyword-case"),
  );

  // 5. Error handling for invalid paths / missing doc
  assertThrows(() => removeRule(fd, "/mappings"), Error);
  assertThrows(() => setRuleDirection(fd, "/mappings/99", "openehr->fhir"), Error);
  assertThrows(
    () =>
      upsertCondition(fd, "/mappings/99", "fhir", {
        targetRoot: "$resource",
        operator: "not empty",
      }),
    Error,
  );
  assertThrows(
    () => upsertRule(fd, "/mappings", { name: "x" }, { mode: "replace", index: 99 }),
    Error,
  );
  assertThrows(
    () => upsertRule(fd, "/mappings", { name: "x" }, { mode: "insert", index: 99 }),
    Error,
  );
  const withoutDoc = parseMappingFile("plain.yml", flowAndDash).file!;
  assertThrows(
    () => setRuleDirection(withoutDoc as EditableMappingFile, "/mappings/0", "both"),
    Error,
  );
});
