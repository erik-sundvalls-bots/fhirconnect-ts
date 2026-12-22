/**
 * toOpenEhr rule tree (WP8): nested rules, conditions and D38, on public openFHIR goldens.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createFhirconnectAdapter } from "../bench/adapters/fhirconnect.ts";
import { createSliceAdapter } from "../bench/adapters/slice.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
const job = (ctx: string, corpus = "lib") =>
  jobs.find((j) => j.direction === "toopenehr" && j.corpus === corpus && j.context.includes(ctx))!;

/** All values at a `/`-separated key path of canonical JSON (arrays are walked). */
function at(o: unknown, path: string): unknown[] {
  let cur: unknown[] = [o];
  for (const k of path.split("/")) {
    cur = cur.flatMap((x) => {
      const v = (x as Record<string, unknown> | undefined)?.[k];
      return v === undefined ? [] : Array.isArray(v) ? v : [v];
    });
  }
  return cur;
}

Deno.test("nested rules: a parent ELEMENT rule with followedBy children writes its value (KDS Diagnose)", async () => {
  const j = job("KDS_diagnose");
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  // Condition.code -> diagnosis ELEMENT at0002 (its coding children carry conditions and extensions)
  const codes = at(r.output, "content/data/items/value/defining_code/code_string");
  assert(codes.includes("B05.3"), JSON.stringify(codes));
});

Deno.test("nested Extension.value under Coding: Diagnosesicherheit (KDS Diagnose)", async () => {
  // codeIcd10Diagnosesicherheit → followedBy extensionValue (fhir: value, type: CODING)
  // Parent match is Condition.code.coding.extension; relative `value` needs Extension typing.
  const j = job("KDS_diagnose");
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const names = at(r.output, "content/data/items/name/value");
  assert(names.includes("Diagnosesicherheit"), JSON.stringify(names));
  assert(
    at(r.output, "content/data/items").some((x) => {
      const n = x as {
        archetype_node_id?: string;
        value?: { defining_code?: { code_string?: string } };
      };
      return n.archetype_node_id === "at0073" && n.value?.defining_code?.code_string === "G";
    }),
    JSON.stringify(at(r.output, "content/data/items")),
  );
});

Deno.test("nested rules: followedBy children below EVENT_CONTEXT (KDS Vitalstatus status)", async () => {
  const j = job("KDS_Vitalstatus", "core");
  // the slice adapter passes openFHIR's value-set terminology for the FHIR `code` status
  const r = await createSliceAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  // status sits in context/other_context, reached only through nested rules
  assertEquals(
    at(r.output, "context/other_context/items/value/defining_code/code_string").length,
    1,
  );
});

Deno.test("D38: a display-less Coding into DV_TEXT is an error (spec) or left out (compat)", async () => {
  const j = job("KDS_medikationsverabreichung");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  // D98 `mappings` keeps the DV_TEXT path, where D38 decides
  const compat = await createFhirconnectAdapter({
    profile: "openfhir-compat",
    root,
    overrides: { textNodeCoding: "mappings" },
  }).run(j);
  const display = (r: typeof spec) =>
    r.diagnostics.filter((d) => /without `display`/.test(d.message)).length;
  assert(display(spec) > 0);
  assertEquals(display(compat), 0);
  assert(compat.diagnostics.some((d) => d.code === "fc-datatype-skipped"));
});

Deno.test("D98: a coded Coding into a DV_TEXT node is DV_CODED_TEXT under compat", async () => {
  const j = job("KDS_medikationsverabreichung");
  const coded = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  const mappings = await createFhirconnectAdapter({
    profile: "openfhir-compat",
    root,
    overrides: { textNodeCoding: "mappings" },
  }).run(j);
  assert(coded.output, coded.error);
  assert(mappings.output, mappings.error);
  const n = (o: unknown) => JSON.stringify(o).split('"TERM_MAPPING"').length - 1;
  const codedTexts = (o: unknown) => JSON.stringify(o).split('"DV_CODED_TEXT"').length - 1;
  assert(n(coded.output) < n(mappings.output), `${n(coded.output)} vs ${n(mappings.output)}`);
  assert(codedTexts(coded.output) > codedTexts(mappings.output));
});

