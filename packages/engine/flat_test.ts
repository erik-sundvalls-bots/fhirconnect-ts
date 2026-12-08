/**
 * FLAT input (D16): an edge adapter that expands FLAT to canonical JSON before mapping. The input is
 * a public openFHIR test file in EHRbase FLAT (INPUT variant); the OPT and mappings are the staged
 * copies from the same repository.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { compile } from "@fhirconnect/compile";
import { combos, load } from "../compile/corpus.ts";
import { compositionToFlat, flatToCanonical, isFlat } from "@fhirconnect/openehr";
import { initEngine, toFhir, toOpenEhr } from "./mod.ts";

await initEngine({ resourceTypes: ["Bundle", "Observation", "Encounter", "Patient"] });

const DIR = "core/src_test_resources_stu3_blood_pressure_stu3_blood_pressure_context_yml";
const flat = JSON.parse(
  await Deno.readTextFile(
    new URL(`../../fixtures/golden/${DIR}/tofhir/000/input.json`, import.meta.url),
  ),
);

async function setup() {
  const c = (await combos()).find((x) =>
    x.corpus === "core" && x.contextPath.includes("stu3-blood-pressure.context")
  )!;
  assert(c, "stu3 blood pressure combo");
  const l = await load(c);
  const { program, diagnostics } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
  });
  assert(program, JSON.stringify(diagnostics));
  return { program, index: l.index };
}

Deno.test("isFlat tells FLAT from canonical JSON", () => {
  assert(isFlat(flat));
  assert(isFlat(JSON.stringify(flat)));
  assert(!isFlat({ _type: "COMPOSITION", name: { value: "x" } }));
  assert(!isFlat({ archetype_node_id: "openEHR-EHR-COMPOSITION.x.v1" }));
  assert(!isFlat("not json"));
  assert(!isFlat([flat]));
  assert(!isFlat({}));
});

Deno.test("flatToCanonical (ehrbase dialect) yields a canonical COMPOSITION", async () => {
  const { index } = await setup();
  const c = flatToCanonical(flat, index, { dialect: "ehrbase" }) as Record<string, unknown>;
  assertEquals(c._type, "COMPOSITION");
  assertEquals(
    (c.category as { defining_code: { code_string: string } }).defining_code.code_string,
    "433",
  );
  assert(Array.isArray(c.content) && c.content.length > 0);
});

Deno.test("FLAT input maps like its canonical expansion (toFhir)", async () => {
  const { program, index } = await setup();
  const opts = { idStrategy: "none", template: index, flatDialect: "ehrbase" } as const;
  const viaFlat = toFhir(flat, program, opts);
  const canonical = flatToCanonical(flat, index, { dialect: "ehrbase" });
  const viaCanonical = toFhir(canonical, program, opts);
  assertEquals(viaFlat.bundle, viaCanonical.bundle);
  const obs = (viaFlat.bundle.entry ?? []).filter((e) =>
    e.resource?.resourceType === "Observation"
  );
  assert(obs.length > 0, "an Observation is produced");
});

Deno.test("the dialect comes from the profile unless overridden", async () => {
  const { program, index } = await setup();
  const base = { idStrategy: "none", template: index } as const;
  // the two dialects read this file differently, so the option has an effect
  assert(
    JSON.stringify(flatToCanonical(flat, index, { dialect: "ehrtslib" })) !==
      JSON.stringify(flatToCanonical(flat, index, { dialect: "ehrbase" })),
  );
  const run = (o: Parameters<typeof toFhir>[2]) => toFhir(flat, program, { ...base, ...o }).bundle;
  assertEquals(run({ profile: "spec" }), run({ profile: "spec", flatDialect: "ehrtslib" }));
  assertEquals(
    run({ profile: "openfhir-compat" }),
    run({ profile: "openfhir-compat", flatDialect: "ehrbase" }),
  );
});

Deno.test("FLAT without a template index fails loudly", async () => {
  const { program } = await setup();
  assertThrows(
    () => toFhir(flat, program, { flatDialect: "ehrbase" }),
    Error,
    "fc-flat-no-template",
  );
});

Deno.test("compositionToFlat round-trips FLAT via ehrbase dialect", async () => {
  const { index } = await setup();
  const canonical = flatToCanonical(flat, index, { dialect: "ehrbase" });
  const out = compositionToFlat(canonical, index, { dialect: "ehrbase" });
  assert(isFlat(out));
  assert(Object.keys(out).some((k) => k.includes("/") || k.includes("|")));
  // expand again: same COMPOSITION category
  const back = flatToCanonical(out, index, { dialect: "ehrbase" }) as Record<string, unknown>;
  assertEquals(back._type, "COMPOSITION");
});

Deno.test("toOpenEhr emitFlat returns FLAT alongside canonical", async () => {
  const { fromFileUrl } = await import("@std/path");
  const { compile } = await import("@fhirconnect/compile");
  const { load, combos } = await import("../compile/corpus.ts");
  const { loadGoldenJobs } = await import("../bench/corpus.ts");
  const root = fromFileUrl(new URL("../../", import.meta.url));
  const { jobs } = await loadGoldenJobs(root);
  const j = jobs.find((x) => x.direction === "toopenehr" && x.context.includes("KDS_Vitalstatus"))!;
  const c = (await combos()).find((x) =>
    x.corpus === "core" && x.contextPath.includes("KDS_Vitalstatus")
  )!;
  const l = await load(c);
  const { program } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
    missingTemplateNode: "skip",
    contextResolution: "templateId",
  });
  assert(program);
  const r = toOpenEhr(j.input as never, program!, l.index, {
    profile: "openfhir-compat",
    emitFlat: true,
    flatDialect: "ehrbase",
  });
  assert(r.canonicalJson);
  assert(r.flat);
  assert(isFlat(r.flat));
});
