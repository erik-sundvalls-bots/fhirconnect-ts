/**
 * Implementation × implementation pairwise comparison on the same golden inputs.
 *
 * For every available adapter, run the golden corpus once, then:
 *   - pairwise leaf-F1 (spec profile) between adapters, on jobs both completed;
 *   - per-impl vs the committed oracle, scored with the `spec` profile, with
 *     remaining diffs tagged by D-id where a leaf is distinctive enough;
 *   - cold/warm wall time and RSS high-water per adapter.
 */
import { join } from "@std/path";
import { mean, round3 } from "./aggregate.ts";
import {
  type DivergenceId,
  mergeTags,
  normalizeGeneratedNow,
  tagDivergences,
  type TaggedDivergence,
} from "./dids.ts";
import { RssTracker } from "./measure.ts";
import { diff } from "./semdiff.ts";
import type { AdapterResult, BenchJob, EngineAdapter } from "./types.ts";

export interface AdapterRun {
  name: string;
  /** job.id → result (every job is present; `error` if it failed). */
  results: Map<string, AdapterResult>;
  crashed: number;
  nOk: number;
  nError: number;
  /** First job, including any process start. */
  coldMs: number;
  /** Mean of jobs after the first; equals `coldMs` when n < 2. */
  warmMeanMs: number;
  memoryHighWaterBytes: number;
}

export interface PairCell {
  a: string;
  b: string;
  /** Jobs both adapters accepted (produced an `output`). */
  nBothOk: number;
  /** Jobs in the corpus (same for every cell). */
  n: number;
  meanF1: number;
  meanRecall: number;
  meanPrecision: number;
  tags: TaggedDivergence[];
}

export interface ImplVsSpec {
  adapter: string;
  n: number;
  nOk: number;
  nError: number;
  /** vs committed oracle output, `spec` ignore profile. */
  meanF1: number;
  meanRecall: number;
  meanPrecision: number;
  tags: TaggedDivergence[];
}

export interface MatrixDocument {
  kind: "impl-matrix";
  generatedAt: string;
  profile: "spec";
  nJobs: number;
  adapters: string[];
  skipped: Array<{ name: string; reason: string }>;
  perf: Array<{
    name: string;
    nOk: number;
    nError: number;
    crashed: number;
    coldMs: number;
    warmMeanMs: number;
    memoryHighWaterBytes: number;
  }>;
  /** Row-major pairwise cells, including the diagonal. */
  pairwise: PairCell[];
  vsSpec: ImplVsSpec[];
}

export interface RunAdapterOptions {
  /** Called after each job; used to sample RSS. */
  onJob?: (i: number, job: BenchJob, result: AdapterResult) => void;
}

export async function runAdapterOnJobs(
  adapter: EngineAdapter,
  jobs: BenchJob[],
  options: RunAdapterOptions = {},
): Promise<AdapterRun> {
  if (!jobs.length) {
    throw new Error("runAdapterOnJobs: job list is empty");
  }
  const results = new Map<string, AdapterResult>();
  let crashed = 0;
  const times: number[] = [];
  const rss = new RssTracker();
  rss.sample();
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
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
    results.set(job.id, result);
    times.push(result.ms);
    rss.sample();
    options.onJob?.(i, job, result);
  }
  const nOk = [...results.values()].filter((r) => r.output !== undefined && !r.error).length;
  const nError = jobs.length - nOk;
  const coldMs = times[0] ?? 0;
  const warm = times.slice(1);
  return {
    name: adapter.name,
    results,
    crashed,
    nOk,
    nError,
    coldMs,
    warmMeanMs: warm.length ? mean(warm) : coldMs,
    memoryHighWaterBytes: rss.peak,
  };
}

