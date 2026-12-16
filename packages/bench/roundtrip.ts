/**
 * Round-trip runner.
 * openEHR→FHIR→openEHR for tofhir fixtures (input is a composition).
 * FHIR→openEHR→FHIR for toopenehr fixtures (input is a FHIR resource).
 * Adapter failures are scored as 0% F1, not a harness crash.
 */
import {
  flatToCanonical,
  indexOptXml,
  isFlat,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import type { IgnoreProfile } from "./semdiff.ts";
import { loadExperimentalJobs, loadGoldenJobs } from "./corpus.ts";
import { aggregate, scoreCase } from "./aggregate.ts";
import type { AdapterResult, BenchJob, CaseScore, EngineAdapter, MatrixReport } from "./types.ts";

async function safeRun(adapter: EngineAdapter, job: BenchJob): Promise<AdapterResult> {
  try {
    return await adapter.run(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      error: message,
      diagnostics: [{ code: "adapter-threw", message }],
      ms: 0,
    };
  }
}

export async function runRoundTrip(
  root: string,
  adapter: EngineAdapter,
  profile: IgnoreProfile = "roundtrip",
  corpus: "golden" | "experimental" | "all" = "golden",
): Promise<MatrixReport> {
  const loadedGolden = corpus === "experimental"
    ? { jobs: [], problems: [] }
    : await loadGoldenJobs(root, { withExpected: true });
  const loadedExp = corpus === "golden"
    ? { jobs: [], problems: [] }
    : await loadExperimentalJobs(root, { withExpected: true });
  const problems = [...loadedGolden.problems, ...loadedExp.problems];
  const jobs = [...loadedGolden.jobs, ...loadedExp.jobs];
  if (problems.length) {
    throw new Error(
      `golden corpus problems (${problems.length}): ${problems.slice(0, 5).join("; ")}`,
    );
  }
  const tplCache = new Map<string, OpenEhrTemplateIndex>();
  const expectedFor = async (job: BenchJob): Promise<unknown> => {
    if (job.direction !== "tofhir" || !job.opt || !isFlat(job.input)) return job.input;
    let tpl = tplCache.get(job.opt);
    if (!tpl) {
      tpl = indexOptXml(await Deno.readTextFile(job.opt));
      tplCache.set(job.opt, tpl);
    }
    return flatToCanonical(job.input as Record<string, unknown>, tpl, { dialect: "ehrbase" });
  };
  const cases: CaseScore[] = [];
  const crashed = 0;
  for (const job of jobs) {
    const midDirection = job.direction === "tofhir" ? "toopenehr" : "tofhir";
    const expected = await expectedFor(job);
    const first = await safeRun(adapter, job);
    if (first.output === undefined) {
      cases.push(scoreCase(job, first, profile, expected));
      continue;
    }
    const secondJob: BenchJob = {
      ...job,
      id: `rt__${job.id}`,
      direction: midDirection,
      input: first.output,
      inputPath: job.inputPath,
    };
    const second = await safeRun(adapter, secondJob);
    const combined: AdapterResult = {
      output: second.output,
      error: second.error ?? first.error,
      diagnostics: [...first.diagnostics, ...second.diagnostics],
      ms: first.ms + second.ms,
    };
    cases.push(scoreCase(job, combined, profile, expected));
  }
  return aggregate("roundtrip", adapter.name, profile, cases, crashed);
}
