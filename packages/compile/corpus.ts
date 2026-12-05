/** Test support: loads (mapping set, context, OPT index) combinations that the openFHIR oracle ran. */
import { parseMappingFile } from "@fhirconnect/model";
import type { MappingFile } from "@fhirconnect/model";
import { indexOptXml } from "@fhirconnect/openehr";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";

const root = new URL("../../fixtures/", import.meta.url);

export interface Combo {
  corpus: "lib" | "core";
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

const strip = (c: Combo, p: string) =>
  c.corpus === "lib" ? p.replace(/^FHIRconnect-mapping-lib\//, "") : p.replace(/^openfhir\//, "");

async function files(dir: URL, prefix = ""): Promise<{ rel: string; url: URL }[]> {
  const res: { rel: string; url: URL }[] = [];
  for await (const e of Deno.readDir(dir)) {
    if (e.isDirectory) res.push(...await files(new URL(e.name + "/", dir), `${prefix}${e.name}/`));
    else if (/\.ya?ml$/.test(e.name)) res.push({ rel: prefix + e.name, url: new URL(e.name, dir) });
  }
  return res.sort((a, b) => a.rel.localeCompare(b.rel));
}

const cache = new Map<string, MappingFile[]>();
export async function mappingFiles(corpus: "lib" | "core", sub: string): Promise<MappingFile[]> {
  const key = `${corpus}/${sub}`;
  let v = cache.get(key);
  if (!v) {
    const base = corpus === "lib" ? "mappings/lib/" : "mappings/openfhir-core/";
    v = [];
    for (const f of await files(new URL(`${base}${sub ? sub + "/" : ""}`, root), "")) {
      const r = parseMappingFile(
        `${base}${sub ? sub + "/" : ""}${f.rel}`,
        await Deno.readTextFile(f.url),
      );
      if (r.file) v.push(r.file);
    }
    cache.set(key, v);
  }
  return v;
}

export interface Loaded {
  files: MappingFile[];
  contextName: string;
  index: OpenEhrTemplateIndex;
}

export async function load(c: Combo): Promise<Loaded> {
  const sub = c.corpus === "lib"
    ? ""
    : c.modelsDir.replace(/^repos\/openfhir\/core\/src\/test\/resources\/?/, "");
  const all = await mappingFiles(c.corpus, sub);
  const ctxRel = strip(c, c.contextPath).replace(/^core\/src\/test\/resources\//, "");
  const ctxFull = (c.corpus === "lib" ? "mappings/lib/" : "mappings/openfhir-core/") + ctxRel;
  const ctx = all.find((f) => f.source.path === ctxFull);
  if (!ctx) throw new Error(`context ${ctxFull} not found in set ${c.corpus}/${sub}`);
  // another context file with the same name must not make the lookup ambiguous
  const filtered = all.filter((f) => f.kind !== "context" || f.name !== ctx.name || f === ctx);
  const optSrc = strip(c, c.optPath);
  const manifest: { file: string; sources: { path: string }[] }[] = JSON.parse(
    await Deno.readTextFile(new URL("opt/manifest.json", root)),
  );
  const entry = manifest.find((m) => m.sources.some((s) => s.path === optSrc));
  if (!entry) throw new Error(`OPT ${optSrc} not in fixtures/opt`);
  const stream = (await Deno.open(new URL(`opt/${entry.file}`, root))).readable.pipeThrough(
    new DecompressionStream("gzip"),
  );
  return {
    files: filtered,
    contextName: ctx.name,
    index: indexOptXml(await new Response(stream).text()),
  };
}

export interface Coverage {
  context: string;
  corpus: string;
  template: string;
  compiled: boolean;
  rules: number;
  errors: string[];
  diagnostics: Record<string, number>;
  paths: { node: number; attribute: number; none: number };
}

/** Compile one oracle combination (first-wins resolution: the corpora contain duplicate names) and summarise. */
export async function coverage(
  c: Combo,
  compile: (
    set: { files: MappingFile[] },
    ctx: string,
    idx: OpenEhrTemplateIndex,
    o: { resolution: "first-wins" },
  ) => {
    program?: { rules: ReadonlyArray<Record<string, unknown>> };
    diagnostics: { severity: string; code: string; message: string }[];
  },
): Promise<Coverage> {
  const l = await load(c);
  const r = compile({ files: l.files }, l.contextName, l.index, { resolution: "first-wins" });
  const diagnostics: Record<string, number> = {};
  for (const d of r.diagnostics) {
    const k = `${d.severity} ${d.code}`;
    diagnostics[k] = (diagnostics[k] ?? 0) + 1;
  }
  const paths = { node: 0, attribute: 0, none: 0 };
  for (const rule of r.program?.rules ?? []) {
    const rs = [
      rule.openehrResolution,
      ...((rule.conditionResolutions as { resolution: unknown }[] | undefined) ?? []).map((x) =>
        x.resolution
      ),
    ];
    for (const x of rs) if (x) paths[(x as { kind: "node" | "attribute" | "none" }).kind]++;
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
