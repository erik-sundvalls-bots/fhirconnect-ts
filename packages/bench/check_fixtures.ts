/** Validates fixtures/golden/manifest.json against the files on disk (used by `deno task golden:check`). */
import { join } from "@std/path";

export interface ManifestEntry {
  dir: string;
  direction: "tofhir" | "toopenehr";
  context: string;
  input: string;
}

export interface FixtureReport {
  entries: number;
  byDirection: Record<string, number>;
  problems: string[];
}

/** Some upstream fixtures carry whole-line `//` comments (JSON with comments). */
export function stripLineComments(text: string): string {
  return text.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
}

export async function checkFixtures(root: string): Promise<FixtureReport> {
  const manifest: ManifestEntry[] = JSON.parse(
    await Deno.readTextFile(join(root, "fixtures/golden/manifest.json")),
  );
  const problems: string[] = [];
  const byDirection: Record<string, number> = {};
  for (const e of manifest) {
    byDirection[e.direction] = (byDirection[e.direction] ?? 0) + 1;
    const dir = join(root, e.dir);
    for (const f of ["input.json", "meta.json"]) {
      try {
        JSON.parse(stripLineComments(await Deno.readTextFile(join(dir, f))));
      } catch (err) {
        problems.push(`${e.dir}/${f}: ${(err as Error).message}`);
      }
    }
    let hasOutput = false;
    for (const f of ["oracle-output.json", "oracle-output.flat.json"]) {
      try {
        await Deno.stat(join(dir, f));
        hasOutput = true;
      } catch { /* optional */ }
    }
    if (!hasOutput) problems.push(`${e.dir}: no oracle output`);
  }
  return { entries: manifest.length, byDirection, problems };
}

if (import.meta.main) {
  const report = await checkFixtures(Deno.args[0] ?? Deno.cwd());
  console.log(JSON.stringify({ ...report, problems: report.problems.slice(0, 20) }, null, 1));
  if (report.problems.length) Deno.exit(1);
}
