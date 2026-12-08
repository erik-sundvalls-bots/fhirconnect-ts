/** Markdown + JSON reports (per-context tables). */
import { join } from "@std/path";
import type { MatrixReport } from "./types.ts";
import type { OpenfhirRoundtripBar } from "./thresholds.ts";

export interface BenchReport {
  generatedAt: string;
  adapter: string;
  golden?: MatrixReport;
  roundtrip?: MatrixReport;
  comparisons?: MatrixReport[];
  openfhirRoundtripBar?: OpenfhirRoundtripBar;
}

export function renderMarkdown(report: BenchReport): string {
  const lines: string[] = [];
  lines.push(`# fhirconnect-ts benchmark report`);
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Adapter: \`${report.adapter}\``);
  lines.push("");
  if (report.golden) {
    lines.push("## Golden replay (vs openFHIR oracle output)");
    lines.push("");
    lines.push(summaryTable(report.golden));
    lines.push("");
    lines.push("### Per context");
    lines.push("");
    lines.push(contextTable(report.golden));
    lines.push("");
  }
  if (report.roundtrip) {
    lines.push("## Round trip");
    lines.push("");
    if (report.openfhirRoundtripBar) {
      const b = report.openfhirRoundtripBar;
      lines.push(
        `openFHIR self-round-trip bar (NOTES §3.3, ${b.nCompleted}/${b.nAttempted} ` +
          `canonical compositions): mean recall ${pct(b.meanRecall)}, ` +
          `median recall ${pct(b.medianRecall)}, mean precision ${pct(b.meanPrecision)}.`,
      );
      lines.push("");
    }
    lines.push(summaryTable(report.roundtrip));
    lines.push("");
    lines.push("### Per context");
    lines.push("");
    lines.push(contextTable(report.roundtrip));
    lines.push("");
  }
  if (report.comparisons?.length) {
    lines.push("## Implementation comparisons");
    lines.push("");
    for (const c of report.comparisons) {
      lines.push(`### ${c.adapter}`);
      lines.push("");
      lines.push(summaryTable(c));
      lines.push("");
    }
  }
  lines.push(
    "Scores use leaf-level semantic diff (order-insensitive). " +
      "See docs/BENCH.md for ignore profiles and adapter setup.",
  );
  lines.push("");
  return lines.join("\n");
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function summaryTable(m: MatrixReport): string {
  const expected = m.expectedDivergences
    ? `\n\nExpected spec divergences (excluded from failed): **${m.expectedDivergences}** ` +
      `(see \`packages/bench/expected_spec_divergences.ts\`).`
    : "";
  return [
    `| cases | failed | crashed | mean recall | mean precision | mean F1 | profile |`,
    `| ---: | ---: | ---: | ---: | ---: | ---: | --- |`,
    `| ${m.n} | ${m.failed} | ${m.crashed} | ${pct(m.meanRecall)} | ${pct(m.meanPrecision)} | ${
      pct(m.meanF1)
    } | ${m.profile} |`,
    expected,
  ].join("\n");
}

function contextTable(m: MatrixReport): string {
  const rows = [
    `| context | n | failed | mean recall | mean precision | mean F1 |`,
    `| --- | ---: | ---: | ---: | ---: | ---: |`,
  ];
  for (const c of m.byContext) {
    rows.push(
      `| ${c.contextLabel} | ${c.n} | ${c.failed} | ${pct(c.meanRecall)} | ${
        pct(c.meanPrecision)
      } | ${pct(c.meanF1)} |`,
    );
  }
  return rows.join("\n");
}

export function slim(report: BenchReport): unknown {
  // Keep per-case F1 but drop long missing/extra lists from the JSON file.
  const slimMatrix = (m?: MatrixReport) =>
    m && {
      ...m,
      cases: m.cases.map(({ missing: _m, extra: _e, ...rest }) => rest),
    };
  return {
    ...report,
    golden: slimMatrix(report.golden),
    roundtrip: slimMatrix(report.roundtrip),
    comparisons: report.comparisons?.map(slimMatrix),
  };
}

export async function writeReports(
  outDir: string,
  report: BenchReport,
): Promise<{ json: string; markdown: string }> {
  await Deno.mkdir(outDir, { recursive: true });
  const json = join(outDir, "bench-report.json");
  const markdown = join(outDir, "bench-report.md");
  await Deno.writeTextFile(json, JSON.stringify(slim(report), null, 2) + "\n");
  await Deno.writeTextFile(markdown, renderMarkdown(report));
  return { json, markdown };
}
