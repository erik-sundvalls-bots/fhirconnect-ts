/**
 * Stage mappings (YAML) and OPTs needed by golden fixtures from public
 * Apache-2.0 upstream checkouts, and rewrite meta.json paths to be repo-relative.
 *
 *   deno run -A packages/bench/stage_mappings.ts [--root DIR] [--work DIR]
 *
 * `--work` defaults to $FC_WORK or /workspace/fhirconnect-work.
 */
import { dirname, fromFileUrl, join, relative, resolve } from "@std/path";
import { stripLineComments } from "./check_fixtures.ts";

const YAML_EXT = new Set([".yaml", ".yml", ".YAML", ".YML"]);

export function toRepoPath(p: string): string {
  if (!p) return p;
  if (p.startsWith("fixtures/")) return p;
  const openfhir = "openfhir/core/src/test/resources/";
  const reposOpenfhir = "repos/openfhir/core/src/test/resources/";
  if (p.startsWith(reposOpenfhir)) {
    return "fixtures/stage/core/" + p.slice(reposOpenfhir.length);
  }
  if (p.startsWith(openfhir)) {
    return "fixtures/stage/core/" + p.slice(openfhir.length);
  }
  if (p === "stage/lib" || p === "fixtures/stage/lib") return "fixtures/stage/lib";
  if (p.startsWith("stage/lib/")) {
    return "fixtures/stage/lib/" + p.slice("stage/lib/".length);
  }
  if (p.startsWith("FHIRconnect-mapping-lib/")) {
    return "fixtures/stage/lib/" + p.slice("FHIRconnect-mapping-lib/".length);
  }
  return p;
}

export function resolveUpstream(work: string, p: string): string | undefined {
  const cands = [
    join(work, p),
    join(work, "repos", p),
    join(work, "repos", p.replace(/^repos\//, "")),
    p.startsWith("openfhir/") ? join(work, "repos", p) : "",
    p === "stage/lib" ? join(work, "repos/FHIRconnect-mapping-lib") : "",
    p.startsWith("FHIRconnect-mapping-lib/") ? join(work, "repos", p) : "",
  ].filter(Boolean);
  for (const c of cands) {
    try {
      Deno.statSync(c);
      return c;
    } catch { /* try next */ }
  }
  return undefined;
}

async function* walkFiles(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) {
      if (e.name === ".git" || e.name === "examples" || e.name === "example") {
        continue;
      }
      yield* walkFiles(p);
    } else if (e.isFile) {
      yield p;
    } else if (e.isSymlink) {
      try {
        const st = await Deno.stat(p);
        if (st.isDirectory) yield* walkFiles(p);
        else if (st.isFile) yield p;
      } catch { /* dangling */ }
    }
  }
}

async function copyFile(src: string, dest: string): Promise<void> {
  await Deno.mkdir(dirname(dest), { recursive: true });
  await Deno.copyFile(src, dest);
}

export interface StageReport {
  copied: number;
  rewrittenMeta: number;
  missing: string[];
}

