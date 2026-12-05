/**
 * Tag leaf-level differences with a D-id from docs/NOTES.md §6, when the
 * path or value is distinctive enough. Untagged differences stay untagged.
 *
 * Detection is conservative: only output-visible divergences (D08, D09, D10,
 * D12, D13, D15, D16). Mapping/schema rows (D01–D07, …) cannot be read from
 * a pair of instance documents.
 */
import { type Leaf, leaves, normScalar, type Scalar } from "./semdiff.ts";

export type DivergenceId =
  | "D08"
  | "D09"
  | "D10"
  | "D12"
  | "D13"
  | "D15"
  | "D16";

export interface TaggedDivergence {
  id: DivergenceId;
  /** How many differing leaves were attributed to this id. */
  leaves: number;
  examples: Array<{ path: string; expected?: Scalar; actual?: Scalar }>;
}

const DETECT_IGNORE = new Set<string>(); // keep id, territory, _type, fullUrl, meta
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const UUID_HASH = /^#[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const PROPORTION_EXT = /structuredefinition-proportion-(denominator|kind)/i;
/** Composition/event context times that engines fill with "now" when the mapping omits them (D10). */
const DEFAULT_TIME_PATH = /(^|\/)(start_time|end_time|origin)(\/|$)/i;
/** Instant.now() / currentTimeMillis style values, not typical clinical precision. */
const HIGH_PREC_FRACTION = /\.\d{3,}/;
const NOW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const GENERATED_NOW = "<generated-now>";

export function isDefaultTimePath(path: string): boolean {
  return DEFAULT_TIME_PATH.test(path);
}

/** A timestamp that looks like a clock reading rather than a recorded clinical time. */
export function isClockNowValue(value: Scalar | undefined, now: number = Date.now()): boolean {
  if (typeof value !== "string" || !DATE_LIKE.test(value)) return false;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return false;
  if (HIGH_PREC_FRACTION.test(value)) return true;
  return Math.abs(t - now) <= NOW_WINDOW_MS;
}

function sameInstant(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

/**
 * Different instants on a default-time path, at least one of which looks like
 * "now". Same-instant lexical variants are D08, not defaults.
 */
export function isGeneratedNowDifference(
  path: string,
  expected?: Scalar,
  actual?: Scalar,
  now: number = Date.now(),
): boolean {
  if (!isDefaultTimePath(path)) return false;
  if (!isClockNowValue(expected, now) && !isClockNowValue(actual, now)) return false;
  if (
    typeof expected === "string" && typeof actual === "string" &&
    sameInstant(expected, actual)
  ) {
    return false;
  }
  return true;
}

/** Replace clock-"now" values on default-time paths so matrix F1 is not punished. */
export function normalizeGeneratedNow(doc: unknown, now: number = Date.now()): unknown {
  const walk = (node: unknown, path: string): unknown => {
    if (Array.isArray(node)) {
      return node.map((x) => walk(x, `${path}[]`));
    }
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v, `${path}/${k}`);
      }
      return out;
    }
    if (
      isGeneratedNowDifference(path, node as Scalar, node as Scalar, now) ||
      (isDefaultTimePath(path) && isClockNowValue(node as Scalar, now))
    ) {
      return GENERATED_NOW;
    }
    return node;
  };
  return walk(doc, "");
}

