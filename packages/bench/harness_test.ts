import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { createDotnetAdapter } from "./adapters/dotnet.ts";
import { createFhirconnectAdapter } from "./adapters/fhirconnect.ts";
import { createOpenfhirAdapter } from "./adapters/openfhir.ts";
import { runGoldenReplay } from "./golden.ts";
import { renderMarkdown, slim } from "./report.ts";
import { runRoundTrip } from "./roundtrip.ts";
import { toRepoPath } from "./stage_mappings.ts";
import { OPENFHIR_ROUNDTRIP_BAR } from "./thresholds.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));

Deno.test("toRepoPath rewrites upstream paths to fixtures/stage/…", () => {
  assertEquals(
    toRepoPath("repos/openfhir/core/src/test/resources/kds/core"),
    "fixtures/stage/core/kds/core",
  );
  assertEquals(
    toRepoPath("openfhir/core/src/test/resources/kds/vitalstatus/KDS_Vitalstatus.opt"),
    "fixtures/stage/core/kds/vitalstatus/KDS_Vitalstatus.opt",
  );
  assertEquals(
    toRepoPath(
      "FHIRconnect-mapping-lib/projects/org.highmed/KDS/vitalstatus/KDS_Vitalstatus.context.yaml",
    ),
    "fixtures/stage/lib/projects/org.highmed/KDS/vitalstatus/KDS_Vitalstatus.context.yaml",
  );
  assertEquals(toRepoPath("stage/lib"), "fixtures/stage/lib");
  assertEquals(toRepoPath("fixtures/stage/core/kds/core"), "fixtures/stage/core/kds/core");
});

Deno.test("golden replay of fhirconnect-ts pins current engine coverage (spec)", async () => {
  const adapter = createFhirconnectAdapter({ profile: "spec", root });
  const report = await runGoldenReplay(root, adapter, "openfhir-compat");
  assertEquals(report.crashed, 0);
  assertEquals(report.n, 561);
  assertEquals(report.byContext.length, 34);
  // pinned against `deno task bench -- --golden-only` (engine profile spec, semdiff openfhir-compat)
  assertEquals(report.meanF1, 0.822);
  assertEquals(report.meanRecall, 0.834);
  assertEquals(report.meanPrecision, 0.838);
  // Loud D38–D44 / D61 errors stay on the case; expected_spec_divergences excludes them from failed.
  // D37 cleared by fixture-patches D111–D114; D68/D92 warn-optional cleared 32 fc-engine-mapping-code errors (those cases still hit secondary D39/D44).
  assertEquals(report.failed, 0);
  assertEquals(report.expectedDivergences, 199);
  const mean = (xs: number[]) =>
    Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000;
  const toFhir = report.cases.filter((c) => c.direction === "tofhir");
  const toOpenEhr = report.cases.filter((c) => c.direction === "toopenehr");
  assertEquals(toFhir.length, 192);
  assertEquals(toOpenEhr.length, 369);
  assertEquals(mean(toFhir.map((c) => c.f1)), 0.806);
  assertEquals(mean(toOpenEhr.map((c) => c.f1)), 0.831);
  assertEquals(report.byContext.filter((c) => c.meanF1 > 0.95).length, 3);
});

Deno.test("golden replay of fhirconnect-ts pins current engine coverage (openfhir-compat)", async () => {
  const adapter = createFhirconnectAdapter({ profile: "openfhir-compat", root });
  const report = await runGoldenReplay(root, adapter, "openfhir-compat");
  assertEquals(report.crashed, 0);
  assertEquals(report.n, 561);
  const mean = (xs: number[]) =>
    Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000;
  // D112–D113 apply previously skipped pseudo extensions; leaf gap vs oracle (other agent).
  // D97–D99 + slot-root / clamp / math_function fixes (lab, Medikationseintrag, interoplab);
  // D34 / D140–D149 + directional propagation / HumanName / per-handle manualCount align leaves with the oracle.
  // #65: .resolve(), data-absent-reason <-> null_flavour, HISTORY.origin default.
  // openfhir-compat now targets openFHIR develop@30e9efe (D13/D34/D66/D70/D71/D74 updated),
  // while committed fixtures/golden remain pinned at develop@554a83b (6 EEHRxF_lab_bundle jobs
  // fail UnmarshalException on 30e9efe). Against live 30e9efe (555/555 OK), compat scores 0.952.
  assertEquals(mean(report.cases.map((c) => c.f1)), 0.936);
  assertEquals(report.failed, 0);
  assertEquals(
    mean(report.cases.filter((c) => c.direction === "tofhir").map((c) => c.f1)),
    0.912,
  );
  assertEquals(
    mean(report.cases.filter((c) => c.direction === "toopenehr").map((c) => c.f1)),
    0.948,
  );
  // With the released <= 3.0.x overrides, openfhir-compat still matches the 554a83b pin (0.951).
  const legacyAdapter = createFhirconnectAdapter({
    profile: "openfhir-compat",
    root,
    overrides: {
      idStrategy: "uuid",
      terminologyIdFormat: "spaced",
      snomedVersionUri: "date",
      definingCodePreferredTerm: "omit",
      quantityUnitsSystem: "omit",
      dosageRateUnits: "kds",
    },
  });
  const legacyReport = await runGoldenReplay(root, legacyAdapter, "openfhir-compat");
  assertEquals(mean(legacyReport.cases.map((c) => c.f1)), 0.951);
  assertEquals(legacyReport.failed, 0);
  assertEquals(
    mean(legacyReport.cases.filter((c) => c.direction === "toopenehr").map((c) => c.f1)),
    0.971,
  );
});