Deno.test("D39 / D40: template value set reference and Reference -> external_ref (KDS Laborbericht)", async () => {
  const j = job("KDS_laborbericht", "core");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  const codes = (r: typeof spec) => r.diagnostics.map((d) => d.code);
  assert(codes(spec).includes("fc-datatype-missing-hint"), String(spec.error));
  assert(!codes(compat).includes("fc-datatype-missing-hint"), String(compat.error));
  assert(!codes(compat).includes("fc-datatype-unpairable"), String(compat.error));
  assert(compat.output, compat.error);
  const ids = at(
    compat.output,
    "context/other_context/items/value/defining_code/terminology_id/value",
  );
  assert(ids.some((v) => String(v).startsWith("ValueSet/$expand?url=")), JSON.stringify(ids));
  const refs = at(compat.output, "composer/external_ref/id/value");
  assert(
    refs.length > 0 && refs.every((v) => /^Organization\//.test(String(v))),
    JSON.stringify(refs),
  );
});

Deno.test("D40: Bundle-enriched bare Reference becomes PARTY_IDENTIFIED (spec)", async () => {
  // Procedure.recorder → PractitionerRole in the same Bundle: demographics.adoc says resolve
  // the Bundle target; without a demographics service use the FHIR-server id.
  const j = job("procedure", "lib");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  assert(!spec.error?.includes("fc-datatype-unpairable"), String(spec.error));
  assert(spec.output, spec.error);
  const ids = at(spec.output, "composer/identifiers/id");
  const names = at(spec.output, "composer/name");
  assert(
    ids.length > 0 || names.length > 0,
    `expected composer identifiers or name, got ids=${JSON.stringify(ids)} names=${
      JSON.stringify(names)
    }`,
  );
});

Deno.test("D41: duplicate context names are an error (spec) or resolved by template id (compat)", async () => {
  // two contexts are named KDS_Person.context; they differ in context.template.id.
  // The bench adapter names the job's file (`contextFile`, not a divergence), so D41 is
  // exercised here by compiling the set without a named file.
  const { combos, load, mappingFiles } = await import("../compile/corpus.ts");
  const { compile } = await import("../compile/mod.ts");
  const c = (await combos()).find((x) =>
    x.contextPath.includes("/person/person.context") && x.corpus === "core"
  )!;
  const l = await load(c);
  // put both same-named contexts back into the set (load() keeps only one)
  const all = await mappingFiles(c.modelsDir);
  const both = all.filter((f) => f.kind === "context" && f.name === l.contextName);
  assertEquals(both.length, 2, "expected two KDS_Person.context files");
  const files = [
    ...l.files.filter((f) => f.kind !== "context" || f.name !== l.contextName),
    ...both,
  ];
  const spec = compile({ files }, l.contextName, l.index, {
    resolution: "first-wins",
    contextResolution: "name",
  });
  assert(
    spec.diagnostics.some((d) => d.code === "fc-compile-ambiguous-name"),
    JSON.stringify(spec.diagnostics.map((d) => d.code)),
  );
  const byTpl = compile({ files }, l.contextName, l.index, {
    resolution: "first-wins",
    contextResolution: "templateId",
  });
  assert(
    byTpl.diagnostics.some((d) => d.code === "fc-compile-context-by-template"),
    JSON.stringify(byTpl.diagnostics.map((d) => d.code)),
  );
  const named = both.find((f) => f.source.path.includes("/person/person.context"))!;
  const byFile = compile({ files }, l.contextName, l.index, {
    resolution: "first-wins",
    contextResolution: "name",
    contextFile: named.source.path,
  });
  assert(
    byFile.diagnostics.some((d) => d.code === "fc-compile-context-by-file"),
    JSON.stringify(byFile.diagnostics.map((d) => d.code)),
  );
  assertEquals(
    byFile.diagnostics.filter((d) => d.code === "fc-compile-ambiguous-name"),
    [],
  );
});

Deno.test("manual entries with their own fhirCondition apply only to matching nodes (KDS Person address type)", async () => {
  const j = job("person.context", "core");
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  // Address.type "both": the oracle keeps the FHIR code, none of the at0011..at0013 constants
  const codes = at(r.output, "content/data/items/items/items/value/defining_code/code_string");
  assert(codes.includes("both"), JSON.stringify(codes));
  assert(!codes.includes("at0013"), JSON.stringify(codes));
});

Deno.test("D42-D45: terminology fallback, fractional DV_COUNT, concept without coding, sibling coding (KDS Medikationseintrag, NEWS2)", async () => {
  const med = job("medikationseintrag", "core");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(med);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(med);
  const has = (r: typeof spec, code: string) => r.diagnostics.some((d) => d.code === code);
  assert(has(spec, "fc-datatype-missing-hint"), String(spec.error));
  assert(!has(compat, "fc-datatype-missing-hint"), String(compat.error));
  assert(compat.output, compat.error);
  // D45: the Coding's own system and the CodeableConcept text
  const names = JSON.stringify(compat.output).includes(
    '"_type":"DV_CODED_TEXT","value":"Ramipril 5mg capsule"',
  ) || JSON.stringify(compat.output).includes('"value":"Ramipril 5mg capsule"');
  assert(names, "no CodeableConcept.text value");
  const news = job("NEWS2_Context", "core");
  const nspec = await createFhirconnectAdapter({ profile: "spec", root }).run(news);
  const ncompat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(news);
  // Preprocessor fhirConditions on slotted models gate Bundle.entry × slot (Conditions.adoc):
  // wrong Observations no longer write into NEWS2 DV_COUNT (was: integer magnitude error).
  assert(nspec.output, nspec.error);
  assert(!nspec.error, nspec.error);
  assert(ncompat.output, ncompat.error);
  assert(!ncompat.error, ncompat.error);
  const score = (o: unknown) =>
    JSON.stringify(o).includes('"magnitude":6') || JSON.stringify(o).includes('"magnitude": 6');
  assert(score(nspec.output), "NEWS2 total score missing under spec");
  assert(score(ncompat.output), "NEWS2 total score missing under compat");
});

/** Number of POINT_EVENT / INTERVAL_EVENT objects in canonical JSON. */
function events(o: unknown): number {
  if (Array.isArray(o)) return o.reduce((n: number, x) => n + events(x), 0);
  if (o === null || typeof o !== "object") return 0;
  const r = o as Record<string, unknown>;
  return (r._type === "POINT_EVENT" || r._type === "INTERVAL_EVENT" ? 1 : 0) +
    Object.values(r).reduce((n: number, x) => n + events(x), 0 as number);
}

Deno.test("manual fhirCondition on $resource selects the Procedure status (ISM transition)", async () => {
  // type: NONE parent with manual entries whose fhirCondition roots at $resource.status
  const j = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "core" &&
    x.context.includes("procedure") && x.id.includes("Procedure-KDS_Prozedur_bundle")
  )!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const codes = at(r.output, "content/ism_transition/current_state/defining_code/code_string");
  assert(codes.includes("532"), JSON.stringify(codes)); // completed -> Completed
});

