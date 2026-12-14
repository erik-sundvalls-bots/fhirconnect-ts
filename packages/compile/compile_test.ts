import { assert, assertEquals } from "@std/assert";
import { parseMappingFile } from "@fhirconnect/model";
import type { MappingFile } from "@fhirconnect/model";
import type { OpenEhrTemplateIndex, TemplateNode } from "@fhirconnect/openehr";
import { compile } from "./mod.ts";
import { combos, coverage, mappingFiles } from "./corpus.ts";
import { indexOptXml, pathMatches } from "@fhirconnect/openehr";

// ---------- oracle corpus -------------------------------------------------------------------

const expected = JSON.parse(
  await Deno.readTextFile(new URL("../../fixtures/compile-coverage.json", import.meta.url)),
);

Deno.test("every oracle (context, OPT) combination compiles or fails with the pinned error", async () => {
  const cs = await combos();
  assertEquals(cs.length, 36);
  const got = [];
  for (const c of cs) got.push(await coverage(c, compile as never));
  assertEquals(got.length, 36);
  // D111–D114 fixture-patches cleared the last D37 compile aborts (person/pseudo/lab).
  assertEquals(got.filter((g) => g.compiled).length, 36);
  assertEquals(got.reduce((n, g) => n + g.rules, 0), 3487);
  const sum = got.reduce((a, g) => ({
    node: a.node + g.paths.node,
    attribute: a.attribute + g.paths.attribute,
    "name-mismatch": a["name-mismatch"] + g.paths["name-mismatch"],
    none: a.none + g.paths.none,
  }), { node: 0, attribute: 0, "name-mismatch": 0, none: 0 });
  assertEquals(sum, { node: 1990, attribute: 355, "name-mismatch": 5, none: 793 });
  assertEquals(got.filter((g) => !g.compiled), []);
  // exact per-context snapshot (rules, diagnostics by code, path resolution counts)
  assertEquals(got, expected);
});

Deno.test("every openEHR path that does not resolve has a typed diagnostic", async () => {
  for (const c of await combos()) {
    const g = await coverage(c, compile as never);
    if (!g.compiled) continue;
    const typed = (g.diagnostics["warning fc-compile-openehr-path-unresolved"] ?? 0) +
      (g.diagnostics["warning fc-compile-openehr-path-malformed"] ?? 0);
    assertEquals(
      typed,
      g.paths.none,
      `${g.corpus}/${g.context}: unresolved paths without a diagnostic`,
    );
  }
});

Deno.test("program is immutable, structured-clone-safe and JSON-serialisable", async () => {
  const c = (await combos()).find((x) =>
    x.contextPath.includes("KDS_Vitalstatus") && x.corpus === "core"
  )!;
  const { load } = await import("./corpus.ts");
  const l = await load(c);
  const r = compile({ files: l.files }, l.contextName, l.index, { resolution: "first-wins" });
  const p = r.program!;
  assert(Object.isFrozen(p) && Object.isFrozen(p.rules) && Object.isFrozen(p.rules[0]));
  assertEquals([p.templateId, p.contextName, p.fhirVersion], [
    "KDS_Vitalstatus",
    l.contextName,
    "R4",
  ]);
  assertEquals(structuredClone(JSON.parse(JSON.stringify(p.toJSON()))), p.toJSON());
  assertEquals((p.toJSON() as { rules: unknown[] }).rules.length, p.rules.length);
  for (const rule of p.rules) {
    assert(rule.id && rule.origin.file && rule.origin.yamlPath.startsWith("/"), rule.id);
  }
  // deterministic
  const again = compile({ files: l.files }, l.contextName, l.index, { resolution: "first-wins" })
    .program!;
  assertEquals(JSON.stringify(again.toJSON()), JSON.stringify(p.toJSON()));
});

// ---------- synthetic units -----------------------------------------------------------------

