/** Test support: loads (mapping set, context, OPT index) combinations that the openFHIR oracle ran. */
import { parseMappingFile } from "@fhirconnect/model";
import type { MappingFile } from "@fhirconnect/model";
import { indexOptXml } from "@fhirconnect/openehr";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";

const root = new URL("../../fixtures/", import.meta.url);

export interface Combo {
  corpus: "lib" | "core" | "experimental";
  contextPath: string;
  optPath: string;
  modelsDir: string;
  jobs: number;
}

export async function combos(): Promise<Combo[]> {
  const out = new Map<string, Combo>();
  const walk = async (dir: URL) => {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory) await walk(new URL(e.name + "/", dir));
      else if (e.name === "meta.json") {
        const m = JSON.parse(await Deno.readTextFile(new URL(e.name, dir)));
        const corpus = dir.pathname.includes("/golden/lib/") ? "lib" : "core";
        const key = `${corpus}|${m.context}|${m.opt}`;
        const c = out.get(key) ?? {
          corpus,
          contextPath: m.context,
          optPath: m.opt,
          modelsDir: m.modelsDir,
          jobs: 0,
        } as Combo;
        c.jobs++;
        out.set(key, c);
      }
    }
  };
  await walk(new URL("golden/", root));
  return [...out.values()].sort((a, b) =>
    (a.corpus + a.contextPath).localeCompare(b.corpus + b.contextPath)
  );
}

/** Load combinations declared under `fixtures/experimental/<name>/manifest.json`. */
export async function experimentalCombos(): Promise<Combo[]> {
  const out = new Map<string, Combo>();
  const expDir = new URL("experimental/", root);
  try {
    const dirs: string[] = [];
    for await (const e of Deno.readDir(expDir)) {
      if (e.isDirectory) dirs.push(e.name);
    }
    dirs.sort();
    for (const dir of dirs) {
      let entries: Array<{
        corpus?: string;
        context: string;
        opt: string;
        modelsDir: string;
      }>;
      try {
        entries = JSON.parse(
          await Deno.readTextFile(new URL(`${dir}/manifest.json`, expDir)),
        );
      } catch {
        continue;
      }
      for (const m of entries) {
        const corpus = (m.corpus as Combo["corpus"] | undefined) ?? "experimental";
        const key = `${corpus}|${m.context}|${m.opt}`;
        const c = out.get(key) ?? {
          corpus,
          contextPath: m.context,
          optPath: m.opt,
          modelsDir: m.modelsDir,
          jobs: 0,
        };
        c.jobs++;
        out.set(key, c);
      }
    }
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err;
  }
  return [...out.values()].sort((a, b) =>
    (a.corpus + a.contextPath).localeCompare(b.corpus + b.contextPath)
  );
}

const repo = new URL("../../", import.meta.url);

async function files(dir: URL, prefix = ""): Promise<{ rel: string; url: URL }[]> {
  const res: { rel: string; url: URL }[] = [];
  for await (const e of Deno.readDir(dir)) {
    if (e.isDirectory) res.push(...await files(new URL(e.name + "/", dir), `${prefix}${e.name}/`));
    else if (/\.ya?ml$/.test(e.name)) res.push({ rel: prefix + e.name, url: new URL(e.name, dir) });
  }
  return res.sort((a, b) => a.rel.localeCompare(b.rel));
}

const cache = new Map<string, MappingFile[]>();
/** All mapping files under a repo-relative directory (`fixtures/mappings/...` or `fixtures/stage/...`). */
export async function mappingFiles(dir: string): Promise<MappingFile[]> {
  let v = cache.get(dir);
  if (!v) {
    v = [];
    for (const f of await files(new URL(`${dir}/`, repo))) {
      const r = parseMappingFile(`${dir}/${f.rel}`, await Deno.readTextFile(f.url));
      if (r.file) v.push(r.file);
    }
    cache.set(dir, v);
  }
  return v;
}

export interface Loaded {
  files: MappingFile[];
  contextName: string;
  index: OpenEhrTemplateIndex;
}

export async function load(c: Combo): Promise<Loaded> {
  const all = await mappingFiles(c.modelsDir);
  const ctx = all.find((f) =>
    f.source.path === `${c.modelsDir}/${c.contextPath.slice(c.modelsDir.length + 1)}` ||
    f.source.path === c.contextPath
  );
  if (!ctx) throw new Error(`context ${c.contextPath} not found in ${c.modelsDir}`);
  // another context file with the same name must not make the lookup ambiguous
  const filtered = all.filter((f) => f.kind !== "context" || f.name !== ctx.name || f === ctx);
  const xml = await Deno.readTextFile(new URL(c.optPath, repo));
  return { files: filtered, contextName: ctx.name, index: indexOptXml(xml) };
}

export interface Coverage {
  context: string;
  corpus: string;
  template: string;
  compiled: boolean;
  rules: number;
  errors: string[];
  diagnostics: Record<string, number>;
  paths: { node: number; attribute: number; "name-mismatch": number; none: number };
}

/** Compile one oracle combination (first-wins resolution: the corpora contain duplicate names) and summarise. */
export async function coverage(
  c: Combo,
  compile: (
    set: { files: MappingFile[] },
    ctx: string,
    idx: OpenEhrTemplateIndex,
    o: { resolution: "first-wins"; unresolvedName?: "error" | "skip" },
  ) => {
    program?: { rules: ReadonlyArray<Record<string, unknown>> };
    diagnostics: { severity: string; code: string; message: string }[];
  },
  extra: { unresolvedName?: "error" | "skip" } = {},
): Promise<Coverage> {
  const l = await load(c);
  const r = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    ...extra,
  });
  const diagnostics: Record<string, number> = {};
  for (const d of r.diagnostics) {
    const k = `${d.severity} ${d.code}`;
    diagnostics[k] = (diagnostics[k] ?? 0) + 1;
  }
  const paths = { node: 0, attribute: 0, "name-mismatch": 0, none: 0 };
  for (const rule of r.program?.rules ?? []) {
    const rs = [
      rule.openehrResolution,
      ...((rule.conditionResolutions as { resolution: unknown }[] | undefined) ?? []).map((x) =>
        x.resolution
      ),
    ];
    for (const x of rs) {
      if (!x) continue;
      const k = (x as { kind: keyof typeof paths }).kind;
      if (k in paths) paths[k]++;
    }
  }
  return {
    context: l.contextName,
    corpus: c.corpus,
    template: l.index.templateId,
    compiled: !!r.program,
    rules: r.program?.rules.length ?? 0,
    errors: [
      ...new Set(
        r.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`),
      ),
    ].sort(),
    diagnostics,
    paths,
  };
}
