/**
 * FLAT -> canonical JSON, an edge adapter: the engine's only internal model stays canonical JSON.
 *
 * A FLAT composition is a path -> value map (`ctx/language`, `bp/any_event:0/systolic|magnitude`).
 * It is expanded with ehrtslib's FLAT deserializer against the Web Template built from the OPT the
 * template index came from, then serialised to canonical JSON. `dialect` picks how FLAT keys are
 * named and read: `ehrtslib` (spec default) or `ehrbase` (the EHRbase SDK's naming, input and output
 * variants; docs/NOTES.md D16). Unknown or invalid keys throw, never skip.
 */
import { serialization } from "ehrtslib";
import { directWebTemplateOf, parsedOptOf } from "./template_index.ts";
import type { CanonicalJson, OpenEhrTemplateIndex } from "./types.ts";

export type FlatDialect = "ehrbase" | "ehrtslib";
export type FlatTreeRootId = "template" | "archetype" | "name";
export type FlatFlavor = "output" | "input";
export type FlatCdrProfile = "ehrbase" | "better" | "ferroehr";

export interface FlatOptions {
  dialect?: FlatDialect;
  treeRootId?: FlatTreeRootId;
  flavor?: FlatFlavor;
  cdrProfile?: FlatCdrProfile;
  locatableName?: "path" | "omit";
}

// deno-lint-ignore no-explicit-any
type Any = any;

const webTemplates = new WeakMap<object, Map<string, Any>>();

/**
 * True for a FLAT payload: a plain object, not canonical (`_type`, `archetype_node_id`), whose keys
 * are paths (`ctx/...`, `.../x|magnitude`, `name/...`).
 */
