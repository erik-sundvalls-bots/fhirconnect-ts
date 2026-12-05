import type { Diagnostic, MappingFile, MappingRule } from "./types.ts";

export interface SetCheckOptions {
  /** D03: duplicate `metadata.name` in the loaded set is an error (`strict`) or a warning. */
  resolution?: "strict" | "lenient";
  /** Registered `mappingCode` function names (called as `name` or `name(args)`); unknown codes warn. Omit to skip. */
  knownMappingCodes?: ReadonlySet<string>;
}

function* allRules(rules: MappingRule[], path: string): Generator<[MappingRule, string]> {
  for (const [i, r] of rules.entries()) {
    const p = `${path}/${i}`;
    yield [r, p];
    if (r.followedBy) yield* allRules(r.followedBy.mappings, `${p}/followedBy/mappings`);
    const ref = r.reference as { mappings?: MappingRule[] } | undefined;
    if (ref?.mappings) yield* allRules(ref.mappings, `${p}/reference/mappings`);
  }
}

/**
 * Cross-file checks over an in-memory set (no I/O): unique `metadata.name` (D03), dangling
 * references (`context.archetypes/extensions/contexts/operational/start`, `spec.extends`,
 * `slotArchetype`, `slotContext`) and optionally registered `mappingCode` names.
 */
export function checkMappingSet(files: MappingFile[], opts: SetCheckOptions = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const at = (f: MappingFile, yamlPath: string, key = false) => {
    const p = f.locate?.(yamlPath, key);
    return { file: f.source.path, yamlPath, ...(p ? { line: p.line, column: p.column } : {}) };
  };
  const byName = new Map<string, MappingFile[]>();
  for (const f of files) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
  const severity = opts.resolution === "lenient" ? "warning" : "error";
  for (const [name, fs] of byName) {
    if (fs.length > 1) {
      for (const f of fs) {
        out.push({
          severity,
          code: "fc-model-duplicate-name",
          divergence: "D03",
          message: `metadata.name ${JSON.stringify(name)} is defined in ${fs.length} files: ${
            fs.map((x) => x.source.path).join(", ")
          }`,
          ...at(f, "/metadata/name"),
        });
      }
    }
  }
  const dangling = (f: MappingFile, yamlPath: string, name: string, what: string) => {
    if (!byName.has(name)) {
      out.push({
        severity: "error",
        code: "fc-model-dangling-ref",
        message: `${what} ${JSON.stringify(name)} is not defined in the set`,
        ...at(f, yamlPath),
      });
    }
  };
  for (const f of files) {
    const ast = f.ast;
    if (ast.kind === "context") {
      for (const key of ["archetypes", "extensions", "contexts", "operational"] as const) {
        const list = ast.context[key];
        if (Array.isArray(list)) {
          list.forEach((n, i) =>
            dangling(f, `/context/${key}/${i}`, String(n), `context ${key} entry`)
          );
        }
      }
      if (typeof ast.context.start === "string") {
        dangling(f, "/context/start", ast.context.start, "context start");
      }
      continue;
    }
    if (ast.kind === "extension" && ast.spec.extends) {
      dangling(f, "/spec/extends", ast.spec.extends, "`extends` target");
    }
    for (const [r, p] of allRules(ast.spec.mappings, "/mappings")) {
      if (r.slotArchetype) dangling(f, `${p}/slotArchetype`, r.slotArchetype, "slotArchetype");
      if (r.slotContext) dangling(f, `${p}/slotContext`, r.slotContext, "slotContext");
      if (r.mappingCode && opts.knownMappingCodes) {
        const fn = r.mappingCode.replace(/\(.*$/s, "").trim();
        if (!opts.knownMappingCodes.has(fn)) {
          out.push({
            severity: "warning",
            code: "fc-model-unknown-mapping-code",
            message: `mappingCode ${JSON.stringify(fn)} is not registered`,
            mapping: r.name,
            ...at(f, `${p}/mappingCode`),
          });
        }
      }
    }
  }
  return out;
}
