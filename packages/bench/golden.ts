/** Golden replay: each fixture input through an adapter, scored vs oracle output. */
import type { IgnoreProfile } from "./semdiff.ts";
import { loadGoldenJobs } from "./corpus.ts";
import { aggregate, runJobs } from "./aggregate.ts";
import type { EngineAdapter, MatrixReport } from "./types.ts";

export async function runGoldenReplay(
  root: string,
  adapter: EngineAdapter,
  profile: IgnoreProfile = "openfhir-compat",
): Promise<MatrixReport> {
  const { jobs, problems } = await loadGoldenJobs(root, { withExpected: true });
  if (problems.length) {
    throw new Error(
      `golden corpus problems (${problems.length}): ${problems.slice(0, 5).join("; ")}`,
    );
  }
  const { cases, crashed } = await runJobs(
    jobs,
    adapter,
    profile,
    (job) => job.expected ?? {},
  );
  return aggregate("golden", adapter.name, profile, cases, crashed);
}
