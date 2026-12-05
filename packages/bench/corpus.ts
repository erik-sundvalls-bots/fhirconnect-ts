/** Load golden fixtures into bench jobs. */
import { basename, dirname, join } from "@std/path";
import { type ManifestEntry, stripLineComments } from "./check_fixtures.ts";
import type { BenchJob, Direction } from "./types.ts";

export interface LoadedCorpus {
  jobs: BenchJob[];
  problems: string[];
}

export async function readJsonFile(path: string): Promise<unknown> {
  const text = stripLineComments(await Deno.readTextFile(path));
  return JSON.parse(text);
}

export function contextLabel(context: string, corpus: string): string {
  const base = basename(context).replace(/\.(ya?ml|json)$/i, "");
  return `${corpus}/${base}`;
}

export function corpusOf(dir: string): string {
  // fixtures/golden/<core|lib|...>/...
  const parts = dir.split("/");
  const i = parts.indexOf("golden");
  if (i >= 0 && parts[i + 1]) return parts[i + 1];
  return "unknown";
}

export async function loadGoldenJobs(
  root: string,
  options: { withExpected?: boolean } = {},
): Promise<LoadedCorpus> {
  const manifest: ManifestEntry[] = JSON.parse(
    await Deno.readTextFile(join(root, "fixtures/golden/manifest.json")),
  );
  const jobs: BenchJob[] = [];
  const problems: string[] = [];
  for (const e of manifest) {
    const fixtureDir = join(root, e.dir);
    const metaPath = join(fixtureDir, "meta.json");
    let meta: Record<string, unknown> = {};
    try {
      meta = await readJsonFile(metaPath) as Record<string, unknown>;
    } catch (err) {
      problems.push(`${e.dir}/meta.json: ${(err as Error).message}`);
      continue;
    }
    const inputPath = join(fixtureDir, "input.json");
    let input: unknown;
    try {
      input = await readJsonFile(inputPath);
    } catch (err) {
      problems.push(`${e.dir}/input.json: ${(err as Error).message}`);
      continue;
    }
    let expected: unknown | undefined;
    if (options.withExpected !== false) {
      for (const name of ["oracle-output.json", "oracle-output.flat.json"]) {
        try {
          expected = await readJsonFile(join(fixtureDir, name));
          break;
        } catch {
          /* try next */
        }
      }
    }
    const context = String(meta.context ?? e.context);
    const corpus = corpusOf(e.dir);
    const id = String(meta.id ?? `${e.dir}`);
    jobs.push({
      id,
      direction: e.direction as Direction,
      context,
      contextLabel: contextLabel(context, corpus),
      corpus,
      modelsDir: meta.modelsDir ? String(meta.modelsDir) : undefined,
      opt: meta.opt ? String(meta.opt) : undefined,
      inputPath,
      input,
      fixtureDir,
      expected,
    });
  }
  return { jobs, problems };
}

export function repoRel(root: string, absOrRel: string): string {
  if (absOrRel.startsWith(root)) {
    return absOrRel.slice(root.length).replace(/^\//, "");
  }
  return absOrRel;
}

export { dirname };