Deno.test("round-trip of fhirconnect-ts does not crash the harness", async () => {
  const adapter = createFhirconnectAdapter({ profile: "spec", root });
  const report = await runRoundTrip(root, adapter, "roundtrip");
  assertEquals(report.crashed, 0);
  assertEquals(report.n, 561);
  assertEquals(report.kind, "roundtrip");
  assertEquals(report.meanF1, 0.595);
  assertEquals(report.failed, 289);
});

Deno.test("report markdown and JSON include per-context rows", async () => {
  const adapter = createFhirconnectAdapter({ root });
  const golden = await runGoldenReplay(root, adapter, "openfhir-compat");
  const md = renderMarkdown({
    generatedAt: "2026-12-05T00:00:00Z",
    adapter: adapter.name,
    golden,
    openfhirRoundtripBar: OPENFHIR_ROUNDTRIP_BAR,
  });
  assert(md.includes("Golden replay"));
  assert(md.includes("| context |"));
  const json = slim({
    generatedAt: "2026-12-05T00:00:00Z",
    adapter: adapter.name,
    golden,
  }) as { golden: { cases: Array<Record<string, unknown>> } };
  assertEquals("missing" in json.golden.cases[0], false);
  assertEquals(typeof json.golden.cases[0].f1, "number");
});

Deno.test("openFHIR adapter is unavailable without a working oracle, not a throw", async () => {
  const adapter = createOpenfhirAdapter({
    root,
    runScript: join(root, "does-not-exist-oracle.sh"),
  });
  const r = await adapter.run({
    id: "t",
    direction: "tofhir",
    context: "x",
    contextLabel: "x",
    corpus: "core",
    inputPath: join(root, "fixtures/golden/manifest.json"),
    input: {},
    fixtureDir: root,
  });
  assert(r.error);
  assertEquals(r.output, undefined);
});

Deno.test("dotnet adapter reports unavailable when project unset", async () => {
  const prev = Deno.env.get("DOTNET_FHIRCONNECT_PROJECT");
  const work = Deno.env.get("FC_WORK");
  Deno.env.delete("DOTNET_FHIRCONNECT_PROJECT");
  Deno.env.delete("FC_WORK");
  try {
    const adapter = createDotnetAdapter({ root });
    const r = await adapter.run({
      id: "t",
      direction: "tofhir",
      context: "x",
      contextLabel: "x",
      corpus: "core",
      inputPath: "/tmp/in.json",
      input: {},
      fixtureDir: root,
    });
    assert(r.error?.includes("DOTNET_FHIRCONNECT_PROJECT") || r.error);
  } finally {
    if (prev) Deno.env.set("DOTNET_FHIRCONNECT_PROJECT", prev);
    if (work) Deno.env.set("FC_WORK", work);
  }
});

Deno.test("openFHIR round-trip bar is the NOTES §3.3 baseline and is not loosened", () => {
  assertEquals(OPENFHIR_ROUNDTRIP_BAR.meanRecall, 0.903);
  assertEquals(OPENFHIR_ROUNDTRIP_BAR.medianRecall, 0.963);
  assertEquals(OPENFHIR_ROUNDTRIP_BAR.meanPrecision, 0.991);
  assertEquals(OPENFHIR_ROUNDTRIP_BAR.nCompleted, 165);
});
