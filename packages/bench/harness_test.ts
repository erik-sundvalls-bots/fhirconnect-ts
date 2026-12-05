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

Deno.test("golden replay of stubs reports 0% F1 and does not crash", async () => {
  const adapter = createFhirconnectAdapter({ profile: "spec" });
  const report = await runGoldenReplay(root, adapter, "openfhir-compat");
  assertEquals(report.crashed, 0);
  assertEquals(report.n, 561);
  assert(report.failed === 561);
  assertEquals(report.meanF1, 0);
  assertEquals(report.meanRecall, 0);
  assert(report.byContext.length > 10);
  assert(report.cases.every((c) => c.error?.includes("fc-not-implemented")));
  assert(report.cases.every((c) => c.f1 === 0));
});

Deno.test("round-trip of stubs reports 0% F1 and does not crash", async () => {
  const adapter = createFhirconnectAdapter({ profile: "spec" });
  const report = await runRoundTrip(root, adapter, "roundtrip");
  assertEquals(report.crashed, 0);
  assertEquals(report.n, 561);
  assertEquals(report.meanF1, 0);
  assertEquals(report.kind, "roundtrip");
});

Deno.test("report markdown and JSON include per-context rows", async () => {
  const adapter = createFhirconnectAdapter();
  const golden = await runGoldenReplay(root, adapter, "openfhir-compat");
  const md = renderMarkdown({
    generatedAt: "2026-12-05T00:00:00Z",
    adapter: adapter.name,
    golden,
    openfhirRoundtripBar: OPENFHIR_ROUNDTRIP_BAR,
  });
  assert(md.includes("Golden replay"));
  assert(md.includes("| context |"));
  assert(md.includes("0.0%"));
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
