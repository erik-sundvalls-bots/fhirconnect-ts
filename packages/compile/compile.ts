import type { ConditionSpec, Diagnostic, MappingFile, MappingRule } from "@fhirconnect/model";
import type { OpenEhrTemplateIndex, TemplateNode } from "@fhirconnect/openehr";
import type {
  Compile,
  CompiledProgram,
  CompiledRule,
  CompiledRuleKind,
  CompiledSplit,
  CompileOptions,
  ExtensionProvenanceStep,
  FhirVersion,
  MappingSet,
  PathResolution,
} from "./types.ts";

export type { PathResolution };

interface Scope {
  archetypeRoot?: string;
  openehr?: string;
  fhir?: string;
  resource: string;
  parentId?: string;
  model: MappingFile;
  /** Unique per place a model is entered (slot parent id, model name, root index). */
  instance: string;
  direction: CompiledRule["direction"];
}

function narrowDirection(
  outer: CompiledRule["direction"],
  inner?: CompiledRule["direction"],
): CompiledRule["direction"] | undefined {
  if (!inner || inner === "both") return outer;
  if (outer === "both" || outer === inner) return inner;
  return undefined;
}

interface LooseSpec {
  mappings?: MappingRule[];
  extension?: string;
  extends?: string;
  appendTo?: string;
  unidirectional?: string;
  openEhrConfig?: { archetype?: string };
  fhirConfig?: { structureDefinition?: string };
}
const looseSpec = (f: MappingFile): LooseSpec => ((f.ast as { spec?: LooseSpec }).spec ?? {});

function ruleKindOf(rule: MappingRule): CompiledRuleKind | undefined {
  if (rule.mappingCode !== undefined) return "mappingCode";
  if (rule.slotArchetype !== undefined) return "slotArchetype";
  if (rule.slotContext !== undefined) return "slotContext";
  if (rule.reference !== undefined) return "reference";
  if (rule.link !== undefined) return "link";
  if (rule.hierarchy !== undefined) return "hierarchy";
  if (rule.manual !== undefined) return "manual";
  if (rule.followedBy !== undefined) return "followedBy";
  if (rule.with !== undefined) return "with";
  return undefined;
}

/**
 * Preconditions from a model's `preprocessor` (Conditions.adoc §preprocessor). Spec shows the
 * singular key `fhirCondition`; openFHIR corpora also use `fhirConditions` (array). Both are
 * collected and AND-ed at runtime (D93).
 */
function preprocessorFhirConditions(model: MappingFile): ConditionSpec[] | undefined {
  if (model.ast.kind !== "model") return undefined;
  const pre = model.ast.preprocessor;
  if (!pre || typeof pre !== "object") return undefined;
  const out: ConditionSpec[] = [];
  const add = (v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) {
      for (const x of v) if (x && typeof x === "object") out.push(x as ConditionSpec);
    } else if (typeof v === "object") out.push(v as ConditionSpec);
  };
  add((pre as { fhirCondition?: unknown }).fhirCondition);
  add((pre as { fhirConditions?: unknown }).fhirConditions);
  return out.length ? out : undefined;
}

const VERSIONS: FhirVersion[] = ["R4", "R4B", "R5"];

/** Names asked for by `name/value='…'` or the `, '…'` / `, "…"` shorthand in a path. */
function wantedNamesOf(abs: string): string[] {
  const out: string[] = [];
  for (const m of abs.matchAll(/name\/value='([^']*)'/g)) out.push(m[1]);
  for (const m of abs.matchAll(/name\/value="([^"]*)"/g)) out.push(m[1]);
  for (const m of abs.matchAll(/,\s*'([^']*)'/g)) out.push(m[1]);
  for (const m of abs.matchAll(/,\s*"([^"]*)"/g)) out.push(m[1]);
  return [...new Set(out)];
}

/**
 * D88: unique template node whose constrained `name` equals `wanted`, or is a trailing
 * space-delimited phrase of it (`IPS Problem List` → `Problem List`).
 */