function fakeIndex(paths: Record<string, string | undefined>): OpenEhrTemplateIndex {
  const nodes = new Map<string, TemplateNode>();
  for (const [path, nodeId] of Object.entries(paths)) {
    nodes.set(path, { path, rmType: "X", nodeId, occurrences: { min: 0, max: 1 } });
  }
  return {
    templateId: "T",
    nodes,
    resolve: (p, axis = "child") => [...nodes.values()].filter((n) => pathMatches(p, n.path, axis)),
  };
}
const A = "openEHR-EHR-OBSERVATION.a.v1";
const ROOT = `/content[${A}]`;
const idx = () =>
  fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [ROOT]: A,
    [`${ROOT}/data[at0001]`]: "at0001",
    [`${ROOT}/data[at0001]/items[at0002]`]: "at0002",
  });

const model = (name: string, body: string, arch = A, extra = "") =>
  `grammar: FHIRConnect/v1.0.0
type: model
metadata: { name: ${name}, version: 1.0.0 }
spec:
  system: FHIR
  version: R4
  openEhrConfig: { archetype: ${arch} }
  fhirConfig: { structureDefinition: "http://hl7.org/fhir/StructureDefinition/Observation" }
${extra}mappings:
${body}`;
const ext = (name: string, extends_: string, body: string) =>
  `grammar: FHIRConnect/v1.0.0
type: extension
metadata: { name: ${name}, version: 1.0.0 }
spec: { system: FHIR, version: R4, extends: ${extends_} }
mappings:
${body}`;
const ctx = (name: string, extra: string) =>
  `grammar: FHIRConnect/v1.0.0
type: context
metadata: { name: ${name}, version: 1.0.0 }
spec: { system: FHIR, version: R4 }
context:
  profile: { url: http://p }
  template: { id: T }
${extra}`;
const load = (files: Record<string, string>): MappingFile[] =>
  Object.entries(files).map(([p, t]) => {
    const r = parseMappingFile(p, t);
    assertEquals(r.diagnostics.filter((d) => d.severity === "error"), [], p);
    return r.file!;
  });

const BASE = `  - name: r1
    with: { fhir: "$resource.code", openehr: "$archetype/data[at0001]/items[at0002]" }
  - name: r2
    with: { fhir: "$resource.status", openehr: "$archetype/data[at0001]" }
    followedBy:
      mappings:
        - name: kid
          with: { fhir: "$fhirRoot.x", openehr: "$openehrRoot/items[at0002]" }
`;

