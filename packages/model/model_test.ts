import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { checkMappingSet, type Diagnostic, type MappingFile, parseMappingFile } from "./mod.ts";

const corpusRoot = new URL("../../fixtures/mappings/", import.meta.url);
const expected = JSON.parse(await Deno.readTextFile(new URL("expected.json", corpusRoot)));

async function readCorpus(name: "lib" | "openfhir-core") {
  const out: { rel: string; text: string }[] = [];
  const walk = async (dir: URL, prefix: string) => {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory) await walk(new URL(e.name + "/", dir), `${prefix}${e.name}/`);
      else if (/\.ya?ml$/.test(e.name)) {
        out.push({ rel: prefix + e.name, text: await Deno.readTextFile(new URL(e.name, dir)) });
      }
    }
  };
  await walk(new URL(`${name}/`, corpusRoot), "");
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
const errors = (ds: Diagnostic[]) => ds.filter((d) => d.severity === "error");
const codes = (ds: Diagnostic[]) => ds.map((d) => d.code);

const HEAD = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: m
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-OBSERVATION.x.v1
  fhirConfig:
    structureDefinition: http://hl7.org/fhir/StructureDefinition/Observation
`;

Deno.test("mapping-lib: every file with a document loads in source-patched (128 of 128)", async () => {
  const files = await readCorpus("lib");
  assertEquals(files.length, 129);
  let loaded = 0;
  const kinds: Record<string, number> = {};
  const empty: string[] = [];
  for (const f of files) {
    const r = parseMappingFile(f.rel, f.text);
    if (codes(r.diagnostics).includes("fc-model-empty-document")) {
      empty.push(f.rel);
      continue;
    }
    assertEquals(errors(r.diagnostics), [], f.rel);
    assert(r.file, f.rel);
    loaded++;
    kinds[r.file.kind] = (kinds[r.file.kind] ?? 0) + 1;
  }
  assertEquals(loaded, 128);
  assertEquals(empty, expected.ferroBridgeLintNames.emptyDocument);
  assertEquals(kinds, { model: 61, extension: 49, context: 18 });
});

Deno.test("openFHIR core test mappings: 281 of 281 load in source-patched", async () => {
  const files = await readCorpus("openfhir-core");
  assertEquals(files.length, 281);
  for (const f of files) {
    const r = parseMappingFile(f.rel, f.text);
    assertEquals(errors(r.diagnostics), [], f.rel);
    assert(r.file, f.rel);
  }
});

Deno.test("published profile: the exact pinned set of 27 lib files is schema-invalid", async () => {
  const invalid: string[] = [];
  for (const f of await readCorpus("lib")) {
    const r = parseMappingFile(f.rel, f.text, { schema: "published" });
    if (codes(r.diagnostics).includes("fc-schema-violation")) invalid.push(f.rel);
  }
  assertEquals(invalid.length, 27);
  assertEquals(invalid.sort(), expected.libPublishedSchemaInvalid);
});

Deno.test("published profile: pinned openFHIR core invalid set (56 of 281)", async () => {
  const invalid: string[] = [];
  for (const f of await readCorpus("openfhir-core")) {
    const r = parseMappingFile(f.rel, f.text, { schema: "published" });
    if (codes(r.diagnostics).includes("fc-schema-violation")) invalid.push(f.rel);
  }
  assertEquals(invalid.length, 56);
  assertEquals(invalid.sort(), expected.openfhirCorePublishedSchemaInvalid);
});

Deno.test("set checks over the lib: duplicate names, dangling refs, unregistered mappingCodes", async () => {
  const files: MappingFile[] = [];
  for (const f of await readCorpus("lib")) {
    const r = parseMappingFile(f.rel, f.text);
    if (r.file) files.push(r.file);
  }
  assertEquals(files.length, 128);
  const ds = checkMappingSet(files, { knownMappingCodes: new Set(expected.knownMappingCodes) });
  const rel = (p: string) => p;
  assertEquals(
    ds.filter((d) => d.code === "fc-model-duplicate-name").map((d) =>
      `${rel(d.file!)}|${JSON.parse(d.message.split(" ")[1])}`
    ).sort(),
    expected.libDuplicateNames,
  );
  assertEquals(
    [...new Set(ds.filter((d) => d.code === "fc-model-dangling-ref").map((d) => d.message))].sort(),
    expected.libDanglingRefs,
  );
  assertEquals(
    [...new Set(ds.filter((d) => d.code === "fc-model-unknown-mapping-code").map((d) => d.message))]
      .sort(),
    expected.libUnknownMappingCodes,
  );
  // The names the FerroBRIDGE linter also flags (names only) are among ours.
  const all = ds.map((d) => d.message).join("\n");
  for (const n of Object.values(expected.ferroBridgeLintNames.danglingRef) as string[]) {
    assert(all.includes(`"${n}"`), n);
  }
  assert(all.includes(`"${expected.ferroBridgeLintNames.duplicateName[0]}"`));
  assert(all.includes(`"${expected.ferroBridgeLintNames.unknownMappingCode[0]}"`));
  // lenient resolution downgrades duplicates (D03)
  const lenient = checkMappingSet(files, { resolution: "lenient" }).filter((d) =>
    d.code === "fc-model-duplicate-name"
  );
  assert(
    lenient.length > 0 && lenient.every((d) => d.severity === "warning" && d.divergence === "D03"),
  );
});

Deno.test("AST: all four kinds, normalised keys, positions", () => {
  const model = parseMappingFile(
    "m.yml",
    HEAD + `