function uniqueSuffixName(wanted: string, nodes: TemplateNode[]): TemplateNode | undefined {
  const hits = nodes.filter((n) => {
    const name = n.name;
    if (!name) return false;
    if (name === wanted) return true;
    if (wanted.length > name.length && wanted.endsWith(name)) {
      const prefix = wanted.slice(0, wanted.length - name.length);
      return prefix.endsWith(" ");
    }
    return false;
  });
  return hits.length === 1 ? hits[0] : undefined;
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

/** Join an openEHR base path with a relative rest. Empty `rest` must not add a trailing `/`
 * (that turned bare `$archetype` + `items[at0003]` into a descendant `//` axis and collided
 * with nested CLUSTER ids — Studienteilnahme period → study_details). */
const join = (base: string, rest: string) => {
  const r = rest.replace(/^\//, "");
  if (base === "/" || base === "") return r ? `/${r}` : "/";
  if (!r) return base;
  return `${base}/${r}`;
};

export const compile: Compile = (set: MappingSet, contextName, template, opts = {}) => {
  const c = new Compiler(set, template, opts);
  return c.run(contextName);
};

class Compiler {
  diagnostics: Diagnostic[] = [];
  rules: CompiledRule[] = [];
  splits: CompiledSplit[] = [];
  #byName = new Map<string, MappingFile[]>();
  #fhirVersion: FhirVersion = "R4";
  #rootsCache = new Map<string, TemplateNode[]>();
  #seenIds = new Set<string>();

  constructor(
    set: MappingSet,
    private idx: OpenEhrTemplateIndex,
    private opts: CompileOptions,
  ) {
    for (const f of set.files) this.#byName.set(f.name, [...(this.#byName.get(f.name) ?? []), f]);
  }

  diag(
    severity: Diagnostic["severity"],
    code: string,
    message: string,
    file?: MappingFile,
    yamlPath?: string,
    extra: Partial<Diagnostic> = {},
  ) {
    const p = file && yamlPath !== undefined ? file.locate?.(yamlPath) : undefined;
    this.diagnostics.push({
      severity,
      code,
      message,
      ...(file ? { file: file.source.path } : {}),
      ...(yamlPath !== undefined ? { yamlPath } : {}),
      ...(p ? { line: p.line, column: p.column } : {}),
      ...extra,
    });
  }

  /** Registry lookup by `metadata.name` (D03): strict = ambiguity is an error; first-wins = nearest folder, then declaration order. */
  lookup(
    name: string,
    kinds: MappingFile["kind"][],
    from: MappingFile,
    where: string,
  ): MappingFile | undefined {
    let all = (this.#byName.get(name) ?? []).filter((f) => kinds.includes(f.kind));
    if (all.length === 0 && kinds.includes("model")) {
      // Grammar v0.0.1 files refer to models by archetype id (`openEHR-EHR-OBSERVATION.height.v2`).
      all = [...this.#byName.values()].flat().filter((f) =>
        f.kind === "model" && looseSpec(f).openEhrConfig?.archetype === name
      );
      if (all.length > 0) {
        this.diag(
          "info",
          "fc-compile-name-by-archetype-id",
          `${JSON.stringify(name)} resolved through openEhrConfig.archetype`,
          from,
          where,
        );
      }
    }
    if (all.length === 0) {
      this.diag(
        (this.opts.unresolvedName ?? "error") === "skip" ? "warning" : "error",
        "fc-compile-unresolved-name",
        `${kinds.join("/")} mapping ${JSON.stringify(name)} is not in the set`,
        from,
        where,
        { divergence: "D37" },
      );
      return undefined;
    }
    if (all.length === 1) return all[0];
    const strict = (this.opts.resolution ?? "strict") === "strict";
    this.diag(
      strict ? "error" : "warning",
      "fc-compile-ambiguous-name",
      `${JSON.stringify(name)} is defined in ${all.length} files (${
        all.map((f) => f.source.path).join(", ")
      })`,
      from,
      where,
      { divergence: "D03" },
    );
    if (strict) return undefined;
    const dir = (p: string) => p.split("/").slice(0, -1);
    const common = (a: string[], b: string[]) => {
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      return i;
    };
    const fromDir = dir(from.source.path);
    return all.map((f, i) => ({ f, i, s: common(dir(f.source.path), fromDir) }))
      .sort((a, b) => b.s - a.s || a.i - b.i)[0].f;
  }

  run(contextName: string): { program?: CompiledProgram; diagnostics: Diagnostic[] } {
    let ctxs = (this.#byName.get(contextName) ?? []).filter((f) => f.kind === "context");
    const file = this.opts.contextFile;
    if (ctxs.length > 1 && file !== undefined) {
      const named = ctxs.filter((f) => f.source.path === file);
      if (named.length === 1) {
        this.diag(
          "info",
          "fc-compile-context-by-file",
          `context ${JSON.stringify(contextName)} is defined ${ctxs.length} times; the file ${
            JSON.stringify(file)
          } the caller named is used`,
          named[0],
          "/metadata/name",
        );
        ctxs = named;
      }
    }
    if (ctxs.length > 1 && this.opts.contextResolution === "templateId") {
      const same = ctxs.filter((f) =>
        f.ast.kind === "context" && f.ast.context.template?.id === this.idx.templateId
      );
      if (same.length === 1) {
        this.diag(
          "info",
          "fc-compile-context-by-template",
          `context ${
            JSON.stringify(contextName)
          } is defined ${ctxs.length} times; the one for template ${
            JSON.stringify(this.idx.templateId)
          } is used`,
          same[0],
          "/metadata/name",
          { divergence: "D41" },
        );
        ctxs = same;
      }
    }
    if (ctxs.length === 0) {
      this.diag(
        "error",
        "fc-compile-context-not-found",
        `context ${JSON.stringify(contextName)} is not in the set`,
      );
      return { diagnostics: this.diagnostics };
    }
    if (ctxs.length > 1) {
      this.diag(
        "error",
        "fc-compile-ambiguous-name",
        `context ${JSON.stringify(contextName)} is defined ${ctxs.length} times`,
        ctxs[0],
        "/metadata/name",
        { divergence: "D03" },
      );
      return { diagnostics: this.diagnostics };
    }
    const ctx = ctxs[0];
    if (ctx.ast.kind !== "context") throw new Error("unreachable");
    const spec = ctx.ast.spec?.version;
    if (spec && !(VERSIONS as string[]).includes(spec)) {
      this.diag(
        "warning",
        "fc-compile-fhir-version",
        `FHIR version ${spec} is not supported, compiling as R4`,
        ctx,
        "/spec/version",
      );
    } else if (spec) this.#fhirVersion = spec as FhirVersion;
    if (this.opts.fhirVersion) this.#fhirVersion = this.opts.fhirVersion;
    const tid = ctx.ast.context.template?.id;
    if (tid && tid !== this.idx.templateId) {
      this.diag(
        "warning",
        "fc-compile-template-mismatch",
        `context names template ${JSON.stringify(tid)} but the index is ${
          JSON.stringify(this.idx.templateId)
        }`,
        ctx,
        "/context/template/id",
      );
    }
    this.checkContextGraph(ctx, [contextName]);
    this.compileContext(ctx, [contextName], undefined, undefined, undefined);
    if (this.diagnostics.some((d) => d.severity === "error")) {
      return { diagnostics: this.diagnostics };
    }
    // D93: openFHIR context.profile._bundleMetadata (not in published FHIRconnect profile prose)
    const rawMeta =
      (ctx.ast.context.profile as { _bundleMetadata?: Record<string, unknown> } | undefined)
        ?._bundleMetadata;
    const bundleMetadata = rawMeta && typeof rawMeta === "object"
      ? {
        ...(typeof rawMeta.type === "string" ? { type: rawMeta.type } : {}),
        ...(typeof rawMeta.profile === "string" ? { profile: rawMeta.profile } : {}),
        ...(typeof rawMeta.identifier_system === "string"
          ? { identifier_system: rawMeta.identifier_system }
          : {}),
        ...(typeof rawMeta.identifier_value === "string"
          ? { identifier_value: rawMeta.identifier_value }
          : {}),
      }
      : undefined;
    const meta = bundleMetadata && Object.keys(bundleMetadata).length > 0
      ? bundleMetadata
      : undefined;
    const program = deepFreeze({
      templateId: this.idx.templateId,
      contextName,
      fhirVersion: this.#fhirVersion,
      rules: this.rules,
      splits: this.splits,
      ...(meta ? { bundleMetadata: meta } : {}),
      toJSON() {
        return JSON.parse(
          JSON.stringify({
            templateId: this.templateId,
            contextName,
            fhirVersion: this.fhirVersion,
            rules: this.rules,
            splits: this.splits,
            ...(meta ? { bundleMetadata: meta } : {}),
          }),
        );
      },
    }) as CompiledProgram;
    return { program, diagnostics: this.diagnostics };
  }

  /** The `contexts` lists form a graph; a cycle (a -> b -> a) is an error (openFHIR `slotcontext_cyclic`). */
  checkContextGraph(ctx: MappingFile, chain: string[]) {
    if (ctx.ast.kind !== "context") return;
    for (const [i, n] of (ctx.ast.context.contexts ?? []).entries()) {
      const sub = this.lookup(String(n), ["context"], ctx, `/context/contexts/${i}`);
      if (!sub) continue;
      if (chain.includes(sub.name)) {
        this.diag(
          "error",
          "fc-compile-slot-cycle",
          `context cycle: ${[...chain, sub.name].join(" -> ")}`,
          ctx,
          `/context/contexts/${i}`,
        );
      } else this.checkContextGraph(sub, [...chain, sub.name]);
    }
  }

  compileContext(
    ctx: MappingFile,
    chain: string[],
    within: string | undefined,
    fhirBase: string | undefined,
    parentId: string | undefined,
    inheritedDirection?: CompiledRule["direction"],
  ) {
    if (ctx.ast.kind !== "context") return;
    const c = ctx.ast.context;
    for (const key of ["archetypes", "extensions", "operational"] as const) {
      for (const [i, n] of (c[key] ?? []).entries()) {
        this.lookup(
          String(n),
          key === "extensions"
            ? ["extension", "operational"]
            : key === "operational"
            ? ["operational"]
            : ["model"],
          ctx,
          `/context/${key}/${i}`,
        );
      }
    }
    if (!c.start) {
      this.diag("error", "fc-compile-no-start", "context has no `start`", ctx, "/context");
      return;
    }
    const exts = (c.extensions ?? []).map((n) =>
      this.lookup(String(n), ["extension"], ctx, "/context/extensions")
    ).filter((f): f is MappingFile => !!f);
    const ordered = (this.opts.extensionOrder ?? "declaration") === "name"
      ? [...exts].sort((a, b) => a.name.localeCompare(b.name))
      : exts;
    const start = this.lookup(c.start, ["model"], ctx, "/context/start");
    if (start) {
      this.compileModel(start, ordered, ctx, chain, within, fhirBase, parentId, inheritedDirection);
    }
    for (const [i, n] of (c.operational ?? []).entries()) {
      const op = this.lookup(String(n), ["operational"], ctx, `/context/operational/${i}`);
      if (op) {
        this.compileModel(
          op,
          ordered,
          ctx,
          chain,
          undefined,
          undefined,
          undefined,
          inheritedDirection,
        );
      }
    }
  }

  roots(archetype: string, within?: string): TemplateNode[] {
    let all = this.#rootsCache.get(archetype);
    if (!all) {
      all = [...this.idx.nodes.values()].filter((n) => n.nodeId === archetype);
      this.#rootsCache.set(archetype, all);
    }
    if (within === undefined || within === "/") return all;
    const under = all.filter((n) => n.path === within || n.path.startsWith(within + "/"));
    // A slot path names the archetype root(s) it fills; a deeper occurrence of the same
    // archetype (CLUSTER.laboratory_test_analyte inside itself) belongs to the inner slot's
    // own mapping, not to this one (FHIRconnect `slotArchetype`: the model applies at the
    // slot's openEHR path). Keep only the outermost matches.
    return under.filter((n) => !under.some((o) => o !== n && n.path.startsWith(o.path + "/")));
  }

  compileModel(
    model: MappingFile,
    extensions: MappingFile[],
    ctx: MappingFile,
    chain: string[],
    within: string | undefined,
    fhirBase: string | undefined,
    parentId: string | undefined,
    inheritedDirection?: CompiledRule["direction"],
  ) {
    if (model.ast.kind === "context") return;
    const merged = this.merge(model, extensions);
    const spec = looseSpec(model);
    const structure = spec.fhirConfig?.structureDefinition;
    const resource = fhirBase ?? (structure ? structure.split("/").pop()! : "");
    const arch = spec.openEhrConfig?.archetype;
    const direction = narrowDirection(
      inheritedDirection ?? "both",
      spec.unidirectional as CompiledRule["direction"] | undefined,
    );
    if (!direction) return;
    let roots: (string | undefined)[] = arch
      ? this.roots(arch, within).map((n) => n.path)
      : [undefined];
    if (arch && roots.length === 0) {
      const fallback = (this.opts.compositionSlotArchetype ?? "strict") === "root-fallback" &&
        within === "/" &&
        arch.startsWith("openEHR-EHR-COMPOSITION.");
      this.diag(
        "warning",
        "fc-compile-archetype-not-in-template",
        `archetype ${arch} (model ${model.name}) is not used in template ${this.idx.templateId}`,
        model,
        "/spec/openEhrConfig/archetype",
        fallback ? { divergence: "D145" } : undefined,
      );
      if (!fallback) return;
      roots = ["/"];
    }
    roots.forEach((root, i) => {
      const tag = roots.length > 1 ? `@${i}` : "";
      const key = `${model.name}|${root ?? ""}`;
      if (this.#active.has(key)) {
        this.diag(
          "warning",
          "fc-compile-slot-cycle",
          `model ${model.name} would enter itself at ${root ?? "(no root)"}`,
          model,
          "/metadata/name",
        );
        return;
      }
      this.#active.add(key);
      // the start model, models under `reference`, and models directly under a `slotArchetype`
      const directSlot = !!parentId && !parentId.includes("/reference/mappings/") &&
        merged.length >= 0;
      if (!parentId || parentId.includes("/reference/mappings/") || directSlot) {
        this.collectSplit(
          model,
          root,
          resource,
          `${parentId ? parentId + ">" : ""}${model.name}${tag}`,
          directSlot ? parentId : undefined,
        );
      }
      this.walk(
        merged,
        {
          archetypeRoot: root,
          resource,
          model,
          instance: `${parentId ? parentId + ">" : ""}${model.name}${tag}`,
          direction,
          ...(fhirBase ? { fhir: fhirBase } : {}),
          ...(parentId ? { parentId } : {}),
        },
        ctx,
        chain,
        tag,
      );
      this.#active.delete(key);
    });
  }
  #active = new Set<string>();

  /** `preprocessor.hierarchy` of the start model or a slotted/referenced model. */
  collectSplit(
    model: MappingFile,
    root: string | undefined,
    resource: string,
    instance: string,
    slotRuleId?: string,
  ) {
    const h = (model.ast.kind === "model" ? model.ast.preprocessor?.hierarchy : undefined) as
      | {
        with?: { openehr?: string; fhir?: string };
        split?: {
          fhir?: { create?: string; path?: string; unique?: unknown };
          openehr?: { create?: string; path?: string; unique?: unknown };
        };
      }
      | undefined;
    if (!h || typeof h !== "object") return;
    const raw = h.with?.openehr;
    const abs = typeof raw === "string"
      ? this.openPath(raw, { archetypeRoot: root, resource, model, instance, direction: "both" })
      : undefined;
    const fhirSplit = h.split?.fhir ?? {};
    const oeSplit = h.split?.openehr ?? {};
    const asUnique = (u: unknown): string[] | undefined =>
      Array.isArray(u) ? u.filter((x): x is string => typeof x === "string") : undefined;
    const fhirUnique = asUnique(fhirSplit.unique);
    const openehrUnique = asUnique(oeSplit.unique);
    const fhirWith = typeof h.with?.fhir === "string" ? h.with.fhir : undefined;
    const createPath = typeof oeSplit.path === "string"
      ? this.openPath(oeSplit.path, {
        archetypeRoot: root,
        resource,
        model,
        instance,
        direction: "both",
      })
      : undefined;
    const oeKinds = ["event", "entry", "cluster", "item"];
    const oeCreateOk = oeSplit.create === undefined || oeKinds.includes(oeSplit.create);
    const plain = fhirWith === "$resource" && fhirSplit.create === "resource" &&
      fhirUnique === undefined && openehrUnique === undefined;
    const uniqueForm = (fhirUnique !== undefined || openehrUnique !== undefined) &&
      (fhirSplit.create === undefined || fhirSplit.create === "resource") && oeCreateOk;
    const reverseCreateOnly = oeSplit.create !== undefined && oeKinds.includes(oeSplit.create) &&
      fhirSplit.create === undefined && fhirUnique === undefined && openehrUnique === undefined;
    const reason = abs === undefined
      ? "no openEHR path to split on"
      : plain || uniqueForm || reverseCreateOnly
      ? undefined
      : fhirSplit.create !== undefined && fhirSplit.create !== "resource"
      ? `split.fhir.create ${JSON.stringify(fhirSplit.create)}`
      : !oeCreateOk
      ? `split.openehr.create ${JSON.stringify(oeSplit.create)}`
      : `with.fhir ${JSON.stringify(fhirWith)} (expected $resource, or a unique/event form)`;
    this.splits.push({
      id: `${instance}:hierarchy`,
      model: model.name,
      origin: { file: model.source.path, yamlPath: "/preprocessor/hierarchy" },
      openehrPath: abs ?? "",
      resourceType: resource,
      ...(fhirWith ? { fhirWith } : {}),
      ...(fhirUnique ? { fhirUnique } : {}),
      ...(typeof oeSplit.create === "string" ? { openehrCreate: oeSplit.create } : {}),
      ...(createPath ? { openehrCreatePath: createPath } : {}),
      ...(openehrUnique ? { openehrUnique } : {}),
      ...(slotRuleId ? { slotRuleId } : {}),
      supported: reason === undefined,
      ...(reason ? { reason } : {}),
    });
  }

  #origin = new WeakMap<MappingRule, { file: MappingFile; path: string }>();
  #chain = new WeakMap<MappingRule, ExtensionProvenanceStep[]>();

  /** Copy of a rule tree that remembers where each rule came from and its extension provenance chain. */
  clone(
    rule: MappingRule,
    file: MappingFile,
    path: string,
    action: ExtensionProvenanceStep["action"],
    prefixChain: readonly ExtensionProvenanceStep[] = [],
    appendTo?: string,
  ): MappingRule {
    const step: ExtensionProvenanceStep = {
      file: file.source.path,
      yamlPath: path,
      action,
      ...(appendTo !== undefined ? { appendTo } : {}),
    };
    const copy: MappingRule = {
      ...rule,
      ...(rule.followedBy
        ? {
          followedBy: {
            mappings: rule.followedBy.mappings.map((c, j) =>
              this.clone(c, file, `${path}/followedBy/mappings/${j}`, action, [], appendTo)
            ),
          },
        }
        : {}),
    };
    const ref = rule.reference as { resourceType?: string; mappings?: MappingRule[] } | undefined;
    if (ref?.mappings) {
      copy.reference = {
        ...ref,
        mappings: ref.mappings.map((c, j) =>
          this.clone(c, file, `${path}/reference/mappings/${j}`, action, [], appendTo)
        ),
      };
    }
    this.#origin.set(copy, { file, path });
    this.#chain.set(copy, [...prefixChain, step]);
    return copy;
  }

  /** Locate a rule by name anywhere in the tree; returns its containing array and index. */
  find(list: MappingRule[], name: string): { arr: MappingRule[]; i: number } | undefined {
    for (const [i, r] of list.entries()) {
      if (r.name === name) return { arr: list, i };
      const inner = r.followedBy ? this.find(r.followedBy.mappings, name) : undefined;
      if (inner) return inner;
    }
    return undefined;
  }

  /** Apply the extensions of a context to a model: add / append / overwrite (D06 order is the caller's). */
  merge(model: MappingFile, extensions: MappingFile[]): MappingRule[] {
    const own: MappingRule[] = looseSpec(model).mappings ?? [];
    const base: MappingRule[] = own.map((rule, i) =>
      this.clone(rule, model, `/mappings/${i}`, "base")
    );
    for (const ext of extensions) {
      if (ext.ast.kind !== "extension" || ext.ast.spec.extends !== model.name) continue;
      (looseSpec(ext).mappings ?? []).forEach((rule, i) => {
        const path = `/mappings/${i}`;
        const verb = rule.extension || looseSpec(ext).extension || "add";
        if (verb === "add") {
          const at = base.findIndex((b) => b.name === rule.name);
          if (at >= 0) {
            const prevChain = this.#chain.get(base[at]) ?? [];
            base[at] = this.clone(rule, ext, path, "add", prevChain); // add may overwrite a prior method of the same name
          } else base.push(this.clone(rule, ext, path, "add"));
        } else if (verb === "overwrite") {
          const hit = this.find(base, rule.name) ?? this.dotted(base, rule.name);
          if (!hit) {
            this.diag(
              "error",
              "fc-compile-extension-target-missing",
              `overwrite: no rule named ${JSON.stringify(rule.name)} in ${model.name}`,
              ext,
              path,
              { mapping: rule.name },
            );
          } else {
            const prevChain = this.#chain.get(hit.arr[hit.i]) ?? [];
            hit.arr[hit.i] = this.clone(rule, ext, path, "overwrite", prevChain);
          }
        } else if (verb === "append") {
          const appendTo = rule.appendTo ?? looseSpec(ext).appendTo ?? "";
          const target = this.appendTarget(base, appendTo);
          if (!target) {
            this.diag(
              "error",
              "fc-compile-extension-target-missing",
              `append: no rule ${JSON.stringify(rule.appendTo)} in ${model.name}`,
              ext,
              path,
              { mapping: rule.name },
            );
          } else {
            const prevTargetChain = this.#chain.get(target) ?? [];
            this.#chain.set(target, [
              ...prevTargetChain,
              {
                file: ext.source.path,
                yamlPath: path,
                action: "append",
                ...(appendTo ? { appendTo } : {}),
              },
            ]);
            const add = (rule.followedBy?.mappings ?? []).map((r, j) =>
              this.clone(
                r,
                ext,
                `${path}/followedBy/mappings/${j}`,
                "append",
                [],
                appendTo || undefined,
              )
            );
            target.followedBy = { mappings: [...(target.followedBy?.mappings ?? []), ...add] };
          }
        } else {
          this.diag(
            "error",
            "fc-compile-extension-verb",
            `unknown extension method ${JSON.stringify(verb)}`,
            ext,
            path,
            { mapping: rule.name },
          );
        }
      });
    }
    return base;
  }

  /** `parent.child` names: walk followedBy chains by name. */
  dotted(base: MappingRule[], name: string): { arr: MappingRule[]; i: number } | undefined {
    let level = base;
    let hit: { arr: MappingRule[]; i: number } | undefined;
    for (const seg of name.split(".")) {
      const i = level.findIndex((r) => r.name === seg);
      if (i < 0) return undefined;
      hit = { arr: level, i };
      level = level[i].followedBy?.mappings ?? [];
    }
    return hit;
  }

  /** `appendTo: parent.child` walks followedBy chains; a plain name is searched anywhere. */
  appendTarget(base: MappingRule[], appendTo: string): MappingRule | undefined {
    let level = base;
    let hit: MappingRule | undefined;
    for (const seg of appendTo.split(".")) {
      hit = level.find((r) => r.name === seg);
      if (!hit) break;
      level = hit.followedBy?.mappings ?? [];
    }
    if (hit) return hit;
    const f = this.find(base, appendTo);
    return f?.arr[f.i];
  }

  #resolveOpenCaret(
    raw: string,
    base: string | undefined,
    file: MappingFile,
    yamlPath: string,
    mapping: string,
  ): string | undefined {
    const mode = this.opts.caretSemantics ?? "compile-time";
    const cleaned = raw.replace(/^\$openehrRoot(?:\/|$)/, "");
    if (mode === "runtime") {
      return cleaned.startsWith("^") ? cleaned : raw;
    }
    const splitSegs = (p: string): string[] => {
      const out: string[] = [];
      let buf = "", depth = 0, q = "";
      for (const ch of p) {
        if (q) {
          if (ch === q) q = "";
        } else if (ch === "'" || ch === '"') q = ch;
        else if (ch === "[") depth++;
        else if (ch === "]") depth = Math.max(0, depth - 1);
        else if (ch === "/" && depth === 0) {
          if (buf) out.push(buf);
          buf = "";
          continue;
        }
        buf += ch;
      }
      if (buf) out.push(buf);
      return out;
    };
    const baseSegs = base && base !== "/" ? splitSegs(base) : [];
    const stepSegs = splitSegs(cleaned);
    const out = [...baseSegs];
    for (const s of stepSegs) {
      if (s === "^" || s === "..") {
        if (out.length === 0) {
          this.diag(
            "error",
            "fc-compile-caret-above-root",
            `caret '^' in openEHR path ${JSON.stringify(raw)} ascends above root`,
            file,
            yamlPath,
            { mapping, divergence: "D07" },
          );
          return undefined;
        }
        out.pop();
      } else {
        out.push(s);
      }
    }
    return out.length ? "/" + out.join("/") : "/";
  }

  #resolveFhirCaret(
    raw: string,
    base: string,
    resource: string,
    file: MappingFile,
    yamlPath: string,
    mapping: string,
  ): string | undefined {
    const mode = this.opts.caretSemantics ?? "compile-time";
    const fromRoot = raw.startsWith("$resource");
    const cleaned = raw.replace(/^\$(?:fhirRoot|resource)(?:\.|$)/, "");
    if (mode === "runtime") {
      return cleaned.startsWith("^") ? cleaned : raw;
    }
    const splitFhir = (p: string): string[] => {
      const rawSegs: string[] = [];
      let buf = "", depth = 0, q = "";
      for (const ch of p) {
        if (q) {
          buf += ch;
          if (ch === q) q = "";
        } else if (ch === "'" || ch === '"') {
          q = ch;
          buf += ch;
        } else if (ch === "(") {
          depth++;
          buf += ch;
        } else if (ch === ")") {
          depth = Math.max(0, depth - 1);
          buf += ch;
        } else if (ch === "." && depth === 0) {
          if (buf) rawSegs.push(buf);
          buf = "";
        } else {
          buf += ch;
        }
      }
      if (buf) rawSegs.push(buf);
      const grouped: string[] = [];
      for (const s of rawSegs) {
        if (/^(?:where|ofType|as|first)\s*\(/.test(s) && grouped.length > 0) {
          grouped[grouped.length - 1] += `.${s}`;
        } else {
          grouped.push(s);
        }
      }
      return grouped;
    };
    const out = fromRoot ? splitFhir(resource) : splitFhir(base);
    for (const s of splitFhir(cleaned)) {
      if (s === "^") {
        if (out.length <= 1) {
          this.diag(
            "error",
            "fc-compile-caret-above-root",
            `caret '^' in FHIR path ${JSON.stringify(raw)} ascends above ${resource}`,
            file,
            yamlPath,
            { mapping, divergence: "D07" },
          );
          return undefined;
        }
        out.pop();
      } else {
        out.push(s);
      }
    }
    return out.join(".");
  }

  openPath(
    raw: string | undefined,
    scope: Scope,
    file?: MappingFile,
    yamlPath?: string,
    mapping?: string,
  ): string | undefined {
    if (raw === undefined) return undefined;
    if (
      raw.startsWith("^") || raw.includes("/^") ||
      (raw.startsWith("$openehrRoot") && raw.includes("^"))
    ) {
      const base = scope.openehr ?? scope.archetypeRoot;
      if (file && yamlPath !== undefined && mapping !== undefined) {
        return this.#resolveOpenCaret(raw, base, file, yamlPath, mapping);
      }
    }
    if (raw.startsWith("$archetype")) {
      return scope.archetypeRoot === undefined
        ? undefined
        : join(scope.archetypeRoot, raw.slice("$archetype".length));
    }
    if (raw.startsWith("$composition")) return join("/", raw.slice("$composition".length));
    if (raw.startsWith("$openehrRoot")) {
      const base = scope.openehr ?? scope.archetypeRoot;
      return base === undefined ? undefined : join(base, raw.slice("$openehrRoot".length));
    }
    if (raw.startsWith("$")) return undefined; // $reference etc.
    const base = scope.openehr ?? scope.archetypeRoot;
    return base === undefined ? raw : join(base, raw);
  }

  fhirPath(
    raw: string | undefined,
    scope: Scope,
    file?: MappingFile,
    yamlPath?: string,
    mapping?: string,
  ): string | undefined {
    if (raw === undefined) return undefined;
    if (raw.startsWith("^") || /\.\^(?:\.|$)/.test(raw)) {
      const base = scope.fhir ?? scope.resource;
      if (file && yamlPath !== undefined && mapping !== undefined) {
        return this.#resolveFhirCaret(raw, base, scope.resource, file, yamlPath, mapping);
      }
    }
    if (raw.startsWith("$resource")) return scope.resource + raw.slice("$resource".length);
    if (raw.startsWith("$fhirRoot")) {
      return (scope.fhir ?? scope.resource) + raw.slice("$fhirRoot".length);
    }
    if (raw.startsWith("$")) return raw;
    const base = scope.fhir ?? scope.resource;
    return base ? `${base}.${raw}` : raw;
  }

  #axis(): "child" | "descendant" {
    return this.opts.pathAxis ?? "child";
  }

  #resolve(abs: string): TemplateNode[] | undefined {
    try {
      return this.idx.resolve(abs, this.#axis());
    } catch (e) {
      // The index rejects paths it cannot parse; report it as a typed diagnostic (see resolvePath).
      this.#lastError = e instanceof Error ? e.message : String(e);
      return undefined;
    }
  }
  #lastError = "";

  resolvePath(abs: string): PathResolution {
    const hits = this.#resolve(abs);
    if (hits === undefined) {
      return { kind: "none", nodes: [], error: this.#lastError, reason: "malformed" };
    }

    if (hits.length > 0) {
      return { kind: "node", nodes: hits.map((n) => ({ path: n.path, rmType: n.rmType })) };
    }
    // Trailing predicate-free segments are RM attributes the template does not constrain
    // (`value/magnitude`, `other_participations`, `time`, `links`, ...).
    const segs = abs.split("/").filter(Boolean);
    const tail: string[] = [];
    while (segs.length > 0 && !segs[segs.length - 1].includes("[")) tail.unshift(segs.pop()!);
    if (tail.length > 0) {
      const prefix = segs.length ? "/" + segs.join("/") : "/";
      const p = this.#resolve(prefix) ?? [];
      if (p.length > 0) {
        const reason = tail.some((t) => t.startsWith("_")) ? "flat-underscore" : "rm-attribute";
        return {
          kind: "attribute",
          nodes: p.map((n) => ({ path: n.path, rmType: n.rmType })),
          remainder: tail.join("/"),
          reason,
        };
      }
    }
    // Name mismatch: the same path with name/value (and the `, 'Name'` shorthand) stripped hits.
    if (/name\/value/.test(abs) || /\[[^,\]]+,\s*['"]/.test(abs)) {
      const stripped = abs
        .replace(/ and name\/value='[^']*'/g, "")
        .replace(/ and name\/value="[^"]*"/g, "")
        .replace(/,\s*'[^']*'/g, "")
        .replace(/,\s*"[^"]*"/g, "");
      const byId = this.#resolve(stripped) ?? [];
      if (byId.length > 0) {
        const names = wantedNamesOf(abs);
        const wanted = names[0];
        // D88: unique trailing-phrase bind (compat). Spec default is exact name only.
        if ((this.opts.nameMismatchResolve ?? "none") === "unique-suffix" && wanted) {
          const hit = uniqueSuffixName(wanted, byId);
          if (hit) {
            return { kind: "node", nodes: [{ path: hit.path, rmType: hit.rmType }] };
          }
        }
        return {
          kind: "name-mismatch",
          nodes: byId.map((n) => ({ path: n.path, rmType: n.rmType })),
          wantedName: wanted,
          reason: "name-mismatch",
        };
      }
    }
    const reason = abs.includes("//") ? "descendant-miss" : "pruned";
    return { kind: "none", nodes: [], reason };
  }

  pathDiag(
    res: PathResolution,
    abs: string,
    file: MappingFile,
    yamlPath: string,
    mapping: string,
    kind: "path" | "condition",
  ) {
    const what = kind === "condition" ? `openEHR condition root ${abs}` : `openEHR path ${abs}`;
    if (res.kind === "name-mismatch") {
      this.diag(
        "warning",
        "fc-compile-openehr-name-mismatch",
        `${what}: name/value ${
          JSON.stringify(res.wantedName)
        } is not the name the template uses (id matches ${
          res.nodes.map((n) => n.path).join(", ")
        })`,
        file,
        yamlPath,
        { mapping },
      );
      return;
    }
    if (res.kind !== "none") return;
    const skip = (this.opts.missingTemplateNode ?? "keep") === "skip";
    const code = res.error
      ? "fc-compile-openehr-path-malformed"
      : skip
      ? "fc-compile-openehr-path-skipped"
      : "fc-compile-openehr-path-unresolved";
    const msg = res.error
      ? `index cannot parse ${what}: ${res.error}`
      : skip
      ? `${what} is not in template ${this.idx.templateId} ('${
        res.reason ?? "pruned"
      }'); the mapping is skipped`
      : `${what} is not in template ${this.idx.templateId}` +
        (res.reason ? ` (${res.reason})` : "");
    this.diag("warning", code, msg, file, yamlPath, {
      mapping,
      divergence: skip ? "D35" : undefined,
    });
  }

  walk(
    items: MappingRule[],
    scope: Scope,
    ctx: MappingFile,
    chain: string[],
    tag: string,
    parent?: string,
  ) {
    for (const rule of items) {
      const o = this.#origin.get(rule);
      if (!o) throw new Error(`fc-compile-internal: rule ${rule.name} has no origin`);
      const { file, path } = o;
      const id = `${scope.instance}:${file === scope.model ? "" : file.name}${path}`;
      if (this.#seenIds.has(id)) {
        this.diag(
          "warning",
          "fc-compile-duplicate-rule-id",
          `rule id ${id} produced twice`,
          file,
          path,
        );
      }
      this.#seenIds.add(id);
      const openAbs = this.openPath(
        rule.with?.openehr,
        scope,
        file,
        `${path}/with/openehr`,
        rule.name,
      );
      const fhirAbs = this.fhirPath(rule.with?.fhir, scope, file, `${path}/with/fhir`, rule.name);
      let res: PathResolution | undefined;
      if (
        rule.with?.openehr !== undefined && !rule.with.openehr.startsWith("$reference") &&
        !(openAbs && openAbs.startsWith("^"))
      ) {
        if (openAbs === undefined) {
          if (
            !(rule.with.openehr.startsWith("^") || rule.with.openehr.includes("/^"))
          ) {
            this.diag(
              "warning",
              "fc-compile-openehr-path-unresolved",
              `no base for openEHR path ${rule.with.openehr}`,
              file,
              `${path}/with/openehr`,
              { mapping: rule.name },
            );
          }
          res = { kind: "none", nodes: [] };
        } else {
          res = this.resolvePath(openAbs);
          if (res.kind === "none" || res.kind === "name-mismatch") {
            this.pathDiag(res, openAbs, file, `${path}/with/openehr`, rule.name, "path");
          }
          if (res.kind === "none" && (this.opts.missingTemplateNode ?? "keep") === "skip") {
            continue; // D35 openFHIR: omit this rule and its children
          }
        }
      }
      const conds = (["fhirCondition", "openehrCondition"] as const).flatMap((k) => {
        const v = rule[k];
        const list = v === undefined ? [] : Array.isArray(v) ? v : [v];
        return list.map((cs: ConditionSpec, j) => ({
          k,
          cs,
          at: Array.isArray(v) ? `${path}/${k}/${j}` : `${path}/${k}`,
        }));
      });
      const condResolutions: { path: string; resolution: PathResolution }[] = [];
      for (const { k, cs, at } of conds) {
        if (k !== "openehrCondition" || !cs.targetRoot) continue;
        const abs = this.openPath(cs.targetRoot, scope);
        if (abs === undefined) continue;
        const r = this.resolvePath(abs);
        condResolutions.push({ path: abs, resolution: r });
        if (r.kind === "none" || r.kind === "name-mismatch") {
          this.pathDiag(r, abs, file, `${at}/targetRoot`, rule.name, "condition");
        }
      }
      // `openehrCondition` inside a `manual` entry: `$openehrRoot` is the rule's own openEHR node
      const manualConditionRoots = Array.isArray(rule.manual)
        ? rule.manual.map((e) => {
          const oc = (e as { openehrCondition?: ConditionSpec | ConditionSpec[] } | null)
            ?.openehrCondition;
          const list = oc === undefined ? [] : Array.isArray(oc) ? oc : [oc];
          return list.map((cs) =>
            cs.targetRoot === "$openehrRoot" || !cs.targetRoot
              ? openAbs
              : this.openPath(cs.targetRoot, scope)
          );
        })
        : undefined;
      const dir = narrowDirection(
        scope.direction,
        rule.unidirectional as CompiledRule["direction"] | undefined,
      );
      if (!dir) continue;
      const resolvedParentId = parent ?? scope.parentId;
      const ruleKind = ruleKindOf(rule);
      const oeConds = rule.openehrCondition === undefined
        ? undefined
        : Array.isArray(rule.openehrCondition)
        ? rule.openehrCondition
        : [rule.openehrCondition];
      const fhirConds = rule.fhirCondition === undefined
        ? undefined
        : Array.isArray(rule.fhirCondition)
        ? rule.fhirCondition
        : [rule.fhirCondition];
      const conditions = (oeConds && oeConds.length > 0) || (fhirConds && fhirConds.length > 0)
        ? {
          ...(oeConds && oeConds.length > 0 ? { openehr: oeConds } : {}),
          ...(fhirConds && fhirConds.length > 0 ? { fhir: fhirConds } : {}),
        }
        : undefined;
      const extChain = this.#chain.get(rule);
      const out: CompiledRule = {
        id,
        origin: { file: file.source.path, yamlPath: path },
        direction: dir,
        openehrPath: openAbs ?? scope.openehr ?? "",
        fhirPath: fhirAbs ?? scope.fhir ?? "",
        name: rule.name,
        model: scope.model.name,
        ...(resolvedParentId ? { parent: resolvedParentId, parentId: resolvedParentId } : {}),
        ...(ruleKind ? { ruleKind } : {}),
        ...(rule.type ? { type: rule.type } : {}),
        ...(res ? { openehrResolution: res } : {}),
        ...(rule.fhirCondition ? { fhirCondition: rule.fhirCondition } : {}),
        ...(rule.openehrCondition ? { openehrCondition: rule.openehrCondition } : {}),
        ...(conditions ? { conditions } : {}),
        ...(extChain?.length ? { extensionChain: extChain } : {}),
        ...(condResolutions.length ? { conditionResolutions: condResolutions } : {}),
        ...(rule.manual ? { manual: rule.manual } : {}),
        ...(manualConditionRoots?.some((l) => l.length) ? { manualConditionRoots } : {}),
        ...(rule.mappingCode ? { mappingCode: rule.mappingCode } : {}),
        ...(rule.participationsFunction
          ? { participationsFunction: rule.participationsFunction }
          : {}),
        ...(rule.link ? { link: rule.link } : {}),
        ...(rule.with?.value !== undefined ? { value: rule.with.value } : {}),
        ...(rule.with?.type ? { withType: rule.with.type } : {}),
        ...(rule.slotArchetype ? { slotArchetype: rule.slotArchetype } : {}),
        ...(rule.slotContext ? { slotContext: rule.slotContext } : {}),
        ...(rule.reference
          ? { referenceResourceType: (rule.reference as { resourceType?: string }).resourceType }
          : {}),
        ...(rule.mappingCode === undefined && rule.hierarchy ? { hierarchy: rule.hierarchy } : {}),
      };
      this.rules.push(out);
      const child: Scope = {
        ...scope,
        openehr: openAbs ?? scope.openehr,
        fhir: fhirAbs ?? scope.fhir,
        direction: dir,
      };
      const kids: MappingRule[] = rule.followedBy?.mappings ?? [];
      if (kids.length) this.walk(kids, { ...child, parentId: id }, ctx, chain, tag, id);
      // `reference.mappings` are rooted at the referenced resource ($resource / $fhirRoot = it)
      const ref = rule.reference as { resourceType?: string; mappings?: MappingRule[] } | undefined;
      if (ref?.mappings?.length) {
        const rt = ref.resourceType ?? child.resource;
        this.walk(
          ref.mappings,
          { ...child, resource: rt, fhir: rt, parentId: id },
          ctx,
          chain,
          tag,
          id,
        );
      }
      if (rule.slotArchetype) {
        const sm = this.lookup(rule.slotArchetype, ["model"], file, `${path}/slotArchetype`);
        if (sm) {
          // Preconditions.adoc: slotted model runs only when its preprocessor fhirCondition(s) hold.
          const slotConds = preprocessorFhirConditions(sm);
          if (slotConds) {
            (out as { slotFhirCondition?: ConditionSpec | ConditionSpec[] }).slotFhirCondition =
              slotConds;
          }
          const within = this.slotWithin(res, scope, file, `${path}/slotArchetype`, rule.name);
          if (within !== false) {
            const exts = this.extensionsOf(ctx);
            this.compileModel(
              sm,
              exts,
              ctx,
              chain,
              within,
              fhirAbs ?? scope.fhir ?? scope.resource,
              id,
              dir,
            );
          }
        }
      }
      if (rule.slotContext) {
        const sub = this.lookup(rule.slotContext, ["context"], file, `${path}/slotContext`);
        if (sub) {
          const declared = ctx.ast.kind === "context" &&
            (ctx.ast.context.contexts ?? []).includes(sub.name);
          if (!declared && !chain.includes(sub.name)) {
            this.diag(
              "warning",
              "fc-compile-slot-context-undeclared",
              `slotContext ${
                JSON.stringify(sub.name)
              } is not listed under \`contexts\` of ${ctx.name}`,
              file,
              `${path}/slotContext`,
              { mapping: rule.name },
            );
          }
          if (chain.includes(sub.name)) {
            this.diag(
              "error",
              "fc-compile-slot-cycle",
              `slotContext cycle: ${[...chain, sub.name].join(" -> ")}`,
              file,
              `${path}/slotContext`,
              { mapping: rule.name },
            );
          } else {
            const within = this.slotWithin(res, scope, file, `${path}/slotContext`, rule.name);
            if (within !== false) {
              this.compileContext(
                sub,
                [...chain, sub.name],
                within,
                fhirAbs ?? scope.fhir ?? scope.resource,
                id,
                dir,
              );
            }
          }
        }
      }
    }
  }

  /**
   * D89: scope for a slotted model/context.
   * - resolved node → that path
   * - name-mismatch + `fan-out` → composition/archetype root (legacy; multiplies SECTION.adhoc)
   * - name-mismatch + `skip` (default) → do not compile the slot (`false`)
   * - otherwise → archetype root
   */
  slotWithin(
    res: PathResolution | undefined,
    scope: Scope,
    file: MappingFile,
    yamlPath: string,
    mapping: string,
  ): string | undefined | false {
    if (res?.kind === "node" && res.nodes[0]?.path) return res.nodes[0].path;
    if (res?.kind === "name-mismatch") {
      if ((this.opts.slotNameMismatch ?? "skip") === "fan-out") return scope.archetypeRoot;
      this.diag(
        "warning",
        "fc-compile-slot-name-mismatch",
        `slot under name/value ${
          JSON.stringify(res.wantedName)
        } skipped (D89); would fan out across ${res.nodes.length} id-matched node(s)`,
        file,
        yamlPath,
        { mapping, divergence: "D89" },
      );
      return false;
    }
    return scope.archetypeRoot;
  }

  #ctxExt = new Map<MappingFile, MappingFile[]>();
  extensionsOf(ctx: MappingFile): MappingFile[] {
    let v = this.#ctxExt.get(ctx);
    if (!v) {
      const names = ctx.ast.kind === "context" ? ctx.ast.context.extensions ?? [] : [];
      // same lookup as `compileContext` (D03): the nearest-folder file wins, not the first declared
      v = names.map((n) => this.lookup(String(n), ["extension"], ctx, "/context/extensions"))
        .filter((f): f is MappingFile => !!f);
      if ((this.opts.extensionOrder ?? "declaration") === "name") {
        v = [...v].sort((a, b) => a.name.localeCompare(b.name));
      }
      this.#ctxExt.set(ctx, v);
    }
    return v;
  }
}
