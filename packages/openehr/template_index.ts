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
import { parser, serialization } from "ehrtslib";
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
  return parsePredicate(pred).id ?? pred;
}

/**
 * Predicate of a path segment: `at0001`, `at0001 and name/value='X'`, or the openFHIR shorthand
 * `at0001, 'X'` / `CLUSTER.x.v1, "X"`.
 */
export function parsePredicate(pred: string): { id?: string; name?: string } {
  const m = /^\s*([^\s,]+)\s*(?:(?:\band\s+name\/value\s*=\s*|,\s*)(?:'([^']*)'|"([^"]*)"))?\s*$/
    .exec(pred);
  if (!m) throw new Error(`Unsupported path predicate [${pred}]`);
  return { id: m[1], name: m[2] ?? m[3] };
}

export function segmentMatches(pattern: Seg, node: Seg): boolean {
  if (pattern.attr !== node.attr) return false;
  if (pattern.pred === undefined) return true;
  const p = parsePredicate(pattern.pred);
  const n = node.pred === undefined ? {} : parsePredicate(node.pred);
  if (p.id && n.id && p.id !== n.id) return false;
  if (p.id && !n.id && node.pred !== undefined) return false;
  // A name in the pattern is a runtime filter when the template does not constrain the name.
  // When the template does constrain it, the names must match.
  if (p.name && n.name && p.name !== n.name) return false;
  if (p.id && !n.id && node.pred === undefined) return true; // unconstrained node, id-only path
  if (p.id && (n.id === p.id || node.pred === undefined)) return true;
  return pattern.pred === node.pred;
}

/** One step of a path. `descendant` is true for a `//` axis (`a//b` → b is a descendant of a). */
export interface AxisSeg {
  descendant: boolean;
  seg: Seg;
}

/** Split a path into axis steps, preserving `//`. Leading `//` is an absolute descendant from the root. */
export function splitAxes(path: string): AxisSeg[] {
  const raw = splitSegmentsKeepEmpty(path);
  const out: AxisSeg[] = [];
  let descendant = path.startsWith("//");
  for (const s of raw) {
    if (s === "") {
      descendant = true;
      continue;
    }
    out.push({ descendant, seg: parseSegment(s) });
    descendant = false;
  }
  return out;
}

function splitSegmentsKeepEmpty(path: string): string[] {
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
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  // "/a/b" → ["", "a", "b"]; we drop a single leading empty (the root slash) but keep "//" empties after that
  if (out[0] === "" && path.startsWith("/") && !path.startsWith("//")) out.shift();
  else if (out[0] === "" && path.startsWith("//")) out.shift(); // leading // is recorded via path.startsWith
  return out;
}

/**
 * Does `nodePath` denote the same node as `pattern`?
 * `axis`: `child` (default, openEHR path semantics: `/` is a child, `//` a descendant);
 * `descendant` (openFHIR: every segment is a shallowest-descendant match, D36).
 */
export function pathMatches(
  pattern: string,
  nodePath: string,
  axis: "child" | "descendant" = "child",
): boolean {
  return matchParsed(
    splitAxes(pattern),
    !pattern.startsWith("/"),
    splitSegments(nodePath).map(parseSegment),
    axis,
  );
}

/** `pathMatches` on pre-parsed segments (the index parses each node path once). */
function matchParsed(
  pat: AxisSeg[],
  relative: boolean,
  node: Seg[],
  axis: "child" | "descendant",
): boolean {
  let i = 0;
  for (const step of pat) {
    const desc = axis === "descendant" || step.descendant;
    // a descendant step, or the first step of a relative path, may start anywhere
    if (desc || (relative && i === 0)) {
      let found = -1;
      for (let j = desc && !relative ? i : 0; j < node.length; j++) {
        if (segmentMatches(step.seg, node[j])) {
          found = j;
          break;
        }
      }
      if (found < 0) return false;
      i = found + 1;
    } else {
      if (i >= node.length || !segmentMatches(step.seg, node[i])) return false;
      i++;
    }
  }
  return i === node.length;
}

/** The parsed OPT behind each index; the FLAT adapter derives its Web Template from it. */
const optOf = new WeakMap<OpenEhrTemplateIndex, Any>();
/** Web Template JSON passed directly to `indexWebTemplate`. */
const wtOf = new WeakMap<OpenEhrTemplateIndex, Any>();
/** Explicit default language from a Web Template when `original_language` is absent. */
const langOf = new WeakMap<OpenEhrTemplateIndex, string>();

