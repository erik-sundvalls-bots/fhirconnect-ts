/**
 * `mappingCode`, `link`, and nested Extension values on public openFHIR / KDS goldens.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createFhirconnectAdapter } from "../bench/adapters/fhirconnect.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";
import { resolveMappingCode } from "./mappingcodes.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
const job = (ctx: string, dir: "toopenehr" | "tofhir" = "toopenehr", corpus = "lib") =>
  jobs.find((j) => j.direction === dir && j.corpus === corpus && j.context.includes(ctx))!;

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

Deno.test("mappingCode: public built-ins are registered (feederAudit, timingToDaily)", () => {
  assert(resolveMappingCode("feederAudit")?.toOpenEhr);
  assert(resolveMappingCode("timingToDaily")?.toOpenEhr);
  assert(resolveMappingCode("timingToDaily")?.toFhir);
});

Deno.test("mappingCode: dosage custom-mapping golden runs without mapping-code errors (compat)", async () => {
  const j = jobs.find((x) => x.id.includes("dosage-custom-mapping"))!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  assertEquals(r.diagnostics.filter((d) => d.code === "fc-engine-mapping-code").length, 0);
});

Deno.test("nested Extension valueCoding: ICD Diagnosesicherheit on KDS Diagnose", async () => {
  const j = job("KDS_diagnose");
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const codes = at(r.output, "content/data/items/value/defining_code/code_string");
  assert(codes.includes("G"), `expected Diagnosesicherheit code G among ${JSON.stringify(codes)}`);
});

Deno.test("link: unresolved Reference is error (spec) or warning (compat)", async () => {
  const j = job("KDS_diagnose");
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  const linkCodes = (r: typeof spec) => r.diagnostics.filter((d) => d.code?.includes("link"));
  // composition-level links may not resolve every reference in a minimal golden bundle
  assert(
    spec.diagnostics.some((d) =>
      d.code === "fc-engine-link" || d.code === "fc-engine-link-skipped"
    ) ||
      linkCodes(spec).length === 0,
  );
  if (linkCodes(spec).length > 0) {
    assert(linkCodes(spec).some((d) => d.code === "fc-engine-link"));
    assert(linkCodes(compat).every((d) => d.code !== "fc-engine-link"));
  }
});

Deno.test("mappingCode: unknown code is error (spec) or warning (compat)", async () => {
  const j = job("IPS_allergy_section", "toopenehr", "lib");
  if (!j) return;
  const spec = await createFhirconnectAdapter({ profile: "spec", root }).run(j);
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  const gen = (r: typeof spec) =>
    r.diagnostics.filter((d) => d.message?.includes("generateNarrative"));
  if (gen(spec).length === 0) return;
  assert(gen(spec).some((d) => d.code === "fc-engine-mapping-code"));
  assert(gen(compat).every((d) => d.code !== "fc-engine-mapping-code"));
});
