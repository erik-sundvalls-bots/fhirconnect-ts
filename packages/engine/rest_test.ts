import { assertEquals, assertExists } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { compile } from "@fhirconnect/compile";
import { parseMappingFile } from "@fhirconnect/model";
import { indexOptXml } from "@fhirconnect/openehr";
import {
  buildProvenance,
  checkUnknownContextParams,
  handleToFhir,
  handleToOpenEhr,
  initEngine,
  parseToFhirRequest,
  parseToOpenEhrRequest,
  SPEC_DEFAULTS,
} from "./mod.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const fixtures = join(root, "fixtures/golden/spec-rest-api");

Deno.test("D30: unknown context params reject (spec) or warn (ignore)", () => {
  const reject = checkUnknownContextParams(["foo"], { unknownContextParams: "reject" });
  assertEquals(reject[0]?.severity, "error");
  assertEquals(reject[0]?.divergence, "D30");
  assertEquals(reject[0]?.code, "fc-rest-unknown-context");

  const warn = checkUnknownContextParams(["foo", "bar"], { unknownContextParams: "ignore" });
  assertEquals(warn[0]?.severity, "warning");
  assertEquals(warn[0]?.divergence, "D30");

  assertEquals(checkUnknownContextParams([], SPEC_DEFAULTS), []);
});

Deno.test("parseToFhirRequest: canonical Parameters + known context fields", async () => {
  const body = JSON.parse(
    await Deno.readTextFile(join(fixtures, "tofhir-canonical.request.json")),
  );
  const { request, diagnostics } = parseToFhirRequest(body, {}, { unknownContextParams: "reject" });
  assertEquals(diagnostics, []);
  assertExists(request);
  assertEquals(request.direct, false);
  assertEquals(request.context.ehr_id, "53d89df2-5501-4455-9a65-565a5d1ddb7c");
  assertEquals(request.context.patient?.reference, "Patient/123");
  assertEquals(request.context.who?.reference, "Practitioner/456");
  assertEquals(request.context.onBehalfOf?.reference, "Organization/charite");
  assertEquals((request.composition as { _type?: string })._type, "COMPOSITION");
});

Deno.test("parseToFhirRequest: flat Parameters requires templateId", async () => {
  const body = JSON.parse(await Deno.readTextFile(join(fixtures, "tofhir-flat.request.json")));
  const { request, diagnostics } = parseToFhirRequest(body);
  assertEquals(diagnostics, []);
  assertExists(request);
  assertEquals(request.templateId, "Blood Pressure");
  assertEquals(request.context.ehr_id, "53d89df2-5501-4455-9a65-565a5d1ddb7c");
});

Deno.test("parseToFhirRequest: D30 rejects unknown nested context field", () => {
  const body = {
    resourceType: "Parameters",
    parameter: [
      { name: "composition", valueString: '{"_type":"COMPOSITION"}' },
      {
        name: "context",
        part: [
          { name: "ehr_id", valueString: "e1" },
          { name: "unexpected", valueString: "x" },
        ],
      },
    ],
  };
  const { request, diagnostics } = parseToFhirRequest(body, {}, { unknownContextParams: "reject" });
  assertEquals(request, undefined);
  assertEquals(diagnostics.some((d) => d.code === "fc-rest-unknown-context"), true);
});

Deno.test("parseToFhirRequest: D30 ignore keeps the request and warns", () => {
  const body = {
    resourceType: "Parameters",
    parameter: [
      { name: "composition", valueString: '{"_type":"COMPOSITION"}' },
      { name: "context", part: [{ name: "weird", valueString: "x" }] },
    ],
  };
  const { request, diagnostics } = parseToFhirRequest(body, {}, {
    unknownContextParams: "ignore",
  });
  assertExists(request);
  assertEquals(diagnostics[0]?.severity, "warning");
});

Deno.test("parseToFhirRequest: direct canonical Composition", async () => {
  const body = JSON.parse(
    await Deno.readTextFile(join(fixtures, "tofhir-direct-canonical.composition.json")),
  );
  const { request, diagnostics } = parseToFhirRequest(body, { templateId: "KDS_Fall_einfach" });
  assertEquals(diagnostics, []);
  assertExists(request);
  assertEquals(request.direct, true);
  assertEquals(request.templateId, "KDS_Fall_einfach");
});

Deno.test("parseToOpenEhrRequest: Bundle body + format query", () => {
  const body = {
    resourceType: "Bundle",
    type: "collection",
    entry: [{ resource: { resourceType: "Observation", status: "final" } }],
  };
  const { request, diagnostics } = parseToOpenEhrRequest(body, { format: "flat" });
  assertEquals(diagnostics, []);
  assertExists(request);
  assertEquals(request.format, "flat");
  assertEquals(request.direct, true);
});

