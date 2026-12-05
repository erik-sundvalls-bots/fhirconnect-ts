import { assert, assertEquals, assertThrows } from "@std/assert";
import { classifyLeaf, normalizeGeneratedNow, tagDivergences } from "./dids.ts";
import {
  buildMatrixDocument,
  pairwiseCell,
  renderMatrixMarkdown,
  runAdapterOnJobs,
  vsSpec,
} from "./matrix.ts";
import { probeDotnet, probeOpenfhir } from "./probe.ts";
import type { AdapterResult, BenchJob, EngineAdapter } from "./types.ts";

function job(partial: Partial<BenchJob> & { id: string }): BenchJob {
  return {
    direction: "tofhir",
    context: "ctx.yml",
    contextLabel: "core/ctx",
    corpus: "core",
    inputPath: `/tmp/${partial.id}.json`,
    input: { n: 1 },
    fixtureDir: "/tmp",
    expected: { resourceType: "Bundle", entry: [] },
    ...partial,
  };
}

function stub(name: string, outputs: Record<string, unknown | "error" | "throw">): EngineAdapter {
  return {
    name,
    run(j: BenchJob): Promise<AdapterResult> {
      const v = outputs[j.id];
      if (v === "throw") throw new Error(`boom:${j.id}`);
      if (v === "error" || v === undefined) {
        return Promise.resolve({
          error: `failed:${j.id}`,
          diagnostics: [{ code: "stub-error", message: `failed:${j.id}` }],
          ms: 1,
        });
      }
      return Promise.resolve({ output: v, diagnostics: [], ms: 2 });
    },
  };
}

const oracleA = {
  resourceType: "Bundle",
  entry: [{ resource: { resourceType: "Observation", valueInteger: 1 } }],
};
const oracleB = {
  resourceType: "Bundle",
  territory: { code: "SE" },
  entry: [{ resource: { resourceType: "Observation", valueInteger: 2 } }],
};

