/** Golden replay: each fixture input through an adapter, scored vs oracle output. */
import type { IgnoreProfile } from "./semdiff.ts";
import { loadExperimentalJobs, loadGoldenJobs } from "./corpus.ts";
import { aggregate, runJobs } from "./aggregate.ts";
import type { BenchJob, EngineAdapter, MatrixReport } from "./types.ts";

export async function runGoldenReplay(
  root: string,
  adapter: EngineAdapter,
  profile: IgnoreProfile = "openfhir-compat",
  /** Restrict the replay (e.g. a vertical slice: one direction, a few contexts). */
  filter?: (job: BenchJob) => boolean,
  corpus: "golden" | "experimental" | "all" = "golden",
): Promise<MatrixReport> {
  const loadedGolden = corpus === "experimental"
    ? { jobs: [], problems: [] }
    : await loadGoldenJobs(root, { withExpected: true });
  const loadedExp = corpus === "golden"
    ? { jobs: [], problems: [] }
    : await loadExperimentalJobs(root, { withExpected: true });
  const problems = [...loadedGolden.problems, ...loadedExp.problems];
  const allJobs = [...loadedGolden.jobs, ...loadedExp.jobs];
  const jobs = filter ? allJobs.filter(filter) : allJobs;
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
