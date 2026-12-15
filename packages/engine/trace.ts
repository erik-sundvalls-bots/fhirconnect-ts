/**
 * Opt-in rule execution trace and output provenance (`EngineOptions.trace`).
 * Instantiated only when `options?.trace === true`; disabled runs allocate nothing.
 */
import type { CompiledRule } from "@fhirconnect/compile";
import type { FhirBundle } from "@fhirconnect/fhir";
import type { CanonicalJson } from "@fhirconnect/openehr";

export type TraceDirection = "openehr->fhir" | "fhir->openehr";
export type TraceOutcome =
  | "applied"
  | "skipped-condition"
  | "skipped-empty"
  | "skipped-direction"
  | "error";

export interface ConditionVerdict {
  side: "openehr" | "fhir";
  operator?: string;
  passed: boolean;
}

export interface RuleTraceEntry {
  ruleId: string;
  origin: { file: string; yamlPath: string };
  direction: TraceDirection;
  outcome: TraceOutcome;
  conditionVerdicts?: ConditionVerdict[];
  readPaths: string[];
  /** RFC 6901 JSON pointers into `bundle` / `canonicalJson` (plus FLAT keys when `emitFlat` is set). */
  writtenPointers: string[];
  /** e.g. `"DV_QUANTITY|Quantity"` or `mappingCode` identifier. */
  codec?: string;
}

type Obj = Record<string, unknown>;

type WriteTarget =
  | { kind: "obj"; obj: object }
  | { kind: "prop"; parent: object; key: string | number; repeating?: boolean; idx?: number };

interface RuleAcc {
  ruleId: string;
  origin: { file: string; yamlPath: string };
  direction: TraceDirection;
  outcome: TraceOutcome;
  verdicts?: ConditionVerdict[];
  verdictKeys?: Set<string>;
  readPaths: string[];
  readSet: Set<string>;
  targets: WriteTarget[];
  codec?: string;
}

const OUTCOME_RANK: Record<TraceOutcome, number> = {
  "skipped-direction": 0,
  "skipped-empty": 1,
  "skipped-condition": 2,
  "error": 3,
  "applied": 4,
};

/** RFC 6901 token escaping (`~` -> `~0`, `/` -> `~1`). */
export function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function joinJsonPointer(base: string, segment: string | number): string {
  const s = typeof segment === "number" ? String(segment) : escapeJsonPointer(segment);
  return `${base}/${s}`;
}

function unescapeJsonPointer(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** True when `pointer` resolves to a defined value inside `root`. */
export function pointerExists(root: unknown, pointer: string): boolean {
  if (pointer === "") return root !== undefined;
  if (!pointer.startsWith("/")) return false;
  let cur: unknown = root;
  const parts = pointer.slice(1).split("/");
  for (const raw of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return false;
    const key = unescapeJsonPointer(raw);
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key)) return false;
      const i = Number(key);
      if (i < 0 || i >= cur.length) return false;
      cur = cur[i];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return false;
      cur = (cur as Obj)[key];
    }
    if (cur === undefined) return false;
  }
  return true;
}