export function pairwiseCell(a: AdapterRun, b: AdapterRun, jobs: BenchJob[]): PairCell {
  if (a.results.size !== jobs.length || b.results.size !== jobs.length) {
    throw new Error(
      `pairwiseCell: result count mismatch (${a.name}=${a.results.size}, ${b.name}=${b.results.size}, jobs=${jobs.length})`,
    );
  }
  const f1: number[] = [];
  const rec: number[] = [];
  const prec: number[] = [];
  const tagLists: TaggedDivergence[][] = [];
  let nBothOk = 0;
  for (const job of jobs) {
    const ra = a.results.get(job.id);
    const rb = b.results.get(job.id);
    if (!ra || !rb) throw new Error(`pairwiseCell: missing result for ${job.id}`);
    if (ra.output !== undefined && rb.output !== undefined && !ra.error && !rb.error) {
      nBothOk++;
      tagLists.push(tagDivergences(ra.output, rb.output));
      const d = diff(
        normalizeGeneratedNow(ra.output),
        normalizeGeneratedNow(rb.output),
        { profile: "spec" },
      );
      f1.push(d.f1);
      rec.push(d.recall);
      prec.push(d.precision);
    }
  }
  return {
    a: a.name,
    b: b.name,
    nBothOk,
    n: jobs.length,
    meanF1: round3(mean(f1)),
    meanRecall: round3(mean(rec)),
    meanPrecision: round3(mean(prec)),
    tags: mergeTags(tagLists),
  };
}

export function vsSpec(run: AdapterRun, jobs: BenchJob[]): ImplVsSpec {
  const f1: number[] = [];
  const rec: number[] = [];
  const prec: number[] = [];
  const tagLists: TaggedDivergence[][] = [];
  for (const job of jobs) {
    const r = run.results.get(job.id);
    if (!r) throw new Error(`vsSpec: missing result for ${job.id}`);
    const expected = job.expected ?? {};
    if (r.output !== undefined && !r.error) {
      tagLists.push(tagDivergences(expected, r.output));
      const d = diff(
        normalizeGeneratedNow(expected),
        normalizeGeneratedNow(r.output),
        { profile: "spec" },
      );
      f1.push(d.f1);
      rec.push(d.recall);
      prec.push(d.precision);
    } else {
      f1.push(0);
      rec.push(0);
      prec.push(0);
    }
  }
  return {
    adapter: run.name,
    n: jobs.length,
    nOk: run.nOk,
    nError: run.nError,
    meanF1: round3(mean(f1)),
    meanRecall: round3(mean(rec)),
    meanPrecision: round3(mean(prec)),
    tags: mergeTags(tagLists),
  };
}

