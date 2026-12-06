/**
 * Hierarchy `split` (spec HierarchyMappings): one resource per occurrence of `with.openehr`, the
 * composition fields repeated. KDS Prozedur's ACTION.procedure model splits on `$archetype`; the
 * oracle input holds one ACTION, so the test clones it to get two occurrences.
 */
import { assert, assertEquals } from "@std/assert";
import { compile } from "@fhirconnect/compile";
import { combos, load } from "../compile/corpus.ts";
import { initEngine, toFhir } from "./mod.ts";
import type { ToFhirResult } from "./types.ts";

await initEngine({ resourceTypes: ["Procedure", "Encounter"] });

async function procedure() {
  const c = (await combos()).find((x) =>
    x.corpus === "lib" && x.contextPath.includes("procedure.context")
  )!;
  const l = await load(c);
  const { program, diagnostics } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
  });
  assert(program, JSON.stringify(diagnostics));
  const dir = [...Deno.readDirSync(new URL("../../fixtures/golden/lib/", import.meta.url))]
    .find((e) => e.name.includes("procedure"))!.name;
  const input = JSON.parse(
    await Deno.readTextFile(
      new URL(`../../fixtures/golden/lib/${dir}/tofhir/000/input.json`, import.meta.url),
    ),
  );
  return { program, index: l.index, input };
}

const kinds = (b: ToFhirResult) =>
  (b.bundle.entry ?? []).map((e) => e.resource?.resourceType ?? "").sort();

Deno.test("the compiler keeps the start model's hierarchy split on the program", async () => {
  const { program } = await procedure();
  assertEquals(program.splits?.length, 1);
  assertEquals(program.splits![0].supported, true);
  assertEquals(program.splits![0].resourceType, "Procedure");
  assertEquals(program.splits![0].openehrPath, "/content[openEHR-EHR-ACTION.procedure.v1]/");
  assertEquals(JSON.parse(JSON.stringify(program)).splits, program.splits);
});

Deno.test("hierarchy split: one Procedure per ACTION occurrence", async () => {
  const { program, index, input } = await procedure();
  const one = toFhir(input, program, { idStrategy: "uuid", template: index });
  const base = kinds(one);
  assertEquals(base.filter((k) => k === "Procedure").length, 1);

  const content = input.content as unknown[];
  const action = content.find((c) =>
    (c as { archetype_node_id?: string }).archetype_node_id === "openEHR-EHR-ACTION.procedure.v1"
  )!;
  const two = toFhir(
    { ...input, content: [...content, structuredClone(action)] },
    program,
    { idStrategy: "uuid", template: index },
  );
  assertEquals(kinds(two).filter((k) => k === "Procedure").length, 2);
  // each Procedure holds only its own occurrence: same leaves, not doubled arrays
  const procs = two.bundle.entry!.map((e) => e.resource as unknown as Record<string, unknown>)
    .filter((r) => r.resourceType === "Procedure");
  const norm = (r: unknown) =>
    JSON.stringify({ ...(r as object), id: 0 }).replace(/urn:uuid:[0-9a-f-]+/g, "urn:uuid:X");
  assertEquals(norm(procs[0]), norm(procs[1]));
});

/** A golden FLAT input through its staged context (public openFHIR test data). */
async function flatCase(context: string, dirPart: string) {
  const c = (await combos()).find((x) => x.corpus === "core" && x.contextPath.includes(context))!;
  const l = await load(c);
  const { program, diagnostics } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
  });
  assert(program, JSON.stringify(diagnostics));
  const dir = [...Deno.readDirSync(new URL("../../fixtures/golden/core/", import.meta.url))]
    .find((e) => e.name.includes(dirPart))!.name;
  const input = JSON.parse(
    await Deno.readTextFile(
      new URL(`../../fixtures/golden/core/${dir}/tofhir/000/input.json`, import.meta.url),
    ),
  );
  return { program, index: l.index, input };
}

Deno.test("nested hierarchy split: a model slotted in a reference splits per event", async () => {
  await initEngine({ resourceTypes: ["Bundle", "Observation", "Patient", "Encounter"] });
  const g = await flatCase("growth-chart.context", "growth_chart");
  assertEquals(g.program.splits?.filter((s) => s.id.includes(">")).length, 4);
  const growth = toFhir(g.input, g.program, {
    idStrategy: "uuid",
    template: g.index,
    flatDialect: "ehrbase",
  });
  // oracle: 12 Observations (3 events in each of 4 observation archetypes), no empty Bundle entry
  assertEquals(kinds(growth), Array(12).fill("Observation"));
  const bp = await flatCase("stu3-blood-pressure.context", "stu3_blood_pressure");
  const r = toFhir(bp.input, bp.program, {
    idStrategy: "uuid",
    template: bp.index,
    flatDialect: "ehrbase",
  });
  assertEquals(kinds(r), ["Observation", "Observation", "Observation"]);
  for (const e of r.bundle.entry ?? []) {
    assertEquals((e.resource as { component?: unknown[] }).component?.length, 2);
  }
});