export function classifyLeaf(
  path: string,
  expected?: Scalar,
  actual?: Scalar,
): DivergenceId | undefined {
  const p = path.toLowerCase();
  if (p.includes("/territory") || p.endsWith("/territory") || /(^|\/)territory(\/|$)/.test(p)) {
    return "D10";
  }
  if (p.includes("/_type") || p.endsWith("/_type")) return "D15";
  if (p.includes("|") || /\|(value|code|terminology|unit)$/.test(path)) return "D16";
  if (
    p.includes("/provenance") ||
    ((expected === "Provenance" || actual === "Provenance") && p.endsWith("/resourcetype"))
  ) {
    return "D12";
  }
  const ev = expected === undefined ? "" : String(expected);
  const av = actual === undefined ? "" : String(actual);
  if (
    UUID_HASH.test(ev) || UUID_HASH.test(av) ||
    ((p.endsWith("/id") || p.endsWith("/fullurl") || p.includes("/fullurl")) &&
      (ev.startsWith("#") || av.startsWith("#")))
  ) {
    return "D13";
  }
  if (PROPORTION_EXT.test(p) || PROPORTION_EXT.test(ev) || PROPORTION_EXT.test(av)) {
    return "D09";
  }
  if (isGeneratedNowDifference(path, expected, actual)) return "D10";
  if (
    typeof expected === "string" && typeof actual === "string" &&
    DATE_LIKE.test(expected) && DATE_LIKE.test(actual) && expected !== actual
  ) {
    return "D08";
  }
  return undefined;
}

interface DiffLeaf {
  path: string;
  expected?: Scalar;
  actual?: Scalar;
}

function flatten(doc: unknown): Map<string, { leaf: Leaf; n: number }> {
  return leaves(doc ?? {}, "", DETECT_IGNORE, false);
}

function valuesByPath(m: Map<string, { leaf: Leaf; n: number }>): Map<string, Scalar[]> {
  const byPath = new Map<string, Scalar[]>();
  for (const { leaf, n } of m.values()) {
    const arr = byPath.get(leaf[0]) ?? [];
    for (let i = 0; i < n; i++) arr.push(leaf[1]);
    byPath.set(leaf[0], arr);
  }
  return byPath;
}

/** Symmetric set of differing leaves between two documents (no ignore profile). */
export function differingLeaves(expected: unknown, actual: unknown): DiffLeaf[] {
  const byPathE = valuesByPath(flatten(expected));
  const byPathA = valuesByPath(flatten(actual));
  const pairs: DiffLeaf[] = [];
  for (const path of new Set([...byPathE.keys(), ...byPathA.keys()])) {
    const evs = [...(byPathE.get(path) ?? [])];
    const avs = [...(byPathA.get(path) ?? [])];
    for (let i = evs.length - 1; i >= 0; i--) {
      const j = avs.findIndex((x) => x === evs[i]);
      if (j >= 0) {
        evs.splice(i, 1);
        avs.splice(j, 1);
      }
    }
    const n = Math.max(evs.length, avs.length);
    for (let i = 0; i < n; i++) {
      pairs.push({ path, expected: evs[i], actual: avs[i] });
    }
  }
  return pairs;
}

export function tagDivergences(
  expected: unknown,
  actual: unknown,
  limit = 5,
): TaggedDivergence[] {
  const counts = new Map<DivergenceId, TaggedDivergence>();
  for (const leaf of differingLeaves(expected, actual)) {
    const id = classifyLeaf(leaf.path, leaf.expected, leaf.actual);
    if (!id) continue;
    const row = counts.get(id) ?? { id, leaves: 0, examples: [] };
    row.leaves++;
    if (row.examples.length < limit) {
      row.examples.push({
        path: leaf.path,
        ...(leaf.expected !== undefined ? { expected: leaf.expected } : {}),
        ...(leaf.actual !== undefined ? { actual: leaf.actual } : {}),
      });
    }
    counts.set(id, row);
  }
  return [...counts.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Merge per-case tag lists into corpus-level counts. */
export function mergeTags(perCase: TaggedDivergence[][]): TaggedDivergence[] {
  const map = new Map<DivergenceId, TaggedDivergence>();
  for (const tags of perCase) {
    for (const t of tags) {
      const row = map.get(t.id) ?? { id: t.id, leaves: 0, examples: [] };
      row.leaves += t.leaves;
      for (const ex of t.examples) {
        if (row.examples.length < 5) row.examples.push(ex);
      }
      map.set(t.id, row);
    }
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function taggedIds(tags: TaggedDivergence[]): DivergenceId[] {
  return tags.map((t) => t.id);
}

/** Exported for tests that want a stable scalar view. */
export { normScalar };
