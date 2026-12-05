/**
 * Rules for the toOpenEhr vertical slice.
 *
 * TODO(WP2): replace `loadSliceRules` with `compile()` and execute `CompiledProgram.rules`. Until
 * the compiler is merged this module reads the parsed mapping files (WP1) directly and keeps only
 * the plain `$resource.<path>` <-> `$archetype|$composition/<path>` rules of the context's models
 * and extensions. Every other rule (slots, `followedBy`, `manual`, `reference`, `link`,
 * conditions, ...) is reported as an `fc-slice-unsupported-rule` info diagnostic, never dropped
 * silently.
 */
import {
  type Diagnostic,
  type MappingFile,
  type MappingRule,
  parseMappingFile,
} from "@fhirconnect/model";
import type { ArchetypePath, OpenEhrTemplateIndex } from "@fhirconnect/openehr";

export interface SliceRule {
  id: string;
  origin: { file: string; yamlPath: string };
  /** FHIRPath relative to the resource root (`value`, `note.text`, `status`). */
  fhirPath: string;
  /** Absolute archetype path of the target ELEMENT / attribute holder. */
  openehrPath: ArchetypePath;
}

export interface SliceContext {
  contextFile: MappingFile;
  /** Every model / extension file available, keyed by `metadata.name` (names repeat across folders). */
  files: Map<string, MappingFile[]>;
}

export function parseFiles(
  texts: Array<{ path: string; text: string }>,
): { files: MappingFile[]; diagnostics: Diagnostic[] } {
  const files: MappingFile[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const t of texts) {
    const r = parseMappingFile(t.path, t.text, { schema: "source-patched" } as never);
    diagnostics.push(...r.diagnostics.filter((d) => d.severity === "error"));
    if (r.file) files.push(r.file);
  }
  return { files, diagnostics };
}

function rulesOf(f: MappingFile): MappingRule[] {
  const ast = f.ast as { spec?: { mappings?: MappingRule[] }; mappings?: MappingRule[] };
  return ast.spec?.mappings ?? ast.mappings ?? [];
}

function archetypeRoot(f: MappingFile, template: OpenEhrTemplateIndex): string | undefined {
  const ast = f.ast as { spec?: { openEhrConfig?: { archetype?: string } } };
  const id = ast.spec?.openEhrConfig?.archetype;
  if (!id) return undefined;
  for (const p of template.nodes.keys()) {
    if (p.endsWith(`[${id}]`) && p.split("/").length === 2) return p;
  }
  return undefined;
}

/** D03 `nearest-folder`: among same-named files prefer the one closest to the context file. */
export function resolveByName(ctx: SliceContext, name: string): MappingFile | undefined {
  const cands = ctx.files.get(name) ?? [];
  if (cands.length <= 1) return cands[0];
  const dir = (p: string) => p.split("/").slice(0, -1);
  const here = dir(ctx.contextFile.source.path);
  const shared = (p: string) => {
    const d = dir(p);
    let n = 0;
    while (n < d.length && n < here.length && d[n] === here[n]) n++;
    return n;
  };
  return [...cands].sort((a, b) => shared(b.source.path) - shared(a.source.path))[0];
}

/** Collect the supported rules for the context's archetypes (models plus their extensions). */
export function loadSliceRules(
  ctx: SliceContext,
  template: OpenEhrTemplateIndex,
): { rules: SliceRule[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const rules: SliceRule[] = [];
  const cast = ctx.contextFile.ast as {
    context?: { archetypes?: string[]; extensions?: string[] };
  };
  const c = cast.context ??
    (ctx.contextFile.ast as never as { archetypes?: string[]; extensions?: string[] });
  const names = [...(c.archetypes ?? []), ...(c.extensions ?? [])];
  for (const name of names) {
    const file = resolveByName(ctx, name);
    if (!file) continue;
    const ext = (file.ast as { spec?: { extends?: string } }).spec?.extends;
    // an extension inherits the archetype root of the model it extends
    const base = ext ? resolveByName(ctx, ext) : undefined;
    const root = archetypeRoot(file, template) ??
      (base ? archetypeRoot(base, template) : undefined);
    rulesOf(file).forEach((r, i) => {
      const yamlPath = `/mappings/${i}`;
      const origin = { file: file.source.path, yamlPath };
      const w = r.with ?? {};
      const unsupported = (why: string) =>
        diagnostics.push({
          severity: "info",
          code: "fc-slice-unsupported-rule",
          message: `rule '${r.name}' skipped: ${why}`,
          file: origin.file,
          yamlPath,
          mapping: r.name,
        });
      if (
        r.followedBy || r.manual || r.reference || r.slotArchetype || r.slotContext || r.link ||
        r.hierarchy || r.fhirCondition || r.openehrCondition || r.mappingCode
      ) {
        return unsupported("uses followedBy/manual/reference/slot/link/condition (slice)");
      }
      if (r.unidirectional && String(r.unidirectional).toLowerCase().startsWith("openehr")) {
        return;
      }
      const fhir = w.fhir, oe = w.openehr;
      if (!fhir || !oe || !fhir.startsWith("$resource.")) return unsupported("path form");
      let openehrPath: string;
      if (oe.startsWith("$composition/")) openehrPath = oe.slice("$composition".length);
      else if (oe.startsWith("$archetype/") && root) {
        openehrPath = root + oe.slice("$archetype".length);
      } else return unsupported(`openEHR path '${oe}'`);
      if (!template.nodes.has(openehrPath)) {
        return unsupported(`path not in template: ${openehrPath}`);
      }
      const node = template.nodes.get(openehrPath)!;
      if (node.rmType !== "ELEMENT") return unsupported(`target is ${node.rmType}, not ELEMENT`);
      rules.push({
        id: `${file.name}#${r.name}`,
        origin,
        fhirPath: fhir.slice("$resource.".length),
        openehrPath,
      });
    });
  }
  return { rules, diagnostics };
}
