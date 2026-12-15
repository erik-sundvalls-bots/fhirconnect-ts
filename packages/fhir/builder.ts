/**
 * FhirBuilder: creates FHIR R4 JSON by FHIRPath-like creation paths over the generated element
 * tables. fhirpath.js never writes; this is the write side.
 *
 * Semantics of `occurrence` (per repeating element along the path, in order, default 0):
 * index < length selects the existing item, index == length appends, larger is an error.
 * `where(a = 'x' and b.c = 1)` selects the (occurrence-th) item whose assertions hold, or creates
 * one and applies the assertions (discriminator stamping).
 */
import type { Json } from "@fhirconnect/model";
import type {
  FhirBuilder,
  FhirBuilderOptions,
  FhirBundle,
  FhirNodeHandle,
  FhirResource,
} from "./types.ts";
import { FhirError } from "./errors.ts";
import { type Assertion, parsePath, type Seg } from "./path.ts";
import { isPrimitive, isResourceType, type Tables } from "./tables.ts";
import { uuidV5 } from "./sha1.ts";

type Obj = Record<string, unknown>;
interface Ctx {
  type: string;
  prefix: string;
}
interface Rec {
  uuid: string;
  obj: Obj;
}
interface Leaf {
  container: Obj;
  key: string;
  type: string;
  repeating: boolean;
  idx: number;
}

class Handle implements FhirNodeHandle {
  constructor(
    readonly rec: Rec,
    readonly path: string,
    readonly obj: Obj | undefined,
    readonly ctx: Ctx | undefined,
    readonly leaf: Leaf | undefined,
    readonly resourceType?: string,
  ) {}
}

const INT = new Set(["integer", "positiveInt", "unsignedInt"]);
const STR_NUM = new Set(["decimal"]);

function checkPrimitive(type: string, v: unknown, where: string): void {
  const ok = type === "boolean"
    ? typeof v === "boolean"
    : INT.has(type)
    ? typeof v === "number" && Number.isInteger(v)
    : type === "integer64"
    ? (typeof v === "string" && /^-?\d+$/.test(v)) ||
      (typeof v === "number" && Number.isInteger(v))
    : STR_NUM.has(type)
    ? typeof v === "number"
    : typeof v === "string";
  if (!ok) {
    throw new FhirError(
      "fc-fhir-value-type",
      `${where}: ${JSON.stringify(v)} is not a valid ${type}`,
    );
  }
}

function prune(v: unknown, keepNulls = false): unknown {
  if (Array.isArray(v)) {
    const a = v.map((x) => prune(x)).map((x) => x === undefined && keepNulls ? null : x);
    const kept = keepNulls ? a : a.filter((x) => x !== undefined);
    while (keepNulls && kept.length && kept[kept.length - 1] === null) kept.pop();
    return kept.length ? kept : undefined;
  }
  if (v && typeof v === "object") {
    const o: Obj = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x, k.startsWith("_"));
      if (p !== undefined) o[k] = p;
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v === null ? undefined : v;
}

function getAll(v: unknown, path: string[]): unknown[] {
  let cur: unknown[] = [v];
  for (const p of path) {
    const next: unknown[] = [];
    for (const c of cur) {
      if (c && typeof c === "object") {
        const x = (c as Obj)[p];
        if (Array.isArray(x)) next.push(...x);
        else if (x !== undefined) next.push(x);
      }
    }
    cur = next;
  }
  return cur;
}

export class Builder implements FhirBuilder {
  private recs: Rec[] = [];
  private counters = new Map<string, number>();
  private readonly strategy: NonNullable<FhirBuilderOptions["idStrategy"]>;
  private readonly seed: string;

  constructor(private tables: Tables, opts: FhirBuilderOptions = {}) {
    if (opts.fhirVersion && !["R4", "R4B", "R5"].includes(opts.fhirVersion)) {
      throw new FhirError(
        "fc-fhir-version",
        `unsupported FHIR version ${String(opts.fhirVersion)}`,
      );
    }
    this.strategy = opts.idStrategy ?? "deterministic";
    this.seed = opts.idSeed ?? "fhirconnect-ts";
  }

  create(resourceType: string, profile?: string): FhirNodeHandle {
    this.tables.table(resourceType); // loud if missing
    const n = this.counters.get(resourceType) ?? 0;
    this.counters.set(resourceType, n + 1);
    const det = uuidV5(`${this.seed}|${resourceType}|${profile ?? ""}|${n}`);
    const uuid = this.strategy === "uuid" ? crypto.randomUUID() : det;
    const obj: Obj = { resourceType };
    if (this.strategy !== "none") obj.id = uuid; // never '#'-prefixed (D13)
    if (profile) obj.meta = { profile: [profile] };
    const rec = { uuid, obj };
    this.recs.push(rec);
    return new Handle(
      rec,
      resourceType,
      obj,
      { type: resourceType, prefix: "" },
      undefined,
      resourceType,
    );
  }

