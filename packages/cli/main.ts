#!/usr/bin/env -S deno run -A
/**
 * Executable entry for WP11. Prefer `deno task cli -- …` once wired in deno.json.
 */
import { join, resolve } from "@std/path";
import { compile } from "@fhirconnect/compile";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { indexOptXml } from "@fhirconnect/openehr";
import { defaultsFor, initEngine, toFhir, toOpenEhr } from "@fhirconnect/engine";
import { CLI_NAME, helpText, parseArgs } from "./mod.ts";

async function* walkYaml(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) yield* walkYaml(p);
    else if (/\.ya?ml$/i.test(e.name)) yield p;
  }
}

async function loadModels(modelsDir: string): Promise<MappingFile[]> {
  const files: MappingFile[] = [];
  for await (const p of walkYaml(modelsDir)) {
    const r = parseMappingFile(p, await Deno.readTextFile(p), { schema: "source-patched" });
    if (r.file) {
      files.push(r.file);
      continue;
    }
    // Empty / comment-only YAML (e.g. lab_composition.yml) is skipped; real parse errors fail.
    const err = r.diagnostics.find((d) =>
      d.severity === "error" && d.code !== "fc-model-empty-document"
    );
    if (err) throw new Error(`${err.code}: ${err.message} (${p})`);
  }
  return files;
}

async function compileContext(
  modelsDir: string,
  contextPath: string,
  optPath: string,
  profile: "spec" | "openfhir-compat",
) {
  const files = await loadModels(modelsDir);
  const contextAbs = resolve(contextPath);
  let ctx = files.find((f) => f.source.path === contextAbs);
  if (!ctx) {
    const r = parseMappingFile(contextAbs, await Deno.readTextFile(contextAbs), {
      schema: "source-patched",
    });
    if (!r.file) {
      const e = r.diagnostics.find((d) => d.severity === "error");
      throw new Error(e ? `${e.code}: ${e.message}` : `cannot parse ${contextPath}`);
    }
    ctx = r.file;
    files.push(ctx);
  }
  const template = indexOptXml(await Deno.readTextFile(optPath));
  const d = defaultsFor(profile);
  const result = compile({ files }, ctx.name, template, {
    resolution: d.resolution === "strict" ? "first-wins" : d.resolution,
    unresolvedName: d.unresolvedName,
    missingTemplateNode: d.missingTemplateNode,
    contextResolution: d.contextResolution,
    nameMismatchResolve: d.nameMismatchResolve,
    slotNameMismatch: d.slotNameMismatch,
    compositionSlotArchetype: d.compositionSlotArchetype,
    contextFile: contextAbs,
  });
  return { result, template, context: ctx };
}

function requireFlag(v: string | undefined, name: string): string {
  if (!v) throw new Error(`missing required ${name}`);
  return v;
}

export async function main(argv = Deno.args): Promise<number> {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`${CLI_NAME}: ${e instanceof Error ? e.message : e}`);
    return 2;
  }
  if (args.command === "help") {
    console.log(helpText());
    return 0;
  }

  try {
    const models = requireFlag(args.models, "--models");
    const context = requireFlag(args.context, "--context");
    const opt = requireFlag(args.opt, "--opt");
    const { result, template } = await compileContext(models, context, opt, args.profile);

    if (args.command === "check") {
      for (const d of result.diagnostics) {
        const loc = d.file ? ` ${d.file}` : "";
        console.log(`${d.severity}\t${d.code}\t${d.message}${loc}`);
      }
      if (!result.program || result.diagnostics.some((d) => d.severity === "error")) {
        console.error(`${CLI_NAME}: check failed`);
        return 1;
      }
      console.log(
        `${CLI_NAME}: ok — ${result.program.rules.length} rules, template ${result.program.templateId}`,
      );
      return 0;
    }

    // run
    const direction = requireFlag(args.direction, "--direction") as "tofhir" | "toopenehr";
    const inputPath = requireFlag(args.input, "--input");
    if (!result.program) {
      for (const d of result.diagnostics.filter((x) => x.severity === "error")) {
        console.error(`${d.code}: ${d.message}`);
      }
      return 1;
    }
    await initEngine({ resourceTypes: "*" });
    const input = JSON.parse(await Deno.readTextFile(inputPath));
    const options = {
      profile: args.profile,
      template,
      emitProvenance: args.emitProvenance,
      emitFlat: args.format === "flat",
    };

    let out: unknown;
    let diagnostics;
    if (direction === "tofhir") {
      const r = toFhir(input, result.program, options);
      out = r.bundle;
      diagnostics = r.diagnostics;
    } else {
      const r = toOpenEhr(input, result.program, template, options);
      out = args.format === "flat" ? r.flat ?? r.canonicalJson : r.canonicalJson;
      diagnostics = r.diagnostics;
    }
    for (const d of diagnostics.filter((x) => x.severity === "error" || x.severity === "warning")) {
      console.error(`${d.severity}\t${d.code}\t${d.message}`);
    }
    const text = JSON.stringify(out, null, 2);
    if (args.out) await Deno.writeTextFile(args.out, text + "\n");
    else console.log(text);
    if (
      diagnostics.some((d) => d.severity === "error") &&
      defaultsFor(args.profile).strictness === "fail"
    ) {
      return 1;
    }
    return 0;
  } catch (e) {
    console.error(`${CLI_NAME}: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
}

if (import.meta.main) {
  Deno.exit(await main());
}
