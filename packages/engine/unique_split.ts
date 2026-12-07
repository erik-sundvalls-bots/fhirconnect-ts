/**
 * Spec HierarchyMappings `unique` grouping: items that differ on any named relative path get
 * their own group; a missing value is compatible with any concrete value (null-tolerant merge),
 * matching the openFHIR oracle on the public corpus (multi-dosage MedicationStatements).
 */
type Obj = Record<string, unknown>;

/** One path segment: `items[at0132]`, `items[openEHR-EHR-CLUSTER.medication.v2]`, or `route`. */
function step(cur: unknown, seg: string): unknown {
  if (cur === null || cur === undefined) return undefined;
  const m = /^([^\[\]]+)(?:\[([^\]]+)\])?$/.exec(seg);
  if (!m) return undefined;
  const [, name, pred] = m;
  const next: unknown = Array.isArray(cur)
    ? cur
    : (typeof cur === "object" ? (cur as Obj)[name] : undefined);
  if (!pred) {
    if (Array.isArray(next)) return next[0];
    return next;
  }
  const list = Array.isArray(next) ? next : Array.isArray(cur) ? cur : next != null ? [next] : [];
  const hit = list.find((x) => {
    if (!x || typeof x !== "object") return false;
    const o = x as Obj;
    const id = String(o.archetype_node_id ?? "");
    if (id === pred || id.endsWith(pred) || id.includes(pred)) return true;
    const nm = (o.name as Obj | undefined)?.value;
    return typeof nm === "string" && nm === pred;
  });
  return hit;
}

function asScalar(cur: unknown): string | undefined {
  if (cur === null || cur === undefined) return undefined;
  if (typeof cur !== "object") return String(cur);
  const o = cur as Obj;
  // ELEMENT → its DV_* value
  if (o.archetype_node_id !== undefined && o.value !== undefined) return asScalar(o.value);
  if (typeof o.code_string === "string") return o.code_string;
  const def = o.defining_code as Obj | undefined;
  if (def && typeof def.code_string === "string") return def.code_string;
  if (typeof o.value === "string" || typeof o.value === "number") return String(o.value);
  if (Array.isArray(o.coding) && o.coding[0] && typeof o.coding[0] === "object") {
    const c = o.coding[0] as Obj;
    if (c.code != null) return String(c.code);
  }
  if (typeof o.code === "string") return o.code;
  if (typeof o.text === "string") return o.text;
  return JSON.stringify(o);
}

/** Split a relative path on `/` and `.` that are outside `[…]` (archetype ids keep their dots). */
function pathSegs(rel: string): string[] {
  const out: string[] = [];
  let buf = "";
  let depth = 0;
  for (const ch of rel) {
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    if ((ch === "/" || ch === ".") && depth === 0) {
      if (buf) out.push(buf);
      buf = "";
    } else buf += ch;
  }
  if (buf) out.push(buf);
  return out;
}

/** Scalar (or JSON) at a relative FHIR or openEHR path; `undefined` if missing. */
export function valueAt(root: unknown, rel: string): string | undefined {
  let cur: unknown = root;
  for (const seg of pathSegs(rel)) cur = step(cur, seg);
  return asScalar(cur);
}

export function uniqueKey(root: unknown, paths: readonly string[]): (string | undefined)[] {
  return paths.map((p) => valueAt(root, p));
}

function compatible(a: (string | undefined)[], b: (string | undefined)[]): boolean {
  return a.length === b.length &&
    a.every((x, i) => x === undefined || b[i] === undefined || x === b[i]);
}

function mergeKey(
  a: (string | undefined)[],
  b: (string | undefined)[],
): (string | undefined)[] {
  return a.map((x, i) => x ?? b[i]);
}

/** Partition `items` into unique groups; order of first appearance is preserved. */
export function groupByUnique<T>(
  items: readonly T[],
  keyOf: (item: T) => (string | undefined)[],
): T[][] {
  const groups: { key: (string | undefined)[]; items: T[] }[] = [];
  for (const item of items) {
    const key = keyOf(item);
    const hit = groups.find((g) => compatible(g.key, key));
    if (hit) {
      hit.key = mergeKey(hit.key, key);
      hit.items.push(item);
    } else {
      groups.push({ key: [...key], items: [item] });
    }
  }
  return groups.map((g) => g.items);
}

/**
 * FHIR `with` path of a hierarchy block → the array under the resource that is iterated
 * (`$resource.dosage` → `dosage`), or `undefined` when the whole resource is the unit.
 */
export function fhirWithTail(
  fhirWith: string | undefined,
  resourceType: string,
): string | undefined {
  if (!fhirWith || fhirWith === "$resource") return undefined;
  const m = /^\$(?:resource|fhirRoot)(?:\.(.*))?$/.exec(fhirWith);
  if (m) return m[1] || undefined;
  if (fhirWith.startsWith(`${resourceType}.`)) return fhirWith.slice(resourceType.length + 1);
  return fhirWith;
}

/** Shallow-clone a FHIR resource, replacing one array field with `slice`. */
export function withArraySlice(resource: Obj, arrayPath: string, slice: unknown[]): Obj {
  const segs = arrayPath.split(".").filter(Boolean);
  if (segs.length === 0) return resource;
  const out: Obj = { ...resource };
  let cur: Obj = out;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = cur[segs[i]];
    const copy = next && typeof next === "object" && !Array.isArray(next)
      ? { ...(next as Obj) }
      : {};
    cur[segs[i]] = copy;
    cur = copy;
  }
  cur[segs[segs.length - 1]] = slice;
  return out;
}