export async function stageMappings(
  root: string,
  work: string,
): Promise<StageReport> {
  const golden = join(root, "fixtures/golden");
  const metas: string[] = [];
  async function collect(dir: string) {
    for await (const e of Deno.readDir(dir)) {
      const p = join(dir, e.name);
      if (e.isDirectory) await collect(p);
      else if (e.name === "meta.json") metas.push(p);
    }
  }
  await collect(golden);

  const modelsDirs = new Set<string>();
  const opts = new Set<string>();
  const contexts = new Set<string>();
  const records: Array<{ path: string; meta: Record<string, unknown> }> = [];

  for (const p of metas) {
    const meta = JSON.parse(
      stripLineComments(await Deno.readTextFile(p)),
    ) as Record<string, unknown>;
    records.push({ path: p, meta });
    if (typeof meta.modelsDir === "string") modelsDirs.add(meta.modelsDir);
    if (typeof meta.opt === "string") opts.add(meta.opt);
    if (typeof meta.context === "string") contexts.add(meta.context);
  }

  const missing: string[] = [];
  let copied = 0;
  const seenDest = new Set<string>();

  async function stageOne(upstreamPath: string, destRel: string, required: boolean) {
    if (seenDest.has(destRel)) return;
    const src = resolveUpstream(work, upstreamPath);
    if (!src) {
      if (required) missing.push(upstreamPath);
      return;
    }
    const dest = join(root, destRel);
    await copyFile(src, dest);
    seenDest.add(destRel);
    copied++;
  }

  async function stageDirYaml(upstreamPath: string, destRel: string) {
    const src = resolveUpstream(work, upstreamPath);
    if (!src) {
      missing.push(upstreamPath);
      return;
    }
    const st = await Deno.stat(src);
    if (st.isFile) {
      await stageOne(upstreamPath, destRel, true);
      return;
    }
    for await (const f of walkFiles(src)) {
      const ext = f.slice(f.lastIndexOf("."));
      if (!YAML_EXT.has(ext)) continue; // OPTs are copied from the opt field only
      const rel = relative(src, f);
      const dest = join(root, destRel, rel);
      if (seenDest.has(dest)) continue;
      await copyFile(f, dest);
      seenDest.add(dest);
      copied++;
    }
  }

  for (const md of modelsDirs) {
    await stageDirYaml(md, toRepoPath(md));
  }
  for (const opt of opts) {
    await stageOne(opt, toRepoPath(opt), true);
  }
  for (const ctx of contexts) {
    await stageOne(ctx, toRepoPath(ctx), true);
  }

  let rewrittenMeta = 0;
  for (const rec of records) {
    const fixtureDir = dirname(rec.path);
    const inputRel = relative(root, join(fixtureDir, "input.json"));
    const upstream = {
      modelsDir: rec.meta.modelsDir,
      opt: rec.meta.opt,
      context: rec.meta.context,
      input: rec.meta.input,
    };
    const next = {
      ...rec.meta,
      upstream: rec.meta.upstream ?? upstream,
      modelsDir: typeof rec.meta.modelsDir === "string"
        ? toRepoPath(rec.meta.modelsDir)
        : rec.meta.modelsDir,
      opt: typeof rec.meta.opt === "string" ? toRepoPath(rec.meta.opt) : rec.meta.opt,
      context: typeof rec.meta.context === "string"
        ? toRepoPath(rec.meta.context)
        : rec.meta.context,
      input: inputRel,
    };
    await Deno.writeTextFile(rec.path, JSON.stringify(next, null, 1) + "\n");
    rewrittenMeta++;
  }

  const sources = [
    "# Staged mappings and OPTs",
    "",
    "Copied from public Apache-2.0 sources (see NOTICE):",
    "",
    "- [openFHIR/openfhir](https://github.com/openFHIR/openfhir) commit `554a83b`",
    "  — `core/src/test/resources` YAML mappings and referenced OPTs → `fixtures/stage/core/`",
    "- [SevKohler/FHIRconnect-mapping-lib](https://github.com/SevKohler/FHIRconnect-mapping-lib) commit `2ba7cf5`",
    "  — `model/` + project YAML and referenced OPTs → `fixtures/stage/lib/`",
    "",
    "Example FHIR/openEHR JSON is not copied (already in `fixtures/golden/*/input.json`).",
    "Re-run with `deno task bench:stage` when `$FC_WORK` points at those checkouts.",
    "",
    `Staged files this run: ${copied}. Rewritten meta.json: ${rewrittenMeta}.`,
    missing.length
      ? `Missing upstream paths (${missing.length}):\n` +
        missing.map((m) => `- ${m}`).join("\n")
      : "All referenced modelsDir / opt / context paths were resolved.",
    "",
  ].join("\n");
  await Deno.mkdir(join(root, "fixtures/stage"), { recursive: true });
  await Deno.writeTextFile(join(root, "fixtures/stage/SOURCES.md"), sources);
  return { copied, rewrittenMeta, missing };
}

if (import.meta.main) {
  const root = resolve(
    Deno.args.includes("--root")
      ? Deno.args[Deno.args.indexOf("--root") + 1]
      : fromFileUrlDefaultRoot(),
  );
  const work = resolve(
    Deno.args.includes("--work")
      ? Deno.args[Deno.args.indexOf("--work") + 1]
      : (Deno.env.get("FC_WORK") ?? "/workspace/fhirconnect-work"),
  );
  const report = await stageMappings(root, work);
  console.log(JSON.stringify(report, null, 2));
  if (report.missing.length) {
    console.error(`missing ${report.missing.length} upstream paths`);
    Deno.exit(1);
  }
}

function fromFileUrlDefaultRoot(): string {
  return resolve(fromFileUrl(new URL("../../", import.meta.url)));
}
