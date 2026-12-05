/**
 * OPT (ADL 1.4 operational template XML) -> `OpenEhrTemplateIndex`.
 *
 * The index is built from ehrtslib's parsed OPT definition tree (`parser.parseOptXml`), not from
 * the web template: the web template drops the intermediate nodes (`data[at0001]`, `events[...]`)
 * that FHIRconnect archetype paths address.
 *
 * Path form: `/` is the COMPOSITION; a child is `/attribute[predicate]` where the predicate is the
 * archetype id for an archetype root, the `atNNNN` code for a node inside an archetype, and
 * `atNNNN and name/value='X'` where the template constrains the node name to exactly one value.
 * Objects without a node id (data values, CODE_PHRASE, ...) have no predicate.
 */
import { parser } from "ehrtslib";
import type { ArchetypePath, OpenEhrTemplateIndex, TemplateNode } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** ehrtslib wraps some primitives (`{ value }`, `{ _value: { value } }`); unwrap to the primitive. */
function prim(x: Any): Any {
  let v = x;
  while (v !== null && typeof v === "object" && !Array.isArray(v)) {
    if ("value" in v) v = v.value;
    else if ("_value" in v) v = v._value;
    else break;
  }
  return v;
}

function interval(i: Any): { min: number; max: number | null } {
  if (!i) return { min: 0, max: null };
  const lowerUnbounded = prim(i._lower_unbounded) === true;
  const upperUnbounded = prim(i._upper_unbounded) === true;
  const lo = prim(i.lower);
  const up = prim(i.upper);
  return {
    min: lowerUnbounded || lo === undefined ? 0 : Number(lo),
    max: upperUnbounded || up === undefined ? null : Number(up),
  };
}