function isPlainObj(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function pruneHasContent(v: unknown): boolean {
  if (Array.isArray(v)) return v.some((x) => pruneHasContent(x));
  if (isPlainObj(v)) return Object.values(v).some((x) => pruneHasContent(x));
  return v !== undefined && v !== null;
}

function correlateFhir(
  rawNode: unknown,
  finalNode: unknown,
  ptr: string,
  keepNulls: boolean,
  objPtr: WeakMap<object, string>,
  objKeys: WeakMap<object, Set<string>>,
  arrIdxMap: WeakMap<object, Map<number, number>>,
): void {
  if (Array.isArray(rawNode) && Array.isArray(finalNode)) {
    objPtr.set(rawNode, ptr);
    const idxMap = new Map<number, number>();
    arrIdxMap.set(rawNode, idxMap);
    if (keepNulls) {
      const n = Math.min(rawNode.length, finalNode.length);
      for (let j = 0; j < n; j++) {
        idxMap.set(j, j);
        if (
          (isPlainObj(rawNode[j]) || Array.isArray(rawNode[j])) &&
          (isPlainObj(finalNode[j]) || Array.isArray(finalNode[j]))
        ) {
          correlateFhir(rawNode[j], finalNode[j], `${ptr}/${j}`, false, objPtr, objKeys, arrIdxMap);
        }
      }
      return;
    }
    let fi = 0;
    for (let j = 0; j < rawNode.length; j++) {
      if (pruneHasContent(rawNode[j])) {
        if (fi < finalNode.length) {
          idxMap.set(j, fi);
          if (
            (isPlainObj(rawNode[j]) || Array.isArray(rawNode[j])) &&
            (isPlainObj(finalNode[fi]) || Array.isArray(finalNode[fi]))
          ) {
            correlateFhir(
              rawNode[j],
              finalNode[fi],
              `${ptr}/${fi}`,
              false,
              objPtr,
              objKeys,
              arrIdxMap,
            );
          }
          fi++;
        }
      }
    }
    return;
  }
  if (isPlainObj(rawNode) && isPlainObj(finalNode)) {
    objPtr.set(rawNode, ptr);
    const kept = new Set<string>();
    objKeys.set(rawNode, kept);
    for (const [k, rawVal] of Object.entries(rawNode)) {
      if (Object.prototype.hasOwnProperty.call(finalNode, k) && finalNode[k] !== undefined) {
        kept.add(k);
        const finalVal = finalNode[k];
        if (
          (isPlainObj(rawVal) || Array.isArray(rawVal)) &&
          (isPlainObj(finalVal) || Array.isArray(finalVal))
        ) {
          correlateFhir(
            rawVal,
            finalVal,
            joinJsonPointer(ptr, k),
            k.startsWith("_"),
            objPtr,
            objKeys,
            arrIdxMap,
          );
        }
      }
    }
  }
}

function indexOpenEhrRoot(
  node: unknown,
  ptr: string,
  objPtr: WeakMap<object, string>,
): void {
  if (Array.isArray(node)) {
    objPtr.set(node, ptr);
    for (let i = 0; i < node.length; i++) {
      indexOpenEhrRoot(node[i], `${ptr}/${i}`, objPtr);
    }
    return;
  }
  if (isPlainObj(node)) {
    objPtr.set(node, ptr);
    for (const [k, v] of Object.entries(node)) {
      if (v !== undefined && typeof v === "object" && v !== null) {
        indexOpenEhrRoot(v, joinJsonPointer(ptr, k), objPtr);
      }
    }
  }
}

/**
 * Lightweight hook used only when `options.trace === true` so `mappingcodes/write.ts` and
 * `link.ts` can notify the active `Tracer` without changing builder signatures.
 */
export type BuilderWriteHook = (target: object, key: string | number) => void;
const builderHooks = new WeakMap<object, BuilderWriteHook>();
let activeBuilderHooks = 0;

export function setBuilderWriteHook(builder: object, hook?: BuilderWriteHook): void {
  const had = builderHooks.has(builder);
  if (hook) {
    if (!had) activeBuilderHooks++;
    builderHooks.set(builder, hook);
  } else if (had) {
    builderHooks.delete(builder);
    activeBuilderHooks = Math.max(0, activeBuilderHooks - 1);
  }
}

export function notifyBuilderWrite(builder: object, target: object, key: string | number): void {
  if (activeBuilderHooks === 0) return;
  builderHooks.get(builder)?.(target, key);
}

/** Runtime collector instantiated only when `EngineOptions.trace === true`. */
export class Tracer {
  readonly #rules = new Map<string, RuleAcc>();
  readonly #recByUuid = new Map<string, object>();
  readonly #aliases = new WeakMap<object, object>();
  #activeRuleId?: string;

  constructor(
    rules: ReadonlyArray<CompiledRule>,
    readonly direction: TraceDirection,
  ) {
    const opp = direction === "openehr->fhir" ? "fhir->openehr" : "openehr->fhir";
    for (const r of rules) {
      this.#rules.set(r.id, {
        ruleId: r.id,
        origin: { file: r.origin.file, yamlPath: r.origin.yamlPath },
        direction,
        outcome: r.direction === opp ? "skipped-direction" : "skipped-empty",
        readPaths: [],
        readSet: new Set(),
        targets: [],
      });
    }
  }

  #acc(ruleId: string): RuleAcc | undefined {
    return this.#rules.get(ruleId);
  }

  setActiveRule(ruleId: string | undefined): void {
    this.#activeRuleId = ruleId;
  }

  recordActiveWrite(target: object, key: string | number): void {
    if (!this.#activeRuleId) return;
    this.addPropWrite(this.#activeRuleId, target, key);
  }

  setOutcome(ruleId: string, outcome: TraceOutcome): void {
    const a = this.#acc(ruleId);
    if (!a) return;
    if (
      OUTCOME_RANK[outcome] > OUTCOME_RANK[a.outcome] ||
      (outcome === "skipped-direction" && a.outcome === "skipped-empty")
    ) {
      a.outcome = outcome;
    }
  }

  addReadPath(ruleId: string, path: string | undefined): void {
    if (!path) return;
    const a = this.#acc(ruleId);
    if (!a || a.readSet.has(path)) return;
    a.readSet.add(path);
    a.readPaths.push(path);
  }

  addConditionVerdict(
    ruleId: string,
    side: "openehr" | "fhir",
    operator: string | undefined,
    passed: boolean,
    slotKey?: string,
  ): void {
    const a = this.#acc(ruleId);
    if (!a) return;
    a.verdicts ??= [];
    a.verdictKeys ??= new Set();
    const dedup = `${slotKey ?? a.verdicts.length}|${side}|${operator ?? ""}|${passed}`;
    if (a.verdictKeys.has(dedup)) return;
    a.verdictKeys.add(dedup);
    a.verdicts.push({ side, ...(operator ? { operator } : {}), passed });
  }

  setCodec(ruleId: string, codec: string | undefined): void {
    if (!codec) return;
    const a = this.#acc(ruleId);
    if (a) a.codec = codec;
  }

  alias(oldObj: object, newObj: object): void {
    if (oldObj !== newObj) this.#aliases.set(oldObj, newObj);
  }

  #unwrap(obj: object): object {
    let cur = obj;
    let seen = 0;
    while (this.#aliases.has(cur) && seen < 16) {
      cur = this.#aliases.get(cur)!;
      seen++;
    }
    return cur;
  }

  addObjWrite(ruleId: string, obj: object | undefined): void {
    if (!obj) return;
    this.#acc(ruleId)?.targets.push({ kind: "obj", obj });
  }

  addPropWrite(
    ruleId: string,
    parent: object | undefined,
    key: string | number,
    repeating = false,
    idx = 0,
  ): void {
    if (!parent) return;
    this.#acc(ruleId)?.targets.push({ kind: "prop", parent, key, repeating, idx });
  }

  registerFhirRec(rec: { uuid?: string; obj?: object } | undefined): void {
    if (rec?.uuid && rec.obj) this.#recByUuid.set(rec.uuid, rec.obj);
  }

  addFhirHandle(ruleId: string, h: unknown): void {
    const handle = h as {
      rec?: { uuid?: string; obj?: object };
      obj?: object;
      leaf?: { container: object; key: string; repeating: boolean; idx: number };
    } | undefined;
    if (!handle) return;
    this.registerFhirRec(handle.rec);
    if (handle.leaf) {
      this.addPropWrite(
        ruleId,
        handle.leaf.container,
        handle.leaf.key,
        handle.leaf.repeating,
        handle.leaf.idx,
      );
    } else if (handle.obj) {
      this.addObjWrite(ruleId, handle.obj);
    }
  }

  finalizeFhir(bundle: FhirBundle): RuleTraceEntry[] {
    const objPtr = new WeakMap<object, string>();
    const objKeys = new WeakMap<object, Set<string>>();
    const arrIdxMap = new WeakMap<object, Map<number, number>>();
    for (const [ei, entry] of (bundle.entry ?? []).entries()) {
      const fullUrl = entry.fullUrl;
      const rawRoot = typeof fullUrl === "string" && fullUrl.startsWith("urn:uuid:")
        ? this.#recByUuid.get(fullUrl.slice(9))
        : undefined;
      if (rawRoot && entry.resource) {
        correlateFhir(
          rawRoot,
          entry.resource,
          `/entry/${ei}/resource`,
          false,
          objPtr,
          objKeys,
          arrIdxMap,
        );
      }
    }
    const out: RuleTraceEntry[] = [];
    for (const a of this.#rules.values()) {
      const written: string[] = [];
      const seen = new Set<string>();
      for (const t of a.targets) {
        let ptr: string | undefined;
        if (t.kind === "obj") {
          ptr = objPtr.get(this.#unwrap(t.obj));
        } else if (t.repeating) {
          const parent = this.#unwrap(t.parent) as Obj;
          const arr = parent[String(t.key)];
          if (Array.isArray(arr)) {
            const arrPtr = objPtr.get(arr);
            const fi = arrIdxMap.get(arr)?.get(t.idx ?? 0);
            if (arrPtr !== undefined && fi !== undefined) ptr = joinJsonPointer(arrPtr, fi);
          }
        } else {
          const parent = this.#unwrap(t.parent);
          const pPtr = objPtr.get(parent);
          if (pPtr !== undefined && objKeys.get(parent)?.has(String(t.key))) {
            ptr = joinJsonPointer(pPtr, t.key);
          }
        }
        if (ptr !== undefined && !seen.has(ptr) && pointerExists(bundle, ptr)) {
          seen.add(ptr);
          written.push(ptr);
        }
      }
      out.push({
        ruleId: a.ruleId,
        origin: a.origin,
        direction: a.direction,
        outcome: a.outcome,
        ...(a.verdicts?.length ? { conditionVerdicts: a.verdicts } : {}),
        readPaths: a.readPaths,
        writtenPointers: written,
        ...(a.codec ? { codec: a.codec } : {}),
      });
    }
    return out;
  }

  finalizeOpenEhr(builderRoot: unknown, canonicalJson: CanonicalJson): RuleTraceEntry[] {
    const objPtr = new WeakMap<object, string>();
    indexOpenEhrRoot(builderRoot, "", objPtr);
    const out: RuleTraceEntry[] = [];
    for (const a of this.#rules.values()) {
      const written: string[] = [];
      const seen = new Set<string>();
      for (const t of a.targets) {
        let ptr: string | undefined;
        if (t.kind === "obj") {
          ptr = objPtr.get(this.#unwrap(t.obj));
        } else {
          const pPtr = objPtr.get(this.#unwrap(t.parent));
          if (pPtr !== undefined) ptr = joinJsonPointer(pPtr, t.key);
        }
        if (ptr !== undefined && !seen.has(ptr) && pointerExists(canonicalJson, ptr)) {
          seen.add(ptr);
          written.push(ptr);
        }
      }
      out.push({
        ruleId: a.ruleId,
        origin: a.origin,
        direction: a.direction,
        outcome: a.outcome,
        ...(a.verdicts?.length ? { conditionVerdicts: a.verdicts } : {}),
        readPaths: a.readPaths,
        writtenPointers: written,
        ...(a.codec ? { codec: a.codec } : {}),
      });
    }
    return out;
  }
}

/**
 * Look up which rule(s) in `trace` produced the value at `jsonPointer` (RFC 6901 JSON pointer
 * or FLAT key), using exact or longest-prefix matching.
 */
export function rulesForOutputPointer(
  trace: ReadonlyArray<RuleTraceEntry>,
  jsonPointer: string,
): RuleTraceEntry[] {
  const isJsonPtr = jsonPointer === "" || jsonPointer.startsWith("/");
  let bestLen = -1;
  const hits: { entry: RuleTraceEntry; len: number }[] = [];
  for (const entry of trace) {
    let entryBest = -1;
    for (const wp of entry.writtenPointers) {
      if (isJsonPtr) {
        if (wp !== "" && !wp.startsWith("/")) continue;
        const match = wp === jsonPointer ||
          (wp === "" ? jsonPointer.startsWith("/") : jsonPointer.startsWith(`${wp}/`));
        if (match && wp.length > entryBest) entryBest = wp.length;
      } else {
        if (wp.startsWith("/")) continue;
        const match = wp === jsonPointer ||
          jsonPointer.startsWith(`${wp}/`) ||
          jsonPointer.startsWith(`${wp}|`);
        if (match && wp.length > entryBest) entryBest = wp.length;
      }
    }
    if (entryBest >= 0) {
      if (entryBest > bestLen) bestLen = entryBest;
      hits.push({ entry, len: entryBest });
    }
  }
  if (bestLen >= 0) {
    return hits.filter((h) => h.len === bestLen).map((h) => h.entry);
  }
  if (!isJsonPtr && jsonPointer.length > 0 && !jsonPointer.includes("|")) {
    const prefix = `${jsonPointer}|`;
    return trace.filter((entry) =>
      entry.writtenPointers.some((wp) => !wp.startsWith("/") && wp.startsWith(prefix))
    );
  }
  return [];
}