Deno.test("as(DateTime) reads performedDateTime into ACTION.time", async () => {
  const j = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "lib" &&
    x.context.includes("procedure") && x.id.includes("KDS_Prozedur_bundle")
  )!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const times = at(r.output, "content/time/value");
  assert(times.includes("2024-08-20T14:00:00Z"), JSON.stringify(times));
  // Identifier -> DV_CODED_TEXT (case identification)
  const caseIds = at(r.output, "context/other_context/items/items/value/defining_code/code_string");
  assert(caseIds.includes("encounter-id-1245"), JSON.stringify(caseIds));
});

Deno.test("toFhir: type NONE with manual + entry openehrCondition writes Procedure.status", async () => {
  const j = jobs.find((x) =>
    x.direction === "tofhir" && x.corpus === "core" &&
    x.context.includes("procedure") && x.id.includes("KDS_Prozedur_flat")
  )!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const statuses = at(r.output, "entry/resource/status");
  assert(
    statuses.includes("completed") || statuses.includes("in-progress") ||
      statuses.length > 0,
    JSON.stringify(statuses),
  );
});

Deno.test("reverse hierarchy split: each further resource of the start type adds an event", async () => {
  // two MedicationStatements, one dosage each: the oracle has two events
  const j = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "lib" && x.context.includes("medikationseintrag") &&
    (x.input as { entry: { resource: { resourceType: string } }[] }).entry.filter((e) =>
        e.resource.resourceType === "MedicationStatement"
      ).length === 2
  )!;
  assertEquals(events(j.expected), 2);
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  assertEquals(events(r.output), 2);
  // composition-level fields come from the first resource only: one composer, one start_time
  assertEquals(at(r.output, "context/start_time").length, 1);
});

