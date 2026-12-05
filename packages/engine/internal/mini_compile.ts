/**
 * TODO(WP2): MINIMAL INTERNAL ADAPTER, replaced by `@fhirconnect/compile` when it lands.
 * Flattens a context + extensions + models (parsed with WP1) into `CompiledRule`s that satisfy the
 * frozen `CompiledProgram` interface. Covers only what the openEHR -> FHIR vertical slice needs:
 * `with` value rules, `manual` blocks, `followedBy` of manual children, composition slots and
 * `extension: add`. Everything else is reported as `fc-engine-unsupported-rule` (warning).
 */
import type { Diagnostic, MappingFile, MappingRule, ModelAst } from "@fhirconnect/model";
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";

export interface MiniRule extends CompiledRule {
  kind: "value" | "manual";
  /** Archetype id (`openEHR-EHR-...`) that `$archetype` refers to for this rule. */
  archetype?: string;
  /** Existence gate: openEHR path that must match for a manual rule to fire. */
  gate?: string;
  entries?: { path: string; value: string }[];
  hint?: string;
}

const warn = (code: string, message: string, file: string, mapping?: string): Diagnostic => ({
  severity: "warning",
  code,
  message,
  file,
  mapping,
});

export function miniCompile(
  files: MappingFile[],
  contextName: string,
  templateId: string,
): { program?: CompiledProgram; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const ctx = files.find((f) => f.kind === "context" && f.name === contextName);
  if (!ctx || ctx.ast.kind !== "context") {
    return {
      diagnostics: [{
        severity: "error",
        code: "fc-engine-no-context",
        message: `context ${contextName}`,
      }],
    };
  }
  const models = new Map(files.filter((f) => f.kind === "model").map((f) => [f.name, f]));
  const exts = files.filter((f) => f.kind === "extension");
  const start = ctx.ast.context.start as string;
  const rules: MiniRule[] = [];
  let n = 0;

  const unsupported = (file: string, r: MappingRule, why: string) =>
    diagnostics.push(warn("fc-engine-unsupported-rule", `${r.name}: ${why}`, file, r.name));

  function expand(modelName: string, depth: number) {
    const m = models.get(modelName);
    if (!m || m.ast.kind !== "model" || depth > 4) {
      diagnostics.push(warn("fc-engine-missing-model", modelName, ctx!.source.path));
      return;
    }
    const ast = m.ast as ModelAst;
    const archetype = ast.spec.openEhrConfig?.archetype;
    const list: [string, MappingRule[]][] = [[m.source.path, ast.spec.mappings]];
    for (const e of exts) {
      if (e.ast.kind !== "extension" || e.ast.spec.extends !== modelName) continue;
      if (
        !(ctx!.ast as { context: { extensions?: string[] } }).context.extensions?.includes(e.name)
      ) continue;
      list.push([
        e.source.path,
        e.ast.spec.mappings.filter((r) => (r.extension ?? "add") === "add"),
      ]);
    }
    for (const [path, rs] of list) {
      rs.forEach((r, i) => flatten(r, path, `/mappings/${i}`, archetype, {}, depth));
    }
  }

  function flatten(
    r: MappingRule,
    file: string,
    yamlPath: string,
    archetype: string | undefined,
    parent: { fhir?: string; openehr?: string },
    depth: number,
  ) {
    const dir = String(r.unidirectional ?? "").toLowerCase().replace(/\s/g, "");
    if (dir === "fhir->openehr") return;
    if (r.link || r.reference || r.hierarchy || r.participationsFunction) {
      return unsupported(file, r, "link/reference/hierarchy");
    }
    if (r.with?.type === "NONE" && r.followedBy) {
      return unsupported(file, r, "type NONE with followedBy");
    }
    const w = r.with ?? {};
    if (r.slotArchetype) {
      if (w.fhir === "$resource" && w.openehr === "$composition") {
        return expand(r.slotArchetype, depth + 1);
      }
      return unsupported(file, r, `slot ${r.slotArchetype}`);
    }
    const fhir = resolveFhir(w.fhir, parent.fhir);
    const openehr = w.openehr === undefined ? undefined : resolveOpenehr(w.openehr, parent.openehr);
    const base = {
      origin: { file, yamlPath },
      direction: "both" as const,
      openehrPath: openehr ?? "",
      fhirPath: fhir ?? "",
      archetype,
    };
    if (r.manual) {
      const entries: { path: string; value: string }[] = [];
      for (const m of r.manual as { fhir?: { path: string; value: unknown }[] }[]) {
        for (const e of m.fhir ?? []) entries.push({ path: e.path, value: String(e.value) });
      }
      if (entries.length === 0) return unsupported(file, r, "manual without fhir entries");
      rules.push({
        ...base,
        id: `r${n++}`,
        kind: "manual",
        entries,
        gate: openehr ?? parent.openehr,
      });
      return;
    }
    if (r.followedBy) {
      r.followedBy.mappings.forEach((c, i) =>
        flatten(
          c,
          file,
          `${yamlPath}/followedBy/mappings/${i}`,
          archetype,
          { fhir, openehr },
          depth,
        )
      );
      return;
    }
    if (!fhir || !openehr) return unsupported(file, r, "missing fhir/openehr path");
    rules.push({ ...base, id: `r${n++}`, kind: "value", hint: w.type });
  }

  expand(start, 0);
  const program: CompiledProgram & { rules: MiniRule[] } = {
    templateId,
    contextName,
    fhirVersion: "R4",
    rules,
    toJSON: () => ({ templateId, contextName, rules }),
  };
  // resource type from the start model
  const sm = models.get(start);
  const sd = sm && sm.ast.kind === "model"
    ? sm.ast.spec.fhirConfig?.structureDefinition
    : undefined;
  (program as unknown as { resourceType: string }).resourceType =
    String(sd ?? "").split("/").pop() ?? "";
  return { program, diagnostics };
}

function resolveFhir(p: string | undefined, parent?: string): string | undefined {
  if (p === undefined) return parent;
  if (p === "$resource" || p === "$fhirRoot") return p === "$fhirRoot" ? parent ?? "" : "";
  if (p.startsWith("$resource.")) return p.slice("$resource.".length);
  if (p.startsWith("$fhirRoot.")) {
    return [parent, p.slice("$fhirRoot.".length)].filter(Boolean).join(".");
  }
  return [parent, p].filter(Boolean).join(".");
}

function resolveOpenehr(p: string, parent?: string): string {
  if (p.startsWith("$openehrRoot") || p.startsWith("$openEHRRoot")) {
    return (parent ?? "") + p.replace(/^\$open[eE][hH][rR]Root/, "");
  }
  if (p.startsWith("$")) return p;
  return `${parent ?? ""}/${p}`;
}
