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
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  const display = (r: typeof spec) =>
    r.diagnostics.filter((d) => /without `display`/.test(d.message)).length;
  assert(display(spec) > 0);
  assertEquals(display(compat), 0);
  assert(compat.diagnostics.some((d) => d.code === "fc-datatype-skipped"));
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

/** Number of POINT_EVENT / INTERVAL_EVENT objects in canonical JSON. */
function events(o: unknown): number {
  if (Array.isArray(o)) return o.reduce((n: number, x) => n + events(x), 0);
  if (o === null || typeof o !== "object") return 0;
  const r = o as Record<string, unknown>;
  return (r._type === "POINT_EVENT" || r._type === "INTERVAL_EVENT" ? 1 : 0) +
    Object.values(r).reduce((n: number, x) => n + events(x), 0 as number);
}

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
