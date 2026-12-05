/**
 * Read side of the openEHR path engine: select nodes of a canonical composition by FHIRconnect
 * path. Works on ehrtslib RM instances (a JSON string / plain canonical JSON is deserialised with
 * the strict canonical deserializer first).
 *
 * Path forms: `$archetype/...` (relative to the `from` node), `$composition/...` and
 * `$openehrRoot/...` (composition root), absolute `/content[...]/...`, and plain relative paths
 * (from `from`, else root). Segments are `attribute` or `attribute[predicate]`; the predicate is
 * `atNNNN`, an archetype id, or `atNNNN and name/value='X'` (also `atNNNN,'X'`). `..` goes to the
 * parent. `$reference` is not a path (it denotes resource initialisation) and is an error here.
 */
import { serialization } from "ehrtslib";
import { deserializeCanonical } from "./canonical.ts";
import { parsePredicate, splitAxes } from "./template_index.ts";
export { parsePredicate };
type Predicate = ReturnType<typeof parsePredicate>;
import type {
  ArchetypePath,
  CanonicalJson,
  OpenEhrSource,
  OpenEhrTemplateIndex,
  OpenEhrValue,
} from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

interface Located extends OpenEhrValue {
  /** Ancestors, outermost first (for `..`). */
  readonly parents: readonly Any[];
}

function matches(node: Any, p: Predicate | undefined): boolean {
  if (!p) return true;
  if (node === null || typeof node !== "object") return false;
  if (p.id !== undefined && node.archetype_node_id !== p.id) return false;
  if (p.name !== undefined && node.name?.value !== p.name) return false;
  return true;
}

export function rmTypeOf(v: unknown): string {
  if (v === null || v === undefined) return "Void";
  if (typeof v === "string") return "String";
  if (typeof v === "boolean") return "Boolean";
  if (typeof v === "number") return Number.isInteger(v) ? "Integer" : "Real";
  if (Array.isArray(v)) return "List";
  return serialization.TypeRegistry.getTypeNameFromInstance(v as object) ?? "Any";
}

export class CompositionSource implements OpenEhrSource {
  readonly root: Any;
  constructor(composition: unknown | CanonicalJson, readonly template: OpenEhrTemplateIndex) {
    const isInstance = typeof composition === "object" && composition !== null &&
      composition.constructor !== Object;
    this.root = isInstance
      ? composition
      : deserializeCanonical(composition as string | CanonicalJson);
  }

  /** The composition itself as a handle. */
  rootValue(): OpenEhrValue {
    return { path: { path: "/", occurrence: [] }, rmType: rmTypeOf(this.root), value: this.root };
  }

  select(path: ArchetypePath, from?: OpenEhrValue): Iterable<OpenEhrValue> {
    const axes = splitAxes(path);
    const head = axes[0]?.seg.attr;
    if (head === "$reference") {
      throw new Error("$reference is not a path: it initialises a resource, it selects nothing");
    }
    const rootLocated: Located = { ...this.rootValue(), parents: [] };
    let state: Located[];
    let steps = axes;
    if (head === "$archetype") {
      if (!from) throw new Error("$archetype needs a `from` node");
      state = [asLocated(from)];
      steps = axes.slice(1);
    } else if (head === "$composition" || head === "$openehrRoot") {
      state = [rootLocated];
      steps = axes.slice(1);
    } else if (path.startsWith("/") || !from) {
      state = [rootLocated];
    } else {
      state = [asLocated(from)];
    }
    for (const step of steps) {
      const seg = step.seg.attr === ".." && step.seg.pred === undefined ? ".." : null;
      if (seg === "..") {
        state = state.map((s) => {
          if (s.parents.length === 0) throw new Error(`'..' above the root in ${path}`);
          const parent = s.parents[s.parents.length - 1];
          return {
            path: {
              path: s.path.path.replace(/\/[^/]*$/, "") || "/",
              occurrence: s.path.occurrence.slice(0, -1),
            },
            rmType: rmTypeOf(parent),
            value: parent,
            parents: s.parents.slice(0, -1),
          };
        });
        continue;
      }
      const { attr, pred } = step.seg;
      const p = pred === undefined ? undefined : parsePredicate(pred);
      const next: Located[] = [];
      if (step.descendant) {
        for (const s of state) {
          next.push(...descendants(s, step.seg, p));
        }
      } else {
        for (const s of state) {
          const v = (s.value as Any)?.[attr];
          if (v === undefined || v === null) continue;
          const base = s.path.path === "/" ? "" : s.path.path;
          const parents = [...s.parents, s.value as Any];
          if (Array.isArray(v)) {
            let i = 0;
            for (const item of v) {
              if (!matches(item, p)) continue;
              next.push(child(base, attr, p, pred, item, [...s.path.occurrence, i++], parents));
            }
          } else if (matches(v, p)) {
            next.push(child(base, attr, p, pred, v, s.path.occurrence, parents));
          }
        }
      }
      state = next;
    }
    return state;
  }
}

function descendants(
  from: Located,
  want: { attr: string; pred?: string },
  p: { id?: string; name?: string } | undefined,
): Located[] {
  const out: Located[] = [];
  const walk = (node: Any, path: string, occurrence: number[], parents: Any[]) => {
    if (node === null || node === undefined || typeof node !== "object") return;
    if (Array.isArray(node)) {
      let i = 0;
      for (const item of node) walk(item, path, [...occurrence, i++], parents);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (v === null || v === undefined || k.startsWith("_")) continue;
      const base = path === "/" ? "" : path;
      const pars = [...parents, node];
      if (Array.isArray(v)) {
        let i = 0;
        for (const item of v) {
          const occ = [...occurrence, i++];
          if (k === want.attr && matches(item, p)) {
            out.push(child(base, k, p, want.pred, item, occ, pars));
          }
          walk(
            item,
            `${base}/${k}${
              item && item.archetype_node_id ? "[" + item.archetype_node_id + "]" : ""
            }`,
            occ,
            pars,
          );
        }
      } else if (typeof v === "object") {
        if (k === want.attr && matches(v, p)) {
          out.push(child(base, k, p, want.pred, v, occurrence, pars));
        }
        const id = (v as Any).archetype_node_id;
        walk(v, `${base}/${k}${id ? "[" + id + "]" : ""}`, occurrence, pars);
      }
    }
  };
  walk(from.value, from.path.path, from.path.occurrence, [...from.parents]);
  return out;
}

function asLocated(v: OpenEhrValue): Located {
  const l = v as Located;
  if (!Array.isArray(l.parents)) {
    throw new Error("`from` must be a value returned by select() of the same source");
  }
  return l;
}

function child(
  base: string,
  attr: string,
  p: Predicate | undefined,
  pred: string | undefined,
  value: Any,
  occurrence: number[],
  parents: Any[],
): Located {
  const nodeId = value && typeof value === "object" ? value.archetype_node_id : undefined;
  const predText = pred ?? (p === undefined && nodeId ? nodeId : undefined);
  return {
    path: { path: `${base}/${attr}${predText !== undefined ? `[${predText}]` : ""}`, occurrence },
    rmType: rmTypeOf(value),
    value,
    parents,
  };
}
