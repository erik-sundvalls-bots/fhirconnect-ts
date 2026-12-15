import { type Document, LineCounter, parseAllDocuments } from "yaml";
import { SCHEMA_PIN, validateMappingDocument } from "@fhirconnect/schema";
import { makeLocator } from "./locate.ts";
import type {
  ConditionSpec,
  Diagnostic,
  DirectionFilter,
  FileKind,
  Json,
  MappingAst,
  MappingFile,
  MappingRule,
  ParseOptions,
  ParseResult,
} from "./types.ts";

/** Internal D31 space-insertion offsets (ascending in original source text) for retained docs. */
export const d31Offsets = new WeakMap<Document.Parsed, number[]>();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

const KINDS = ["context", "model", "extension"] as const;
const VARIABLES = [
  "$resource",
  "$fhirRoot",
  "$archetype",
  "$openehrRoot",
  "$composition",
  "$reference",
  "$context",
];
const DIRECTIONS: DirectionFilter[] = ["openehr->fhir", "fhir->openehr", "both"];
/** D26: pre-1.0 (Better v0.x) keys. `fhirConfig`, `openEhrConfig` and `type: NONE` are NOT legacy. */
const LEGACY_DOC_KEYS = ["alwaysBundled"];
const LEGACY_RULE_KEYS = ["alwaysBundled", "format"];
const KNOWN_RULE_KEYS = new Set([
  "name",
  "type",
  "with",
  "fhirCondition",
  "openehrCondition",
  "followedBy",
  "manual",
  "reference",
  "hierarchy",
  "slotArchetype",
  "slotContext",
  "mappingCode",
  "link",
  "unidirectional",
  "extension",
  "appendTo",
  "participationsFunction",
  "terminology",
]);

/**
 * Parse one mapping file (YAML text) into a typed AST.
 *
 * `file` is absent only on fatal problems (YAML syntax, empty document, root not a mapping, unknown
 * `type`). Schema or semantic violations produce diagnostics but still return the AST so tools can
 * report everything at once; callers that need a clean file check for `severity: "error"`.
 */
