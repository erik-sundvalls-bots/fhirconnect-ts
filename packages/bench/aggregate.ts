import type { IgnoreProfile } from "./semdiff.ts";
import { diff, emptyActualDiff } from "./semdiff.ts";
import type {
  AdapterResult,
  BenchJob,
  CaseScore,
  ContextScore,
  EngineAdapter,
  MatrixReport,
} from "./types.ts";

export function scoreCase(
  job: BenchJob,
  result: AdapterResult,
  profile: IgnoreProfile,
  expected: unknown,
): CaseScore {
  const d = result.output === undefined
    ? emptyActualDiff(expected, profile)
    : diff(expected, result.output, { profile });
  return {
    id: job.id,
    direction: job.direction,
    context: job.context,
    contextLabel: job.contextLabel,
    corpus: job.corpus,
    error: result.error,
    ms: result.ms,
    ...d,
  };
}

export function mean(xs: number[]): number {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function aggregate(
  kind: MatrixReport["kind"],
  adapter: string,
  profile: IgnoreProfile,
  cases: CaseScore[],
  crashed: number,
): MatrixReport {
  const by = new Map<string, CaseScore[]>();
  for (const c of cases) {
    const k = c.contextLabel;
    const arr = by.get(k);
    if (arr) arr.push(c);
    else by.set(k, [c]);
  }
  const byContext: ContextScore[] = [...by.entries()]
    .map(([contextLabel, cs]) => ({
      contextLabel,
      corpus: cs[0].corpus,
      n: cs.length,
      failed: cs.filter((c) => c.error || c.f1 < 1).length,
      meanRecall: round3(mean(cs.map((c) => c.recall))),
      meanPrecision: round3(mean(cs.map((c) => c.precision))),
      meanF1: round3(mean(cs.map((c) => c.f1))),
    }))
    .sort((a, b) => a.contextLabel.localeCompare(b.contextLabel));
  return {
    kind,
    adapter,
    profile,
    generatedAt: new Date().toISOString(),
    cases,
    byContext,
    n: cases.length,
    failed: cases.filter((c) => c.error || c.actualLeaves === 0 && c.expectedLeaves > 0)
      .length,
    crashed,
    meanRecall: round3(mean(cases.map((c) => c.recall))),
    meanPrecision: round3(mean(cases.map((c) => c.precision))),
    meanF1: round3(mean(cases.map((c) => c.f1))),
  };
}

export async function runJobs(
  jobs: BenchJob[],
  adapter: EngineAdapter,
  profile: IgnoreProfile,
  expectedOf: (job: BenchJob) => unknown,
): Promise<{ cases: CaseScore[]; crashed: number }> {
  const cases: CaseScore[] = [];
  let crashed = 0;
  for (const job of jobs) {
    let result: AdapterResult;
    try {
      result = await adapter.run(job);
    } catch (err) {
      crashed++;
      result = {
        error: err instanceof Error ? err.message : String(err),
        diagnostics: [{
          code: "adapter-threw",
          message: err instanceof Error ? err.message : String(err),
        }],
        ms: 0,
      };
    }
    cases.push(scoreCase(job, result, profile, expectedOf(job) ?? {}));
  }
  return { cases, crashed };
}