preprocessor:
  hierarchy:
    with: { fhir: a, openehr: b }
  fhirCondition:
    targetRoot: $resource
    targetAttribute: code
    operator: one of
    criteria: http://x
mappings:
  - name: a
    with:
      fhir: $resource.code
      openehr: $archetype/data
      type: CODING
    fhirCondition:
      targetRoot: $resource
      targetAttribute: status
      operator: one of
      criterias: [a, b]
    openehrCondition:
      targetRoot: $archetype
      targetAttributes: [x, y]
      operator: not empty
    mappingCode: someFn(a, b)
    link: { meaning: Part, type: partOf }
    participationsFunction: performer
    slotContext: sub.context
    unidirectional: fhir->openehr
    manual:
      - name: m1
        conceptmap: http://url
        openehr:
          - path: p
            value: v
    followedBy:
      mappings:
        - name: b
          with: { fhir: $fhirRoot.x, openehr: $openehrRoot/y }
    reference:
      resourceType: Patient
      mappings:
        - name: c
          with: { fhir: $reference, openehr: $openehrRoot/z }
`,
  );
  assertEquals(errors(model.diagnostics), []);
  const f = model.file!;
  assertEquals([f.kind, f.name, f.version], ["model", "m", "1.0.0"]);
  assert(f.ast.kind === "model");
  const r = f.ast.spec.mappings[0];
  assertEquals(r.with, { fhir: "$resource.code", openehr: "$archetype/data", type: "CODING" });
  assertEquals(r.fhirCondition, {
    targetRoot: "$resource",
    targetAttributes: ["status"],
    operator: "one of",
    criterias: ["a", "b"],
  });
  assertEquals(r.openehrCondition, {
    targetRoot: "$archetype",
    targetAttributes: ["x", "y"],
    operator: "not empty",
  });
  assertEquals([r.mappingCode, r.participationsFunction, r.slotContext, r.unidirectional], [
    "someFn(a, b)",
    "performer",
    "sub.context",
    "fhir->openehr",
  ]);
  assertEquals(r.link, { meaning: "Part", type: "partOf" });
  assertEquals(r.followedBy!.mappings[0].name, "b");
  assertEquals((r.reference as { resourceType: string; mappings: unknown[] }).mappings.length, 1);
  assertEquals((r.manual as { conceptmap: string }[])[0].conceptmap, "http://url");
  assertEquals(f.ast.preprocessor!.hierarchy, { with: { fhir: "a", openehr: "b" } });
  assertEquals(f.ast.preprocessor!.fhirCondition, {
    targetRoot: "$resource",
    targetAttribute: "code",
    operator: "one of",
    criteria: "http://x",
  });
  assertEquals(f.ast.spec.openEhrConfig!.archetype, "openEHR-EHR-OBSERVATION.x.v1");
  assertEquals(f.ast.spec.system, "FHIR");
  assertEquals([r.line, r.column], [23, 5]);
  assertEquals(f.locate!("/mappings/0/with/fhir"), { line: 25, column: 13 });

  const ext = parseMappingFile(
    "e.yml",
    `grammar: FHIRConnect/v1.0.0