export function isFlat(input: unknown): boolean {
  if (typeof input === "string") {
    try {
      return isFlat(JSON.parse(input));
    } catch {
      return false;
    }
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  if (input.constructor !== Object) return false;
  const o = input as Record<string, unknown>;
  if ("_type" in o || "archetype_node_id" in o) return false;
  return Object.keys(o).some((k) => k.includes("/") || k.includes("|"));
}

function webTemplateOf(template: OpenEhrTemplateIndex, options: FlatOptions): Any {
  const dialect = options.dialect ?? "ehrtslib";
  const direct = template && directWebTemplateOf(template);
  if (
    direct && !options.treeRootId && !options.cdrProfile &&
    (options.dialect === undefined || options.dialect === "ehrtslib")
  ) {
    return direct;
  }
  const opt = template && parsedOptOf(template);
  if (!opt) {
    if (direct) return direct;
    throw new Error(
      "fc-flat-no-template: FLAT needs EngineOptions.template, built from an OPT (indexOptXml) or WebTemplate",
    );
  }
  const key = `${dialect}|${options.treeRootId ?? ""}|${options.cdrProfile ?? ""}`;
  let cache = webTemplates.get(template);
  if (!cache) {
    cache = new Map();
    webTemplates.set(template, cache);
  }
  let wt = cache.get(key);
  if (!wt) {
    wt = serialization.buildWebTemplate(opt, {
      dialect,
      ...(options.treeRootId ? { treeRootId: options.treeRootId } : {}),
      ...(options.cdrProfile ? { cdrProfile: options.cdrProfile } : {}),
    });
    cache.set(key, wt);
  }
  return wt;
}

/** Expand FLAT to canonical JSON. Throws `fc-flat-*` errors; ehrtslib's own errors pass through. */
export function flatToCanonical(
  input: string | Record<string, unknown>,
  template: OpenEhrTemplateIndex,
  options: FlatOptions = {},
): CanonicalJson {
  const dialect = options.dialect ?? "ehrtslib";
  const wt = webTemplateOf(template, { ...options, dialect });
  const flat = typeof input === "string" ? JSON.parse(input) : input;
  const rm = serialization.deserializeFromFlat(flat, wt, {
    dialect,
    ...(options.cdrProfile ? { cdrProfile: options.cdrProfile } : {}),
  });
  return JSON.parse(new serialization.JsonCanonicalSerializer().serialize(rm));
}

/**
 * Serialize an ehrtslib RM COMPOSITION (or canonical JSON of one) to FLAT. The Web Template is built
 * with the same options as the reader (`dialect`, `treeRootId`, `cdrProfile`, `flavor`, `locatableName`).
 * Throws `fc-flat-*` errors.
 */
export function compositionToFlat(
  composition: unknown,
  template: OpenEhrTemplateIndex,
  options: FlatOptions = {},
): Record<string, unknown> {
  const dialect = options.dialect ?? "ehrtslib";
  const wt = webTemplateOf(template, { ...options, dialect });
  let rm = composition;
  // canonical JSON has no methods; rehydrate so FlatSerializer walks RM attributes
  if (
    rm !== null && typeof rm === "object" && !Array.isArray(rm) &&
    rm.constructor === Object
  ) {
    rm = new serialization.JsonConfigurableDeserializer(
      serialization.CANONICAL_JSON_DESERIALIZE_CONFIG,
    ).deserialize(JSON.stringify(rm));
  }
  const serOpts: Record<string, unknown> = {};
  if (options.cdrProfile) serOpts.cdrProfile = options.cdrProfile;
  if (options.flavor) serOpts.flavor = options.flavor;
  if (options.locatableName) serOpts.locatableName = options.locatableName;
  const flat = serialization.serializeToFlat(
    rm,
    wt,
    Object.keys(serOpts).length ? serOpts as Any : undefined,
  );
  return typeof flat === "string" ? JSON.parse(flat) : flat as Record<string, unknown>;
}

interface WtNode {
  id: string;
  aqlPath?: string;
  rmType?: string;
  children?: WtNode[];
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Map RFC 6901 canonical JSON pointers into the corresponding generated FLAT keys of `flat`.
 * Used by `EngineOptions.trace` when `emitFlat` is enabled.
 */
export function mapCanonicalPointersToFlatKeys(
  canonicalJson: CanonicalJson,
  flat: Record<string, unknown>,
  template: OpenEhrTemplateIndex,
  options: FlatOptions = {},
): (pointer: string) => string[] {
  const dialect = options.dialect ?? "ehrtslib";
  const wt = webTemplateOf(template, { ...options, dialect });
  const root: WtNode | undefined = wt?.tree;
  const flatKeys = Object.keys(flat);
  if (!root || flatKeys.length === 0) return () => [];

  const exactKeys = new Set(flatKeys);
  const pipeBases = new Set<string>();
  const slashPrefixes = new Set<string>();
  const keysByBase = new Map<string, string[]>();

  for (const k of flatKeys) {
    const bar = k.indexOf("|");
    const base = bar >= 0 ? k.slice(0, bar) : k;
    pipeBases.add(base);
    let list = keysByBase.get(base);
    if (!list) {
      list = [];
      keysByBase.set(base, list);
    }
    list.push(k);
    const segs = base.split("/");
    let cur = "";
    for (const s of segs) {
      cur = cur ? `${cur}/${s}` : s;
      slashPrefixes.add(cur);
    }
  }

  const hasPrefix = (p: string) => slashPrefixes.has(p) || pipeBases.has(p) || exactKeys.has(p);

  const normAql = (p: string | undefined) => (!p || p === "/" ? "" : p.replace(/\/+$/, ""));
  const stripName = (p: string) => p.replace(/\s+and\s+name\/value=(?:'[^']*'|"[^"]*")/g, "");

  const wtByAql = new Map<string, WtNode[]>();
  const addWt = (key: string, n: WtNode) => {
    let arr = wtByAql.get(key);
    if (!arr) {
      arr = [];
      wtByAql.set(key, arr);
    }
    arr.push(n);
  };
  const indexWt = (n: WtNode) => {
    const aql = normAql(n.aqlPath);
    if (aql) {
      addWt(aql, n);
      const stripped = stripName(aql);
      if (stripped !== aql) addWt(stripped, n);
    }
    for (const ch of n.children ?? []) indexWt(ch);
  };
  indexWt(root);

  const pickWt = (
    parentPrefix: string,
    k: string,
    aql: string,
    obj: Record<string, unknown>,
  ): WtNode | undefined => {
    const aid = typeof obj.archetype_node_id === "string" ? obj.archetype_node_id : undefined;
    const name = isPlain(obj.name) && typeof obj.name.value === "string"
      ? obj.name.value
      : undefined;
    const rmType = typeof obj._type === "string" ? obj._type : undefined;
    const cands: WtNode[] = [];
    if (aid && name) {
      cands.push(...(wtByAql.get(`${aql}/${k}[${aid} and name/value='${name}']`) ?? []));
    }
    if (cands.length === 0 && aid) {
      cands.push(...(wtByAql.get(`${aql}/${k}[${aid}]`) ?? []));
    }
    if (cands.length === 0) {
      cands.push(...(wtByAql.get(`${aql}/${k}`) ?? []));
    }
    if (cands.length === 0) return undefined;
    const valid = cands.filter((c) =>
      hasPrefix(`${parentPrefix}/${c.id}`) || hasPrefix(`${parentPrefix}/${c.id}:0`)
    );
    const pool = valid.length ? valid : cands;
    if (rmType) {
      const exactType = pool.find((c) => c.rmType === rmType);
      if (exactType) return exactType;
    }
    return pool[0];
  };

  interface PtrInfo {
    flatPrefix: string;
    tail: (string | number)[];
  }
  const ptrMap = new Map<string, PtrInfo>();
  const escPtr = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

  const walkCanon = (
    node: unknown,
    canonPtr: string,
    aql: string,
    flatPrefix: string,
    tail: (string | number)[],
  ) => {
    ptrMap.set(canonPtr, { flatPrefix, tail });
    if (!isPlain(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (v === undefined || v === null) continue;
      const propPtr = `${canonPtr}/${escPtr(k)}`;
      if (Array.isArray(v)) {
        const occById = new Map<string, number>();
        for (let i = 0; i < v.length; i++) {
          const item = v[i];
          const itemPtr = `${propPtr}/${i}`;
          if (!isPlain(item)) {
            ptrMap.set(itemPtr, { flatPrefix, tail: [...tail, k, i] });
            continue;
          }
          const aid = typeof item.archetype_node_id === "string"
            ? item.archetype_node_id
            : undefined;
          const wn = pickWt(flatPrefix, k, aql, item);
          if (wn) {
            const occ = occById.get(wn.id) ?? 0;
            occById.set(wn.id, occ + 1);
            const withOcc = `${flatPrefix}/${wn.id}:${occ}`;
            const noOcc = `${flatPrefix}/${wn.id}`;
            const nextFlat = hasPrefix(withOcc)
              ? withOcc
              : occ === 0 && hasPrefix(noOcc)
              ? noOcc
              : withOcc;
            walkCanon(item, itemPtr, normAql(wn.aqlPath), nextFlat, []);
          } else {
            const nextAql = aid ? `${aql}/${k}[${aid}]` : `${aql}/${k}`;
            walkCanon(item, itemPtr, nextAql, flatPrefix, [...tail, k, i]);
          }
        }
      } else if (isPlain(v)) {
        const aid = typeof v.archetype_node_id === "string" ? v.archetype_node_id : undefined;
        const wn = pickWt(flatPrefix, k, aql, v);
        if (wn) {
          const nextFlat = `${flatPrefix}/${wn.id}`;
          walkCanon(v, propPtr, normAql(wn.aqlPath), nextFlat, []);
        } else {
          const nextAql = aid ? `${aql}/${k}[${aid}]` : `${aql}/${k}`;
          walkCanon(v, propPtr, nextAql, flatPrefix, [...tail, k]);
        }
      } else {
        ptrMap.set(propPtr, { flatPrefix, tail: [...tail, k] });
      }
    }
  };
  walkCanon(canonicalJson, "", "", root.id, []);

  const collectUnder = (prefix: string): string[] => {
    const out: string[] = [];
    const direct = keysByBase.get(prefix);
    if (direct) out.push(...direct);
    const sub = `${prefix}/`;
    for (const k of flatKeys) {
      if (k.startsWith(sub)) out.push(k);
    }
    return out;
  };

  return (pointer: string): string[] => {
    const out: string[] = [];
    const add = (k: string) => {
      if (exactKeys.has(k) && !out.includes(k)) out.push(k);
    };
    const addAll = (ks: string[]) => {
      for (const k of ks) add(k);
    };

    // input flavor ctx/* aliases
    if (pointer === "/context/start_time" || pointer.startsWith("/context/start_time/")) {
      add("ctx/time");
    } else if (pointer === "/context/setting" || pointer.startsWith("/context/setting/")) {
      add("ctx/setting");
    } else if (pointer === "/composer" || pointer.startsWith("/composer/")) {
      for (const ck of ["ctx/composer_name", "ctx/composer_id", "ctx/composer_self"]) add(ck);
    } else if (
      pointer === "/context/health_care_facility" ||
      pointer.startsWith("/context/health_care_facility/")
    ) {
      for (const k of flatKeys) {
        if (k.startsWith("ctx/health_care_facility")) add(k);
      }
    }

    const info = ptrMap.get(pointer);
    if (!info) return out;
    const { flatPrefix } = info;
    let tail = info.tail;
    if (tail.length === 0 || (tail.length === 1 && tail[0] === "value")) {
      addAll(keysByBase.get(flatPrefix) ?? []);
      return out;
    }
    if (tail[0] === "value" && tail.length > 1) {
      tail = tail.slice(1);
    }

    let cur = flatPrefix;
    for (let i = 0; i < tail.length; i++) {
      const seg = tail[i];
      const next = tail[i + 1];
      if (seg === "links" || seg === "other_participations") {
        const stem = seg === "links" ? "_link" : "_other_participation";
        if (typeof next === "number") {
          const withIdx = `${cur}/${stem}:${next}`;
          const noIdx = `${cur}/${stem}`;
          cur = hasPrefix(withIdx) ? withIdx : next === 0 && hasPrefix(noIdx) ? noIdx : withIdx;
          i++;
        } else {
          cur = `${cur}/${stem}`;
        }
        continue;
      }
      if (seg === "defining_code") {
        if (next === "code_string") add(`${cur}|code`);
        else if (next === "terminology_id") add(`${cur}|terminology`);
        else if (next === "preferred_term") add(`${cur}|preferred_term`);
        else {
          add(`${cur}|code`);
          add(`${cur}|terminology`);
          add(`${cur}|preferred_term`);
        }
        return out;
      }
      if (seg === "units") {
        add(`${cur}|unit`);
        add(`${cur}|units`);
        return out;
      }
      if (seg === "magnitude" || seg === "precision") {
        add(`${cur}|${seg}`);
        return out;
      }
      if (seg === "value" && i === tail.length - 1) {
        if (exactKeys.has(`${cur}|value`)) add(`${cur}|value`);
        else add(cur);
        return out;
      }
      if (seg === "function" && cur.includes("_other_participation")) {
        add(`${cur}|function`);
        return out;
      }
      if (seg === "performer" && cur.includes("_other_participation")) {
        for (const k of keysByBase.get(cur) ?? []) {
          if (!k.endsWith("|function")) add(k);
        }
        return out;
      }
      if (typeof seg === "number") {
        const withIdx = `${cur}:${seg}`;
        if (hasPrefix(withIdx)) cur = withIdx;
        continue;
      }
      const u = `${cur}/_${seg}`;
      const p = `${cur}/${seg}`;
      if (hasPrefix(u)) {
        cur = u;
      } else if (hasPrefix(p)) {
        cur = p;
      } else if (exactKeys.has(`${cur}|_${seg}`)) {
        add(`${cur}|_${seg}`);
        return out;
      } else if (exactKeys.has(`${cur}|${seg}`)) {
        add(`${cur}|${seg}`);
        return out;
      }
    }
    addAll(collectUnder(cur));
    return out;
  };
}
