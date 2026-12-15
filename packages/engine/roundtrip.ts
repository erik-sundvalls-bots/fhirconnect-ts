/**
 * Browser-safe semantic JSON diff and round-trip loss classifier (`@fhirconnect/engine/roundtrip`).
 *
 * `semanticDiff` achieves exact leaf-multiset parity with `bench/semdiff.py` (including UUID
 * normalization, integer-valued float normalization, and Python round-half-to-even `round(x, 4)`).
 * `validateRoundTrip` executes forward + reverse conversion with `EngineOptions.trace: true` and
 * classifies every `missing` and `extra` leaf delta against `program.rules`, active divergence
 * options (`defaultsFor`), diagnostics, and #74 trace attribution (`rulesForOutputPointer`).
 */
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";
import type { FhirBundle } from "@fhirconnect/fhir";
import type { Diagnostic } from "@fhirconnect/model";
import { flatToCanonical, isFlat, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { toFhir, toOpenEhr } from "./api.ts";
import { joinJsonPointer, rulesForOutputPointer, type RuleTraceEntry } from "./trace.ts";
import {
  dateTimeNormalisationFor,
  defaultsFor,
  type EngineOptions,
  type EngineProfileDefaults,
} from "./types.ts";

export type LossClassification =
  | "exact"
  | "expected-unidirectional"
  | "unmapped-input"
  | "known-divergence"
  | "unexpected-loss";

export interface SemanticDiffLeafDelta {
  pointer: string;
  value: unknown;
  count: number;
  classification?: LossClassification;
  ruleId?: string;
  divergenceId?: string;
}

export interface SemanticDiffResult {
  expectedLeaves: number;
  actualLeaves: number;
  common: number;
  recall: number;
  precision: number;
  f1: number;
  missing: SemanticDiffLeafDelta[];
  extra: SemanticDiffLeafDelta[];
}

export interface SemanticDiffOptions {
  ignoreKeys?: ReadonlySet<string>;
  orderedArrays?: boolean;
}

export type RoundTripDirection = "from-openehr" | "from-fhir";

export interface ClassificationCounts {
  exact: number;
  "expected-unidirectional": number;
  "unmapped-input": number;
  "known-divergence": number;
  "unexpected-loss": number;
}

export interface RoundTripStepResult {
  output: unknown;
  trace: ReadonlyArray<RuleTraceEntry>;
  diagnostics: Diagnostic[];
}

export interface RoundTripSummary {
  classification: LossClassification;
  isExact: boolean;
  counts: ClassificationCounts;
  missing: Omit<ClassificationCounts, "exact">;
  extra: Omit<ClassificationCounts, "exact">;
  divergenceIds: string[];
}

export interface RoundTripReport extends SemanticDiffResult {
  direction: RoundTripDirection;
  diff: SemanticDiffResult;
  expected: unknown;
  actual: unknown;
  forward: RoundTripStepResult;
  reverse: RoundTripStepResult;
  diagnostics: Diagnostic[];
  summary: RoundTripSummary;
}

/** Default ignored keys matching `bench/semdiff.py` `DEFAULT_IGNORE`. */
export const DEFAULT_IGNORE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "fullUrl",
  "uid",
  "_type",
  "meta",
  "text",
]);

const UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
}

function isEmptyDictValue(v: unknown): boolean {
  return v === undefined || v === null || v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (isPlainObject(v) && Object.keys(v).length === 0);
}

/** Normalize leaf scalars identically to `bench/semdiff.py` `norm_scalar`. */
function normScalar(v: unknown): unknown {
  if (typeof v === "string") {
    return v.replace(UUID_RE, "<uuid>");
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return v;
    if (v === 0) return 0;
    if (v === Math.trunc(v)) {
      const t = Math.trunc(v);
      return t === 0 ? 0 : t;
    }
    return v;
  }
  if (typeof v === "boolean" || v === null) return v;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function leafMapKey(path: string, value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    return `num:${path}:${String(value)}`;
  }
  return JSON.stringify([path, value]);
}

const _f64 = new Float64Array(1);
const _u64 = new BigUint64Array(_f64.buffer);

/**
 * IEEE-754 binary64 round-half-to-even to 4 decimal places, matching Python's `round(x, 4)`
 * bit-for-bit across exact binary halfway values (e.g. `1/32 -> 0.0312`, `3/32 -> 0.0938`).
 */
function roundPy4(x: number): number {
  if (!Number.isFinite(x) || x === 0) return 0;
  const neg = x < 0;
  _f64[0] = neg ? -x : x;
  const bits = _u64[0];
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  const m = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  let q: bigint;
  if (exp >= 0) {
    q = (m << BigInt(exp)) * 10000n;
  } else {
    const shift = BigInt(-exp);
    const num = m * 10000n;
    const den = 1n << shift;
    q = num / den;
    const rem = num % den;
    const half = den >> 1n;
    if (rem > half || (rem === half && (q & 1n) === 1n)) {
      q += 1n;
    }
  }
  if (q === 0n) return 0;
  const rounded = Number(`${q}e-4`);
  return neg ? -rounded : rounded;
}

interface LeafEntry {
  pointer: string;
  value: unknown;
  count: number;
}

function collectLeaves(
  o: unknown,
  path: string,
  ignore: ReadonlySet<string>,
  ordered: boolean,
  out: Map<string, LeafEntry>,
): void {
  if (isPlainObject(o)) {
    for (const [k, v] of Object.entries(o)) {
      if (ignore.has(k) || isEmptyDictValue(v)) continue;
      collectLeaves(v, `${path}/${k}`, ignore, ordered, out);
    }
    return;
  }
  if (Array.isArray(o)) {
    for (let i = 0; i < o.length; i++) {
      const item = o[i];
      if (item === undefined) continue;
      collectLeaves(item, ordered ? `${path}[${i}]` : `${path}[]`, ignore, ordered, out);
    }
    return;
  }
  if (o === undefined) return;
  const val = normScalar(o);
  const key = leafMapKey(path, val);
  const prev = out.get(key);
  if (prev) prev.count++;
  else out.set(key, { pointer: path, value: val, count: 1 });
}

function totalCount(m: Map<string, LeafEntry>): number {
  let sum = 0;
  for (const e of m.values()) sum += e.count;
  return sum;
}

/** Leaf-path multiset semantic JSON diff with exact score parity to `bench/semdiff.py`. */
export function semanticDiff(
  expected: unknown,
  actual: unknown,
  opts?: SemanticDiffOptions,
): SemanticDiffResult {
  const ignore = opts?.ignoreKeys ?? DEFAULT_IGNORE_KEYS;
  const ordered = opts?.orderedArrays ?? false;
  const expMap = new Map<string, LeafEntry>();
  const actMap = new Map<string, LeafEntry>();
  collectLeaves(expected, "", ignore, ordered, expMap);
  collectLeaves(actual, "", ignore, ordered, actMap);

  let common = 0;
  const missing: SemanticDiffLeafDelta[] = [];
  const extra: SemanticDiffLeafDelta[] = [];

  for (const [key, ev] of expMap) {
    const av = actMap.get(key);
    const shared = Math.min(ev.count, av?.count ?? 0);
    common += shared;
    const miss = ev.count - shared;
    if (miss > 0) missing.push({ pointer: ev.pointer, value: ev.value, count: miss });
  }
  for (const [key, av] of actMap) {
    const ev = expMap.get(key);
    const shared = Math.min(av.count, ev?.count ?? 0);
    const ext = av.count - shared;
    if (ext > 0) extra.push({ pointer: av.pointer, value: av.value, count: ext });
  }

  const ne = totalCount(expMap);
  const na = totalCount(actMap);
  const rec = ne ? common / ne : 1.0;
  const pre = na ? common / na : 1.0;
  const f1 = rec + pre ? (2 * rec * pre) / (rec + pre) : 0.0;

  return {
    expectedLeaves: ne,
    actualLeaves: na,
    common,
    recall: roundPy4(rec),
    precision: roundPy4(pre),
    f1: roundPy4(f1),
    missing,
    extra,
  };
}

// ---- Round-trip concrete indexing & classification ---------------------------------------------