  /** A choice element `x[x]` holds one type: refuse a second (effectiveDateTime + effectivePeriod). */
  private checkChoice(
    obj: Obj,
    ctx: { type: string; prefix: string },
    relPath: string,
    key: string,
    path: string,
  ): void {
    const base = relPath.slice(relPath.lastIndexOf(".") + 1, -3);
    for (const k of Object.keys(obj)) {
      if (k === key || !k.startsWith(base) || !/^[A-Z]/.test(k.slice(base.length))) continue;
      let other: { relPath: string } | undefined;
      try {
        other = this.tables.resolve(ctx.type, ctx.prefix, k);
      } catch {
        continue;
      }
      if (other?.relPath === relPath && obj[k] !== undefined) {
        throw new FhirError(
          "fc-fhir-choice-filled",
          `${base}[x] already holds ${k}; ${key} not written (path ${path})`,
        );
      }
    }
  }

  ensure(h: FhirNodeHandle, path: string, occurrence: number[] = []): FhirNodeHandle {
    return this.walk(h as Handle, path, [...occurrence]);
  }

  set(h: FhirNodeHandle, path: string, value: Json): void {
    const t = this.walk(h as Handle, path, []);
    this.assign(t, value, path);
  }

  link(from: FhirNodeHandle, path: string, to: FhirNodeHandle, occurrence: number[] = []): void {
    const t = this.walk(from as Handle, path, [...occurrence]);
    if (!t.obj || t.ctx?.type !== "Reference") {
      throw new FhirError("fc-fhir-link", `${path} is not a Reference element`);
    }
    t.obj.reference = `urn:uuid:${(to as Handle).rec.uuid}`;
  }

  resources(): FhirResource[] {
    return this.recs.map((r) => prune(r.obj) as FhirResource);
  }

  bundle(type: "collection" | "transaction" | "document" = "collection"): FhirBundle {
    return {
      resourceType: "Bundle",
      type,
      entry: this.recs.map((r) => {
        const resource = prune(r.obj) as FhirResource;
        const e: NonNullable<FhirBundle["entry"]>[number] = {
          fullUrl: `urn:uuid:${r.uuid}`,
          resource,
        };
        if (type === "transaction") e.request = { method: "POST", url: resource.resourceType };
        return e;
      }),
    };
  }

  // ---- internals

  private assign(t: Handle, value: Json, path: string): void {
    if (t.leaf) {
      checkPrimitive(t.leaf.type, value, path);
      if (t.leaf.repeating) {
        const arr = (t.leaf.container[t.leaf.key] ??= []) as unknown[];
        arr[t.leaf.idx] = value;
      } else t.leaf.container[t.leaf.key] = value;
      return;
    }
    if (!t.obj || value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new FhirError("fc-fhir-value-type", `${path}: expected an object value`);
    }
    Object.assign(t.obj, structuredClone(value));
  }