Deno.test("contained Specimen (#id) fills CLUSTER.specimen items[at0015] (Laborbericht)", async () => {
  // DiagnosticReport.specimen = { reference: "#2" } with Specimen in contained
  const j = jobs.find((x) =>
    x.direction === "toopenehr" &&
    x.id.includes(
      "toFHIR_output__DiagnosticReport-mii-exa-test-data-patient-1-labreport-1",
    )
  )!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const aids = at(r.output, "content/data/events/data/items/items/archetype_node_id");
  assert(aids.includes("at0015"), JSON.stringify(aids));
  const clusters = at(r.output, "content/data/events/data/items/archetype_node_id");
  assert(
    clusters.some((id) => String(id).includes("CLUSTER.specimen")),
    JSON.stringify(clusters),
  );
});

Deno.test("D71: SNOMED Coding.version URI is kept in openfhir-compat (develop@30e9efe); date override still works for <= 3.0.x", async () => {
  const j = job("KDS_laborbericht");
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(compat.output, compat.error);
  const keptTids = at(
    compat.output,
    "content/data/events/data/items/items/value/defining_code/terminology_id/value",
  )
    .map(String)
    .filter((v) => v.includes("snomed"));
  assert(keptTids.length > 0, "expected SNOMED terminology ids");
  assert(
    keptTids.some((v) => v.includes("/version/")),
    JSON.stringify(keptTids),
  );
  const legacy = await createFhirconnectAdapter({
    profile: "openfhir-compat",
    root,
    overrides: { snomedVersionUri: "date", terminologyIdFormat: "spaced" },
  }).run(j);
  assert(legacy.output, legacy.error);
  const legacyTids = at(
    legacy.output,
    "content/data/events/data/items/items/value/defining_code/terminology_id/value",
  )
    .map(String)
    .filter((v) => v.includes("snomed"));
  assert(
    legacyTids.every((v) => !v.includes("/version/")),
    JSON.stringify(legacyTids),
  );
  assert(
    legacyTids.some((v) => /\(20\d{6}\)$/.test(v) || v === "http://snomed.info/sct"),
    JSON.stringify(legacyTids),
  );
});

Deno.test("D25: Laborbericht toFhir fans out one Observation per analyte CLUSTER", async () => {
  // FollowedBy.adoc: for 0..n parents, mappings run 0..n times; reference+slotArchetype must not
  // collapse all analytes onto a single Observation.
  const j = jobs.find((x) =>
    x.direction === "tofhir" && x.corpus === "lib" && x.context.includes("laborbericht")
  )!;
  const r = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  assert(r.output, r.error);
  const types = at(r.output, "entry/resource/resourceType");
  const observations = types.filter((t) => t === "Observation");
  assertEquals(observations.length, 6);
  const results = at(r.output, "entry/resource/result/reference");
  assertEquals(results.length, 6);
});

Deno.test("D34 / D140 / D143 / D144: openFHIR-shaped codes, dates and context time (compat only)", async () => {
  const j = job("KDS_medikationsverabreichung", "core");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(compat.output, compat.error);
  const s = JSON.stringify(compat.output);
  // D34 omit: no defining_code carries preferred_term
  assertEquals(
    at(compat.output, "content/description/items/value/defining_code/preferred_term"),
    [],
  );
  // D143 terminology: ISM state rubric
  const states = at(compat.output, "content/ism_transition/current_state/value");
  assert(states.length > 0 && states.every((v) => v === String(v).toLowerCase()), s);
  // D144 now: start_time is always present
  assertEquals(at(compat.output, "context/start_time/value").length, 1);
  if (spec.output) {
    const states2 = at(spec.output, "content/ism_transition/current_state/value");
    assert(states2.every((v) => v !== String(v).toLowerCase()), JSON.stringify(states2));
  }
});

Deno.test("D141: a followedBy parent on an ELEMENT writes its value to FHIR (map default; skip omits)", async () => {
  const fj = jobs.find((x) =>
    x.direction === "tofhir" && x.corpus === "core" && x.context.includes("KDS_fall_einfach")
  )!;
  const ids = async (profile: "spec" | "openfhir-compat", skip = false) => {
    const r = await createFhirconnectAdapter({
      profile,
      root,
      ...(skip ? { overrides: { parentValue: "skip" as const } } : {}),
    }).run(fj);
    assert(r.output, r.error);
    return JSON.stringify(r.output).includes("VN-encounter-id-12345");
  };
  assert(await ids("openfhir-compat"));
  assert(await ids("spec"));
  assert(!(await ids("spec", true)));
});