interface LeafOccurrence {
  semdiffPointer: string;
  concretePointer: string;
  normValue: unknown;
  rawValue: unknown;
  archetypePath?: string;
  namedArchetypePath?: string;
  fhirPath?: string;
  extensionUrls: string[];
  resourceType?: string;
  bundleEntryIndex?: number;
  containerStack: { path: string; obj: Obj }[];
}

function indexConcreteLeaves(
  root: unknown,
  mode: "openehr" | "fhir",
  ignore: ReadonlySet<string>,
): Map<string, LeafOccurrence[]> {
  const out = new Map<string, LeafOccurrence[]>();
  const isRootBundle = mode === "fhir" && isPlainObject(root) && root.resourceType === "Bundle";
  const rootRt = mode === "fhir" && isPlainObject(root) && typeof root.resourceType === "string"
    ? root.resourceType
    : undefined;

  const walk = (
    node: unknown,
    semPath: string,
    concPtr: string,
    archPath: string,
    namedArchPath: string,
    fhirPath: string,
    extUrls: string[],
    rt: string | undefined,
    entryIdx: number | undefined,
    stack: { path: string; obj: Obj }[],
    insideDict: boolean,
  ): void => {
    if (isPlainObject(node)) {
      const nextStack = fhirPath ? [...stack, { path: fhirPath, obj: node }] : stack;
      let nextExtUrls = extUrls;
      if (mode === "fhir" && typeof node.url === "string" && !("resourceType" in node)) {
        nextExtUrls = [...extUrls, node.url];
      }
      for (const [k, v] of Object.entries(node)) {
        if (ignore.has(k) || isEmptyDictValue(v)) continue;
        const childSem = `${semPath}/${k}`;
        const childConc = joinJsonPointer(concPtr, k);
        if (mode === "openehr") {
          let segArch = k;
          let segNamed = k;
          if (isPlainObject(v) && typeof v.archetype_node_id === "string" && concPtr !== "") {
            segArch = `${k}[${v.archetype_node_id}]`;
            const nm = isPlainObject(v.name) && typeof v.name.value === "string"
              ? v.name.value
              : undefined;
            segNamed = nm ? `${k}[${v.archetype_node_id} and name/value='${nm}']` : segArch;
          }
          walk(
            v,
            childSem,
            childConc,
            `${archPath}/${segArch}`,
            `${namedArchPath}/${segNamed}`,
            "",
            nextExtUrls,
            rt,
            entryIdx,
            nextStack,
            true,
          );
        } else {
          const cleanK = k.startsWith("_") && k.length > 1 ? k.slice(1) : k;
          const childFhir = fhirPath ? `${fhirPath}.${cleanK}` : cleanK;
          walk(
            v,
            childSem,
            childConc,
            "",
            "",
            childFhir,
            nextExtUrls,
            rt,
            entryIdx,
            nextStack,
            true,
          );
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item === undefined) continue;
        const childSem = `${semPath}[]`;
        const childConc = joinJsonPointer(concPtr, i);
        if (mode === "openehr") {
          let nextArch = archPath;
          let nextNamed = namedArchPath;
          if (isPlainObject(item) && typeof item.archetype_node_id === "string") {
            const lastSlash = archPath.lastIndexOf("/");
            const baseArch = lastSlash >= 0 ? archPath.slice(0, lastSlash) : "";
            const key = lastSlash >= 0 ? archPath.slice(lastSlash + 1) : archPath;
            nextArch = `${baseArch}/${key}[${item.archetype_node_id}]`;
            const lastNamedSlash = namedArchPath.lastIndexOf("/");
            const baseNamed = lastNamedSlash >= 0 ? namedArchPath.slice(0, lastNamedSlash) : "";
            const nm = isPlainObject(item.name) && typeof item.name.value === "string"
              ? item.name.value
              : undefined;
            nextNamed = nm
              ? `${baseNamed}/${key}[${item.archetype_node_id} and name/value='${nm}']`
              : `${baseNamed}/${key}[${item.archetype_node_id}]`;
          }
          walk(
            item,
            childSem,
            childConc,
            nextArch,
            nextNamed,
            "",
            extUrls,
            rt,
            entryIdx,
            stack,
            false,
          );
        } else {
          // If inside Bundle.entry[i].resource, switch fhirPath root to that resource's resourceType.
          const isBundleEntryRes = isRootBundle && semPath === "/entry[]" && isPlainObject(item) &&
            isPlainObject(item.resource) && typeof item.resource.resourceType === "string";
          const nextEntryIdx = isRootBundle && semPath === "/entry[]" ? i : entryIdx;
          if (isBundleEntryRes) {
            // Walk Bundle entry properties manually so `resource` resets fhirPath to its resourceType.
            for (const [ek, ev] of Object.entries(item)) {
              if (ignore.has(ek) || isEmptyDictValue(ev)) continue;
              const eSem = `${childSem}/${ek}`;
              const eConc = joinJsonPointer(childConc, ek);
              if (
                ek === "resource" && isPlainObject(ev) && typeof ev.resourceType === "string"
              ) {
                walk(
                  ev,
                  eSem,
                  eConc,
                  "",
                  "",
                  ev.resourceType,
                  [],
                  ev.resourceType,
                  nextEntryIdx,
                  [],
                  true,
                );
              } else {
                walk(
                  ev,
                  eSem,
                  eConc,
                  "",
                  "",
                  `Bundle.entry.${ek}`,
                  extUrls,
                  "Bundle",
                  nextEntryIdx,
                  stack,
                  true,
                );
              }
            }
          } else {
            walk(
              item,
              childSem,
              childConc,
              "",
              "",
              fhirPath,
              extUrls,
              rt,
              nextEntryIdx,
              stack,
              false,
            );
          }
        }
      }
      return;
    }

    if (node === undefined) return;
    if (insideDict && isEmptyDictValue(node)) return;
    const normValue = normScalar(node);
    const key = leafMapKey(semPath, normValue);
    const occ: LeafOccurrence = {
      semdiffPointer: semPath,
      concretePointer: concPtr,
      normValue,
      rawValue: node,
      ...(mode === "openehr"
        ? { archetypePath: archPath || "/", namedArchetypePath: namedArchPath || "/" }
        : { fhirPath, resourceType: rt, bundleEntryIndex: entryIdx }),
      extensionUrls: extUrls,
      containerStack: stack,
    };
    const arr = out.get(key);
    if (arr) arr.push(occ);
    else out.set(key, [occ]);
  };

  walk(root, "", "", "", "", rootRt ?? "", [], rootRt, undefined, [], false);
  return out;
}

// ---- Rule analysis & matching helpers ----------------------------------------------------------

type RuleEx = CompiledRule & {
  name?: string;
  parent?: string;
  type?: string;
  withType?: string;
  value?: unknown;
  manual?: Array<{
    name?: string;
    fhir?: Array<{ path?: string; value?: unknown }>;
    openehr?: Array<{ path?: string; value?: unknown }>;
    fhirCondition?: unknown;
    openehrCondition?: unknown;
  }>;
  mappingCode?: string;
  link?: unknown;
  slotArchetype?: string;
  slotContext?: string;
  referenceResourceType?: string;
  fhirCondition?: unknown;
  openehrCondition?: unknown;
  slotFhirCondition?: unknown;
  participationsFunction?: string;
  openehrResolution?: {
    kind: string;
    nodes: Array<{ path: string; rmType: string }>;
    remainder?: string;
  };
};

