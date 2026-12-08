/** Golden replay: each fixture input through an adapter, scored vs oracle output. */
import type { IgnoreProfile } from "./semdiff.ts";
import { loadGoldenJobs } from "./corpus.ts";
import { aggregate, runJobs } from "./aggregate.ts";
import type { BenchJob, EngineAdapter, MatrixReport } from "./types.ts";

export async function runGoldenReplay(
  root: string,
  adapter: EngineAdapter,
  profile: IgnoreProfile = "openfhir-compat",
  /** Restrict the replay (e.g. a vertical slice: one direction, a few contexts). */
  filter?: (job: BenchJob) => boolean,
): Promise<MatrixReport> {
  const loaded = await loadGoldenJobs(root, { withExpected: true });
  const problems = loaded.problems;
  const jobs = filter ? loaded.jobs.filter(filter) : loaded.jobs;
  if (problems.length) {
    throw new Error(
      `golden corpus problems (${problems.length}): ${problems.slice(0, 5).join("; ")}`,
    );
  }
  // Tag intentional spec-vs-oracle divergences only for the spec engine profile.
  const tagExpected = /:spec$/.test(adapter.name) || adapter.name === "fhirconnect-ts:spec";
  const { cases, crashed } = await runJobs(
    jobs,
    adapter,
    profile,
    (job) => job.expected ?? {},
    tagExpected,
  );
  return aggregate("golden", adapter.name, profile, cases, crashed);
}
