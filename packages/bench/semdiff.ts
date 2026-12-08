/**
 * Leaf-level semantic JSON diff for fhirconnect benchmarking.
 * Port of bench/semdiff.py (v0), with profile-aware ignore rules for oracle
 * quirks such as `#<uuid>` ids (D13) and hard-coded `territory=DE` (D10).
 */
export type Scalar = string | number | boolean | null;

export type Leaf = readonly [path: string, value: Scalar];

export interface SemDiff {
  expectedLeaves: number;
  actualLeaves: number;
  common: number;
  recall: number;
  precision: number;
  f1: number;
  missing: Array<[string, Scalar, number]>;
  extra: Array<[string, Scalar, number]>;
}

export type IgnoreProfile = "spec" | "openfhir-compat" | "roundtrip";

/** Volatile / non-semantic keys. Always dropped, including generated ids. */
export const BASE_IGNORE: ReadonlySet<string> = new Set([
  "id",
  "fullUrl",
  "uid",
  "_type",
  "meta",
  "text",
]);

/**
 * openFHIR-compat: also drop known oracle quirks so a compat-profile engine
 * can be scored against golden outputs without being punished for D10/D13.
 * `#<uuid>` values in remaining string leaves are still normalised to `<uuid>`.
 */
export const OPENFHIR_COMPAT_IGNORE: ReadonlySet<string> = new Set([
  ...BASE_IGNORE,
  "territory", // D10: openFHIR hard-codes territory=DE on to-openEHR output
  "start_time", // oracle stamps wall-clock time when no start_time is mapped (D10)
  // D106: Bundle.timestamp is wall-clock under documentBundleMeta=openfhir (same class as start_time)
  "timestamp",
  // D34: our DV_CODED_TEXT codec copies Coding.display to CODE_PHRASE.preferred_term,
  // openFHIR omits it. Ignored only for oracle comparison; listed in docs/BENCH.md.
  "preferred_term",
]);

/** Round-trip compare: also drop composition scaffolding that openFHIR rewrites. */
export const ROUNDTRIP_IGNORE: ReadonlySet<string> = new Set([
  ...OPENFHIR_COMPAT_IGNORE,
  "archetype_details",
  "feeder_audit",
  "time",
  "origin",
  "start_time",
  "end_time",
  "language",
  "encoding",
]);

const UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

export function ignoreSet(
  profile: IgnoreProfile = "spec",
  extra: Iterable<string> = [],
): Set<string> {
  const base = profile === "roundtrip"
    ? ROUNDTRIP_IGNORE
    : profile === "openfhir-compat"
    ? OPENFHIR_COMPAT_IGNORE
    : BASE_IGNORE;
  return new Set([...base, ...extra]);
}

export function normScalar(v: unknown): Scalar {
  if (typeof v === "string") {
    return v.replace(UUID, "<uuid>");
  }
  if (typeof v === "number" && Number.isFinite(v) && v === Math.trunc(v)) {
    return Math.trunc(v);
  }
  if (typeof v === "boolean") return v;
  if (v === null) return null;
  return String(v);
}

function isEmpty(v: unknown): boolean {
  return v === null || v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (isPlainObject(v) && Object.keys(v).length === 0);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function leafKey(path: string, value: Scalar): string {
  return JSON.stringify([path, value]);
}

/** Collect a multiset of (path, normalised scalar) leaves. */
export function leaves(
  o: unknown,
  path = "",
  ignore: ReadonlySet<string> = BASE_IGNORE,
  ordered = false,
  out: Map<string, { leaf: Leaf; n: number }> = new Map(),
): Map<string, { leaf: Leaf; n: number }> {
  if (isPlainObject(o)) {
    for (const [k, v] of Object.entries(o)) {
      if (ignore.has(k) || isEmpty(v)) continue;
      leaves(v, `${path}/${k}`, ignore, ordered, out);
    }
    return out;
  }
  if (Array.isArray(o)) {
    o.forEach((v, i) => {
      const p = ordered ? `${path}[${i}]` : `${path}[]`;
      leaves(v, p, ignore, ordered, out);
    });
    return out;
  }
  if (o === undefined || isEmpty(o)) return out;
  const leaf: Leaf = [path, normScalar(o)];
  const key = leafKey(leaf[0], leaf[1]);
  const prev = out.get(key);
  if (prev) prev.n++;
  else out.set(key, { leaf, n: 1 });
  return out;
}

function counts(m: Map<string, { leaf: Leaf; n: number }>): number {
  let n = 0;
  for (const v of m.values()) n += v.n;
  return n;
}

export function diff(
  expected: unknown,
  actual: unknown,
  options: {
    profile?: IgnoreProfile;
    ignore?: Iterable<string>;
    ordered?: boolean;
    limit?: number;
  } = {},
): SemDiff {
  const ignore = ignoreSet(options.profile ?? "spec", options.ignore ?? []);
  const ordered = options.ordered ?? false;
  const limit = options.limit ?? 50;
  const e = leaves(expected, "", ignore, ordered);
  const a = leaves(actual, "", ignore, ordered);
  let common = 0;
  const missing: Array<[string, Scalar, number]> = [];
  const extra: Array<[string, Scalar, number]> = [];
  for (const [k, ev] of e) {
    const av = a.get(k);
    const shared = Math.min(ev.n, av?.n ?? 0);
    common += shared;
    const miss = ev.n - shared;
    if (miss > 0) missing.push([ev.leaf[0], ev.leaf[1], miss]);
  }
  for (const [k, av] of a) {
    const ev = e.get(k);
    const shared = Math.min(av.n, ev?.n ?? 0);
    const extraN = av.n - shared;
    if (extraN > 0) extra.push([av.leaf[0], av.leaf[1], extraN]);
  }
  const ne = counts(e);
  const na = counts(a);
  const recall = ne ? common / ne : 1;
  const precision = na ? common / na : 1;
  const f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  return {
    expectedLeaves: ne,
    actualLeaves: na,
    common,
    recall: round4(recall),
    precision: round4(precision),
    f1: round4(f1),
    missing: missing.slice(0, limit),
    extra: extra.slice(0, limit),
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Empty actual (failed conversion) against a non-empty expected → F1 0. */
export function emptyActualDiff(expected: unknown, profile?: IgnoreProfile): SemDiff {
  return diff(expected, {}, { profile });
}
