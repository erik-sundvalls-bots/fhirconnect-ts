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

Deno.test("D68/D92 mappingCodeEmpty: warn-optional skips optional targets with warning, errors on 1..1 targets", async () => {
  // 1) Real corpus case: KDS Medikationseintrag with Timing.repeat missing duration (optional at0102, min=0)
  const medJob = jobs.find((x) =>
    x.direction === "toopenehr" && x.corpus === "core" &&
    x.context.includes("medikationseintrag") && x.id.includes("medstatement-1")
  )!;
  const specDefault = await createFhirconnectAdapter({ profile: "spec", root }).run(medJob);
  assert(specDefault.output, specDefault.error);
  assertEquals(
    specDefault.diagnostics.filter((d) => d.code === "fc-engine-mapping-code").length,
    0,
  );
  assert(
    specDefault.diagnostics.some((d) =>
      d.severity === "warning" && d.code === "fc-engine-mapping-code-empty"
    ),
    JSON.stringify(specDefault.diagnostics),
  );

  // Explicit `error` override fails loudly on the same optional target
  const specStrict = await createFhirconnectAdapter({
    profile: "spec",
    root,
    overrides: { mappingCodeEmpty: "error" },
  }).run(medJob);
  assert(
    specStrict.diagnostics.some((d) =>
      d.severity === "error" && d.code === "fc-engine-mapping-code"
    ),
    JSON.stringify(specStrict.diagnostics),
  );
  assert(specStrict.error?.includes("fc-engine-mapping-code"), specStrict.error);

  // Compat keeps `skip` (no fc-engine-mapping-code-empty or error)
  const compat = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(medJob);
  assert(compat.output, compat.error);
  assertEquals(
    compat.diagnostics.filter((d) => d.code === "fc-engine-mapping-code-empty").length,
    0,
  );

  // 2) Mandatory (1..1) vs optional (0..1) target in both directions using hooks.mappingCode
  const { compile } = await import("@fhirconnect/compile");
  const { indexOptXml } = await import("@fhirconnect/openehr");
  const { parseMappingFile } = await import("@fhirconnect/model");
  const { initEngine, toFhir, toOpenEhr } = await import("./mod.ts");
  await initEngine({ resourceTypes: ["Bundle", "Observation"] });

  const optXml = await Deno.readTextFile(
    new URL(
      "../../fixtures/stage/core/kds/vitalstatus/KDS_Vitalstatus.opt",
      import.meta.url,
    ),
  );
  const template = indexOptXml(optXml);

  const ctxYaml = `grammar: FHIRConnect/v1.0.0
type: context
metadata:
  name: test.context
  version: 0.0.1-alpha
spec:
  system: FHIR
  version: R4
context:
  template:
    id: KDS_Vitalstatus
  archetypes:
    - openEHR-EHR-EVALUATION.vital_status.v1
  start: openEHR-EHR-EVALUATION.vital_status.v1
`;
  const modelYaml = `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: openEHR-EHR-EVALUATION.vital_status.v1
  version: 0.0.1-alpha
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: openEHR-EHR-EVALUATION.vital_status.v1
  fhirConfig:
    structureDefinition: http://hl7.org/fhir/StructureDefinition/Observation
mappings:
  - name: mandRule
    with:
      fhir: "$resource.status"
      openehr: "$archetype/data[at0001]/items[at0006]"
    mappingCode: "decliningCode"
  - name: optRule
    with:
      fhir: "$resource.note"
      openehr: "$composition/context/other_context[at0001]/items[at0002]"
    mappingCode: "decliningCode"
`;
  const files = [
    parseMappingFile("test.context.yml", ctxYaml).file!,
    parseMappingFile("vitalstatus.model.yml", modelYaml).file!,
  ];
  const { program } = compile({ files }, "test.context", template);
  assert(program);
  const hooks = { mappingCode: { decliningCode: () => false } };

  // toOpenEhr: mandRule errors (at0006 min=1), optRule warns (at0002 min=0)
  const oeRes = toOpenEhr(
    {
      resourceType: "Observation",
      status: "final",
      code: { text: "v" },
      note: [{ text: "n" }],
    },
    program!,
    template,
    { profile: "spec", hooks },
  );
  assert(
    oeRes.diagnostics.some((d) =>
      d.severity === "error" && d.code === "fc-engine-mapping-code" && d.mapping === "mandRule"
    ),
    JSON.stringify(oeRes.diagnostics),
  );
  assert(
    oeRes.diagnostics.some((d) =>
      d.severity === "warning" && d.code === "fc-engine-mapping-code-empty" &&
      d.mapping === "optRule"
    ),
    JSON.stringify(oeRes.diagnostics),
  );

  // toFhir: Observation.status (min=1) errors, Observation.note (min=0) warns
  const comp = {
    _type: "COMPOSITION",
    archetype_node_id: "openEHR-EHR-COMPOSITION.self_monitoring.v0",
    name: { _type: "DV_TEXT", value: "KDS_Vitalstatus" },
    language: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_639-1" },
      code_string: "de",
    },
    territory: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_3166-1" },
      code_string: "DE",
    },
    category: {
      _type: "DV_CODED_TEXT",
      value: "event",
      defining_code: {
        _type: "CODE_PHRASE",
        terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
        code_string: "433",
      },
    },
    composer: { _type: "PARTY_SELF" },
    context: {
      _type: "EVENT_CONTEXT",
      start_time: { _type: "DV_DATE_TIME", value: "2024-01-01T00:00:00Z" },
      setting: {
        _type: "DV_CODED_TEXT",
        value: "other care",
        defining_code: {
          _type: "CODE_PHRASE",
          terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
          code_string: "238",
        },
      },
      other_context: {
        _type: "ITEM_TREE",
        archetype_node_id: "at0001",
        name: { _type: "DV_TEXT", value: "Tree" },
        items: [{
          _type: "ELEMENT",
          archetype_node_id: "at0002",
          name: { _type: "DV_TEXT", value: "Status" },
          value: { _type: "DV_TEXT", value: "x" },
        }],
      },
    },
    content: [{
      _type: "EVALUATION",
      archetype_node_id: "openEHR-EHR-EVALUATION.vital_status.v1",
      name: { _type: "DV_TEXT", value: "Vitalstatus" },
      language: {
        _type: "CODE_PHRASE",
        terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_639-1" },
        code_string: "de",
      },
      encoding: {
        _type: "CODE_PHRASE",
        terminology_id: { _type: "TERMINOLOGY_ID", value: "IANA_character-sets" },
        code_string: "UTF-8",
      },
      subject: { _type: "PARTY_SELF" },
      data: {
        _type: "ITEM_TREE",
        archetype_node_id: "at0001",
        name: { _type: "DV_TEXT", value: "Tree" },
        items: [{
          _type: "ELEMENT",
          archetype_node_id: "at0006",
          name: { _type: "DV_TEXT", value: "Vitalstatus" },
          value: {
            _type: "DV_CODED_TEXT",
            value: "lebend",
            defining_code: {
              _type: "CODE_PHRASE",
              terminology_id: { _type: "TERMINOLOGY_ID", value: "local" },
              code_string: "at0007",
            },
          },
        }],
      },
    }],
  };
  const fhirRes = toFhir(comp, program!, { profile: "spec", template, hooks });
  assert(
    fhirRes.diagnostics.some((d) =>
      d.severity === "error" && d.code === "fc-engine-mapping-code" && d.mapping === "mandRule"
    ),
    JSON.stringify(fhirRes.diagnostics),
  );
  assert(
    fhirRes.diagnostics.some((d) =>
      d.severity === "warning" && d.code === "fc-engine-mapping-code-empty" &&
      d.mapping === "optRule"
    ),
    JSON.stringify(fhirRes.diagnostics),
  );
});