  private walk(h: Handle, path: string, occ: number[]): Handle {
    const segs = parsePath(path);
    if (segs.length === 0) return h; // same node (keeps primitive leaf handles)
    if (h.leaf) throw new FhirError("fc-fhir-path", `cannot navigate below a primitive: ${path}`);
    let obj = h.obj!;
    let ctx = h.ctx!;
    let leaf: Leaf | undefined;
    let full = h.path;
    for (let i = 0; i < segs.length; i++) {
      if (leaf) throw new FhirError("fc-fhir-path", `cannot navigate below a primitive: ${path}`);
      const s: Seg = segs[i];
      if (s.k === "parent") {
        throw new FhirError(
          "fc-fhir-path",
          `'^' is resolved by the engine, not the builder: ${path}`,
        );
      }
      if (s.k === "first" || s.k === "type" || s.k === "where") {
        throw new FhirError("fc-fhir-path", `'${s.k}' without a preceding element in ${path}`);
      }
      let name: string, index: number | undefined, extUrl: string | undefined;
      if (s.k === "ext") {
        name = "extension";
        extUrl = s.url;
      } else {
        name = s.name;
        index = s.index;
      }
      if (i === 0 && ctx.prefix === "" && name === ctx.type && h.resourceType) continue;
      let want: string | undefined;
      let asserts: Assertion[] | undefined = extUrl !== undefined
        ? [{ path: "url", value: extUrl }]
        : undefined;
      // filters after the element, in any order: `.ofType(T)`, `.where(...)`, `.first()`
      for (let next = segs[i + 1]; next; next = segs[i + 1]) {
        if (next.k === "type" && want === undefined) want = next.type;
        else if (next.k === "where") asserts = [...(asserts ?? []), ...next.assertions];
        else if (next.k === "first" && index === undefined) index = 0;
        else break;
        i++;
      }
      // `_name`: the Element holding id/extension of primitive `name` (JSON primitive extensions)
      const primExt = name.startsWith("_");
      const r0 = this.tables.resolve(ctx.type, ctx.prefix, primExt ? name.slice(1) : name, want);
      if (primExt && r0 && !isPrimitive(r0.type, this.tables.version)) {
        throw new FhirError("fc-fhir-path", `${name} is only valid on primitive elements: ${path}`);
      }
      const r = primExt && r0 ? { ...r0, key: `_${r0.key}`, type: "Element" } : r0;
      if (!r) {
        throw new FhirError(
          "fc-fhir-unknown-element",
          `${ctx.type}.${ctx.prefix ? ctx.prefix + "." : ""}${name} (path ${path})`,
        );
      }
      if (r.relPath.endsWith("[x]")) this.checkChoice(obj, ctx, r.relPath, r.key, path);
      full += `.${r.key}`;
      if (isPrimitive(r.type, this.tables.version)) {
        const nextSeg = segs[i + 1];
        const wantsPrimitiveExtension = nextSeg &&
          (nextSeg.k === "ext" || (nextSeg.k === "name" && nextSeg.name === "extension"));
        if (wantsPrimitiveExtension) {
          const wrapKey = `_${r.key}`;
          full += `.${wrapKey}`;
          if (r.repeating) {
            const idx = index ?? occ.shift() ?? 0;
            const arr = (obj[wrapKey] ??= []) as (Obj | null)[];
            while (arr.length <= idx) arr.push(null);
            obj = (arr[idx] ??= {}) as Obj;
          } else {
            obj = (obj[wrapKey] ??= {}) as Obj;
          }
          ctx = { type: "Element", prefix: "" };
          continue;
        }
        if (asserts) throw new FhirError("fc-fhir-path", `where() on primitive ${r.key}: ${path}`);
        if (!r.repeating && index !== undefined) {
          throw new FhirError(
            "fc-fhir-cardinality",
            `${full} is not repeating (index [${index}] in ${path})`,
          );
        }
        const idx = r.repeating ? (index ?? occ.shift() ?? 0) : 0;
        if (r.repeating) this.checkIdx(obj[r.key] as unknown[] | undefined, idx, path);
        leaf = { container: obj, key: r.key, type: r.type, repeating: r.repeating, idx };
        continue;
      }
      if (r.type === "Resource" || r.type === "DomainResource") {
        throw new FhirError(
          "fc-fhir-path-unsupported",
          `nested resource element ${r.key}: add .ofType(ResourceType), e.g. contained.ofType(Patient)`,
        );
      }
      let el: Obj;
      if (r.repeating) {
        const arr = (obj[r.key] ??= []) as Obj[];
        if (asserts) {
          const matches = arr.filter((e) => this.matches(e, asserts!));
          const want_i = index ?? occ.shift() ?? 0;
          if (want_i < matches.length) el = matches[want_i];
          else if (want_i === matches.length) {
            el = {};
            arr.push(el);
          } else {throw new FhirError(
              "fc-fhir-occurrence",
              `occurrence ${want_i} > ${matches.length} for ${full}`,
            );}
          const nctx = this.nextCtx(ctx, r);
          for (const a of asserts) {
            if (this.matches(el, [a])) continue;
            const t = this.walk(new Handle(h.rec, full, el, nctx, undefined), a.path, []);
            this.assign(t, a.value as Json, a.path);
          }
          if (isResourceType(r.type, this.tables.version)) el.resourceType ??= r.type;
          obj = el;
          ctx = nctx;
          continue;
        }
        const idx = index ?? occ.shift() ?? 0;
        if (primExt) { while (arr.length < idx) arr.push(null as unknown as Obj); // keep positions
         } else this.checkIdx(arr, idx, path);
        el = (arr[idx] ??= {}) as Obj;
      } else {
        if (index !== undefined) {
          throw new FhirError(
            "fc-fhir-cardinality",
            `${full} is not repeating (index [${index}] in ${path})`,
          );
        }
        el = (obj[r.key] ??= {}) as Obj;
        // where() on a single element: a filter on one item; writing through it sets what it asserts
        if (asserts) {
          const nctx = this.nextCtx(ctx, r);
          for (const a of asserts) {
            if (this.matches(el, [a])) continue;
            const t = this.walk(new Handle(h.rec, full, el, nctx, undefined), a.path, []);
            this.assign(t, a.value as Json, a.path);
          }
        }
      }
      if (isResourceType(r.type, this.tables.version)) el.resourceType ??= r.type;
      ctx = this.nextCtx(ctx, r);
      obj = el;
    }
    return new Handle(
      h.rec,
      full,
      leaf ? undefined : obj,
      leaf ? undefined : ctx,
      leaf,
      h.resourceType,
    );
  }

  private nextCtx(ctx: Ctx, r: { type: string; relPath: string; contentRef?: string }): Ctx {
    if (r.contentRef) return { type: ctx.type, prefix: r.contentRef };
    if (r.type === "BackboneElement" || r.type === "Element") {
      return { type: ctx.type, prefix: r.relPath };
    }
    return { type: r.type, prefix: "" };
  }

  private checkIdx(arr: unknown[] | undefined, idx: number, path: string) {
    if (idx > (arr?.length ?? 0)) {
      throw new FhirError(
        "fc-fhir-occurrence",
        `occurrence ${idx} skips items (have ${arr?.length ?? 0}) in ${path}`,
      );
    }
  }

  private matches(e: Obj, asserts: { path: string; value: unknown }[]): boolean {
    return asserts.every((a) => getAll(e, a.path.split(".")).some((v) => v === a.value));
  }
}