export function splitSegments(path: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of path) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[") depth++;
    else if (ch === "]") depth--;
    else if (ch === "/" && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export interface Seg {
  attr: string;
  /** Text between the brackets, if any. */
  pred?: string;
}

export function parseSegment(s: string): Seg {
  const i = s.indexOf("[");
  if (i < 0) return { attr: s };
  if (!s.endsWith("]")) throw new Error(`Malformed archetype path segment: ${s}`);
  return { attr: s.slice(0, i), pred: s.slice(i + 1, -1) };
}

/** Node id (or archetype id) part of a predicate: `at0001 and name/value='X'` -> `at0001`. */
export function predicateId(pred: string): string {
  const m = /^\s*([^\s,\]]+)/.exec(pred);
  return m ? m[1] : pred;
}

function segmentMatches(pattern: Seg, node: Seg): boolean {
  if (pattern.attr !== node.attr) return false;
  if (pattern.pred === undefined) return true;
  if (node.pred === undefined) return false;
  if (pattern.pred === node.pred) return true;
  // `[at0001]` also denotes the name-constrained variants `[at0001 and name/value='X']`
  return !/\sand\s/.test(pattern.pred) && predicateId(node.pred) === pattern.pred.trim();
}

class Index implements OpenEhrTemplateIndex {
  readonly #segs = new Map<ArchetypePath, Seg[]>();
  readonly #cache = new Map<string, TemplateNode[]>();
  constructor(
    readonly templateId: string,
    readonly nodes: ReadonlyMap<ArchetypePath, TemplateNode>,
  ) {
    for (const p of nodes.keys()) this.#segs.set(p, splitSegments(p).map(parseSegment));
  }

  resolve(path: ArchetypePath): TemplateNode[] {
    const hit = this.nodes.get(path);
    if (hit) return [hit];
    const cached = this.#cache.get(path);
    if (cached) return cached;
    const relative = !path.startsWith("/") || path.startsWith("//");
    const pattern = splitSegments(path).map(parseSegment);
    const out: TemplateNode[] = [];
    for (const [p, node] of this.nodes) {
      const segs = this.#segs.get(p)!;
      if (relative) {
        if (segs.length < pattern.length) continue;
        const off = segs.length - pattern.length;
        if (pattern.every((s, i) => segmentMatches(s, segs[off + i]))) out.push(node);
      } else if (
        segs.length === pattern.length && pattern.every((s, i) => segmentMatches(s, segs[i]))
      ) out.push(node);
    }
    this.#cache.set(path, out);
    return out;
  }
}

interface Scope {
  /** node id -> text, from the enclosing archetype root's term definitions. */
  terms: Record<string, { text?: string }>;
}

function merge(a: TemplateNode, b: TemplateNode): TemplateNode {
  const types = new Set<string>([...(a.valueTypes ?? [a.rmType]), ...(b.valueTypes ?? [b.rmType])]);
  return {
    ...a,
    occurrences: {
      min: Math.min(a.occurrences.min, b.occurrences.min),
      max: a.occurrences.max === null || b.occurrences.max === null
        ? null
        : Math.max(a.occurrences.max, b.occurrences.max),
    },
    valueTypes: types.size > 1 ? [...types] : undefined,
    valueSet: a.valueSet ?? b.valueSet,
  };
}

/** Exactly-one name constraint (`name/value = 'X'`) of a node, if the template has one. */
function constrainedName(obj: Any): string | undefined {
  for (const a of obj.attributes ?? []) {
    if (prim(a._rm_attribute_name) !== "name") continue;
    for (const c of a.children ?? []) {
      for (const va of c.attributes ?? []) {
        if (prim(va._rm_attribute_name) !== "value") continue;
        for (const pc of va.children ?? []) {
          const list = pc.item?.list;
          if (Array.isArray(list) && list.length === 1) return String(prim(list[0]));
        }
      }
    }
  }
  return undefined;
}

function valueSetOf(obj: Any): TemplateNode["valueSet"] {
  const kind = obj.constructor.name;
  if (kind === "C_TERMINOLOGY_CODE") {
    const codes = (obj.code_list ?? []).map((c: Any) => String(prim(c)));
    const terminology = prim(obj.terminology_id);
    if (codes.length && terminology) return { terminology: String(terminology), codes };
  } else if (kind === "C_ORDINAL") {
    const codes: string[] = [];
    let terminology = "local";
    for (const item of obj.list ?? []) {
      const sym = item.symbol;
      codes.push(String(prim(sym._code_string ?? sym.code_string)));
      terminology = String(prim(sym.terminology_id) ?? terminology);
    }
    if (codes.length) return { terminology, codes };
  }
  return undefined;
}

const OBJECT_KINDS = new Set([
  "C_ARCHETYPE_ROOT",
  "C_COMPLEX_OBJECT",
  "C_TERMINOLOGY_CODE",
  "C_QUANTITY",
  "C_ORDINAL",
  "ARCHETYPE_SLOT",
]);

function walk(
  obj: Any,
  path: string,
  scope: Scope,
  nodes: Map<ArchetypePath, TemplateNode>,
): void {
  for (const attr of obj.attributes ?? []) {
    const attrName = String(prim(attr._rm_attribute_name));
    for (const child of attr.children ?? []) {
      const kind: string = child.constructor.name;
      if (kind === "C_PRIMITIVE_OBJECT") continue; // leaf constraint inside a DV_*; not a node
      if (!OBJECT_KINDS.has(kind)) {
        throw new Error(`Unsupported OPT constraint class ${kind} at ${path}/${attrName}`);
      }
      const rmType = String(prim(child._rm_type_name));
      const isRoot = kind === "C_ARCHETYPE_ROOT";
      const rawId = isRoot
        ? String(prim(child._archetype_ref))
        : child._node_id !== undefined
        ? String(prim(child._node_id))
        : undefined;
      const nodeId = rawId && rawId !== "undefined" ? rawId : undefined;
      let childScope = scope;
      if (isRoot) childScope = { terms: child.opt_component_term_definitions ?? {} };
      const fixedName = nodeId ? constrainedName(child) : undefined;
      const pred = nodeId === undefined
        ? ""
        : `[${nodeId}${fixedName !== undefined ? ` and name/value='${fixedName}'` : ""}]`;
      const childPath = `${path}/${attrName}${pred}`;
      const termId = isRoot ? "at0000" : nodeId;
      const node: TemplateNode = {
        path: childPath,
        rmType,
        ...(nodeId ? { nodeId } : {}),
        ...((fixedName ?? (termId ? childScope.terms[termId]?.text : undefined)) !== undefined
          ? { name: fixedName ?? childScope.terms[termId!]?.text }
          : {}),
        occurrences: interval(child.occurrences),
        ...(valueSetOf(child) ? { valueSet: valueSetOf(child) } : {}),
      };
      const prev = nodes.get(childPath);
      nodes.set(childPath, prev ? merge(prev, node) : node);
      walk(child, childPath, childScope, nodes);
    }
  }
}

/** Build the template index from OPT 1.4 XML. Throws on anything it cannot index. */
export function indexOptXml(xml: string): OpenEhrTemplateIndex {
  const { operationalTemplate } = parser.parseOptXml(xml) as Any;
  const def = operationalTemplate.definition;
  const templateId = String(prim(operationalTemplate.archetype_id));
  if (!templateId || templateId === "undefined") throw new Error("OPT has no template id");
  const nodes = new Map<ArchetypePath, TemplateNode>();
  const rootId = String(prim(def._archetype_ref));
  nodes.set("/", {
    path: "/",
    rmType: String(prim(def._rm_type_name)),
    nodeId: rootId,
    name: def.opt_component_term_definitions?.at0000?.text,
    occurrences: interval(def.occurrences),
  });
  walk(def, "", { terms: def.opt_component_term_definitions ?? {} }, nodes);
  // A coded data value carries the value set of its `defining_code` constraint.
  for (const [path, node] of nodes) {
    if (!path.endsWith("/defining_code") || !node.valueSet) continue;
    const parent = nodes.get(path.slice(0, -"/defining_code".length));
    if (parent && !parent.valueSet) nodes.set(parent.path, { ...parent, valueSet: node.valueSet });
  }
  return new Index(templateId, nodes);
}