Deno.test("#63: simple-blood-pressure keeps both focus items, performer display, and D148 identifier", async () => {
  const j = jobs.find((x) =>
    x.direction === "tofhir" && x.context.includes("simple-blood-pressure")
  )!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const obs = ((r.output as { entry: Array<{ resource: Record<string, unknown> }> }).entry ?? [])
    .find((e) => e.resource?.resourceType === "Observation")?.resource;
  assertEquals(obs?.performer, [{ display: "John Doe" }]);
  assertEquals(obs?.focus, [
    { identifier: { system: "assigner0", value: "value0" }, display: "name0" },
    { identifier: { system: "assigner1", value: "value1" }, display: "name1" },
  ]);
});

Deno.test("#63: NEWS2 emits category on every Observation, D72 unit/code, and D94 percent Quantity", async () => {
  const j = jobs.find((x) => x.direction === "tofhir" && x.context.includes("NEWS2"))!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const entries = ((r.output as { entry: Array<{ resource: Record<string, unknown> }> }).entry ??
    []).map((e) => e.resource);
  assertEquals(entries.length, 7);
  for (const res of entries) {
    assert(
      Array.isArray(res.category) && res.category.length > 0,
      "every Observation has category",
    );
  }
  const spo2 = entries.find((e) => JSON.stringify(e.code).includes("103228002")) as {
    valueQuantity?: { unit?: string; code?: string; extension?: unknown[] };
  } | undefined;
  assertEquals(spo2?.valueQuantity?.unit, "percent");
  assertEquals(spo2?.valueQuantity?.code, "%");
  assert(
    JSON.stringify(spo2?.valueQuantity?.extension).includes("proportion-kind"),
  );
  const news2 = entries.find((e) => JSON.stringify(e.code).includes("1104051000000101")) as {
    component?: Array<{ valueQuantity?: { unit?: string; code?: string } }>;
  } | undefined;
  assert(news2?.component?.some((c) => c.valueQuantity?.unit && c.valueQuantity?.code));
});

Deno.test("#63: KDS_laborauftrag D145/D146/D149, HumanName, and unidirectional Practitioner skip", async () => {
  const jFhir = jobs.find((x) =>
    x.direction === "tofhir" && x.corpus === "core" && x.context.includes("KDS_laborauftrag")
  )!;
  const rFhir = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(jFhir);
  assert(rFhir.output, rFhir.error);
  const types = at(rFhir.output, "entry/resource/resourceType");
  assertEquals(types.includes("Practitioner"), false);

  const jOpen = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "core" && x.context.includes("KDS_laborauftrag") &&
    x.inputPath.includes("patient-10-labrequest-1")
  );
  if (jOpen) {
    const rOpen = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(jOpen);
    assert(rOpen.output, rOpen.error);
    const s = JSON.stringify(rOpen.output);
    assert(s.includes("Rahel Hirsch"), "HumanName should map to CLUSTER.organisation");
    assert(s.includes("<none>"), "D149 narrative default");
    assert(s.includes('"action_archetype_id":"/.*/"'), "D149 action_archetype_id default");
  }
});

Deno.test("#65: FHIRPath .resolve() resolves MedicationStatement reasonReference without warnings", async () => {
  const j = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "core" &&
    x.context.includes("KDS_medikationseintrag") && x.id.includes("patient-1-medstatement-2")
  )!;
  const r = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  assert(r.output, r.error);
  const s = JSON.stringify(r.output);
  assert(s.includes("B05.3"), "reasonReference.resolve().as(Condition).code should map B05.3");
  assert(
    !r.diagnostics.some((d) => /asynchronous function "resolve"/i.test(d.message)),
    JSON.stringify(r.diagnostics),
  );
  // HISTORY.origin defaults from events[0].time when unmapped
  const comp = r.output as {
    content?: Array<
      { data?: { origin?: { value?: string }; events?: Array<{ time?: { value?: string } }> } }
    >;
  };
  const obs = comp.content?.[0];
  assertEquals(obs?.data?.origin?.value, obs?.data?.events?.[0]?.time?.value);
});