export function buildMatrixDocument(
  jobs: BenchJob[],
  runs: AdapterRun[],
  skipped: Array<{ name: string; reason: string }>,
  generatedAt: string = new Date().toISOString(),
): MatrixDocument {
  if (runs.length === 0) throw new Error("buildMatrixDocument: no adapter runs");
  const pairwise: PairCell[] = [];
  for (const a of runs) {
    for (const b of runs) pairwise.push(pairwiseCell(a, b, jobs));
  }
  return {
    kind: "impl-matrix",
    generatedAt,
    profile: "spec",
    nJobs: jobs.length,
    adapters: runs.map((r) => r.name),
    skipped,
    perf: runs.map((r) => ({
      name: r.name,
      nOk: r.nOk,
      nError: r.nError,
      crashed: r.crashed,
      coldMs: Math.round(r.coldMs * 100) / 100,
      warmMeanMs: Math.round(r.warmMeanMs * 100) / 100,
      memoryHighWaterBytes: r.memoryHighWaterBytes,
    })),
    pairwise,
    vsSpec: runs.map((r) => vsSpec(r, jobs)),
  };
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function kb(n: number): string {
  if (n <= 0) return "n/a";
  return `${Math.round(n / 1024)} KiB`;
}

function tagCell(tags: TaggedDivergence[]): string {
  if (!tags.length) return "—";
  return tags.map((t) => `${t.id}×${t.leaves}`).join(", ");
}

export function renderMatrixMarkdown(doc: MatrixDocument): string {
  const lines: string[] = [];
  lines.push("# Implementation × implementation matrix");
  lines.push("");
  lines.push(`Generated: ${doc.generatedAt}`);
  lines.push(`Jobs: ${doc.nJobs} (same golden inputs for every adapter)`);
  lines.push(`Adapters: ${doc.adapters.map((a) => `\`${a}\``).join(", ") || "(none)"}`);
  lines.push("Scoring profile: `spec` (D10 `territory` remains visible).");
  lines.push("");
  if (doc.skipped.length) {
    lines.push("## Skipped adapters");
    lines.push("");
    for (const s of doc.skipped) lines.push(`- \`${s.name}\`: ${s.reason}`);
    lines.push("");
  }
  lines.push("## Pairwise mean F1");
  lines.push("");
  const names = doc.adapters;
  lines.push(`|  | ${names.map((n) => n).join(" | ")} |`);
  lines.push(`| --- | ${names.map(() => "---:").join(" | ")} |`);
  for (const a of names) {
    const cells = names.map((b) => {
      const c = doc.pairwise.find((p) => p.a === a && p.b === b);
      if (!c) return "—";
      return `${pct(c.meanF1)} (${c.nBothOk}/${c.n})`;
    });
    lines.push(`| ${a} | ${cells.join(" | ")} |`);
  }
  lines.push("");
  lines.push(
    "Each cell is mean leaf-F1 on jobs **both** adapters completed. " +
      "The diagonal compares an adapter to itself (100% when it produced output; 0% when every job failed).",
  );
  lines.push("");
  lines.push("## Per-impl vs oracle (spec profile)");
  lines.push("");
  lines.push(
    "| adapter | n | ok | error | mean recall | mean precision | mean F1 | tagged diffs |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const v of doc.vsSpec) {
    lines.push(
      `| ${v.adapter} | ${v.n} | ${v.nOk} | ${v.nError} | ${pct(v.meanRecall)} | ${
        pct(v.meanPrecision)
      } | ${pct(v.meanF1)} | ${tagCell(v.tags)} |`,
    );
  }
  lines.push("");
  const anyTags = doc.vsSpec.some((v) => v.tags.length) ||
    doc.pairwise.some((p) => p.a !== p.b && p.tags.length);
  if (anyTags) {
    lines.push("### Tagged divergences (D-ids)");
    lines.push("");
    for (const v of doc.vsSpec) {
      if (!v.tags.length) continue;
      lines.push(`**${v.adapter} vs oracle**`);
      lines.push("");
      for (const t of v.tags) {
        const ex = t.examples[0];
        const sample = ex
          ? ` e.g. \`${ex.path}\`${
            ex.expected !== undefined ? ` expected=${JSON.stringify(ex.expected)}` : ""
          }${ex.actual !== undefined ? ` actual=${JSON.stringify(ex.actual)}` : ""}`
          : "";
        lines.push(`- ${t.id}: ${t.leaves} leaves${sample}`);
      }
      lines.push("");
    }
  }
  lines.push("## Timing and memory");
  lines.push("");
  lines.push("| adapter | ok | error | crashed | cold (ms) | warm mean (ms) | RSS high-water |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const p of doc.perf) {
    lines.push(
      `| ${p.name} | ${p.nOk} | ${p.nError} | ${p.crashed} | ${p.coldMs.toFixed(1)} | ${
        p.warmMeanMs.toFixed(1)
      } | ${kb(p.memoryHighWaterBytes)} |`,
    );
  }
  lines.push("");
  lines.push(
    "Cold is the first job (process start included). Warm is the mean of the rest. " +
      "RSS high-water is `Deno.memoryUsage().rss` for in-process adapters, " +
      "and `/proc/<pid>/status` VmHWM for child processes.",
  );
  lines.push("");
  return lines.join("\n");
}

export async function writeMatrixReports(
  outDir: string,
  doc: MatrixDocument,
): Promise<{ json: string; markdown: string }> {
  await Deno.mkdir(outDir, { recursive: true });
  const json = join(outDir, "matrix.json");
  const markdown = join(outDir, "matrix.md");
  // Keep tag examples; drop nothing essential. Cases themselves are not stored
  // (too large); the numeric matrix and tags are the report.
  await Deno.writeTextFile(json, JSON.stringify(doc, null, 2) + "\n");
  await Deno.writeTextFile(markdown, renderMatrixMarkdown(doc));
  return { json, markdown };
}

export type { DivergenceId, TaggedDivergence };
