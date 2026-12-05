import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createSliceAdapter } from "./adapters/slice.ts";
import { runGoldenReplay } from "./golden.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const vitalstatus = (j: { direction: string; context: string }) =>
  j.direction === "toopenehr" && j.context.includes("KDS_Vitalstatus");

Deno.test("WP8 slice: KDS Vitalstatus FHIR->openEHR vs oracle goldens (compat profile)", async () => {
  const r = await runGoldenReplay(
    root,
    createSliceAdapter({ root, profile: "openfhir-compat" }),
    "openfhir-compat",
    vitalstatus,
  );
  assertEquals(r.n, 16);
  assertEquals(r.crashed, 0);
  // every case produced a composition that the strict canonical deserializer accepts
  assert(r.cases.every((c) => c.error === undefined), JSON.stringify(r.cases.find((c) => c.error)));
  // almost nothing the oracle emits is missing (6 cases differ only in DV_DATE_TIME padding) ...
  assert(r.meanRecall >= 0.99, `mean recall ${r.meanRecall}`);
  // ... and the only extras are the known ones (WP8-1/D08/WP4 template_id), see docs/BENCH.md
  assert(r.meanF1 >= 0.97, `mean F1 ${r.meanF1} fell below the slice floor 0.97`);
  for (const c of r.cases) assert(c.f1 >= 0.96, `${c.id}: F1 ${c.f1}`);
});

Deno.test("WP8 slice: spec profile refuses an unbound FHIR code loudly", async () => {
  const r = await runGoldenReplay(
    root,
    createSliceAdapter({ root, profile: "spec" }),
    "spec",
    vitalstatus,
  );
  // status (FHIR `code`) has no terminology in the mapping: error diagnostic on every case
  assert(r.cases.every((c) => c.error?.includes("fc-datatype-missing-hint")));
});

Deno.test("WP8 slice: other contexts / directions fail cleanly, not by crashing", async () => {
  const r = await runGoldenReplay(
    root,
    createSliceAdapter({ root }),
    "openfhir-compat",
    (j) => j.context.includes("KDS_Diagnose") || j.direction === "tofhir",
  );
  assertEquals(r.crashed, 0);
  assert(r.n > 100);
});