Deno.test("#65: data-absent-reason <-> ELEMENT.null_flavour round-trips including repeating _line", async () => {
  const jOpen = jobs.find((x) =>
    x.direction === "toopenehr" && x.context.includes("pseudo_person") &&
    JSON.stringify(x.input).includes("data-absent-reason")
  )!;
  const rOpen = await createFhirconnectAdapter({ profile: "spec", root }).run(jOpen);
  assert(rOpen.output, rOpen.error);
  assert(
    !rOpen.diagnostics.some((d) => /no codec DV_TEXT <- extension/i.test(d.message)),
    JSON.stringify(rOpen.diagnostics),
  );
  assert(
    JSON.stringify(rOpen.output).includes('"code_string":"272"'),
    "masked data-absent-reason should write openEHR null_flavour 272",
  );

  // Repeating primitive extension (`line[1]` absent/masked alongside `line[0]`)
  const clonedInput = structuredClone(jOpen.input) as {
    entry?: Array<
      { resource?: { resourceType?: string; address?: Array<Record<string, unknown>> } }
    >;
  };
  const pat = clonedInput.entry?.find((e) => e.resource?.resourceType === "Patient")?.resource;
  if (pat?.address?.[0]) {
    pat.address[0].line = ["Hauptstr 1"];
    pat.address[0]._line = [null, {
      extension: [{
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "masked",
      }],
    }];
  }
  const rRep = await createFhirconnectAdapter({ profile: "spec", root }).run({
    ...jOpen,
    input: clonedInput,
  });
  assert(rRep.output, rRep.error);
  const rBack = await createFhirconnectAdapter({ profile: "spec", root }).run({
    ...jOpen,
    direction: "tofhir",
    input: rRep.output,
  });
  assert(rBack.output, rBack.error);
  const backStr = JSON.stringify(rBack.output);
  assert(backStr.includes("Hauptstr 1"), "line[0] preserved");
  assert(
    backStr.includes("data-absent-reason") && backStr.includes('"valueCode":"masked"'),
    backStr,
  );
});

Deno.test("#64: feeder_audit write, BackboneElement looksLike guard, and writeConst shorthands eliminate compat RT crashes", async () => {
  const compat = createFhirconnectAdapter({ profile: "openfhir-compat", root });

  // 1. simple-blood-pressure: feeder_audit + $openehrRoot + defining_code / terminology_id shorthands
  const sbp = jobs.find((x) =>
    x.direction === "tofhir" && x.context.includes("simple-blood-pressure")
  )!;
  const sbpFhir = await compat.run(sbp);
  assert(sbpFhir.output, sbpFhir.error);
  const sbpBack = await compat.run({ ...sbp, direction: "toopenehr", input: sbpFhir.output });
  assert(sbpBack.output, sbpBack.error);
  assertEquals(sbpBack.diagnostics.filter((d) => d.severity !== "info"), []);
  const sbpStr = JSON.stringify(sbpBack.output);
  assert(sbpStr.includes('"feeder_audit"'), "feeder_audit should be written under feeder_audit");

  // 2. interoplab: Observation.component BackboneElements must not match Coding
  const iop = jobs.find((x) => x.direction === "tofhir" && x.context.includes("interoplab"))!;
  const iopFhir = await compat.run(iop);
  assert(iopFhir.output, iopFhir.error);
  const iopBack = await compat.run({ ...iop, direction: "toopenehr", input: iopFhir.output });
  assert(iopBack.output, iopBack.error);

  // 3. KDS_fall_einfach: FhirBuilder.assign merges where() discriminator keys (identifier.type + value/system)
  const fall = jobs.find((x) =>
    x.direction === "tofhir" && x.corpus === "core" && x.context.includes("KDS_fall_einfach")
  )!;
  const fallFhir = await compat.run(fall);
  assert(fallFhir.output, fallFhir.error);
  const res = (fallFhir.output as { entry?: Array<{ resource?: Record<string, unknown> }> }).entry
    ?.[0]
    ?.resource;
  assertEquals(res?.identifier, [{
    type: { coding: [{ code: "VN", system: "http://terminology.hl7.org/CodeSystem/v2-0203" }] },
    value: "VN-encounter-id-12345",
    system: "http://hospital.smarthealthit.org",
  }]);
  const fallBack = await compat.run({ ...fall, direction: "toopenehr", input: fallFhir.output });
  assert(fallBack.output, fallBack.error);
  assert(
    JSON.stringify(fallBack.output).includes("VN-encounter-id-12345"),
    "Fall-ID must survive openEHR -> FHIR -> openEHR round-trip",
  );
});