function splitOpenEhrSegs(path: string): string[] {
  const out: string[] = [];
  let buf = "", depth = 0, q = "";
  for (const ch of path) {
    if (q) {
      if (ch === q) q = "";
      buf += ch;
    } else if (ch === "'" || ch === '"') {
      q = ch;
      buf += ch;
    } else if (ch === "[") {
      depth++;
      buf += ch;
    } else if (ch === "]") {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (ch === "/" && depth === 0) {
      if (buf) out.push(buf);
      else if (out.length > 0 && out[out.length - 1] !== "") out.push(""); // preserve `//` marker
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf) out.push(buf);
  return out;
}

function normOpenEhrSeg(seg: string): string {
  if (seg === "") return "";
  const m = /^([^[\]]+)\[([^\]]+)\]$/.exec(seg);
  if (!m) {
    return seg.startsWith("_") && seg.length > 1 ? seg.slice(1) : seg;
  }
  const attr = m[1];
  const pred = m[2];
  const idMatch = /^([^\s,]+)/.exec(pred.trim());
  return idMatch ? `${attr}[${idMatch[1]}]` : seg;
}

function normalizeOpenEhrPath(path: string): string {
  if (!path || path === "/") return "/";
  const cleaned = path
    .replace(/^\$composition(?:\/|$)/, "/")
    .replace(/^\$archetype(?:\/|$)/, "/");
  const hasLeadingDesc = cleaned.startsWith("//");
  const trimmed = cleaned.replace(/^\/+/, "");
  if (!trimmed) return "/";
  const segs = splitOpenEhrSegs(trimmed).map(normOpenEhrSeg);
  return (hasLeadingDesc ? "//" : "/") + segs.join("/");
}

const FHIR_TYPE_CAP: Record<string, string> = {
  datetime: "DateTime",
  datetimetype: "DateTime",
  date: "Date",
  datetype: "Date",
  time: "Time",
  timetype: "Time",
  instant: "Instant",
  instanttype: "Instant",
  string: "String",
  stringtype: "String",
  boolean: "Boolean",
  booleantype: "Boolean",
  integer: "Integer",
  integertype: "Integer",
  decimal: "Decimal",
  decimaltype: "Decimal",
  code: "Code",
  codetype: "Code",
  enumeration: "Code",
  uri: "Uri",
  uritype: "Uri",
  url: "Url",
  urltype: "Url",
};

function capType(ty: string): string {
  return FHIR_TYPE_CAP[ty.toLowerCase()] ?? (ty.charAt(0).toUpperCase() + ty.slice(1));
}

function stripFhirCalls(expr: string): { path: string; extensionUrls: string[] } {
  const extensionUrls: string[] = [];
  let s = expr;
  for (const m of s.matchAll(/extension\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    extensionUrls.push(m[1]);
  }
  s = s.replace(/extension\(\s*['"][^'"]+['"]\s*\)/g, "extension");
  // Remove balanced `.where(...)` and `.first()` and `[i]`
  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(/\.(?:where|first)\((?:[^()]|\([^()]*\))*\)/g, "");
  }
  s = s.replace(/\[\d+\]/g, "");
  return { path: s, extensionUrls };
}

function expandFhirChoiceVariants(fhirExpr: string): { path: string; extensionUrls: string[] }[] {
  const { path, extensionUrls } = stripFhirCalls(fhirExpr);
  const variants = new Set<string>();

  const addChoices = (p: string) => {
    const m = /^(.*?)\.([a-zA-Z0-9_]+)\.(?:as|ofType)\(([^)]+)\)(.*)$/.exec(p);
    if (!m) {
      variants.add(p);
      return;
    }
    const prefix = m[1];
    const prop = m[2];
    const ty = capType(m[3].trim());
    const rest = m[4];
    addChoices(`${prefix}.${prop}${ty}${rest}`);
    addChoices(`${prefix}.${prop}${rest}`);
  };

  // Handle `.resolve().as(Type)` / `.resolve().ofType(Type)`
  const rm = /^(.*?)(?:^|\.)resolve\(\)\.(?:as|ofType)\(([^)]+)\)(.*)$/.exec(path);
  if (rm) {
    const targetRt = rm[2].trim();
    const rest = rm[3] ?? "";
    addChoices(`${targetRt}${rest}`);
  }
  addChoices(path.replace(/\.resolve\(\)/g, ""));
  return [...variants].map((p) => ({ path: p, extensionUrls }));
}

interface RuleIndexEntry {
  rule: RuleEx;
  isStructural: boolean;
  openEhrTargets: { path: string; allowSubtree: boolean; rmType?: string }[];
  fhirTargets: { path: string; extensionUrls: string[]; allowSubtree: boolean }[];
  manualFhirPaths: string[];
  manualOpenEhrPaths: string[];
  unidirectional: boolean;
  mappingCodeName?: string;
}

function isContainerRmType(rmType: string | undefined): boolean {
  return rmType === "COMPOSITION" || rmType === "SECTION" || rmType === "ITEM_TREE" ||
    rmType === "ITEM_LIST" || rmType === "ITEM_TABLE" || rmType === "ITEM_SINGLE" ||
    rmType === "CLUSTER" || rmType === "OBSERVATION" || rmType === "EVALUATION" ||
    rmType === "INSTRUCTION" || rmType === "ACTION" || rmType === "ADMIN_ENTRY" ||
    rmType === "ACTIVITY";
}

function isEventRmType(rmType: string | undefined): boolean {
  return rmType === "EVENT" || rmType === "POINT_EVENT" || rmType === "INTERVAL_EVENT" ||
    rmType === "HISTORY";
}