type: extension
metadata: { name: e, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  extends: m
mappings:
  - name: x
    extension: append
    appendTo: a
    with: { fhir: $resource.id, openehr: $archetype/uid }
`,
  );
  assertEquals(errors(ext.diagnostics), []);
  assert(ext.file!.ast.kind === "extension" && ext.file!.ast.spec.extends === "m");
  assertEquals(ext.file!.ast.spec.mappings[0].extension, "append");
  assertEquals(ext.file!.ast.spec.mappings[0].appendTo, "a");

  const ctx = parseMappingFile(
    "c.yml",
    `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: c, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  scope: sub
  profile: { url: http://p, version: 1.0.0 }
  template: { id: T }
  archetypes: [COMPOSITION.a.v1]
  extensions: [e]
  contexts: [sub.context]
  operational: [provenance]
  start: COMPOSITION.a.v1
`,
  );
  assertEquals(errors(ctx.diagnostics), []);
  assert(ctx.file!.ast.kind === "context");
  assertEquals(ctx.file!.ast.context.contexts, ["sub.context"]);
  assertEquals(ctx.file!.ast.context.operational, ["provenance"]);

  // operational: a model without openEhrConfig (spec: operational mappings)
  const op = parseMappingFile(
    "o.yml",
    `grammar: FHIRConnect/v0.0.1
type: model
metadata: { name: provenance, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  fhirConfig:
    structureDefinition: http://hl7.org/fhir/StructureDefinition/Provenance
  unidirectional: openehr->fhir
mappings:
  - name: activity
    with: { fhir: $resource.activity.coding }
    manual:
      - name: activityCoding
        fhir:
          - path: code
            value: Derivation
`,
  );
  assertEquals(errors(op.diagnostics), []);
  assertEquals(op.file!.kind, "operational");
  assert(
    op.file!.ast.kind === "operational" && op.file!.ast.spec.unidirectional === "openehr->fhir",
  );
});

Deno.test("fatal problems give diagnostics with line/column and no file", () => {
  const syn = parseMappingFile(
    "bad.yml",
    "grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata: [unclosed\n",
  );
  assertEquals(syn.file, undefined);
  assertEquals(syn.diagnostics[0].code, "fc-yaml-syntax");
  assert(syn.diagnostics[0].line! >= 3);
  assertEquals(
    parseMappingFile("e.yml", "# only a comment\n").diagnostics[0].code,
    "fc-model-empty-document",
  );
  assertEquals(
    parseMappingFile("l.yml", "- a\n- b\n").diagnostics[0].code,
    "fc-model-not-a-mapping",
  );
  assertEquals(
    parseMappingFile("g.yml", "type: model\n").diagnostics[0].code,
    "fc-model-missing-grammar",
  );
  const t = parseMappingFile("t.yml", "grammar: FHIRConnect/v1.0.0\ntype: weird\n");
  assertEquals([t.file, t.diagnostics[0].code, t.diagnostics[0].line], [
    undefined,
    "fc-model-unknown-type",
    2,
  ]);
  assertEquals(
    parseMappingFile(
      "m.yml",
      "grammar: FHIRConnect/v1.0.0\ntype: model\nmetadata: {name: a, version: '1'}\nspec: {system: FHIR, version: R4}\n---\nx: 1\n",
    ).diagnostics.map((d) => d.code),
    ["fc-yaml-multi-document"],
  );
});

Deno.test("schema diagnostics carry line/column and name the pinned schema (D21)", () => {
  const r = parseMappingFile("s.yml", HEAD + `mappings:\n  - name: a\n    mappingCode: f\n`, {
    schema: "published",
  });
  const d = r.diagnostics.find((x) => x.code === "fc-schema-violation")!;
  assertEquals([d.severity, d.yamlPath, d.line, d.column], [
    "error",
    "/mappings/0/mappingCode",
    15,
    5,
  ]);
  assert(d.message.includes("published@5046a6d"), d.message);
  assertEquals(d.file, "s.yml");
});

Deno.test("D01: schema profiles published / source-patched / strict", () => {
  const text = HEAD + `mappings:\n  - name: a\n    mappingCode: f\nextraRoot: 1\n`;
  assertEquals(codes(parseMappingFile("a.yml", text, { schema: "published" }).diagnostics), [
    "fc-schema-violation",
  ]);
  assertEquals(parseMappingFile("a.yml", text, { schema: "source-patched" }).diagnostics, []);
  const strict = parseMappingFile("a.yml", text, { schema: "strict" });
  assertEquals(strict.diagnostics.map((d) => d.yamlPath), ["/extraRoot"]);
  assert(strict.file, "the AST is still returned");
});

Deno.test("D02: keyword case is insensitive by default (warning, normalised) or exact (error)", () => {
  const text = HEAD + `mappings:
  - name: a
    unidirectional: openEHR->fhir
    with: { fhir: $resource.id, openehr: $openEHRRoot/x }
`;
  const lax = parseMappingFile("a.yml", text);
  assertEquals(lax.diagnostics.map((d) => [d.severity, d.code, d.divergence]), [
    ["warning", "fc-model-keyword-case", "D02"],
    ["warning", "fc-model-keyword-case", "D02"],
  ]);
  assert(lax.file!.ast.kind === "model");
  const rule = lax.file!.ast.spec.mappings[0];
  assertEquals([rule.unidirectional, rule.with!.openehr], ["openehr->fhir", "$openehrRoot/x"]);
  const exact = parseMappingFile("a.yml", text, { keywordCase: "exact" });
  assertEquals(exact.diagnostics.map((d) => d.severity), ["error", "error"]);
  assertEquals(
    errors(
      parseMappingFile("a.yml", HEAD + "mappings:\n  - name: a\n    unidirectional: sideways\n")
        .diagnostics,
    ).map((d) => d.code),
    ["fc-model-bad-unidirectional"],
  );
});

Deno.test("D04: singular condition keys are normalised, or rejected when disabled", () => {
  const text = HEAD + `mappings:
  - name: a
    fhirCondition: { targetRoot: $resource, targetAttribute: code, operator: one of, criteria: x }
`;
  const on = parseMappingFile("a.yml", text);
  assertEquals(on.diagnostics, []);
  assert(on.file!.ast.kind === "model");
  assertEquals(on.file!.ast.spec.mappings[0].fhirCondition, {
    targetRoot: "$resource",
    targetAttributes: ["code"],
    operator: "one of",
    criterias: ["x"],
  });
  const off = parseMappingFile("a.yml", text, { acceptSingularConditionKeys: false });
  assertEquals(off.diagnostics.map((d) => [d.code, d.divergence, d.line]), [
    ["fc-model-singular-condition-key", "D04", 15],
    ["fc-model-singular-condition-key", "D04", 15],
  ]);
  const plural = HEAD +
    `mappings:\n  - name: a\n    fhirCondition: { targetRoot: $resource, targetAttributes: [code, id], operator: one of, criterias: [x] }\n`;
  assertEquals(
    parseMappingFile("a.yml", plural, { acceptSingularConditionKeys: false }).diagnostics,
    [],
  );
});

Deno.test("D05: root-level unidirectional is rejected unless enabled", () => {
  const text = HEAD + `unidirectional: fhir->openehr\nmappings: []\n`;
  const spec = parseMappingFile("a.yml", text);
  assertEquals(spec.diagnostics.map((d) => [d.code, d.divergence, d.line]), [[
    "fc-model-root-unidirectional",
    "D05",
    13,
  ]]);
  const on = parseMappingFile("a.yml", text, { acceptRootUnidirectional: true });
  assertEquals(on.diagnostics, []);
  assert(on.file!.ast.kind === "model");
  assertEquals(on.file!.ast.spec.unidirectional, "fhir->openehr");
});

Deno.test("D26: legacy keys are rejected; fhirConfig/openEhrConfig/type NONE stay valid", () => {
  const legacy = HEAD +
    `alwaysBundled: true\nmappings:\n  - name: a\n    format: x\n    type: NONE\n`;
  const r = parseMappingFile("a.yml", legacy, { schema: "published" });
  assertEquals(
    r.diagnostics.filter((d) => d.code === "fc-model-legacy-syntax").map((
      d,
    ) => [d.yamlPath, d.divergence]),
    [
      ["/alwaysBundled", "D26"],
      ["/mappings/0/format", "D26"],
    ],
  );
  // the legacy diagnostic is separate from schema output, and NONE/config blocks are fine
  assert(
    !r.diagnostics.some((d) => d.yamlPath?.includes("/type") || d.yamlPath?.includes("Config")),
  );
  const off = parseMappingFile("a.yml", legacy, { rejectLegacySyntax: false });
  assert(!codes(off.diagnostics).includes("fc-model-legacy-syntax"));
});

Deno.test("D31: `value#comment` is tolerated with a warning, or an error when disabled", () => {
  const text = HEAD + `mappings:\n  - name: "a"#todo\n    with: { fhir: $resource.id }\n`;
  const on = parseMappingFile("a.yml", text);
  assertEquals(on.diagnostics.map((d) => [d.severity, d.code, d.divergence, d.line]), [[
    "warning",
    "fc-yaml-comment-spacing",
    "D31",
    14,
  ]]);
  assertEquals(on.file!.source.text, text, "source text is kept verbatim");
  const off = parseMappingFile("a.yml", text, { tolerantComments: false });
  assertEquals([off.file, off.diagnostics[0].code], [undefined, "fc-yaml-syntax"]);
});

Deno.test("rule checks and set checks on small inputs", () => {
  const dup = parseMappingFile("a.yml", HEAD + `mappings:\n  - name: a\n  - name: a\n`);
  assertEquals(dup.diagnostics.map((d) => [d.code, d.severity, d.line]), [[
    "fc-model-duplicate-rule-name",
    "warning",
    15,
  ]]);
  assertNotEquals(dup.file, undefined);
  const mk = (name: string, extra = "") =>
    parseMappingFile(`${name}.yml`, HEAD.replace("name: m", `name: ${name}`) + extra).file!;
  const a = mk(
    "a",
    "mappings:\n  - name: r\n    slotArchetype: missing.v1\n    mappingCode: nope(1)\n",
  );
  const ds = checkMappingSet([a, mk("a")], { knownMappingCodes: new Set(["known"]) });
  assertEquals(codes(ds).sort(), [
    "fc-model-dangling-ref",
    "fc-model-duplicate-name",
    "fc-model-duplicate-name",
    "fc-model-unknown-mapping-code",
  ]);
  const dangling = ds.find((d) => d.code === "fc-model-dangling-ref")!;
  assertEquals([dangling.file, dangling.yamlPath, dangling.line], [
    "a.yml",
    "/mappings/0/slotArchetype",
    15,
  ]);
});