Deno.test("D-id classifier: D10 territory, D13 hash-uuid, D12 Provenance, D15 _type, D08 dates", () => {
  assertEquals(classifyLeaf("/language/territory/code_string", "SE", "DE"), "D10");
  assertEquals(
    classifyLeaf("/entry[]/resource/id", undefined, "#aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
    "D13",
  );
  assertEquals(
    classifyLeaf("/entry[]/resource/fullUrl", "http://x", "#aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
    "D13",
  );
  assertEquals(classifyLeaf("/entry[]/resource/resourceType", undefined, "Provenance"), "D12");
  assertEquals(classifyLeaf("/content/_type", undefined, "HISTORY"), "D15");
  assertEquals(
    classifyLeaf("/effectiveDateTime", "2020-01-01T00:00:00Z", "2020-01-01T01:00:00+01:00"),
    "D08",
  );
  assertEquals(classifyLeaf("/entry[]/resource/valueInteger", 1, 2), undefined);
});

Deno.test("tagDivergences attributes territory and hash ids, leaves untagged integers alone", () => {
  const expected = {
    territory: { code_string: "SE" },
    entry: [{ resource: { resourceType: "Observation", id: "abc", valueInteger: 1 } }],
  };
  const actual = {
    territory: { code_string: "DE" },
    entry: [{
      resource: {
        resourceType: "Observation",
        id: "#aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        valueInteger: 2,
      },
    }],
  };
  const tags = tagDivergences(expected, actual);
  assertEquals(tags.map((t) => t.id), ["D10", "D13"]);
  assert(tags.find((t) => t.id === "D10")!.leaves >= 1);
  assert(tags.find((t) => t.id === "D13")!.leaves >= 1);
});

Deno.test("pairwise F1 is exact, and the diagonal is 1.0", async () => {
  const jobs = [
    job({ id: "j1", expected: oracleA }),
    job({ id: "j2", expected: oracleB }),
  ];
  const a = await runAdapterOnJobs(
    stub("A", { j1: { x: 1 }, j2: { x: 1, y: 2 } }),
    jobs,
  );
  const b = await runAdapterOnJobs(
    stub("B", { j1: { x: 1 }, j2: { x: 1 } }),
    jobs,
  );
  const aa = pairwiseCell(a, a, jobs);
  assertEquals(aa.meanF1, 1);
  assertEquals(aa.nBothOk, 2);
  const ab = pairwiseCell(a, b, jobs);
  // diff(A, B): j1 {x:1} vs {x:1} → F1 1;
  // j2 {x:1,y:2} vs {x:1} → recall 0.5, precision 1, F1 1/3
  assertEquals(ab.nBothOk, 2);
  assertEquals(ab.meanF1, Math.round(((1 + 2 / 3) / 2) * 1000) / 1000);
  assertEquals(ab.meanRecall, 0.75);
  assertEquals(ab.meanPrecision, 1);
});

Deno.test("vsSpec: failed conversions score F1 0 and do not hide the count", async () => {
  const jobs = [
    job({ id: "ok", expected: { a: 1 } }),
    job({ id: "no", expected: { a: 1 } }),
  ];
  const run = await runAdapterOnJobs(stub("S", { ok: { a: 1 }, no: "error" }), jobs);
  const v = vsSpec(run, jobs);
  assertEquals(v.n, 2);
  assertEquals(v.nOk, 1);
  assertEquals(v.nError, 1);
  assertEquals(v.meanF1, 0.5);
  assertEquals(v.meanRecall, 0.5);
});

Deno.test("adapter throws are counted as crashes and still appear in the matrix", async () => {
  const jobs = [job({ id: "t1", expected: { a: 1 } }), job({ id: "t2", expected: { a: 1 } })];
  const run = await runAdapterOnJobs(stub("T", { t1: "throw", t2: { a: 1 } }), jobs);
  assertEquals(run.crashed, 1);
  assertEquals(run.nOk, 1);
  assertEquals(run.nError, 1);
  const v = vsSpec(run, jobs);
  assertEquals(v.meanF1, 0.5);
});

Deno.test("buildMatrixDocument fails loudly on empty runs or a missing result", async () => {
  const jobs = [job({ id: "j", expected: { a: 1 } })];
  assertThrows(() => buildMatrixDocument(jobs, [], []), Error, "no adapter runs");
  const run = await runAdapterOnJobs(stub("A", { j: { a: 1 } }), jobs);
  run.results.delete("j");
  assertThrows(() => buildMatrixDocument(jobs, [run], []), Error, "result count mismatch");
});

Deno.test("matrix markdown has the F1 grid, vs-oracle table, timing, and D-ids", async () => {
  const jobs = [
    job({
      id: "t",
      expected: { territory: { code_string: "SE" }, valueInteger: 1 },
    }),
  ];
  const run = await runAdapterOnJobs(
    stub("oracle-like", { t: { territory: { code_string: "DE" }, valueInteger: 1 } }),
    jobs,
  );
  const doc = buildMatrixDocument(
    jobs,
    [run],
    [{ name: "dotnet", reason: "no CLI" }],
    "2026-12-05T00:00:00Z",
  );
  const md = renderMatrixMarkdown(doc);
  assert(md.includes("Pairwise mean F1"));
  assert(md.includes("oracle-like"));
  assert(md.includes("100.0%")); // diagonal
  assert(md.includes("D10"));
  assert(md.includes("Skipped adapters"));
  assert(md.includes("dotnet"));
  assert(md.includes("cold (ms)"));
  assert(md.includes("RSS high-water"));
  assert(doc.perf[0].coldMs >= 0);
  assert(doc.perf[0].memoryHighWaterBytes > 0);
  assertEquals(doc.vsSpec[0].tags[0].id, "D10");
});

Deno.test("generated-now start_time is tagged D10 and does not lower matrix F1", async () => {
  const expected = {
    context: { start_time: { value: "2026-12-05T10:17:05.350465136+01:00" } },
    valueInteger: 1,
  };
  const actual = {
    context: { start_time: { value: "2026-12-05T10:58:56.778449459+01:00" } },
    valueInteger: 1,
  };
  const tags = tagDivergences(expected, actual);
  assertEquals(tags.map((t) => t.id), ["D10"]);
  const jobs = [job({ id: "now", expected })];
  const run = await runAdapterOnJobs(stub("O", { now: actual }), jobs);
  const v = vsSpec(run, jobs);
  assertEquals(v.meanF1, 1);
  assertEquals(v.tags[0].id, "D10");
  const n = normalizeGeneratedNow(actual) as { context: { start_time: { value: string } } };
  assertEquals(n.context.start_time.value, "<generated-now>");
});

Deno.test("openFHIR and dotnet probes fail closed when the toolchain is absent", async () => {
  const prevWork = Deno.env.get("FC_WORK");
  const prevProj = Deno.env.get("DOTNET_FHIRCONNECT_PROJECT");
  const prevRoot = Deno.env.get("DOTNET_ROOT");
  Deno.env.delete("FC_WORK");
  Deno.env.delete("DOTNET_FHIRCONNECT_PROJECT");
  Deno.env.delete("DOTNET_ROOT");
  try {
    const of = await probeOpenfhir("/tmp/does-not-exist-fhirconnect-root");
    assertEquals(of.available, false);
    assert(of.reason);
    const dn = await probeDotnet("/tmp/does-not-exist-fhirconnect-root");
    assertEquals(dn.available, false);
    assert(dn.reason);
  } finally {
    if (prevWork) Deno.env.set("FC_WORK", prevWork);
    if (prevProj) Deno.env.set("DOTNET_FHIRCONNECT_PROJECT", prevProj);
    if (prevRoot) Deno.env.set("DOTNET_ROOT", prevRoot);
  }
});