function buildRuleIndex(program: CompiledProgram): {
  entries: RuleIndexEntry[];
  byId: Map<string, RuleIndexEntry>;
  parentIds: Set<string>;
} {
  const rules = program.rules as RuleEx[];
  const parentIds = new Set<string>();
  for (const r of rules) {
    if (r.parent) parentIds.add(r.parent);
  }
  const byId = new Map<string, RuleIndexEntry>();
  const entries: RuleIndexEntry[] = [];

  for (const r of rules) {
    const mc = typeof r.mappingCode === "string"
      ? r.mappingCode.replace(/\(.*$/, "").trim()
      : undefined;
    const manual = Array.isArray(r.manual) ? r.manual : [];
    const hasFhirManual = manual.some((m) => Array.isArray(m?.fhir) && m.fhir.length > 0);
    const hasOeManual = manual.some((m) => Array.isArray(m?.openehr) && m.openehr.length > 0);
    const hasAnyManual = hasFhirManual || hasOeManual;
    const isNone = r.withType === "NONE" || r.type === "NONE";
    const isParent = parentIds.has(r.id);

    const resNodes = r.openehrResolution?.nodes ?? [];
    const primaryRm = resNodes[0]?.rmType;
    const isStructuralOnly = Boolean(
      (r.slotArchetype || r.slotContext || r.referenceResourceType || isNone) &&
        !hasAnyManual && !mc && !r.link && r.value === undefined,
    ) || Boolean(
      isParent && !hasAnyManual && !mc && !r.link && r.value === undefined &&
        (isContainerRmType(primaryRm) || (primaryRm === undefined && !isEventRmType(primaryRm))) &&
        !r.openehrResolution?.remainder,
    );

    const unidirectional = r.direction !== "both" ||
      mc === "feederAudit" ||
      mc === "ehrStatusAddExternalREF" ||
      mc === "generateNarrative" ||
      r.value !== undefined ||
      (hasAnyManual && hasFhirManual !== hasOeManual) ||
      (isNone && hasAnyManual);

    // Build openEHR target paths
    const openEhrTargets: { path: string; allowSubtree: boolean; rmType?: string }[] = [];
    const allowOeSubtree = Boolean(mc) ||
      r.openehrPath.endsWith("/links") ||
      r.openehrPath.endsWith("/feeder_audit") ||
      r.openehrPath.endsWith("/other_participations") ||
      r.openehrPath.endsWith("/participations") ||
      primaryRm === "PARTICIPATION" ||
      primaryRm === "PARTY_IDENTIFIED" ||
      primaryRm === "PARTY_RELATED";

    if (resNodes.length > 0) {
      const rem = r.openehrResolution?.remainder;
      for (const n of resNodes) {
        const full = rem ? `${n.path === "/" ? "" : n.path}/${rem}` : n.path;
        openEhrTargets.push({
          path: normalizeOpenEhrPath(full),
          allowSubtree: allowOeSubtree,
          rmType: n.rmType,
        });
        // Dosage mappingCodes operate on the enclosing CLUSTER.dosage even if rule points at items[at0144]
        if (mc && /dosage/i.test(mc)) {
          const cluster = normalizeOpenEhrPath(n.path).replace(/\/items\[at\d+\]$/, "");
          if (cluster && cluster !== normalizeOpenEhrPath(n.path)) {
            openEhrTargets.push({ path: cluster, allowSubtree: true, rmType: "CLUSTER" });
          }
        }
      }
    } else if (r.openehrPath && !r.openehrPath.startsWith("$") && !r.openehrPath.startsWith("^")) {
      openEhrTargets.push({
        path: normalizeOpenEhrPath(r.openehrPath),
        allowSubtree: allowOeSubtree,
        rmType: primaryRm,
      });
    }

    const manualOpenEhrPaths: string[] = [];
    const baseOe = openEhrTargets[0]?.path;
    if (baseOe && hasOeManual) {
      for (const m of manual) {
        for (const e of m.openehr ?? []) {
          const ep = e.path ?? "";
          let full: string;
          if (ep === "" || ep === "$openehrRoot") full = baseOe;
          else if (ep === "value") full = `${baseOe}/value`;
          else if (ep === "terminology_id") {
            full = `${baseOe}/value/defining_code/terminology_id/value`;
          } else if (ep === "defining_code") full = `${baseOe}/value/defining_code/code_string`;
          else full = `${baseOe === "/" ? "" : baseOe}/${ep.replace(/^\$openehrRoot\//, "")}`;
          manualOpenEhrPaths.push(normalizeOpenEhrPath(full));
          if (primaryRm === "ELEMENT" && !/\/(?:value|null_flavour|name)(?:\/|$)/.test(ep)) {
            manualOpenEhrPaths.push(
              normalizeOpenEhrPath(`${baseOe}/value/${ep.replace(/^\$openehrRoot\//, "")}`),
            );
          }
        }
      }
    }

    // Build FHIR target paths
    const fhirTargets: { path: string; extensionUrls: string[]; allowSubtree: boolean }[] = [];
    const allowFhirSubtree = !isStructuralOnly;
    if (r.fhirPath && !r.fhirPath.startsWith("$") && !r.fhirPath.startsWith("^")) {
      for (const v of expandFhirChoiceVariants(r.fhirPath)) {
        fhirTargets.push({ ...v, allowSubtree: allowFhirSubtree });
      }
    }

    const manualFhirPaths: string[] = [];
    if (hasFhirManual && r.fhirPath) {
      const rt = r.fhirPath.split(".")[0];
      for (const m of manual) {
        for (const e of m.fhir ?? []) {
          const ep = e.path ?? "";
          const raw = ep.startsWith("$resource.")
            ? `${rt}.${ep.slice("$resource.".length)}`
            : ep === "$resource"
            ? rt
            : ep.startsWith("$fhirRoot.")
            ? `${r.fhirPath}.${ep.slice("$fhirRoot.".length)}`
            : ep === "$fhirRoot" || ep === ""
            ? r.fhirPath
            : `${r.fhirPath}.${ep}`;
          for (const v of expandFhirChoiceVariants(raw)) {
            manualFhirPaths.push(v.path);
          }
        }
      }
    }

    const entry: RuleIndexEntry = {
      rule: r,
      isStructural: isStructuralOnly,
      openEhrTargets,
      fhirTargets,
      manualFhirPaths,
      manualOpenEhrPaths,
      unidirectional,
      mappingCodeName: mc,
    };
    byId.set(r.id, entry);
    entries.push(entry);
  }

  return { entries, byId, parentIds };
}

function openEhrPathMatches(
  leafArchPath: string,
  targetPath: string,
  allowSubtree: boolean,
  rmType?: string,
): boolean {
  const leaf = normalizeOpenEhrPath(leafArchPath);
  if (targetPath.includes("//")) {
    const [prefix, suffix] = targetPath.split("//", 2);
    const prefOk = !prefix || prefix === "/" || leaf.startsWith(prefix + "/");
    if (!prefOk || !suffix) return false;
    const idx = leaf.indexOf(suffix);
    if (idx < 0) return false;
    const rest = leaf.slice(idx + suffix.length);
    if (rest === "") return true;
    if (!rest.startsWith("/")) return false;
    return allowSubtree || !rest.includes("[") || rmType === "ELEMENT";
  }
  if (leaf === targetPath) return true;
  const prefix = targetPath === "/" ? "/" : `${targetPath}/`;
  if (!leaf.startsWith(prefix)) return false;
  if (allowSubtree) return true;
  const rest = targetPath === "/" ? leaf.slice(1) : leaf.slice(prefix.length);
  if (rmType === "ELEMENT") {
    // Only ELEMENT's own attributes (value, null_flavour, null_reason, name, archetype_node_id)
    return !/^(?:items|events|data|state|protocol|activities|content)\[/.test(rest) &&
      !/^[^/]+\[/.test(rest);
  }
  if (rmType === "EVENT" || rmType === "POINT_EVENT" || rmType === "INTERVAL_EVENT") {
    return /^(?:time|width|math_function|name|archetype_node_id)(?:\/|$)/.test(rest);
  }
  if (rmType === "HISTORY") {
    return /^(?:origin|period|duration|events\[\]|name|archetype_node_id)(?:\/|$)/.test(rest);
  }
  // Exact or RM leaf attribute below target
  return !rest.includes("[");
}

function fhirPathMatches(
  occ: LeafOccurrence,
  target: { path: string; extensionUrls: string[] },
  isRootLevelContainer: boolean,
): boolean {
  const fp = occ.fhirPath;
  if (!fp) return false;
  if (isRootLevelContainer) return false;
  if (target.extensionUrls.length > 0) {
    const hasUrl = target.extensionUrls.every((u) => occ.extensionUrls.includes(u));
    if (!hasUrl) return false;
  }
  return fp === target.path || fp.startsWith(`${target.path}.`);
}

function normWrittenPointerToSemdiff(ptr: string): string {
  // Turn RFC 6901 `/entry/0/resource/component/0/valueQuantity` -> `/entry[]/resource/component[]/valueQuantity`
  const segs = ptr.split("/").slice(1);
  let out = "";
  for (const s of segs) {
    if (/^\d+$/.test(s)) out += "[]";
    else out += `/${s.replace(/~1/g, "/").replace(/~0/g, "~")}`;
  }
  return out || "/";
}

function isSimpleRootFhirPath(fp: string): boolean {
  return !fp.includes(".");
}

function valuesAtRelFhirAttr(obj: unknown, attrPath: string): string[] {
  const segs = attrPath.split(".").filter(Boolean);
  let cur: unknown[] = [obj];
  for (const s of segs) {
    const next: unknown[] = [];
    for (const item of cur) {
      if (Array.isArray(item)) {
        for (const el of item) {
          if (isPlainObject(el) && el[s] !== undefined) next.push(el[s]);
        }
      } else if (isPlainObject(item) && item[s] !== undefined) {
        const v = item[s];
        if (Array.isArray(v)) next.push(...v);
        else next.push(v);
      }
    }
    cur = next;
  }
  return cur.filter((x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean")
    .map(String);
}

function contradictsRuleCondition(
  rule: RuleEx,
  occ: LeafOccurrence,
  byId: Map<string, RuleIndexEntry>,
): boolean {
  // Check ancestor fhirCondition / slotFhirCondition for `one of` mismatches on the input object.
  for (
    let cur: RuleEx | undefined = rule;
    cur;
    cur = cur.parent ? byId.get(cur.parent)?.rule : undefined
  ) {
    const conds = [
      ...(Array.isArray(cur.fhirCondition)
        ? cur.fhirCondition
        : cur.fhirCondition
        ? [cur.fhirCondition]
        : []),
      ...(Array.isArray(cur.slotFhirCondition)
        ? cur.slotFhirCondition
        : cur.slotFhirCondition
        ? [cur.slotFhirCondition]
        : []),
    ] as Array<{
      targetRoot?: string;
      targetAttribute?: string;
      targetAttributes?: string[];
      operator?: string;
      criteria?: string;
      criterias?: string[];
    }>;
    for (const c of conds) {
      if (c.operator !== "one of") continue;
      const attr = c.targetAttribute ?? c.targetAttributes?.[0];
      const crit = c.criterias ?? (c.criteria !== undefined ? [c.criteria] : []);
      if (!attr || crit.length === 0) continue;
      const rootExpr = c.targetRoot ?? "$fhirRoot";
      const rt = occ.resourceType;
      const targetPath = rootExpr.startsWith("$resource.")
        ? `${rt}.${rootExpr.slice("$resource.".length)}`
        : rootExpr === "$resource"
        ? (rt ?? "")
        : stripFhirCalls(cur.fhirPath ?? "").path;
      const stackHit = occ.containerStack.find((s) => s.path === targetPath) ??
        (rootExpr === "$resource" ? occ.containerStack[0] : undefined);
      if (stackHit) {
        const vals = valuesAtRelFhirAttr(stackHit.obj, attr);
        if (vals.length > 0 && !vals.some((v) => crit.includes(v))) {
          return true;
        }
      }
    }
  }
  return false;
}

// ---- Divergence detection ----------------------------------------------------------------------

const ISO_DT_RE = /^\d{4}-\d{2}-\d{2}T/;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MIDNIGHT_RE = /^(\d{4}-\d{2}-\d{2})T00:00:00$/;

const OPENEHR_RUBRICS = new Set([
  "secondary medical care",
  "other care",
  "active",
  "unknown",
  "no information",
  "masked",
  "not applicable",
  "persistent",
  "event",
  "initial",
  "planned",
  "postponed",
  "cancelled",
  "scheduled",
  "suspended",
  "aborted",
  "completed",
  "expired",
  "actual",
]);

function normIsoForParse(s: string): string {
  return s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
}

function sameInstant(a: string, b: string): boolean {
  const pa = Date.parse(normIsoForParse(a));
  const pb = Date.parse(normIsoForParse(b));
  if (Number.isFinite(pa) && Number.isFinite(pb) && pa === pb) return true;
  // Also allow timezone-less vs Z if wall-clock matches
  const wa = a.replace(/(Z|[+-]\d{2}:?\d{2})$/, "");
  const wb = b.replace(/(Z|[+-]\d{2}:?\d{2})$/, "");
  return wa === wb;
}

function diagnosticDivergenceFor(
  diagnostics: Diagnostic[],
  rule: RuleEx | undefined,
  occ: LeafOccurrence | undefined,
  excludeIds?: ReadonlySet<string>,
): string | undefined {
  for (const d of diagnostics) {
    if (!d.divergence || excludeIds?.has(d.divergence)) continue;
    if (rule?.name && d.mapping && d.mapping === rule.name) return d.divergence;
    if (d.dataPath && occ?.fhirPath) {
      const cleanDp = stripFhirCalls(d.dataPath).path;
      if (occ.fhirPath === cleanDp || occ.fhirPath.startsWith(`${cleanDp}.`)) return d.divergence;
    }
    if (d.dataPath && occ?.archetypePath) {
      const cleanOe = normalizeOpenEhrPath(d.dataPath);
      if (openEhrPathMatches(occ.archetypePath, cleanOe, true)) return d.divergence;
    }
  }
  return undefined;
}

function detectKnownDivergence(params: {
  side: "missing" | "extra";
  delta: SemanticDiffLeafDelta;
  direction: RoundTripDirection;
  effectiveOpts: EngineProfileDefaults;
  rule: RuleIndexEntry | undefined;
  fwdTraceEntry: RuleTraceEntry | undefined;
  revTraceEntry: RuleTraceEntry | undefined;
  occ: LeafOccurrence | undefined;
  oppositeAtPointer: SemanticDiffLeafDelta[];
  allDiagnostics: Diagnostic[];
}): string | undefined {
  const {
    side,
    delta,
    direction,
    effectiveOpts,
    rule,
    fwdTraceEntry,
    revTraceEntry,
    occ,
    oppositeAtPointer,
    allDiagnostics,
  } = params;
  const ptr = delta.pointer;
  const val = delta.value;
  const oppVals = oppositeAtPointer.map((o) => o.value);
  const codec = fwdTraceEntry?.codec ?? revTraceEntry?.codec;

  // D08: dateTimeNormalisation ("normalised" on either direction)
  const d08Fhir = dateTimeNormalisationFor(effectiveOpts.dateTimeNormalisation, "toFhir");
  const d08Oe = dateTimeNormalisationFor(effectiveOpts.dateTimeNormalisation, "toOpenEhr");
  if (d08Fhir === "normalised" || d08Oe === "normalised") {
    if (
      typeof val === "string" && ISO_DT_RE.test(val) &&
      oppVals.some((ov) => typeof ov === "string" && ISO_DT_RE.test(ov) && sameInstant(val, ov))
    ) {
      return "D08";
    }
  }

  // D140: dateOnlyDateTime ("midnight")
  if (effectiveOpts.dateOnlyDateTime === "midnight" && typeof val === "string") {
    if (
      ISO_DATE_ONLY_RE.test(val) &&
      oppVals.some((ov) => typeof ov === "string" && ov === `${val}T00:00:00`)
    ) {
      return "D140";
    }
    const mm = ISO_MIDNIGHT_RE.exec(val);
    if (mm && oppVals.some((ov) => ov === mm[1])) {
      return "D140";
    }
  }

  // D34: definingCodePreferredTerm: "omit"
  if (effectiveOpts.definingCodePreferredTerm === "omit") {
    if (ptr.endsWith("/defining_code/preferred_term")) return "D34";
    if (
      direction === "from-fhir" && side === "missing" &&
      /(?:^|\/)coding(?:\[\d*\])?\/display$/.test(ptr)
    ) {
      return "D34";
    }
  }

  // D32: inventCodingDisplay: "value"
  if (
    effectiveOpts.inventCodingDisplay === "value" &&
    /(?:^|\/)coding(?:\[\d*\])?\/display$/.test(ptr)
  ) {
    return "D32";
  }

  // D40: referenceParty: "externalRef"
  if (effectiveOpts.referenceParty === "externalRef") {
    const diagD40 = diagnosticDivergenceFor(allDiagnostics, rule?.rule, occ);
    if (diagD40 === "D40") return "D40";
    if (codec === "PARTY_IDENTIFIED|Reference" || codec === "PARTY_RELATED|Reference") {
      return "D40";
    }
    if (
      /\/external_ref\/(?:id\/(?:value|scheme)|namespace|type)$/.test(ptr) ||
      /^(?:\/composer|\/context\/health_care_facility|.*\/performer)\/(?:name|identifiers(?:\[\d*\])?\/.+)$/
        .test(
          ptr,
        )
    ) {
      return "D40";
    }
    if (
      /(?:^|\/)(?:performer|subject|author|recorder|asserter|participant|actor|individual|assigner|requester|informationSource)(?:\[\d*\])?\/(?:reference|display|identifier(?:\/.*)?)$/
        .test(
          ptr,
        )
    ) {
      return "D40";
    }
  }

  // D148: partyIdentifiedExternalRef: "fallback"
  if (effectiveOpts.partyIdentifiedExternalRef === "fallback") {
    const d148 = diagnosticDivergenceFor(allDiagnostics, rule?.rule, occ);
    if (d148 === "D148") return "D148";
  }

  // D73: identifierIssuer: "lossy"
  if (effectiveOpts.identifierIssuer === "lossy") {
    if (
      /\/(?:value|identifiers(?:\[\d*\])?)\/issuer$/.test(ptr) ||
      /(?:^|\/)identifier(?:\[\d*\])?\/system$/.test(ptr)
    ) {
      return "D73";
    }
    if (diagnosticDivergenceFor(allDiagnostics, rule?.rule, occ) === "D73") return "D73";
  }

  // D74: quantityUnitsSystem
  if (effectiveOpts.quantityUnitsSystem === "omit") {
    if (
      /\/units_system$/.test(ptr) ||
      /(?:^|\/)(?:valueQuantity|low|high|numerator|denominator)(?:\[\d*\])?\/system$/.test(ptr)
    ) {
      return "D74";
    }
    if (diagnosticDivergenceFor(allDiagnostics, rule?.rule, occ) === "D74") return "D74";
  } else if (
    effectiveOpts.quantityUnitsSystem === "copy" &&
    direction === "from-openehr" &&
    side === "extra" &&
    /\/units_system$/.test(ptr) &&
    val === "http://unitsofmeasure.org"
  ) {
    return "D74";
  }

  // D147: quantityUnitsDisplayName: "omit"
  if (effectiveOpts.quantityUnitsDisplayName === "omit") {
    if (
      /\/units_display_name$/.test(ptr) ||
      /(?:^|\/)(?:valueQuantity|low|high|numerator|denominator)(?:\[\d*\])?\/unit$/.test(ptr)
    ) {
      return "D147";
    }
  }

  // D150: quantityPrecision ("omit" vs "lexical")
  if (
    (effectiveOpts.quantityPrecision === "omit" && side === "missing" &&
      /\/value\/precision$/.test(ptr)) ||
    (effectiveOpts.quantityPrecision === "lexical" && /\/value\/precision$/.test(ptr))
  ) {
    return "D150";
  }

  // D146: identifierAssignerFormat: "openfhir"
  if (
    effectiveOpts.identifierAssignerFormat === "openfhir" &&
    (/\/assigner$/.test(ptr) || /\/assigner\/(?:identifier\/|display$)/.test(ptr))
  ) {
    return "D146";
  }

  // D70: terminologyIdFormat: "spaced"
  if (
    effectiveOpts.terminologyIdFormat === "spaced" &&
    /\/terminology_id\/value$/.test(ptr) &&
    typeof val === "string" &&
    oppVals.some((ov) =>
      typeof ov === "string" && ov.replace(/\s+\(/, "(") === val.replace(/\s+\(/, "(")
    )
  ) {
    return "D70";
  }

  // D71: snomedVersionUri: "date"
  if (
    effectiveOpts.snomedVersionUri === "date" &&
    (/\/terminology_id\/value$/.test(ptr) || /(?:^|\/)coding(?:\[\d*\])?\/version$/.test(ptr)) &&
    typeof val === "string" &&
    (val.includes("snomed.info/sct") ||
      oppVals.some((ov) => typeof ov === "string" && ov.includes("snomed.info/sct")))
  ) {
    return "D71";
  }

  // D27: codedText.userSelected / termMappingMatch
  if (!effectiveOpts.codedText?.userSelected && /\/userSelected$/.test(ptr)) return "D27";
  if (
    !effectiveOpts.codedText?.termMappingMatch &&
    (/\/mappings(?:\[\d*\])?\/match$/.test(ptr) ||
      val ===
        "https://github.com/erik-sundvalls-bots/fhirconnect-ts/StructureDefinition/term-mapping-match")
  ) {
    return "D27";
  }

  // D62: linkRules: "ignore"
  if (
    effectiveOpts.linkRules === "ignore" &&
    (rule?.rule.link !== undefined || /\/links(?:\[\d*\])?\//.test(ptr))
  ) {
    return "D62";
  }

  // D75: legacySetting: "other-care"
  if (
    effectiveOpts.legacyDefaults === "openfhir" &&
    effectiveOpts.legacySetting === "other-care" &&
    ptr.startsWith("/context/setting/")
  ) {
    return "D75";
  }

  // D144: defaultStartTime: "now"
  if (effectiveOpts.defaultStartTime === "now" && ptr === "/context/start_time/value" && !rule) {
    return "D144";
  }

  // D10: legacyDefaults: "openfhir"
  if (
    effectiveOpts.legacyDefaults === "openfhir" &&
    (ptr.startsWith("/territory/") || ptr.startsWith("/language/") ||
      ptr.startsWith("/composer/")) &&
    !rule
  ) {
    return "D10";
  }

  // D76: eventDefaults: "actual"
  if (effectiveOpts.eventDefaults === "actual" && /\/math_function\//.test(ptr)) {
    return "D76";
  }

  // D149: instructionDefaults: "openfhir"
  if (
    effectiveOpts.instructionDefaults === "openfhir" &&
    ((ptr.endsWith("/narrative/value") && val === "<none>") ||
      (ptr.endsWith("/action_archetype_id") && val === "/.*/") ||
      (/\/activities(?:\[\d*\])?\/timing\/value$/.test(ptr) && val === "R1") ||
      (/\/activities(?:\[\d*\])?\/timing\/formalism$/.test(ptr) && val === "timing"))
  ) {
    return "D149";
  }

  // D143: openehrRubric: "terminology"
  if (
    effectiveOpts.openehrRubric === "terminology" &&
    direction === "from-openehr" &&
    /\/value$/.test(ptr) &&
    oppVals.some((ov) => typeof ov === "string" && OPENEHR_RUBRICS.has(ov))
  ) {
    return "D143";
  }

  // D82 / D83 / D106: document Bundle envelope
  if (effectiveOpts.documentBundle === "document-composition" && ptr === "/type") return "D82";
  if (effectiveOpts.documentBundleMeta === "openfhir" && ptr.startsWith("/identifier/")) {
    return "D83";
  }
  if (effectiveOpts.documentBundleTimestamp === "stamp" && ptr === "/timestamp") return "D106";

  // D84 / D85 / D66 / D67 / D69: dosage / timing
  if (
    effectiveOpts.ratioToFhir === "skip" &&
    (/\/rateRatio\//.test(ptr) || rule?.mappingCodeName?.startsWith("ratio_to_dosage"))
  ) {
    return "D84";
  }
  if (
    effectiveOpts.dosageDurationToFhir === "omit" &&
    (/\/repeat\/duration(?:Unit|Max)?$/.test(ptr) ||
      rule?.mappingCodeName === "dosageDurationToAdministrationDuration")
  ) {
    return "D85";
  }
  if (
    effectiveOpts.dosageRateUnits === "kds" &&
    rule?.mappingCodeName?.startsWith("ratio_to_dosage")
  ) {
    return "D66";
  }
  if (
    effectiveOpts.timingEventWhen === "both" &&
    side === "extra" &&
    /\/repeat\/when(?:\[\d*\])?$/.test(ptr)
  ) {
    return "D67";
  }
  if (
    effectiveOpts.repeatingSiblingIndex === "family-append" &&
    /\/dosage(?:\[\d*\])?\//.test(ptr)
  ) {
    return "D69";
  }

  // D09 / D28 / D38 / D42 / D43 / D44 / D72 / D94 / D95 / D145 via diagnostics
  // Exclude D08 when dateTimeNormalisation is lexical (temporal.ts emits fc-datatype-timezone-missing with D08 even on lexical pass)
  const exclude = d08Fhir === "lexical" && d08Oe === "lexical" ? new Set(["D08"]) : undefined;
  const diagDiv = diagnosticDivergenceFor(allDiagnostics, rule?.rule, occ, exclude);
  if (diagDiv) return diagDiv;

  return undefined;
}

// ---- validateRoundTrip -------------------------------------------------------------------------

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function isFatalEngineError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.startsWith("fc-engine-not-initialised") ||
    msg.startsWith("fc-not-implemented") ||
    msg.startsWith("fc-invalid-json") ||
    msg.startsWith("fc-flat-");
}

function errorDiag(err: unknown): Diagnostic {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /^([a-z0-9-]+):\s*(.*)$/i.exec(msg);
  return {
    severity: "error",
    code: m ? m[1] : "fc-roundtrip-error",
    message: m ? m[2] : msg,
  };
}

/**
 * Execute forward + reverse conversion with `trace: true` and classify every `missing` and `extra`
 * leaf delta against `program.rules`, active divergence options, diagnostics, and trace pointers.
 */
export function validateRoundTrip(
  input: unknown,
  direction: RoundTripDirection,
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
  engineOpts?: EngineOptions,
): RoundTripReport {
  const profileDefaults = defaultsFor(engineOpts?.profile);
  const effectiveOpts: EngineProfileDefaults = {
    ...profileDefaults,
    ...(engineOpts ? stripUndefined(engineOpts) : {}),
  } as EngineProfileDefaults;
  const execOpts: EngineOptions = {
    ...engineOpts,
    template: engineOpts?.template ?? template,
    trace: true,
  };

  let expected: unknown;
  let actual: unknown = {};
  let fwdOut: unknown;
  let revOut: unknown;
  let fwdTrace: ReadonlyArray<RuleTraceEntry> = [];
  let revTrace: ReadonlyArray<RuleTraceEntry> = [];
  const fwdDiagnostics: Diagnostic[] = [];
  const revDiagnostics: Diagnostic[] = [];
  let unwrappedEntryIndex: number | undefined;

  if (direction === "from-openehr") {
    const dialect = engineOpts?.flatOptions?.dialect ?? engineOpts?.flatDialect ??
      profileDefaults.flatDialect;
    if (isFlat(input)) {
      expected = flatToCanonical(input as string | Record<string, unknown>, template, {
        ...engineOpts?.flatOptions,
        dialect,
      });
    } else if (typeof input === "string") {
      expected = JSON.parse(input);
    } else {
      expected = input;
    }

    const fwd = toFhir(expected, program, execOpts);
    fwdOut = fwd.bundle;
    fwdTrace = fwd.trace ?? [];
    fwdDiagnostics.push(...fwd.diagnostics);

    try {
      const rev = toOpenEhr(fwd.bundle, program, template, execOpts);
      revOut = rev.canonicalJson;
      revTrace = rev.trace ?? [];
      revDiagnostics.push(...rev.diagnostics);
      actual = rev.canonicalJson;
    } catch (err) {
      if (isFatalEngineError(err)) throw err;
      revDiagnostics.push(errorDiag(err));
      actual = {};
    }
  } else {
    const parsedInput = typeof input === "string" ? JSON.parse(input) : input;
    let fwdCan: unknown;
    try {
      const fwd = toOpenEhr(parsedInput as FhirBundle | string, program, template, execOpts);
      fwdOut = fwd.canonicalJson;
      fwdCan = fwd.canonicalJson;
      fwdTrace = fwd.trace ?? [];
      fwdDiagnostics.push(...fwd.diagnostics);
    } catch (err) {
      if (isFatalEngineError(err)) throw err;
      fwdDiagnostics.push(errorDiag(err));
    }

    let revBundle: FhirBundle | undefined;
    if (fwdCan !== undefined) {
      const rev = toFhir(fwdCan, program, execOpts);
      revOut = rev.bundle;
      revBundle = rev.bundle;
      revTrace = rev.trace ?? [];
      revDiagnostics.push(...rev.diagnostics);
    }

    const isInputBundle = isPlainObject(parsedInput) && parsedInput.resourceType === "Bundle";
    if (!revBundle) {
      expected = parsedInput;
      actual = {};
    } else if (isInputBundle) {
      expected = parsedInput;
      actual = revBundle;
    } else {
      const entries = revBundle.entry ?? [];
      if (entries.length === 1 && entries[0]?.resource) {
        expected = parsedInput;
        actual = entries[0].resource;
        unwrappedEntryIndex = 0;
      } else if (entries.length === 0) {
        expected = parsedInput;
        actual = {};
      } else {
        expected = {
          resourceType: "Bundle",
          ...(revBundle.type ? { type: revBundle.type } : {}),
          entry: [{ resource: parsedInput }],
        };
        actual = revBundle;
      }
    }
  }

  const rawDiff = semanticDiff(expected, actual);
  const allDiagnostics = [...fwdDiagnostics, ...revDiagnostics];

  const expectedMode: "openehr" | "fhir" = direction === "from-openehr" ? "openehr" : "fhir";
  const expectedOccs = indexConcreteLeaves(expected, expectedMode, DEFAULT_IGNORE_KEYS);
  const actualOccs = indexConcreteLeaves(actual, expectedMode, DEFAULT_IGNORE_KEYS);

  const ruleIdx = buildRuleIndex(program);
  const fwdTraceById = new Map(fwdTrace.map((t) => [t.ruleId, t]));
  const revTraceById = new Map(revTrace.map((t) => [t.ruleId, t]));

  // Precompute normalized writtenPointers from revTrace for reordering-resilient lookups.
  const revNormPointers = new Map<string, RuleTraceEntry[]>();
  for (const t of revTrace) {
    for (const wp of t.writtenPointers) {
      if (!wp.startsWith("/")) continue;
      let norm = normWrittenPointerToSemdiff(wp);
      if (unwrappedEntryIndex !== undefined) {
        const pref = `/entry[]/resource`;
        if (norm === pref) norm = "";
        else if (norm.startsWith(`${pref}/`)) norm = norm.slice(pref.length);
      }
      if (!norm) continue;
      const list = revNormPointers.get(norm);
      if (list) list.push(t);
      else revNormPointers.set(norm, [t]);
    }
  }

  const extraByPointer = new Map<string, SemanticDiffLeafDelta[]>();
  for (const d of rawDiff.extra) {
    const list = extraByPointer.get(d.pointer);
    if (list) list.push(d);
    else extraByPointer.set(d.pointer, [d]);
  }
  const missingByPointer = new Map<string, SemanticDiffLeafDelta[]>();
  for (const d of rawDiff.missing) {
    const list = missingByPointer.get(d.pointer);
    if (list) list.push(d);
    else missingByPointer.set(d.pointer, [d]);
  }

  const findBestRule = (
    side: "missing" | "extra",
    delta: SemanticDiffLeafDelta,
    occ: LeafOccurrence | undefined,
  ): { entry: RuleIndexEntry | undefined; matchedInputRule: boolean } => {
    // 1. Concrete RFC 6901 pointer correlation via #74 `rulesForOutputPointer(revTrace, ...)`
    if (occ) {
      const queryPtr = unwrappedEntryIndex !== undefined
        ? `/entry/${unwrappedEntryIndex}/resource${occ.concretePointer}`
        : occ.concretePointer;
      const directHits = rulesForOutputPointer(revTrace, queryPtr);
      if (directHits.length > 0) {
        const picked = directHits
          .map((h) => ruleIdx.byId.get(h.ruleId))
          .find((e): e is RuleIndexEntry => Boolean(e && !e.isStructural)) ??
          ruleIdx.byId.get(directHits[0].ruleId);
        if (picked) {
          // Verify that for missing input leaves, the rule actually covers this input path
          // (not merely a parent container whose child was missing).
          if (side === "extra") return { entry: picked, matchedInputRule: true };
          if (direction === "from-openehr" && occ.archetypePath) {
            const covers = picked.openEhrTargets.some((t) =>
              openEhrPathMatches(occ.archetypePath!, t.path, t.allowSubtree, t.rmType)
            ) || picked.manualOpenEhrPaths.some((p) =>
              openEhrPathMatches(occ.archetypePath!, p, false)
            );
            if (covers) {
              return { entry: picked, matchedInputRule: true };
            }
          } else if (direction === "from-fhir" && occ.fhirPath) {
            const covers = picked.fhirTargets.some((t) =>
              fhirPathMatches(occ, t, isSimpleRootFhirPath(t.path) && !picked.mappingCodeName)
            ) || picked.manualFhirPaths.some((p) =>
              occ.fhirPath === p || occ.fhirPath!.startsWith(`${p}.`)
            );
            if (covers) {
              return { entry: picked, matchedInputRule: true };
            }
          }
        }
      }
    }

    // 2. Normalized writtenPointers prefix lookup on revTrace (handles array reordering)
    let bestNormLen = -1;
    let normRule: RuleIndexEntry | undefined;
    for (const [wpNorm, hits] of revNormPointers) {
      if (delta.pointer === wpNorm || delta.pointer.startsWith(`${wpNorm}/`)) {
        if (wpNorm.length > bestNormLen) {
          const picked = hits.map((h) => ruleIdx.byId.get(h.ruleId))
            .find((e): e is RuleIndexEntry => Boolean(e && !e.isStructural)) ??
            ruleIdx.byId.get(hits[0].ruleId);
          if (picked) {
            bestNormLen = wpNorm.length;
            normRule = picked;
          }
        }
      }
    }
    if (normRule && side === "extra") {
      return { entry: normRule, matchedInputRule: true };
    }

    // 3. Path matching against `program.rules`
    if (occ) {
      const candidates: { entry: RuleIndexEntry; score: number }[] = [];
      for (const e of ruleIdx.entries) {
        if (e.isStructural) continue;
        if (side === "missing" && contradictsRuleCondition(e.rule, occ, ruleIdx.byId)) continue;

        let bestPathScore = -1;
        if (direction === "from-openehr" && occ.archetypePath) {
          for (const t of e.openEhrTargets) {
            if (openEhrPathMatches(occ.archetypePath, t.path, t.allowSubtree, t.rmType)) {
              bestPathScore = Math.max(bestPathScore, t.path.length);
            }
          }
          for (const mp of e.manualOpenEhrPaths) {
            if (openEhrPathMatches(occ.archetypePath, mp, false)) {
              bestPathScore = Math.max(bestPathScore, mp.length + 100);
            }
          }
        } else if (direction === "from-fhir" && occ.fhirPath) {
          for (const t of e.fhirTargets) {
            if (
              fhirPathMatches(
                occ,
                t,
                isSimpleRootFhirPath(t.path) && !e.mappingCodeName && !e.rule.manual,
              )
            ) {
              bestPathScore = Math.max(bestPathScore, t.path.length);
            }
          }
          for (const mp of e.manualFhirPaths) {
            if (occ.fhirPath === mp || occ.fhirPath.startsWith(`${mp}.`)) {
              bestPathScore = Math.max(bestPathScore, mp.length + 100);
            }
          }
        }

        if (bestPathScore >= 0) {
          const ft = fwdTraceById.get(e.rule.id);
          const rt = revTraceById.get(e.rule.id);
          // Boost rules that actually ran (`applied`, `skipped-direction`, `error`) or matched `revNormPointers`.
          let bonus = 0;
          if (normRule?.rule.id === e.rule.id) bonus += 500;
          if (ft?.outcome === "applied") bonus += 200;
          else if (ft?.outcome === "skipped-direction" || rt?.outcome === "skipped-direction") {
            bonus += 150;
          } else if (ft?.outcome === "error" || rt?.outcome === "error") bonus += 100;
          candidates.push({ entry: e, score: bestPathScore + bonus });
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score);
        const top = candidates[0].entry;
        const ft = fwdTraceById.get(top.rule.id);
        // Check if a conditional rule skipped an unmatched item in `fwd` -> `unmapped-input`
        const matchedInputRule = !(
          side === "missing" &&
          ft?.outcome === "skipped-condition" &&
          (ft.conditionVerdicts ?? []).some((v) => !v.passed) &&
          !(ft.conditionVerdicts ?? []).every((v) => v.passed)
        );
        return { entry: top, matchedInputRule };
      }

      // 4. Fallback: check `fwdTrace.readPaths` directly (e.g. for mappingCode child elements)
      for (const t of fwdTrace) {
        const entry = ruleIdx.byId.get(t.ruleId);
        if (!entry || entry.isStructural) continue;
        if (direction === "from-openehr" && occ.archetypePath) {
          for (const rp of t.readPaths) {
            const normRp = normalizeOpenEhrPath(rp);
            if (openEhrPathMatches(occ.archetypePath, normRp, Boolean(entry.mappingCodeName))) {
              return { entry, matchedInputRule: t.outcome !== "skipped-empty" };
            }
          }
        } else if (direction === "from-fhir" && occ.fhirPath) {
          for (const rp of t.readPaths) {
            for (const v of expandFhirChoiceVariants(rp)) {
              if (fhirPathMatches(occ, v, isSimpleRootFhirPath(v.path) && !entry.mappingCodeName)) {
                return { entry, matchedInputRule: t.outcome !== "skipped-empty" };
              }
            }
          }
        }
      }
    }

    return { entry: normRule, matchedInputRule: false };
  };

  const classifyDelta = (
    side: "missing" | "extra",
    delta: SemanticDiffLeafDelta,
  ): SemanticDiffLeafDelta => {
    const key = leafMapKey(delta.pointer, delta.value);
    const occs = (side === "missing" ? expectedOccs : actualOccs).get(key) ?? [];
    const occ = occs[0];

    const { entry: ruleEntry, matchedInputRule } = findBestRule(side, delta, occ);
    const rule = ruleEntry?.rule;
    const fwdT = rule ? fwdTraceById.get(rule.id) : undefined;
    const revT = rule ? revTraceById.get(rule.id) : undefined;

    // 1. Expected unidirectional
    if (
      ruleEntry &&
      (ruleEntry.unidirectional ||
        fwdT?.outcome === "skipped-direction" ||
        revT?.outcome === "skipped-direction")
    ) {
      return {
        ...delta,
        classification: "expected-unidirectional",
        ruleId: ruleEntry.rule.id,
      };
    }

    // 2. Known divergence (active option + diagnostic + opposite value check)
    const oppositeAtPointer =
      (side === "missing" ? extraByPointer : missingByPointer).get(delta.pointer) ?? [];
    const divId = detectKnownDivergence({
      side,
      delta,
      direction,
      effectiveOpts,
      rule: ruleEntry,
      fwdTraceEntry: fwdT,
      revTraceEntry: revT,
      occ,
      oppositeAtPointer,
      allDiagnostics,
    });
    if (divId) {
      return {
        ...delta,
        classification: "known-divergence",
        divergenceId: divId,
        ...(rule ? { ruleId: rule.id } : {}),
      };
    }

    // 3. Unmapped input (`missing` only when no forward rule covers/mapped this input leaf)
    if (
      side === "missing" &&
      (!ruleEntry ||
        !matchedInputRule ||
        (fwdT?.outcome === "skipped-empty" && revT?.outcome !== "error"))
    ) {
      return {
        ...delta,
        classification: "unmapped-input",
      };
    }

    // 4. Unexpected loss (bidirectional mapped field dropped/altered or spurious extra)
    return {
      ...delta,
      classification: "unexpected-loss",
      ...(rule ? { ruleId: rule.id } : {}),
    };
  };

  const classifiedMissing = rawDiff.missing.map((d) => classifyDelta("missing", d));
  const classifiedExtra = rawDiff.extra.map((d) => classifyDelta("extra", d));

  const missingCounts: Omit<ClassificationCounts, "exact"> = {
    "expected-unidirectional": 0,
    "unmapped-input": 0,
    "known-divergence": 0,
    "unexpected-loss": 0,
  };
  const extraCounts: Omit<ClassificationCounts, "exact"> = {
    "expected-unidirectional": 0,
    "unmapped-input": 0,
    "known-divergence": 0,
    "unexpected-loss": 0,
  };
  const divergenceSet = new Set<string>();

  for (const d of classifiedMissing) {
    if (d.classification && d.classification !== "exact") {
      missingCounts[d.classification] += d.count;
    }
    if (d.divergenceId) divergenceSet.add(d.divergenceId);
  }
  for (const d of classifiedExtra) {
    if (d.classification && d.classification !== "exact") {
      extraCounts[d.classification] += d.count;
    }
    if (d.divergenceId) divergenceSet.add(d.divergenceId);
  }

  const counts: ClassificationCounts = {
    exact: rawDiff.common,
    "expected-unidirectional": missingCounts["expected-unidirectional"] +
      extraCounts["expected-unidirectional"],
    "unmapped-input": missingCounts["unmapped-input"] + extraCounts["unmapped-input"],
    "known-divergence": missingCounts["known-divergence"] + extraCounts["known-divergence"],
    "unexpected-loss": missingCounts["unexpected-loss"] + extraCounts["unexpected-loss"],
  };

  const isExact = classifiedMissing.length === 0 && classifiedExtra.length === 0;
  let summaryClass: LossClassification = "exact";
  if (!isExact) {
    if (counts["unexpected-loss"] > 0) {
      summaryClass = "unexpected-loss";
    } else {
      const order: Array<Exclude<LossClassification, "exact" | "unexpected-loss">> = [
        "known-divergence",
        "expected-unidirectional",
        "unmapped-input",
      ];
      summaryClass = order.reduce(
        (best, cur) => (counts[cur] > counts[best] ? cur : best),
        order[0],
      );
    }
  }

  const diff: SemanticDiffResult = {
    expectedLeaves: rawDiff.expectedLeaves,
    actualLeaves: rawDiff.actualLeaves,
    common: rawDiff.common,
    recall: rawDiff.recall,
    precision: rawDiff.precision,
    f1: rawDiff.f1,
    missing: classifiedMissing,
    extra: classifiedExtra,
  };

  return {
    ...diff,
    direction,
    diff,
    expected,
    actual,
    forward: {
      output: fwdOut,
      trace: fwdTrace,
      diagnostics: fwdDiagnostics,
    },
    reverse: {
      output: revOut,
      trace: revTrace,
      diagnostics: revDiagnostics,
    },
    diagnostics: allDiagnostics,
    summary: {
      classification: summaryClass,
      isExact,
      counts,
      missing: missingCounts,
      extra: extraCounts,
      divergenceIds: [...divergenceSet].sort(),
    },
  };
}