/** The OPT's original language code (`de`, `en`, …), or `undefined` for a hand-made index. */
export function templateLanguageOf(index: OpenEhrTemplateIndex): string | undefined {
  const explicit = langOf.get(index);
  if (explicit && /^[a-z]{2,3}(-[A-Za-z]{2,})?$/.test(explicit)) return explicit;
  const l = optOf.get(index)?.original_language;
  const s = l === undefined || l === null ? "" : String(prim(l));
  return /^[a-z]{2,3}(-[A-Za-z]{2,})?$/.test(s) ? s : undefined;
}

/** The parsed ehrtslib OPT an index was built from, or `undefined` for a hand-made index. */
export function parsedOptOf(index: OpenEhrTemplateIndex): Any {
  return optOf.get(index);
}

/** The Web Template a `{ webTemplate }` index was built from, if any. */
export function directWebTemplateOf(index: OpenEhrTemplateIndex): Any {
  return wtOf.get(index);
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

  resolve(path: ArchetypePath, axis: "child" | "descendant" = "child"): TemplateNode[] {
    const cacheKey = axis + ":" + path;
    const hit = axis === "child" ? this.nodes.get(path) : undefined;
    if (hit) return [hit];
    const cached = this.#cache.get(cacheKey);
    if (cached) return cached;
    const out: TemplateNode[] = [];
    const pat = splitAxes(path);
    const relative = !path.startsWith("/");
    for (const [p, node] of this.nodes) {
      if (matchParsed(pat, relative, this.#segs.get(p)!, axis)) out.push(node);
    }
    this.#cache.set(cacheKey, out);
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
    referenceSet: a.referenceSet ?? b.referenceSet,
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

function typeName(obj: Any): string {
  return serialization.openEhrTypeName(obj) ?? obj?.constructor?.name ?? "";
}

/**
 * An external value set reference (`C_CODE_REFERENCE.referenceSetUri`) arrives from ehrtslib as a
 * `C_TERMINOLOGY_CODE` whose `terminology_id` is the URI and which lists no codes.
 */
function referenceSetOf(obj: Any): string | undefined {
  if (typeName(obj) !== "C_TERMINOLOGY_CODE" || (obj.code_list ?? []).length) {
    return undefined;
  }
  const uri = prim(obj.terminology_id);
  return uri ? String(uri) : undefined;
}

function valueSetOf(obj: Any): TemplateNode["valueSet"] {
  const kind = typeName(obj);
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
      const kind: string = typeName(child);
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
      // an archetype root is named by its own node_id term (at0000.1 in a specialisation)
      const termId = isRoot ? rootTermId(child) : nodeId;
      const node: TemplateNode = {
        path: childPath,
        rmType,
        ...(nodeId ? { nodeId } : {}),
        ...((fixedName ?? (termId ? childScope.terms[termId]?.text : undefined)) !== undefined
          ? { name: fixedName ?? childScope.terms[termId!]?.text }
          : {}),
        occurrences: interval(child.occurrences),
        ...(valueSetOf(child) ? { valueSet: valueSetOf(child) } : {}),
        ...(referenceSetOf(child) ? { referenceSet: referenceSetOf(child) } : {}),
      };
      const prev = nodes.get(childPath);
      nodes.set(childPath, prev ? merge(prev, node) : node);
      walk(child, childPath, childScope, nodes);
    }
  }
}

/** Term id naming an archetype root: its `node_id` (at0000, at0000.1, …), else at0000. */
function rootTermId(obj: Any): string {
  const id = obj._node_id !== undefined ? String(prim(obj._node_id)) : "";
  return /^at0000(\.\d+)*$/.test(id) && obj.opt_component_term_definitions?.[id] ? id : "at0000";
}

function buildTemplateNodes(
  operationalTemplate: Any,
  fallbackId?: string,
): { templateId: string; nodes: Map<ArchetypePath, TemplateNode> } {
  const def = operationalTemplate.definition;
  const templateId = String(prim(operationalTemplate.archetype_id) ?? fallbackId ?? "");
  if (!templateId || templateId === "undefined") throw new Error("OPT has no template id");
  const nodes = new Map<ArchetypePath, TemplateNode>();
  const rootId = String(prim(def._archetype_ref));
  nodes.set("/", {
    path: "/",
    rmType: String(prim(def._rm_type_name)),
    nodeId: rootId,
    name: constrainedName(def) ??
      def.opt_component_term_definitions?.[rootTermId(def)]?.text ??
      def.opt_component_term_definitions?.at0000?.text,
    occurrences: interval(def.occurrences),
  });
  walk(def, "", { terms: def.opt_component_term_definitions ?? {} }, nodes);
  // A coded data value carries the value set of its `defining_code` constraint.
  for (const [path, node] of nodes) {
    if (!path.endsWith("/defining_code") || (!node.valueSet && !node.referenceSet)) continue;
    const parent = nodes.get(path.slice(0, -"/defining_code".length));
    if (parent && !parent.valueSet && !parent.referenceSet) {
      nodes.set(parent.path, {
        ...parent,
        ...(node.valueSet ? { valueSet: node.valueSet } : {}),
        ...(node.referenceSet ? { referenceSet: node.referenceSet } : {}),
      });
    }
  }
  return { templateId, nodes };
}

/** Build the template index from OPT 1.4 XML. Throws on anything it cannot index. */
export function indexOptXml(xml: string): OpenEhrTemplateIndex {
  const { operationalTemplate } = parser.parseOptXml(xml) as Any;
  const { templateId, nodes } = buildTemplateNodes(operationalTemplate);
  const index = new Index(templateId, nodes);
  optOf.set(index, operationalTemplate);
  return index;
}

/**
 * Build the template index directly from an openEHR Web Template JSON object (or JSON string, or
 * `{ webTemplate }` wrapper) without requiring OPT 1.4 XML.
 */
export function indexWebTemplate(input: string | Record<string, unknown>): OpenEhrTemplateIndex {
  const wt = serialization.parseWebTemplate(input as Any) as Any;
  const operationalTemplate = serialization.webTemplateToOpt(wt) as Any;
  const { templateId, nodes } = buildTemplateNodes(operationalTemplate, wt.templateId);

  const overlay = (wn: Any): void => {
    const aqlPath = typeof wn?.aqlPath === "string" ? wn.aqlPath : undefined;
    const wtName = typeof wn?.localizedName === "string" && wn.localizedName
      ? wn.localizedName
      : typeof wn?.name === "string" && wn.name
      ? wn.name
      : undefined;
    if (aqlPath) {
      if (wtName) {
        const cur = nodes.get(aqlPath);
        if (cur && !cur.name) nodes.set(aqlPath, { ...cur, name: wtName });
      }
      if (aqlPath !== "/" && Array.isArray(wn.inputs)) {
        const coded = wn.inputs.find((inp: Any) =>
          inp?.type === "CODED_TEXT" || inp?.suffix === "code"
        );
        if (coded) {
          const vs: TemplateNode["valueSet"] =
            Array.isArray(coded.list) && coded.list.length > 0 && coded.terminology
              ? {
                terminology: String(coded.terminology),
                codes: coded.list.map((c: Any) => String(c.value)),
              }
              : undefined;
          const refSet = !vs && typeof coded.terminology === "string" &&
              (coded.terminology.includes("/") || coded.terminology.includes(":"))
            ? coded.terminology
            : undefined;
          if (vs || refSet) {
            const valNode = nodes.get(`${aqlPath}/value`);
            const targets = valNode
              ? [`${aqlPath}/value`, `${aqlPath}/value/defining_code`]
              : [aqlPath, `${aqlPath}/defining_code`];
            for (const tp of targets) {
              const tn = nodes.get(tp);
              if (tn && !tn.valueSet && !tn.referenceSet) {
                nodes.set(tp, {
                  ...tn,
                  ...(vs ? { valueSet: vs } : {}),
                  ...(refSet ? { referenceSet: refSet } : {}),
                });
              }
            }
          }
        }
      }
    }
    for (const child of wn?.children ?? []) overlay(child);
  };
  overlay(wt.tree);

  const index = new Index(templateId, nodes);
  optOf.set(index, operationalTemplate);
  wtOf.set(index, wt);
  if (typeof wt.defaultLanguage === "string") langOf.set(index, wt.defaultLanguage);
  return index;
}