Deno.test("paths: $archetype/$openehrRoot/$fhirRoot substitution, node vs RM attribute vs unresolved", () => {
  const files = load({
    "m.yml": model(
      "M",
      BASE + `  - name: attr
    with: { fhir: "$resource.value", openehr: "$archetype/data[at0001]/items[at0002]/value/magnitude" }
  - name: gone
    with: { fhir: "$resource.note", openehr: "$archetype/data[at0099]" }
`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  const r = compile({ files }, "C", idx());
  assertEquals(r.diagnostics.filter((d) => d.severity === "error"), []);
  const byName = Object.fromEntries(r.program!.rules.map((x) => [x.name as string, x]));
  assertEquals(byName.r1.openehrPath, `${ROOT}/data[at0001]/items[at0002]`);
  assertEquals(byName.r1.fhirPath, "Observation.code");
  assertEquals(byName.kid.openehrPath, `${ROOT}/data[at0001]/items[at0002]`);
  assertEquals(byName.kid.fhirPath, "Observation.status.x");
  assertEquals(byName.kid.parent, byName.r2.id);
  assertEquals(
    (byName.attr.openehrResolution as { kind: string; remainder: string }).remainder,
    "value/magnitude",
  );
  assertEquals((byName.attr.openehrResolution as { kind: string }).kind, "attribute");
  assertEquals((byName.gone.openehrResolution as { kind: string }).kind, "none");
  const d = r.diagnostics.find((x) => x.code === "fc-compile-openehr-path-unresolved")!;
  assertEquals([d.severity, d.mapping, d.yamlPath, d.file], [
    "warning",
    "gone",
    "/mappings/3/with/openehr",
    "m.yml",
  ]);
  assert(d.line! > 0);
});

Deno.test("extensions: add, append (dotted), overwrite (nested), declaration vs name order (D06)", () => {
  const files = load({
    "m.yml": model("M", BASE),
    "e1.yml": ext(
      "Zed",
      "M",
      `  - name: added1
    extension: add
    with: { fhir: "$resource.id", openehr: "$archetype/data[at0001]" }
  - name: appended1
    extension: append
    appendTo: r2.kid
    followedBy:
      mappings:
        - name: deep
          with: { fhir: "$fhirRoot.y", openehr: "$openehrRoot" }
`,
    ),
    "e2.yml": ext(
      "Alpha",
      "M",
      `  - name: added2
    extension: add
    with: { fhir: "$resource.id", openehr: "$archetype/data[at0001]" }
  - name: kid
    extension: overwrite
    with: { fhir: "$fhirRoot.z", openehr: "$openehrRoot/items[at0002]" }
`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  extensions: [Zed, Alpha]\n  start: M\n`),
  });
  const run = (o: "declaration" | "name") =>
    compile({ files }, "C", idx(), { extensionOrder: o }).program!.rules.map((x) =>
      `${x.name}|${x.fhirPath}|${(x.origin as { file: string }).file}`
    );
  const decl = run("declaration");
  assertEquals(
    decl,
    [
      "r1|Observation.code|m.yml",
      "r2|Observation.status|m.yml",
      "kid|Observation.status.z|e2.yml", // overwritten in place, keeps its position
      "added1|Observation.id|e1.yml",
      "added2|Observation.id|e2.yml",
    ].filter((x) => !x.startsWith("deep")),
  );
  const byName = run("name");
  assertEquals(byName.filter((x) => x.startsWith("added")).map((x) => x.split("|")[0]), [
    "added2",
    "added1",
  ]);
  assert(
    !decl.some((x) => x.startsWith("deep")),
    "an overwrite replaces the whole rule including earlier appends",
  );
  // missing target
  const bad = load({
    "m.yml": model("M", BASE),
    "e.yml": ext(
      "E",
      "M",
      `  - name: nope\n    extension: overwrite\n    with: { fhir: "$resource.id" }\n`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  extensions: [E]\n  start: M\n`),
  });
  const r = compile({ files: bad }, "C", idx());
  assertEquals(r.program, undefined);
  assertEquals(r.diagnostics.map((d) => d.code), ["fc-compile-extension-target-missing"]);
});

Deno.test("registry: duplicate names are an error (strict) or nearest-folder (first-wins), D03", () => {
  const files = load({
    "x/m.yml": model("M", BASE),
    "y/m.yml": model("M", BASE + `  - name: only_y\n    with: { fhir: "$resource.id" }\n`),
    "y/c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  const strict = compile({ files }, "C", idx());
  assertEquals([strict.program, strict.diagnostics.map((d) => [d.code, d.divergence])], [
    undefined,
    [["fc-compile-ambiguous-name", "D03"], ["fc-compile-ambiguous-name", "D03"]],
  ]);
  const lax = compile({ files }, "C", idx(), { resolution: "first-wins" });
  assert(lax.program!.rules.some((x) => x.name === "only_y"), "nearest folder (y/) wins");
  assertEquals(lax.diagnostics.filter((d) => d.severity === "error"), []);
  assertEquals(
    compile({ files }, "nope", idx()).diagnostics[0].code,
    "fc-compile-context-not-found",
  );
});

Deno.test("slotArchetype descends into the slot; direction filter value is carried", () => {
  const CHILD = "openEHR-EHR-CLUSTER.k.v1";
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [ROOT]: A,
    [`${ROOT}/data[at0001]`]: "at0001",
    [`${ROOT}/data[at0001]/items[${CHILD}]`]: CHILD,
    [`${ROOT}/data[at0001]/items[${CHILD}]/items[at0005]`]: "at0005",
  });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: slot
    unidirectional: openehr->fhir
    with: { fhir: "$resource.component", openehr: "$archetype/data[at0001]/items[${CHILD}]" }
    slotArchetype: K
`,
    ),
    "k.yml": model(
      "K",
      `  - name: leaf\n    with: { fhir: "$resource.value", openehr: "$archetype/items[at0005]" }\n`,
      CHILD,
    ),
    "c.yml": ctx("C", `  archetypes: [M, K]\n  start: M\n`),
  });
  const r = compile({ files }, "C", index);
  assertEquals(r.diagnostics.filter((d) => d.severity === "error"), []);
  const leaf = r.program!.rules.find((x) => x.name === "leaf")!;
  assertEquals([leaf.openehrPath, leaf.fhirPath, leaf.parent], [
    `${ROOT}/data[at0001]/items[${CHILD}]/items[at0005]`,
    "Observation.component.value",
    r.program!.rules[0].id,
  ]);
  assertEquals(r.program!.rules[0].direction, "openehr->fhir");
  assertEquals(leaf.direction, "openehr->fhir");
});

Deno.test("context cycles are errors (openFHIR slotcontext_cyclic)", async () => {
  const all = await mappingFiles("fixtures/mappings/openfhir-core/slotcontext_cyclic");
  assertEquals(all.map((f) => f.name).sort(), [
    "COMPOSITION.health_summary.v1",
    "SECTION.adhoc.v1",
    "a.context",
    "b.context",
    "root.context",
  ]);
  const optEntry = JSON.parse(
    await Deno.readTextFile(new URL("../../fixtures/opt/manifest.json", import.meta.url)),
  )
    .find((m: { sources: { path: string }[] }) =>
      m.sources.some((s) => s.path.endsWith("International Patient Summary.opt"))
    );
  const stream = (await Deno.open(new URL(`../../fixtures/opt/${optEntry.file}`, import.meta.url)))
    .readable.pipeThrough(new DecompressionStream("gzip"));
  const index = indexOptXml(await new Response(stream).text());
  const r = compile({ files: all }, "root.context", index);
  assertEquals(r.program, undefined);
  const cyc = r.diagnostics.filter((d) => d.code === "fc-compile-slot-cycle");
  assert(cyc.length >= 1 && cyc.every((d) => d.severity === "error"));
  assert(
    cyc[0].message.includes("a.context") && cyc[0].message.includes("b.context"),
    cyc[0].message,
  );
});

Deno.test("extensions of the context resolve nearest-folder like models do (D03), also inside slots", () => {
  const files = load({
    "x/e.yml": ext("E", "Other", `  - name: wrong\n    with: { fhir: "$resource.id" }\n`),
    "y/e.yml": ext(
      "E",
      "M",
      `  - name: right\n    extension: add\n    with: { fhir: "$resource.id", openehr: "$archetype/data[at0001]" }\n`,
    ),
    "y/m.yml": model("M", BASE),
    "y/c.yml": ctx("C", `  archetypes: [M]\n  extensions: [E]\n  start: M\n`),
  });
  const r = compile({ files }, "C", idx(), { resolution: "first-wins" });
  assert(r.program!.rules.some((x) => x.name === "right"), "y/e.yml extension is applied");
  assert(!r.program!.rules.some((x) => x.name === "wrong"));
});

Deno.test("D36: // is a descendant; pathAxis descendant also walks / that way", () => {
  const deep = `${ROOT}/data[at0001]/events[at0002]/data[at0003]/items[at0002]`;
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [ROOT]: A,
    [`${ROOT}/data[at0001]`]: "at0001",
    [`${ROOT}/data[at0001]/events[at0002]`]: "at0002",
    [`${ROOT}/data[at0001]/events[at0002]/data[at0003]`]: "at0003",
    [deep]: "at0002",
  });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: desc\n    with: { fhir: "$resource.x", openehr: "$archetype//items[at0002]" }\n  - name: skip\n    with: { fhir: "$resource.y", openehr: "$archetype/data[at0003]/items[at0002]" }\n  - name: shorthand\n    with: { fhir: "$resource.z", openehr: "$composition/content[${A}, 'IgnoredAtRuntime']" }\n`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  const child = compile({ files }, "C", index);
  assertEquals(
    (child.program!.rules.find((r) => r.name === "desc")!.openehrResolution as { kind: string })
      .kind,
    "node",
  );
  assertEquals(
    (child.program!.rules.find((r) => r.name === "skip")!.openehrResolution as { kind: string })
      .kind,
    "none",
  );
  const desc = compile({ files }, "C", index, { pathAxis: "descendant" });
  assertEquals(
    (desc.program!.rules.find((r) => r.name === "skip")!.openehrResolution as {
      kind: string;
      nodes: { path: string }[];
    }).nodes[0].path,
    deep,
  );
});

Deno.test("name shorthand and name-mismatch, D35 skip omits the rule and its children", () => {
  const namedRoot = `/content[${A} and name/value='Systolic']`;
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [namedRoot]: A,
    [`${namedRoot}/data[at0001]`]: "at0001",
  });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: ok\n    with: { fhir: "$resource.a", openehr: "$composition/content[${A}, 'Systolic']/data[at0001]" }\n  - name: badname\n    with: { fhir: "$resource.b", openehr: "$composition/content[${A} and name/value='Diastolic']" }\n  - name: pruned\n    with: { fhir: "$resource.c", openehr: "$archetype/data[at0099]" }\n    followedBy:\n      mappings:\n        - name: child\n          with: { fhir: "$fhirRoot.x" }\n`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  const keep = compile({ files }, "C", index);
  assertEquals(
    (keep.program!.rules.find((r) => r.name === "ok")!.openehrResolution as { kind: string }).kind,
    "node",
  );
  const mismatch = keep.program!.rules.find((r) => r.name === "badname")!.openehrResolution as {
    kind: string;
    wantedName: string;
  };
  assertEquals([mismatch.kind, mismatch.wantedName], ["name-mismatch", "Diastolic"]);
  assert(keep.program!.rules.some((r) => r.name === "child"));
  const skip = compile({ files }, "C", index, { missingTemplateNode: "skip" });
  assertEquals(skip.program!.rules.map((r) => r.name).includes("pruned"), false);
  assertEquals(skip.program!.rules.map((r) => r.name).includes("child"), false);
  assert(
    skip.diagnostics.some((d) =>
      d.code === "fc-compile-openehr-path-skipped" && d.divergence === "D35"
    ),
  );
});

Deno.test("D37 unresolvedName=skip: all 36 oracle combinations compile; no dangling-name warnings after D111–D114", async () => {
  const cs = await combos();
  const got = [];
  for (const c of cs) got.push(await coverage(c, compile as never, { unresolvedName: "skip" }));
  assertEquals(got.filter((g) => g.compiled).length, 36);
  assertEquals(got.flatMap((g) => g.errors), []);
  const dangling = got.reduce(
    (n, g) => n + (g.diagnostics["warning fc-compile-unresolved-name"] ?? 0),
    0,
  );
  assertEquals(got.reduce((n, g) => n + g.rules, 0), 3487);
  assertEquals(dangling, 0);
  assertEquals(
    got.reduce((a, g) => ({
      node: a.node + g.paths.node,
      attribute: a.attribute + g.paths.attribute,
      "name-mismatch": a["name-mismatch"] + g.paths["name-mismatch"],
      none: a.none + g.paths.none,
    }), { node: 0, attribute: 0, "name-mismatch": 0, none: 0 }),
    {
      node: 1990,
      attribute: 355,
      "name-mismatch": 5,
      none: 793,
    },
  );
});

Deno.test("D88 unique-suffix binds IPS-style prefixed section names", () => {
  const S = "openEHR-EHR-SECTION.adhoc.v1";
  const problem = `/content[${S} and name/value='Problem List']`;
  const allergy = `/content[${S} and name/value='Allergies and Intolerances']`;
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [problem]: S,
    [allergy]: S,
  });
  // fakeIndex stores rmType only; attach constrained names like the OPT does.
  const nodes = index.nodes as Map<string, TemplateNode>;
  nodes.set(problem, { ...nodes.get(problem)!, name: "Problem List" });
  nodes.set(allergy, { ...nodes.get(allergy)!, name: "Allergies and Intolerances" });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: problems\n    with: { fhir: "$resource.section", openehr: "$composition/content[${S} and name/value='IPS Problem List']" }\n  - name: allergies\n    with: { fhir: "$resource.section", openehr: "$composition/content[${S} and name/value='IPS Allergies and Intolerances']" }\n`,
      S,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  // Spec default is exact name; soft bind is openFHIR-compat only.
  const soft = compile({ files }, "C", index, { nameMismatchResolve: "unique-suffix" });
  // Multi-root SECTION.adhoc still walks each mapping twice (once per OPT section root);
  // D88 binds the openEHR path to the unique OPT name on every copy.
  const problems = soft.program!.rules.filter((r) => r.name === "problems");
  assertEquals(problems.length, 2);
  assertEquals(
    problems.map((r) => (r.openehrResolution as { kind: string }).kind),
    ["node", "node"],
  );
  assertEquals(
    [
      ...new Set(
        problems.map((r) => (r.openehrResolution as { nodes: { path: string }[] }).nodes[0].path),
      ),
    ],
    [problem],
  );
  const loud = compile({ files }, "C", index); // spec default: nameMismatchResolve none
  assertEquals(
    (loud.program!.rules.find((r) => r.name === "problems")!
      .openehrResolution as { kind: string }).kind,
    "name-mismatch",
  );
  assert(
    loud.diagnostics.some((d) => d.code === "fc-compile-openehr-name-mismatch"),
  );
});

Deno.test("unidirectional narrows through followedBy and reference.mappings, and drops contradictions", () => {
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.c.v1",
    [ROOT]: A,
    [`${ROOT}/data[at0001]`]: "at0001",
    [`${ROOT}/data[at0001]/items[at0002]`]: "at0002",
    [`${ROOT}/data[at0001]/items[at0003]`]: "at0003",
  });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: parent
    unidirectional: fhir->openehr
    with: { fhir: "$resource.performer", openehr: "$archetype/data[at0001]" }
    followedBy:
      mappings:
        - name: childBoth
          with: { fhir: "display", openehr: "items[at0002]" }
        - name: childRef
          with: { fhir: "$fhirRoot", openehr: "$reference" }
          reference:
            resourceType: "Practitioner"
            mappings:
              - name: practName
                with: { fhir: "$fhirRoot.name", openehr: "items[at0003]" }
        - name: childConflict
          unidirectional: openehr->fhir
          with: { fhir: "reference", openehr: "items[at0003]" }
`,
    ),
    "c.yml": ctx("C", `  archetypes: [M]\n  start: M\n`),
  });
  const r = compile({ files }, "C", index);
  const byName = new Map(r.program!.rules.map((x) => [x.name, x]));
  assertEquals(byName.get("parent")?.direction, "fhir->openehr");
  assertEquals(byName.get("childBoth")?.direction, "fhir->openehr");
  assertEquals(byName.get("childRef")?.direction, "fhir->openehr");
  assertEquals(byName.get("practName")?.direction, "fhir->openehr");
  assertEquals(byName.has("childConflict"), false);
});

Deno.test("D145: compositionSlotArchetype strict skips mismatched COMPOSITION slot; root-fallback binds /", () => {
  const index = fakeIndex({
    "/": "openEHR-EHR-COMPOSITION.request.v1",
    [ROOT]: A,
    "/context": "EVENT_CONTEXT",
  });
  const files = load({
    "m.yml": model(
      "M",
      `  - name: compSlot
    with: { fhir: "$resource", openehr: "$composition" }
    slotArchetype: CompSlot
`,
    ),
    "comp.yml": model(
      "CompSlot",
      `  - name: ctxLink
    with: { fhir: "$resource.requester", openehr: "$composition/context" }
`,
      "openEHR-EHR-COMPOSITION.ServiceRequest.v1",
    ),
    "c.yml": ctx("C", `  archetypes: [M, CompSlot]\n  start: M\n`),
  });
  const strict = compile({ files }, "C", index);
  assertEquals(strict.program!.rules.some((x) => x.name === "ctxLink"), false);
  const fb = compile({ files }, "C", index, { compositionSlotArchetype: "root-fallback" });
  assertEquals(fb.program!.rules.some((x) => x.name === "ctxLink"), true);
  assertEquals(
    fb.diagnostics.find((d) => d.code === "fc-compile-archetype-not-in-template")?.divergence,
    "D145",
  );
});
