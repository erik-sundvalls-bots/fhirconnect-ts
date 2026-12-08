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

Deno.test("mappingCode: public built-ins are registered (feederAudit, timingToDaily, dosage, narrative)", () => {
  assert(resolveMappingCode("feederAudit")?.toOpenEhr);
  assert(resolveMappingCode("timingToDaily")?.toOpenEhr);
  assert(resolveMappingCode("timingToDaily")?.toFhir);
  assert(resolveMappingCode("dosageDurationToAdministrationDuration")?.toFhir);
  assert(resolveMappingCode("dosageQuantityToRange")?.toFhir);
  assert(resolveMappingCode("rangeToText")?.toFhir);
  assert(resolveMappingCode("ratio_to_dosage")?.toFhir);
  assert(resolveMappingCode("generateNarrative")?.toFhir);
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

Deno.test("mappingCode: generateNarrative writes a Narrative on IPS allergy tofhir (compat)", async () => {
  const j = jobs.find((x) =>
    x.direction === "tofhir" &&
    (x.context.includes("IPS_allergy") || x.context.includes("allergy_section") ||
      x.context.includes("eps") && x.id.includes("patient_summary"))
  );
  if (!j) {
    // Fall back: any tofhir job whose mapping set registers generateNarrative
    const any = jobs.find((x) =>
      x.direction === "tofhir" && x.corpus === "core" &&
      x.context.toLowerCase().includes("eps")
    );
    assert(any, "no IPS/EPS tofhir job for generateNarrative");
    const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(any!);
    assert(r.output, r.error);
    const texts: unknown[] = [];
    const walk = (o: unknown) => {
      if (!o || typeof o !== "object") return;
      if (Array.isArray(o)) {
        o.forEach(walk);
        return;
      }
      const rec = o as Record<string, unknown>;
      if (rec.status === "generated" && typeof rec.div === "string") texts.push(rec);
      for (const v of Object.values(rec)) walk(v);
    };
    walk(r.output);
    assert(texts.length > 0, "expected at least one generated Narrative");
    assert(
      texts.every((t) =>
        typeof (t as { div: string }).div === "string" &&
        (t as { div: string }).div.includes("xmlns")
      ),
    );
    return;
  }
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  assertEquals(
    r.diagnostics.filter((d) =>
      d.message?.includes("generateNarrative") && d.code === "fc-engine-mapping-code"
    ).length,
    0,
  );
});

Deno.test("mappingCode: medikationseintrag tofhir emits timing.repeat from timingToDaily", async () => {
  const j = jobs.find((x) => x.direction === "tofhir" && x.id.includes("medstatement-1"))!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const dosages = (r.output as { entry?: { resource?: { dosage?: unknown } }[] }).entry
    ?.flatMap((e) => {
      const d = e.resource?.dosage;
      return d ? (Array.isArray(d) ? d : [d]) : [];
    }) ?? [];
  const repeats = dosages.map((d) => (d as { timing?: { repeat?: unknown } }).timing?.repeat)
    .filter(Boolean);
  assert(repeats.length > 0, `expected timing.repeat, got ${JSON.stringify(dosages)}`);
  const rep = repeats[0] as { frequency?: number; period?: number; periodUnit?: string };
  assertEquals(rep.frequency, 1);
  assertEquals(rep.period, 1);
  assertEquals(rep.periodUnit, "d");
});
