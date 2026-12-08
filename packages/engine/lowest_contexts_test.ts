/**
 * Lowest-context round (lib/lab, KDS Medikationseintrag, interoplab): D97–D99 and the bug fixes
 * listed in docs/NOTES.md, on public openFHIR goldens.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createFhirconnectAdapter } from "../bench/adapters/fhirconnect.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";
import { OPENFHIR_COMPAT, SPEC_DEFAULTS } from "./types.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
const job = (dir: string, label: string, idPart = "") =>
  jobs.find((j) => j.direction === dir && j.contextLabel === label && j.id.includes(idPart))!;

type Obj = Record<string, unknown>;
const items = (o: unknown): Obj[] => ((o as Obj)?.items as Obj[] | undefined) ?? [];
const eventTree = (
  out: unknown,
) => (((((out as Obj).content as Obj[])[0].data as Obj).events as Obj[])[0].data as Obj);
const analytes = (out: unknown) =>
  items(eventTree(out)).filter((x) =>
    x.archetype_node_id === "openEHR-EHR-CLUSTER.laboratory_test_analyte.v1"
  );

Deno.test("D97–D99 defaults: spec vs openfhir-compat", () => {
  assertEquals(SPEC_DEFAULTS.referenceFanOut, "occurrence");
  assertEquals(OPENFHIR_COMPAT.referenceFanOut, "merge");
  assertEquals(SPEC_DEFAULTS.textNodeCoding, "mappings");
  assertEquals(OPENFHIR_COMPAT.textNodeCoding, "coded");
  assertEquals(SPEC_DEFAULTS.asOnCollection, "error");
  assertEquals(OPENFHIR_COMPAT.asOnCollection, "filter");
});

Deno.test("lib/lab: one analyte CLUSTER per result Observation (spec), merged under compat (D97)", async () => {
  const j = job("toopenehr", "lib/lab.context");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(spec.output && compat.output, spec.error ?? compat.error);
  const results = ((j.input as Obj).entry as { resource: Obj }[])
    .filter((e) => e.resource.resourceType === "Observation").length;
  assertEquals(analytes(spec.output).length, results);
  assertEquals(analytes(compat.output).length, 1);
  // slot roots: no analyte copy nested inside an analyte without hasMember
  for (const a of analytes(spec.output)) {
    assertEquals(items(a).filter((x) => String(x.archetype_node_id).includes("analyte")), []);
  }
  // archetype root named by its own node_id term (at0000.1)
  assertEquals(((spec.output as Obj).name as Obj).value, "Generic laboratory report");
});

Deno.test("D98: Coding into a DV_TEXT node is a term mapping (spec) or DV_CODED_TEXT (compat)", async () => {
  const j = job("toopenehr", "lib/lab.context");
  const run = async (profile: "spec" | "openfhir-compat") => {
    const r = await createFhirconnectAdapter({ profile, root }).run(j);
    return items(eventTree(r.output)).find((x) => x.archetype_node_id === "at0005")?.value as Obj;
  };
  const spec = await run("spec");
  const compat = await run("openfhir-compat");
  assertEquals(spec._type, "DV_TEXT");
  assert(Array.isArray(spec.mappings));
  assertEquals(compat._type, "DV_CODED_TEXT");
  assertEquals((compat.defining_code as Obj).code_string, "11502-2");
});

Deno.test("D99 + clamped occurrences: one Dosierung CLUSTER with both `when` events (Medikationseintrag)", async () => {
  const j = jobs.find((x) =>
    x.direction === "toopenehr" && x.contextLabel === "core/KDS_medikationseintrag.context" &&
    JSON.stringify(x.input).includes('"when":["CD","CD"]')
  )!;
  assert(j, "fixture with Timing.repeat.when [CD, CD]");
  const dosage = async (profile: "spec" | "openfhir-compat") => {
    const r = await createFhirconnectAdapter({ profile, root }).run(j);
    return items(eventTree(r.output)).filter((x) =>
      x.archetype_node_id === "openEHR-EHR-CLUSTER.dosage.v2"
    );
  };
  const spec = await dosage("spec");
  const compat = await dosage("openfhir-compat");
  assertEquals(spec.length, 1);
  assertEquals(compat.length, 1);
  const events = (d: Obj[]) =>
    items(items(d[0]).find((x) => String(x.archetype_node_id).includes("timing_daily")))
      .filter((x) => x.archetype_node_id === "at0039").length;
  assertEquals(events(spec), 0);
  assertEquals(events(compat), 2);
});

Deno.test("interoplab toFhir: one effective[x] type, coding stamps on every component, lexical Period.end", async () => {
  const j = job("tofhir", "core/interoplab.context");
  const r = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  assert(r.output, r.error);
  const obs = ((r.output as Obj).entry as { resource: Obj }[])[0].resource;
  assert(obs.effectivePeriod);
  assertEquals(obs.effectiveDateTime, undefined);
  assert(r.diagnostics.some((d) => /already holds/.test(d.message)));
  // time 2022-02-03T04:05:06 + width PT42H, no zone added
  assertEquals((obs.effectivePeriod as Obj).end, "2022-02-04T22:05:06");
  for (const c of obs.component as Obj[]) {
    for (const coding of ((c.code as Obj).coding as Obj[])) {
      assert(coding.system, JSON.stringify(c));
    }
  }
});