export function parseMappingFile(path: string, text: string, opts: ParseOptions = {}): ParseResult {
  const profile = opts.schema ?? "source-patched";
  const caseMode = opts.keywordCase ?? "insensitive";
  const acceptSingular = opts.acceptSingularConditionKeys ?? true;
  const acceptRootUni = opts.acceptRootUnidirectional ?? false;
  const rejectLegacy = opts.rejectLegacySyntax ?? true;
  const keepDoc = opts.keepDocument ?? false;
  const diagnostics: Diagnostic[] = [];
  let lc = new LineCounter();
  let docs = parseAllDocuments(text, {
    lineCounter: lc,
    ...(keepDoc ? { keepSourceTokens: true } : {}),
  });
  // The Java YAML parser used by openFHIR accepts `"value"#comment`; YAML 1.2 requires a space.
  // Tolerated by default: insert the space, parse again and warn (D31, see docs/WP1.md).
  const tolerant = opts.tolerantComments ?? true;
  const spacing = (e: { code: string; message: string; pos: [number, number] }) =>
    e.code === "MISSING_CHAR" && e.message.startsWith("Comments must be separated");
  const fixes: { line: number; column: number }[] = [];
  let insertedOffsets: number[] = [];
  if (tolerant && docs[0] && docs[0].errors.length > 0 && docs[0].errors.every(spacing)) {
    const offsets = docs[0].errors.map((e) => e.pos[0]).sort((a, b) => b - a);
    for (const o of offsets) {
      const p = lc.linePos(o);
      fixes.push({ line: p.line, column: p.col });
    }
    let fixed = text;
    for (const o of offsets) fixed = fixed.slice(0, o) + " " + fixed.slice(o);
    insertedOffsets = [...offsets].reverse();
    lc = new LineCounter();
    docs = parseAllDocuments(fixed, {
      lineCounter: lc,
      ...(keepDoc ? { keepSourceTokens: true } : {}),
    });
  }
  const d0 = docs[0];
  if (keepDoc && d0 && insertedOffsets.length > 0) {
    d31Offsets.set(d0, insertedOffsets);
  }
  const locate = d0 ? makeLocator(d0, lc) : () => undefined;

  const diag = (
    severity: Diagnostic["severity"],
    code: string,
    message: string,
    yamlPath?: string,
    extra: Partial<Diagnostic> = {},
    key = false,
  ) => {
    const p = yamlPath !== undefined ? locate(yamlPath, key) : undefined;
    diagnostics.push({
      severity,
      code,
      message,
      file: path,
      ...(yamlPath !== undefined ? { yamlPath } : {}),
      ...(p ? { line: p.line, column: p.column } : {}),
      ...extra,
    });
  };
  const hasErrors = () => diagnostics.some((d) => d.severity === "error");

  if (!d0 || d0.contents === null || d0.contents === undefined) {
    diag("error", "fc-model-empty-document", "the file contains no YAML document");
    return { diagnostics };
  }
  for (const e of d0.errors) {
    diagnostics.push({
      severity: "error",
      code: "fc-yaml-syntax",
      message: e.message.split("\n")[0],
      file: path,
      ...(e.linePos ? { line: e.linePos[0].line, column: e.linePos[0].col } : {}),
    });
  }
  for (const w of d0.warnings) {
    diagnostics.push({
      severity: "warning",
      code: "fc-yaml-warning",
      message: w.message.split("\n")[0],
      file: path,
      ...(w.linePos ? { line: w.linePos[0].line, column: w.linePos[0].col } : {}),
    });
  }
  for (const f of fixes.reverse()) {
    diagnostics.push({
      severity: "warning",
      code: "fc-yaml-comment-spacing",
      message: "a `#` comment directly follows a value; YAML 1.2 needs a space before it",
      file: path,
      line: f.line,
      column: f.column,
      divergence: "D31",
    });
  }
  if (hasErrors()) return { diagnostics };
  if (docs.length > 1) {
    const p = lc.linePos(docs[1].range[0]);
    diagnostics.push({
      severity: "warning",
      code: "fc-yaml-multi-document",
      message: `only the first of ${docs.length} YAML documents is used`,
      file: path,
      line: p.line,
      column: p.col,
    });
  }

  const raw = d0.toJS() as unknown;
  if (!isObj(raw)) {
    diag("error", "fc-model-not-a-mapping", "the document root must be a YAML mapping", "");
    return { diagnostics };
  }
  if (typeof raw.grammar !== "string") {
    diag("error", "fc-model-missing-grammar", "missing `grammar` (e.g. FHIRConnect/v1.0.0)", "");
    return { diagnostics };
  }
  if (!(KINDS as readonly unknown[]).includes(raw.type)) {
    diag(
      "error",
      "fc-model-unknown-type",
      `unknown or missing \`type\`: ${JSON.stringify(raw.type)}`,
      "/type",
    );
    return { diagnostics };
  }
  const spec = isObj(raw.spec) ? raw.spec : {};
  // An operational mapping is a `type: model` without `openEhrConfig` (spec: operational mappings).
  const kind: FileKind = raw.type === "model" && !isObj(spec.openEhrConfig)
    ? "operational"
    : raw.type as FileKind;

  // ---- schema
  for (const v of validateMappingDocument(profile, kind === "context" ? "context" : "model", raw)) {
    diag(
      "error",
      "fc-schema-violation",
      `${v.message} [schema ${profile}@${SCHEMA_PIN.commit.slice(0, 7)}]`,
      v.instancePath,
      {},
      v.keyword === "additionalProperties",
    );
  }

  // ---- legacy syntax (D26)
  if (rejectLegacy) {
    for (
      const [where, o, keys] of [["", raw, LEGACY_DOC_KEYS], [
        "/spec",
        spec,
        LEGACY_DOC_KEYS,
      ]] as const
    ) {
      for (const k of keys) {
        if (k in o) {
          diag(
            "error",
            "fc-model-legacy-syntax",
            `\`${k}\` is pre-1.0 syntax and not supported`,
            `${where}/${k}`,
            { divergence: "D26" },
            true,
          );
        }
      }
    }
  }

  // ---- D05 root-level unidirectional
  let rootUni: unknown;
  if ("unidirectional" in raw) {
    if (acceptRootUni) rootUni = raw.unidirectional;
    else {
      diag(
        "error",
        "fc-model-root-unidirectional",
        "`unidirectional` belongs under `spec`",
        "/unidirectional",
        { divergence: "D05" },
        true,
      );
    }
  }

  // ---- AST
  const metadata = (isObj(raw.metadata) ? raw.metadata : {}) as Obj;
  const name = typeof metadata.name === "string" ? metadata.name : "";
  const version = typeof metadata.version === "string" ? metadata.version : undefined;

  const direction = (v: unknown, p: string): DirectionFilter | string | undefined => {
    if (v === undefined || v === null) return undefined;
    const s = String(v);
    const canon = DIRECTIONS.find((d) => d.toLowerCase() === s.toLowerCase());
    if (!canon) {
      diag(
        "error",
        "fc-model-bad-unidirectional",
        `unknown \`unidirectional\` value ${JSON.stringify(s)}`,
        p,
      );
      return s;
    }
    if (canon !== s) {
      diag(
        caseMode === "insensitive" ? "warning" : "error",
        "fc-model-keyword-case",
        `\`unidirectional: ${s}\` should be \`${canon}\``,
        p,
        { divergence: "D02" },
      );
      if (caseMode === "exact") return s;
    }
    return canon;
  };

  const variable = (v: unknown, p: string): string | undefined => {
    if (typeof v !== "string") return undefined;
    const m = /^\$[A-Za-z]+/.exec(v);
    if (!m) return v;
    if (VARIABLES.includes(m[0])) return v;
    const canon = VARIABLES.find((c) => c.toLowerCase() === m[0].toLowerCase());
    if (!canon) {
      diag("warning", "fc-model-unknown-variable", `unknown variable ${m[0]}`, p);
      return v;
    }
    diag(
      caseMode === "insensitive" ? "warning" : "error",
      "fc-model-keyword-case",
      `variable ${m[0]} should be ${canon}`,
      p,
      { divergence: "D02" },
    );
    return caseMode === "insensitive" ? canon + v.slice(m[0].length) : v;
  };

  const condition = (v: unknown, p: string): ConditionSpec | undefined => {
    if (!isObj(v)) return undefined;
    const c: ConditionSpec = {};
    if (typeof v.targetRoot === "string") c.targetRoot = variable(v.targetRoot, `${p}/targetRoot`);
    if (typeof v.operator === "string") c.operator = v.operator;
    if (typeof v.identifying === "boolean") c.identifying = v.identifying;
    const plural = (singular: string, pl: string): string[] | undefined => {
      if (Array.isArray(v[pl])) return (v[pl] as unknown[]).map(String);
      if (singular in v && v[singular] !== undefined && v[singular] !== null) {
        if (!acceptSingular) {
          diag(
            "error",
            "fc-model-singular-condition-key",
            `\`${singular}\` is not allowed, use \`${pl}\``,
            `${p}/${singular}`,
            { divergence: "D04" },
            true,
          );
        }
        return [String(v[singular])];
      }
      return undefined;
    };
    const attrs = plural("targetAttribute", "targetAttributes");
    const crit = plural("criteria", "criterias");
    if (attrs) c.targetAttributes = attrs;
    if (crit) c.criterias = crit;
    return c;
  };

  const rules = (v: unknown, p: string): MappingRule[] => {
    if (v === null || v === undefined) return [];
    if (!Array.isArray(v)) return []; // schema violation already reported
    const seen = new Set<string>();
    const out: MappingRule[] = [];
    v.forEach((r, i) => {
      const rp = `${p}/${i}`;
      if (!isObj(r)) {
        diag("error", "fc-model-rule-not-object", "a mapping rule must be a YAML mapping", rp);
        return;
      }
      const rule = buildRule(r, rp);
      if (rule.name) {
        if (seen.has(rule.name)) {
          diag(
            "warning",
            "fc-model-duplicate-rule-name",
            `duplicate rule name ${JSON.stringify(rule.name)} in the same list`,
            `${rp}/name`,
            { mapping: rule.name },
          );
        }
        seen.add(rule.name);
      }
      out.push(rule);
    });
    return out;
  };

  const buildRule = (r: Obj, p: string): MappingRule => {
    const pos = locate(p);
    const rule: MappingRule = {
      name: typeof r.name === "string" ? r.name : "",
      extra: {},
      ...(pos ? { line: pos.line, column: pos.column } : {}),
    };
    if (rejectLegacy) {
      for (const k of LEGACY_RULE_KEYS) {
        if (k in r) {
          diag(
            "error",
            "fc-model-legacy-syntax",
            `\`${k}\` is pre-1.0 syntax and not supported`,
            `${p}/${k}`,
            { divergence: "D26", mapping: rule.name },
            true,
          );
        }
      }
    }
    for (const [k, v] of Object.entries(r)) {
      switch (k) {
        case "name":
          break;
        case "type":
        case "slotArchetype":
        case "slotContext":
        case "mappingCode":
        case "participationsFunction":
        case "appendTo":
        case "extension":
          if (typeof v === "string") (rule as unknown as Obj)[k] = v;
          else if (v !== null) rule.extra[k] = v as Json;
          break;
        case "unidirectional":
          rule.unidirectional = direction(v, `${p}/unidirectional`);
          break;
        case "with": {
          if (isObj(v)) {
            const w: NonNullable<MappingRule["with"]> = {};
            for (const wk of ["fhir", "openehr", "type", "value"] as const) {
              if (wk in v && v[wk] !== null && v[wk] !== undefined) {
                w[wk] = wk === "fhir" || wk === "openehr"
                  ? variable(String(v[wk]), `${p}/with/${wk}`)
                  : String(v[wk]);
              }
            }
            rule.with = w;
            for (const [ek, ev] of Object.entries(v)) {
              if (!["fhir", "openehr", "type", "value"].includes(ek)) {
                rule.extra[`with.${ek}`] = ev as Json;
              }
            }
          }
          break;
        }
        case "fhirCondition":
        case "openehrCondition": {
          const list = Array.isArray(v) ? v : [v];
          const cs = list.map((c, i) =>
            condition(c, Array.isArray(v) ? `${p}/${k}/${i}` : `${p}/${k}`)
          ).filter((c): c is ConditionSpec => !!c);
          if (cs.length) rule[k] = Array.isArray(v) ? cs : cs[0];
          break;
        }
        case "followedBy":
          if (isObj(v)) {
            rule.followedBy = { mappings: rules(v.mappings, `${p}/followedBy/mappings`) };
          }
          break;
        case "reference":
          if (isObj(v)) {
            rule.reference = {
              ...(typeof v.resourceType === "string" ? { resourceType: v.resourceType } : {}),
              mappings: rules(v.mappings, `${p}/reference/mappings`),
            };
          }
          break;
        case "manual":
        case "hierarchy":
        case "link":
        case "terminology":
          if (v !== null) (rule as unknown as Obj)[k] = v;
          break;
        default:
          if (!KNOWN_RULE_KEYS.has(k)) rule.extra[k] = v as Json;
      }
    }
    return rule;
  };

  const extraOf = (o: Obj, known: string[]): Record<string, Json> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !known.includes(k))) as Record<
      string,
      Json
    >;
  const metaObj = {
    ...metadata,
    name,
    ...(version !== undefined ? { version } : {}),
  } as MappingFile["ast"]["metadata"];
  const specUni = direction(
    spec.unidirectional ?? rootUni,
    spec.unidirectional !== undefined ? "/spec/unidirectional" : "/unidirectional",
  );
  const mappingsSrc = raw.mappings !== undefined ? raw.mappings : spec.mappings;
  const mappingsPath = raw.mappings !== undefined ? "/mappings" : "/spec/mappings";
  const specBase = (known: string[]) => ({
    ...(typeof spec.system === "string" ? { system: spec.system } : {}),
    ...(typeof spec.version === "string" ? { version: spec.version } : {}),
    extra: extraOf(spec, ["system", "version", "mappings", ...known]),
  });
  let ast: MappingAst;
  if (kind === "context") {
    const ctx = isObj(raw.context) ? raw.context : {};
    ast = {
      kind: "context",
      grammar: raw.grammar,
      metadata: metaObj,
      ...(isObj(raw.spec)
        ? {
          spec: {
            ...(typeof spec.system === "string" ? { system: spec.system } : {}),
            ...(typeof spec.version === "string" ? { version: spec.version } : {}),
          },
        }
        : {}),
      context: ctx as never,
      extra: extraOf(raw, ["grammar", "type", "metadata", "spec", "context"]),
    };
  } else {
    const mappings = rules(mappingsSrc, mappingsPath);
    const common = { grammar: raw.grammar, metadata: metaObj };
    const base = specBase([
      "unidirectional",
      "openEhrConfig",
      "fhirConfig",
      "extends",
      "extension",
      "appendTo",
    ]);
    if (kind === "extension") {
      ast = {
        kind,
        ...common,
        spec: {
          ...base,
          extends: String(spec.extends ?? ""),
          extension: String(spec.extension ?? ""),
          ...(typeof spec.appendTo === "string" ? { appendTo: spec.appendTo } : {}),
          mappings,
        },
      };
      if (typeof spec.extends !== "string") {
        diag(
          "error",
          "fc-model-extends-missing",
          "an extension mapping needs `spec.extends`",
          "/spec",
        );
      }
    } else {
      const specObj = {
        ...base,
        ...(isObj(spec.openEhrConfig) ? { openEhrConfig: spec.openEhrConfig as never } : {}),
        ...(isObj(spec.fhirConfig) ? { fhirConfig: spec.fhirConfig as never } : {}),
        ...(specUni ? { unidirectional: specUni } : {}),
        mappings,
      };
      ast = kind === "model"
        ? {
          kind,
          ...common,
          spec: specObj as never,
          ...(isObj(raw.preprocessor)
            ? { preprocessor: raw.preprocessor as Record<string, Json> }
            : {}),
        }
        : { kind, ...common, spec: { ...specObj } as never };
    }
    if (kind === "extension" && specUni) {
      (ast as unknown as { spec: Obj }).spec.unidirectional = specUni;
    }
    delete (ast as unknown as { extra?: unknown }).extra;
  }
  if (!name) diag("error", "fc-model-missing-name", "missing `metadata.name`", "/metadata");

  const file: MappingFile = {
    kind,
    name,
    ...(version !== undefined ? { version } : {}),
    source: { path, text },
    ast,
    locate,
    ...(keepDoc ? { doc: d0 } : {}),
  };
  return { file, diagnostics };
}