Deno.test("buildProvenance: targets Bundle entries and carries who / onBehalfOf", () => {
  const bundle = {
    resourceType: "Bundle" as const,
    type: "collection",
    entry: [
      { fullUrl: "urn:uuid:a", resource: { resourceType: "Observation", id: "a" } },
      { fullUrl: "urn:uuid:b", resource: { resourceType: "Observation", id: "b" } },
    ],
  };
  const prov = buildProvenance(bundle, {
    templateId: "Blood Pressure",
    who: { reference: "Practitioner/456" },
    onBehalfOf: { reference: "Organization/charite" },
    recorded: "2026-12-08T00:00:00Z",
  });
  assertEquals(prov.resourceType, "Provenance");
  const p = prov as unknown as {
    recorded: string;
    target: { reference: string }[];
    agent: { who: { reference: string }; onBehalfOf: { reference: string } }[];
  };
  assertEquals(p.recorded, "2026-12-08T00:00:00Z");
  assertEquals(p.target.length, 2);
  assertEquals(p.agent[0].who.reference, "Practitioner/456");
  assertEquals(p.agent[0].onBehalfOf.reference, "Organization/charite");
});

Deno.test("$tofhir / $toopenehr handlers round-trip Vitalstatus through Parameters", async () => {
  await initEngine({ resourceTypes: "*" });
  // Same load set as packages/engine/slice_test.ts (lib Vitalstatus).
  const ROOT = new URL("../../fixtures/", import.meta.url);
  async function load(base: string, rels: string[]) {
    const files = [];
    for (const rel of rels) {
      const url = new URL(`stage/${base}/${rel}`, ROOT);
      const isDir = (await Deno.stat(url)).isDirectory;
      const paths = isDir
        ? [...Deno.readDirSync(url)].filter((e) => /\.ya?ml$/.test(e.name)).map((e) =>
          `${rel}/${e.name}`
        )
        : [rel];
      for (const p of paths) {
        const r = parseMappingFile(p, await Deno.readTextFile(new URL(`stage/${base}/${p}`, ROOT)));
        assertEquals(r.diagnostics.filter((d) => d.severity === "error"), [], p);
        files.push(r.file!);
      }
    }
    return files;
  }
  const files = await load("lib", [
    "projects/org.highmed/KDS/vitalstatus",
    "model/evaluation/org.openehr/vital_status.v1.yml",
    "model/composition/org.openehr/report.v1.Observation.yml",
    "model/cluster/org.openehr/case_identification.v0.yml",
  ]);
  const optUrl = new URL(
    "stage/lib/projects/org.highmed/KDS/resources/openehr/templates/KDS_Vitalstatus.opt",
    ROOT,
  );
  const template = indexOptXml(await Deno.readTextFile(optUrl));
  const compiled = compile({ files }, "KDS_Vitalstatus.context", template, {
    resolution: "first-wins",
    unresolvedName: "skip",
    missingTemplateNode: "skip",
  });
  assertExists(compiled.program, JSON.stringify(compiled.diagnostics.slice(0, 5)));

  const goldenIn = new URL(
    "golden/lib/projects_org_highmed_KDS_vitalstatus_KDS_Vitalstatus_context_yaml/tofhir/000/input.json",
    ROOT,
  );
  const composition = JSON.parse(await Deno.readTextFile(goldenIn));
  const toFhirOut = handleToFhir(
    {
      resourceType: "Parameters",
      parameter: [
        { name: "composition", valueString: JSON.stringify(composition) },
        {
          name: "context",
          part: [
            { name: "ehr_id", valueString: "ehr-1" },
            { name: "who", valueReference: { reference: "Device/test" } },
          ],
        },
      ],
    },
    {},
    {
      program: compiled.program,
      template,
      options: { profile: "openfhir-compat", emitProvenance: true, template },
      now: () => "2026-12-08T00:00:00Z",
    },
  );
  assertEquals(toFhirOut.status, 200);
  assertEquals((toFhirOut.resource as { resourceType: string }).resourceType, "Bundle");
  const entries = (toFhirOut.resource as { entry: { resource: { resourceType: string } }[] })
    .entry;
  assertEquals(entries.some((e) => e.resource.resourceType === "Provenance"), true);
  assertEquals(entries.some((e) => e.resource.resourceType === "Observation"), true);

  const fhirBundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: entries.filter((e) => e.resource.resourceType !== "Provenance"),
  };
  const wrapped = handleToOpenEhr(
    {
      resourceType: "Parameters",
      parameter: [{ name: "bundle", resource: fhirBundle as never }],
    },
    { format: "canonical" },
    {
      program: compiled.program,
      template,
      options: { profile: "openfhir-compat" },
    },
  );
  assertEquals(wrapped.status, 200);
  assertEquals((wrapped.resource as { resourceType: string }).resourceType, "Parameters");
  const compParam = (wrapped.resource as { parameter: { name: string; valueString?: string }[] })
    .parameter.find((p) => p.name === "composition");
  assertExists(compParam?.valueString);
  assertEquals(JSON.parse(compParam.valueString)._type, "COMPOSITION");
});
