/**
 * WP7 toFhir executor (vertical slice). Interprets `CompiledProgram.rules` (WP2): openEHR values
 * are read with the WP4 `CompositionSource`, converted with the WP6 codecs and written with the
 * WP5 FHIR builder.
 *
 * Implemented: leaf value rules (choice type picked through the codec registry), `manual` rules
 * gated on their openEHR path, `openehrCondition` as a filter on the composition (inherited by
 * `followedBy` children) and `fhirCondition` `one of` stamping (a `where()` creation path, or the
 * attribute set on the condition root once the rule or a descendant wrote a value). Implemented:
 * `mappingCode` (registered built-ins / hooks) and `link` (openEHR LINK → FHIR Reference). Reported
 * as `fc-engine-unsupported-rule` (never silently dropped): `reference`, `hierarchy`, and condition
 * shapes that cannot be evaluated.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";
import { type CodecCtx, defaultRegistry } from "@fhirconnect/datatypes";
import {
  type FhirBundle,
  FhirError,
  type FhirModelEx,
  normalizeFhirpathType,
  splitParentSteps,
} from "@fhirconnect/fhir";
import { serialization } from "ehrtslib";
import {
  type CanonicalJson,
  CompositionSource,
  type OpenEhrTemplateIndex,
  type OpenEhrValue,
  type ResolvedPath,
} from "@fhirconnect/openehr";
import {
  dateTimeNormalisationFor,
  defaultsFor,
  type EngineOptions,
  type ToFhirResult,
} from "./types.ts";
import { linksOnCanonical, type LinkSpec, readLinksToReferences } from "./link.ts";
import { syncResult } from "./terminology.ts";
import { extractMappingCode, type MappingCodeRule, resolveMappingCode } from "./mappingcodes.ts";
import { groupByUnique, uniqueKey } from "./unique_split.ts";
import {
  type Cond,
  ConditionError,
  conditionsOf,
  holds,
  normalise,
  stampWhere,
} from "./conditions.ts";
import { Tracer } from "./trace.ts";

type Obj = Record<string, unknown>;
type Rule = CompiledRule & {
  name?: string;
  parent?: string;
  manual?: { name?: string; fhir?: { path: string; value: unknown }[] }[];
  withType?: string;
  link?: unknown;
  mappingCode?: string;
  participationsFunction?: string;
  slotArchetype?: string;
  referenceResourceType?: string;
  fhirCondition?: unknown;
  openehrCondition?: unknown;
  hierarchy?: unknown;
};

/** Pop `up` FHIRPath element steps (preserving `.where(...)`/`.ofType(...)` attached to their segment). */
function popFhirSteps(base: string, up: number): string {
  const rawSegs: string[] = [];
  let buf = "", depth = 0, q = "";
  for (const ch of base) {
    if (q) {
      buf += ch;
      if (ch === q) q = "";
    } else if (ch === "'" || ch === '"') {
      q = ch;
      buf += ch;
    } else if (ch === "(") {
      depth++;
      buf += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (ch === "." && depth === 0) {
      if (buf) rawSegs.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf) rawSegs.push(buf);
  const grouped: string[] = [];
  for (const s of rawSegs) {
    if (/^(?:where|ofType|as|first)\s*\(/.test(s) && grouped.length > 0) {
      grouped[grouped.length - 1] += `.${s}`;
    } else {
      grouped.push(s);
    }
  }
  const keep = Math.max(1, grouped.length - up);
  return grouped.slice(0, keep).join(".");
}

/** Pop `^` / `..` segments from an openEHR archetype path. */
function popOpenEhrCaret(base: string, rel: string): string {
  const splitSegs = (p: string): string[] => {
    const out: string[] = [];
    let b = "", d = 0, q = "";
    for (const ch of p) {
      if (q) {
        if (ch === q) q = "";
      } else if (ch === "'" || ch === '"') q = ch;
      else if (ch === "[") d++;
      else if (ch === "]") d = Math.max(0, d - 1);
      else if (ch === "/" && d === 0) {
        if (b) out.push(b);
        b = "";
        continue;
      }
      b += ch;
    }
    if (b) out.push(b);
    return out;
  };
  const out = base && base !== "/" ? splitSegs(base) : [];
  for (const s of splitSegs(rel)) {
    if (s === "^" || s === "..") {
      if (out.length > 0) out.pop();
    } else {
      out.push(s);
    }
  }
  return out.length ? "/" + out.join("/") : "/";
}

/** Target resource type of a program: first segment of the FHIR paths of its rules. */
export function resourceTypeOf(program: CompiledProgram): string | undefined {
  return program.rules[0]?.fhirPath.split(".")[0];
}

/** Value at a `/`-separated path of a canonical record; objects with a `value` string yield it. */
function jsonAt(v: unknown, path: string): string | undefined {
  let cur: unknown = v;
  for (const seg of path.split("/").filter(Boolean)) {
    cur = cur && typeof cur === "object" ? (cur as Obj)[seg] : undefined;
  }
  if (cur && typeof cur === "object") cur = (cur as Obj).value;
  return cur === undefined || cur === null ? undefined : String(cur);
}

/** One pass of a hierarchy split: the shared builder and the occurrence(s) that stay in view. */
interface SplitPass {
  b: ReturnType<FhirModelEx["builder"]>;
  all: ResolvedPath[];
  /** Occurrences visible in this pass (one for plain split; a unique-group for D63). */
  keep: ResolvedPath[];
  /**
   * Nested split (a model slotted inside a `reference`): only the rules under `owner` (the
   * `reference` rule) are split; rules under other split owners are skipped, and rules outside
   * every split owner run once (`first`) into the shared main resource `res`.
   */
  nested?: { owner: string; owners: ReadonlySet<string>; first: boolean; res?: unknown };
  tracer?: Tracer;
}

/** Keys that do not count as clinical content on a referenced Medication/Substance shell. */
const SHELL_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "implicitRules",
  "language",
  "text",
]);

/** True when a Medication/Substance has only meta/profile and empty/extension shells (D77). */
function isEmptyMedShell(r: Obj): boolean {
  const t = r.resourceType;
  if (t !== "Medication" && t !== "Substance") return false;
  for (const [k, v] of Object.entries(r)) {
    if (SHELL_KEYS.has(k)) continue;
    if (k === "extension") {
      if (!Array.isArray(v)) return false;
      // empty extension shells (url only, or url + empty nested extension) still count as shells
      for (const ext of v) {
        if (!ext || typeof ext !== "object") return false;
        const ek = Object.keys(ext as Obj).filter((x) => x !== "id");
        if (ek.some((x) => x.startsWith("value"))) return false;
        if (ek.includes("extension")) {
          const nested = (ext as Obj).extension;
          if (
            Array.isArray(nested) &&
            nested.some((n) =>
              n && typeof n === "object" &&
              Object.keys(n as Obj).some((x) => x.startsWith("value"))
            )
          ) return false;
        }
      }
      continue;
    }
    if (k === "ingredient" && Array.isArray(v) && v.length === 0) continue;
    return false;
  }
  return true;
}

/** IPS/EPS patient-summary Composition (LOINC 60591-5) → document Bundle. */
function isPatientSummaryComposition(r: Obj): boolean {
  if (r.resourceType !== "Composition") return false;
  const coding = (r.type as Obj | undefined)?.coding;
  const list = Array.isArray(coding) ? coding : coding ? [coding] : [];
  return list.some((c) => isRec(c) && c.system === "http://loinc.org" && c.code === "60591-5");
}

/** D82/D83 + D93: Bundle.type (+ optional document / context `_bundleMetadata`). */
function emitBundle(
  b: {
    bundle: (type?: "collection" | "transaction" | "document") => FhirBundle;
    resources: () => unknown[];
  },
  _resourceType: string,
  options: EngineOptions,
  defaults: ReturnType<typeof defaultsFor>,
  pruneShells: boolean,
  program?: CompiledProgram,
): FhirBundle {
  const mode = options.documentBundle ?? defaults.documentBundle;
  const meta = program?.bundleMetadata;
  const applyCtx = (options.contextBundleMeta ?? defaults.contextBundleMeta) === "apply" && !!meta;
  let type: "collection" | "transaction" | "document" = mode === "document-composition" &&
      b.resources().some((r) => isRec(r) && isPatientSummaryComposition(r))
    ? "document"
    : "collection";
  // D93: context `_bundleMetadata.type` (e.g. medication-order → document)
  if (
    applyCtx && meta &&
    (meta.type === "document" || meta.type === "collection" || meta.type === "transaction")
  ) {
    type = meta.type;
  }
  let bundle = finish(b.bundle(type), pruneShells);
  // D105: drop section.emptyReason when the section already lists entries.
  if ((options.emptyReasonWithEntries ?? defaults.emptyReasonWithEntries) === "entries-block") {
    bundle = scrubEmptyReasonWithEntries(bundle);
  }
  if (
    type === "document" &&
    (options.documentBundleMeta ?? defaults.documentBundleMeta) === "openfhir"
  ) {
    const id = (bundle.identifier ?? {}) as Obj;
    let stamped: FhirBundle = {
      ...bundle,
      identifier: {
        system: typeof id.system === "string" ? id.system : "urn:oid:2.16.840.1.113883.3.72",
        value: typeof id.value === "string" ? id.value : crypto.randomUUID(),
      },
    };
    // D106: complete D83 — openFHIR also stamps Bundle.timestamp.
    if ((options.documentBundleTimestamp ?? defaults.documentBundleTimestamp) === "stamp") {
      stamped = { ...stamped, timestamp: new Date().toISOString() };
    }
    bundle = stamped;
  }
  // D93: explicit identifier from context wins over D83 invention when both apply
  if (applyCtx && meta && (meta.identifier_system || meta.identifier_value)) {
    const id = (bundle.identifier ?? {}) as Obj;
    bundle = {
      ...bundle,
      identifier: {
        system: meta.identifier_system ?? (typeof id.system === "string" ? id.system : undefined),
        value: meta.identifier_value ?? (typeof id.value === "string" ? id.value : undefined),
      },
    };
  }
  return bundle;
}

/** D105: remove Composition.section.emptyReason when `entry` is non-empty. */
function scrubEmptyReasonWithEntries(bundle: FhirBundle): FhirBundle {
  for (const e of bundle.entry ?? []) {
    const r = e.resource as Obj | undefined;
    if (!r || r.resourceType !== "Composition" || !Array.isArray(r.section)) continue;
    for (const s of r.section as Obj[]) {
      if (Array.isArray(s.entry) && s.entry.length > 0 && s.emptyReason !== undefined) {
        delete s.emptyReason;
      }
    }
  }
  return bundle;
}

/**
 * The Bundle a split run or a Bundle-profile context produces has no empty `Bundle` entries.
 * With D77 `prune`, also drop Medication/Substance shells and dangling urn:uuid references.
 */
function finish(
  bundle: FhirBundle,
  pruneShells = false,
): FhirBundle {
  let entry = (bundle.entry ?? []).filter((e) => {
    const r = e.resource as Obj | undefined;
    return !(r?.resourceType === "Bundle" &&
      Object.keys(r).every((k) => k === "resourceType" || k === "id"));
  });
  if (pruneShells) {
    const drop = new Set<string>();
    for (const e of entry) {
      const r = e.resource as Obj | undefined;
      if (r && isEmptyMedShell(r) && typeof e.fullUrl === "string") drop.add(e.fullUrl);
    }
    if (drop.size) {
      entry = entry.filter((e) => !drop.has(String(e.fullUrl)));
      const scrub = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(scrub);
        if (!v || typeof v !== "object") return;
        const o = v as Obj;
        for (const [k, val] of Object.entries(o)) {
          if (
            k.endsWith("Reference") || k === "medicationReference" || k === "itemReference" ||
            k === "substanceReference"
          ) {
            if (isRec(val) && typeof val.reference === "string" && drop.has(val.reference)) {
              delete o[k];
            }
          } else if (k === "reference" && typeof val === "string" && drop.has(val)) {
            delete o[k];
          } else scrub(val);
        }
      };
      for (const e of entry) scrub(e.resource);
    }
  }
  return { ...bundle, entry };
}

function isRec(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `n` lies at or below `o` (same path prefix, same occurrence indexes along it). */
function under(n: ResolvedPath, o: ResolvedPath): boolean {
  return (n.path === o.path || n.path.startsWith(`${o.path}/`)) &&
    o.occurrence.every((x, i) => n.occurrence[i] === x);
}

export function runToFhir(
  fhir: FhirModelEx,
  composition: CanonicalJson,
  program: CompiledProgram,
  options: EngineOptions = {},
  pass?: SplitPass,
): ToFhirResult {
  const diagnostics: Diagnostic[] = [];
  const tracer = pass
    ? pass.tracer
    : options.trace
    ? new Tracer(program.rules, "openehr->fhir")
    : undefined;
  const defaults = defaultsFor(options.profile);
  const pruneShells =
    (options.emptyReferencedResource ?? defaults.emptyReferencedResource) === "prune";
  const resourceType = resourceTypeOf(program);
  if (!resourceType) {
    throw new Error(
      "fc-engine-no-resource-type: program has no rules to derive the target resource",
    );
  }
  const b = pass?.b ?? fhir.builder({
    idStrategy: options.idStrategy ?? defaults.idStrategy,
    idSeed: String((composition.uid as Obj | undefined)?.value ?? program.templateId),
  });
  const cctx = (dataPath: string): CodecCtx => ({
    dateTimeNormalisation: dateTimeNormalisationFor(
      options.dateTimeNormalisation ?? defaults.dateTimeNormalisation,
      "toFhir",
    ),
    proportionExtensions: options.proportionExtensions ?? defaults.proportionExtensions,
    userSelected: options.codedText?.userSelected ?? defaults.codedText.userSelected,
    termMappingMatch: options.codedText?.termMappingMatch ?? defaults.codedText.termMappingMatch,
    identifierIssuerAsSystem:
      (options.identifierIssuer ?? defaults.identifierIssuer) === "as-system",
    omitQuantityUnitsSystem:
      (options.quantityUnitsSystem ?? defaults.quantityUnitsSystem) === "omit",
    eventDefaults: (options.eventDefaults ?? defaults.eventDefaults) === "actual",
    historyTimingMode: options.historyTimingMode ?? defaults.historyTimingMode,
    historyTimingFields: options.historyTimingFields ?? defaults.historyTimingFields,
    proportionFromQuantity:
      (options.proportionQuantity ?? defaults.proportionQuantity) === "percent",
    partyIdentifiedIdentifier:
      (options.partyIdentifiedIdentifier ?? defaults.partyIdentifiedIdentifier) === "pair",
    identifierAssignerOpenFhir:
      (options.identifierAssignerFormat ?? defaults.identifierAssignerFormat) === "openfhir",
    partyIdentifiedExternalRefFallback:
      (options.partyIdentifiedExternalRef ?? defaults.partyIdentifiedExternalRef) === "fallback",
    dataPath,
  });

  const template: OpenEhrTemplateIndex = options.template ?? {
    templateId: program.templateId,
    nodes: new Map(),
    resolve: () => [],
  };
  const source = new CompositionSource(composition, template);
  const ser = new serialization.JsonConfigurableSerializer({ alwaysIncludeType: true });
  /** RM instance -> canonical JSON record; ELEMENT -> its value. Used before the main pass too. */
  // memoised per RM object: serialising walks the whole RM subtree and is the hot path of a run
  const canonCache = new WeakMap<object, Obj>();
  const asCanonical = (n: OpenEhrValue): Obj | undefined => {
    const v = n.rmType === "ELEMENT" ? (n.value as { value?: unknown }).value : n.value;
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "object") return JSON.parse(ser.serialize(v as never));
    let c = canonCache.get(v);
    if (!c) {
      c = JSON.parse(ser.serialize(v as never)) as Obj;
      canonCache.set(v, c);
    }
    return c;
  };
  const select = (
    path: string,
  ): OpenEhrValue[] => {
    const all = [...source.select(path.replace(/\/+$/, "") || "/")];
    if (!pass || (pass.nested && !inSplit)) return all;
    // hierarchy split: the composition as if it held only the kept occurrence(s)
    return all.filter((n) => {
      const own = pass.all.find((o) => under(n.path, o));
      return !own || pass.keep.some((k) => under(n.path, k));
    });
  };

  // hierarchy split (spec HierarchyMappings `split`): one resource per occurrence, same composition fields
  if (!pass) {
    const splits = program.splits ?? [];
    for (const sp of splits.filter((x) => !x.supported)) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-unsupported-rule",
        message: `hierarchy: ${sp.reason}`,
        file: sp.origin.file,
        yamlPath: sp.origin.yamlPath,
      });
    }
    const supported = splits.filter((x) => x.supported);
    const start = supported.filter((x) => !x.id.includes(">"));
    const nested = supported.filter((x) => x.id.includes(">"));
    const all = (start.length ? start : nested).flatMap((x) =>
      [...source.select(x.openehrPath)].map((n) => n.path)
    );
    if (start.length && all.length > 0) {
      const uniqueMode = options.uniqueSplit ?? defaults.uniqueSplit;
      const uniq = uniqueMode === "group"
        ? start.find((x) => x.fhirUnique && x.fhirUnique.length > 0)
        : undefined;
      const nodes = start.flatMap((x) => [...source.select(x.openehrPath)]);
      const groups = uniq
        ? groupByUnique(nodes, (n) => uniqueKey(asCanonical(n), uniq.fhirUnique!))
        : nodes.map((n) => [n]);
      for (const g of groups) {
        const r = runToFhir(fhir, composition, program, options, {
          b,
          all,
          keep: g.map((n) => n.path),
          ...(tracer ? { tracer } : {}),
        });
        diagnostics.push(...r.diagnostics);
      }
      const bundle = emitBundle(b, resourceType, options, defaults, pruneShells, program);
      if (tracer) return { bundle, diagnostics, trace: tracer.finalizeFhir(bundle) };
      return { bundle, diagnostics };
    }
    if (nested.length && all.length > 0) {
      // owner of a nested split: the `reference` rule (or direct slotArchetype rule) that entered the model
      const byIdAll = new Map((program.rules as Rule[]).map((r) => [r.id, r]));
      const ownerRef = (id: string): string | undefined => {
        for (let p = byIdAll.get(id); p; p = p.parent ? byIdAll.get(p.parent) : undefined) {
          if (p.referenceResourceType) return p.id;
        }
        return undefined;
      };
      const ownerOfSplit = new Map(
        nested.map((x) => [x, x.slotRuleId ?? ownerRef(x.id.slice(0, x.id.lastIndexOf(">")))]),
      );
      const owners = new Set([...ownerOfSplit.values()].filter((x): x is string => !!x));
      const uniqueMode = options.uniqueSplit ?? defaults.uniqueSplit;
      const shared: { res?: unknown } = {};
      let first = true;
      for (const x of nested) {
        const owner = ownerOfSplit.get(x);
        if (!owner) continue;
        const isRefOwner = !!byIdAll.get(owner)?.referenceResourceType;
        const useUnique = uniqueMode === "group" && x.fhirUnique && x.fhirUnique.length > 0;
        const xNodes = [...source.select(x.openehrPath)];
        const xGroups = useUnique
          ? groupByUnique(xNodes, (n) => uniqueKey(asCanonical(n), x.fhirUnique!))
          : xNodes.map((n) => [n]);
        for (const g of xGroups) {
          const nestedPass = isRefOwner ? { owner, owners, first, res: shared.res } : undefined;
          const r = runToFhir(fhir, composition, program, options, {
            b,
            all,
            keep: g.map((n) => n.path),
            ...(nestedPass ? { nested: nestedPass } : {}),
            ...(tracer ? { tracer } : {}),
          });
          if (nestedPass) {
            shared.res = nestedPass.res;
            first = false;
          }
          diagnostics.push(...r.diagnostics);
        }
      }
      const bundle = emitBundle(b, resourceType, options, defaults, pruneShells, program);
      if (tracer) return { bundle, diagnostics, trace: tracer.finalizeFhir(bundle) };
      return { bundle, diagnostics };
    }
  }
  const firstOwn = b.resources().length;
  const res = (pass?.nested?.res as ReturnType<typeof b.create> | undefined) ??
    b.create(resourceType);
  if (tracer) tracer.registerFhirRec((res as { rec?: { uuid?: string; obj?: Obj } }).rec);
  if (pass?.nested) pass.nested.res = res;
  /** in a nested split pass: true while the current rule is under the split's owner */
  let inSplit = false;
  const canonicalValue = asCanonical;
  const rel = (fhirPath: string, rt: string = resourceType) =>
    fhirPath === rt ? "" : fhirPath.startsWith(`${rt}.`) ? fhirPath.slice(rt.length + 1) : fhirPath;
  const manualCount = new WeakMap<object, Map<string, number>>();
  const nextManualCount = (rh: ReturnType<typeof b.create>, target: string): number => {
    const key = ((rh as { rec?: object }).rec ?? rh) as object;
    let m = manualCount.get(key);
    if (!m) {
      m = new Map();
      manualCount.set(key, m);
    }
    const n = m.get(target) ?? 0;
    m.set(target, n + 1);
    return n;
  };
  const fanOutOccs = new WeakMap<object, Map<string, number>>();
  const periods = new Map<string, Map<string, { r: Rule; target: string; all: OpenEhrValue[] }>>();
  const parents = new Set((program.rules as Rule[]).map((r) => r.parent).filter(Boolean));
  const parentValueMode = options.parentValue ?? defaults.parentValue;
  /** D69: first free index claimed by each sibling family for a repeating FHIR head. */
  const familyBase = new Map<string, number>();
  const unsupported = (r: Rule, why: string) =>
    diagnostics.push({
      severity: "warning",
      code: "fc-engine-unsupported-rule",
      message: `${r.name ?? r.id}: ${why}`,
      file: r.origin.file,
      yamlPath: r.origin.yamlPath,
      mapping: r.name,
    });
  const byId = new Map((program.rules as Rule[]).map((r) => [r.id, r]));
  /** nearest ancestor `reference` rule: its resource owns the rule's FHIR paths */
  const ownerOf = (r: Rule): Rule | undefined => {
    for (
      let p = r.parent ? byId.get(r.parent) : undefined;
      p;
      p = p.parent ? byId.get(p.parent) : undefined
    ) {
      if (p.referenceResourceType) return p;
    }
    return undefined;
  };
  const referenced = new Map<string, ReturnType<typeof b.create>>();
  const autoChoiceRef =
    (options.untypedChoiceReference ?? defaults.untypedChoiceReference) === "auto";
  const shellIngredient =
    (options.ingredientReferenceDepth ?? defaults.ingredientReferenceDepth) === "shell";
  const perParent = (options.followedByIteration ?? defaults.followedByIteration) === "per-parent";
  /** D79: nested Medication/Substance under an ingredient/wirkstoffrelation reference slot. */
  const isIngredientShellRef = (ref: Rule): boolean => {
    if (!shellIngredient) return false;
    const rt = ref.referenceResourceType;
    if (rt !== "Medication" && rt !== "Substance") return false;
    // nested under another Medication/Substance reference (not the start resource's medication)
    const outer = ownerOf(ref);
    return !!outer &&
      (outer.referenceResourceType === "Medication" ||
        outer.referenceResourceType === "Substance");
  };
  /**
   * D25: openEHR occurrence that drives a `reference` resource. Walks to the nearest ancestor
   * with a real openehr path (not `$reference` / `$openehrRoot`) and finds which match contains
   * `node` — so each analyte CLUSTER gets its own Observation (`FollowedBy.adoc` 0..n).
   */
  const refOccOf = (ref: Rule, node?: OpenEhrValue): number => {
    if (!perParent || !node) return 0;
    // Nested hierarchy split already runs one pass (and one referenced resource) per keep
    // occurrence (stu3 BP / growth chart). Fan-out here would duplicate Observations.
    if (pass?.nested) return 0;
    let drive: Rule | undefined = ref.parent ? byId.get(ref.parent) : undefined;
    while (
      drive &&
      (!drive.openehrPath || /^\$/.test(drive.openehrPath) || drive.openehrPath === "/")
    ) {
      drive = drive.parent ? byId.get(drive.parent) : undefined;
    }
    if (!drive?.openehrPath) return 0;
    const matches = select(drive.openehrPath);
    if (matches.length <= 1) return 0;
    // Prefer occurrence-prefix match: AQL name predicates on the child path
    // (`…analyte.v1 and name/value='…'`) break string `startsWith` against the parent path
    // (`…analyte.v1`) even when the node is under that parent occurrence.
    const idx = matches.findIndex((m) => {
      const mo = m.path.occurrence;
      const no = node.path.occurrence;
      return mo.length <= no.length && mo.every((x, i) => no[i] === x);
    });
    return idx >= 0 ? idx : 0;
  };
  /** Resource handle a rule writes into; referenced resources are created (and linked) lazily. */
  const handleFor = (r: Rule, node?: OpenEhrValue): ReturnType<typeof b.create> => {
    const ref = ownerOf(r);
    if (!ref) return res;
    const occ = refOccOf(ref, node);
    const key = `${ref.id}#${occ}`;
    let h = referenced.get(key);
    if (!h) {
      h = b.create(ref.referenceResourceType!);
      referenced.set(key, h);
      if (tracer) {
        const rec = (h as { rec?: { uuid?: string; obj?: Obj } }).rec;
        tracer.registerFhirRec(rec);
        tracer.addObjWrite(ref.id, rec?.obj);
      }
      const from = handleFor(ref, node);
      try {
        let path = restamp(relOf(ref), stamps.get(ref.id) ?? []);
        const linkOcc = [occ];
        // D78: choice elements that include Reference — prefer ofType(Reference).
        if (autoChoiceRef && !/\.(?:as|ofType)\(Reference\)$/i.test(path)) {
          try {
            b.link(from, path, h, linkOcc);
          } catch (err) {
            if (
              err instanceof FhirError &&
              (err.code === "fc-fhir-choice-ambiguous" || err.code === "fc-fhir-link")
            ) {
              path = `${path}.ofType(Reference)`;
              b.link(from, path, h, linkOcc);
            } else throw err;
          }
        } else {
          b.link(from, path, h, linkOcc);
        }
        if (tracer) {
          tracer.addFhirHandle(ref.id, b.ensure(from, path, linkOcc));
        }
      } catch (err) {
        if (!(err instanceof FhirError)) throw err;
        diagnostics.push({
          severity: "warning",
          code: "fc-engine-fhir-element",
          message: `reference: ${err.message}`,
          mapping: ref.name,
        });
      }
    }
    return h;
  };
  const resolvedFhir = new Map<string, string>();
  const resolvedOpen = new Map<string, { path: string; nodes: OpenEhrValue[] }>();
  const allowedPartOccs = new Map<string, number[][]>();
  const resolveRulePaths = (r: Rule): { fhirPath: string; openehrPath: string } => {
    let fp = r.fhirPath;
    if (fp.startsWith("^")) {
      const { up, rest } = splitParentSteps(fp);
      const parentBase = r.parent
        ? (resolvedFhir.get(r.parent) ?? byId.get(r.parent)?.fhirPath ?? resourceType)
        : resourceType;
      const popped = popFhirSteps(parentBase, up);
      fp = rest ? `${popped}.${rest}` : popped;
    }
    resolvedFhir.set(r.id, fp);
    let op = r.openehrPath;
    if (op.startsWith("^")) {
      const parentBase = r.parent
        ? (resolvedOpen.get(r.parent)?.path ?? byId.get(r.parent)?.openehrPath ?? "/")
        : "/";
      op = popOpenEhrCaret(parentBase, op);
    }
    return { fhirPath: fp, openehrPath: op };
  };
  const selectRule = (r: Rule, effOpen: string): OpenEhrValue[] => {
    if (tracer) tracer.addReadPath(r.id, effOpen);
    let nodes: OpenEhrValue[];
    if (r.openehrPath.startsWith("^") && r.parent) {
      const parentNodes = resolvedOpen.get(r.parent)?.nodes ?? [];
      const dotDotPath = r.openehrPath.replace(/\^/g, "..");
      const relNodes = parentNodes.flatMap((pn) => {
        try {
          return [...source.select(dotDotPath, pn)].filter((n) => {
            if (!pass || (pass.nested && !inSplit)) return true;
            const own = pass.all.find((o) => under(n.path, o));
            return !own || pass.keep.some((k) => under(n.path, k));
          });
        } catch {
          return [];
        }
      });
      nodes = relNodes.length > 0 ? relNodes : select(effOpen);
    } else {
      nodes = select(effOpen);
    }
    const oeRes = r.openehrResolution as
      | { kind?: string; nodes?: { path: string; rmType: string }[]; remainder?: string }
      | undefined;
    if (
      nodes.length === 0 && oeRes?.kind === "attribute" &&
      oeRes.nodes?.[0]?.rmType === "ELEMENT" && oeRes.remainder &&
      !/^(value|null_flavour|name)(\/|$)/.test(oeRes.remainder)
    ) {
      const fbPath = `${oeRes.nodes[0].path}/value/${oeRes.remainder}`;
      if (tracer) tracer.addReadPath(r.id, fbPath);
      nodes = select(fbPath);
    }
    // Filter by ancestor participationsFunction (if any)
    for (
      let p = r.parent ? byId.get(r.parent) : undefined;
      p;
      p = p.parent ? byId.get(p.parent) : undefined
    ) {
      const allowed = allowedPartOccs.get(p.id);
      if (allowed) {
        nodes = nodes.filter((n) =>
          allowed.some((pref) =>
            pref.length <= n.path.occurrence.length &&
            pref.every((x, i) => n.path.occurrence[i] === x)
          )
        );
        break;
      }
    }
    if (r.participationsFunction) {
      const pm = /^(.*?(?:other_)?participations)\/(.+)$/.exec(effOpen);
      if (pm) {
        const partNodes = select(pm[1]).filter((pn) => {
          const c = canonicalValue(pn);
          const fn = (c?.function as Obj | undefined)?.value;
          return typeof fn === "string" && fn === r.participationsFunction;
        });
        const partOccs = partNodes.map((pn) => pn.path.occurrence);
        nodes = nodes.filter((n) =>
          partOccs.some((pref) =>
            pref.length <= n.path.occurrence.length &&
            pref.every((x, i) => n.path.occurrence[i] === x)
          )
        );
        allowedPartOccs.set(r.id, partOccs);
      } else {
        nodes = nodes.filter((n) => {
          const c = canonicalValue(n);
          const fn = (c?.function as Obj | undefined)?.value;
          return typeof fn === "string" && fn === r.participationsFunction;
        });
        allowedPartOccs.set(r.id, nodes.map((n) => n.path.occurrence));
      }
    }
    resolvedOpen.set(r.id, { path: effOpen, nodes });
    return nodes;
  };
  /** FHIR path of a rule relative to the resource it writes into */
  const relOf = (r: Rule) =>
    rel(resolvedFhir.get(r.id) ?? r.fhirPath, ownerOf(r)?.referenceResourceType ?? resourceType);
  /**
   * D69: topmost ancestor (or self) whose relative FHIR path equals `head` or `head.…`.
   * Sibling families (dosageRoute vs dosage slot) get distinct ids.
   */
  const familyTopId = (r: Rule, head: string): string | undefined => {
    let top: Rule | undefined;
    for (let p: Rule | undefined = r; p; p = p.parent ? byId.get(p.parent) : undefined) {
      const fp = relOf(p);
      if (fp === head || fp.startsWith(`${head}.`)) top = p;
      else if (top) break;
    }
    return top?.id;
  };
  /**
   * D69 family-append: pin the repeating head to an explicit `[i]` so where()-stamped paths
   * do not consume the family index as a filtered-match occurrence. Scoped to `dosage`
   * (KDS Medikationseintrag / MedicationStatement): other heads are left to openEHR occ.
   */
  const familyPath = (
    r: Rule,
    target: string,
    openEhrOcc: number,
  ): { path: string; occ: number } => {
    if ((options.repeatingSiblingIndex ?? defaults.repeatingSiblingIndex) !== "family-append") {
      return { path: target, occ: openEhrOcc };
    }
    const head = /^([^.([]+)/.exec(target)?.[1];
    if (head !== "dosage") return { path: target, occ: openEhrOcc };
    // MedicationAdministration.dosage is 0..1 (not an array); only Statement splits siblings.
    const root = (handleFor(r) as { rec?: { obj?: Obj } }).rec?.obj;
    const rt = String(root?.resourceType ?? resourceType);
    if (rt !== "MedicationStatement") return { path: target, occ: openEhrOcc };
    const fam = familyTopId(r, head);
    if (!fam) return { path: target, occ: openEhrOcc };
    if (!familyBase.has(fam)) {
      const arr = root?.[head];
      familyBase.set(fam, Array.isArray(arr) ? arr.length : 0);
    }
    const idx = familyBase.get(fam)! + openEhrOcc;
    if (target.startsWith(`${head}[`)) return { path: target, occ: 0 };
    return { path: target.replace(new RegExp(`^${head}`), `${head}[${idx}]`), occ: 0 };
  };
  /** rule ids excluded by a failed openehrCondition (children inherit) */
  const skipped = new Set<string>();
  /** where() stamps per rule id, inherited by children: relative prefix -> prefix.where(...) */
  const stamps = new Map<string, { prefix: string; where: string }[]>();
  /** stamps whose root is not on the rule's own path: applied once the subtree wrote a value */
  const pending: { id: string; root: string; attr: string; value: string; rule: Rule }[] = [];
  const wrote = new Set<string>();
  const markWrote = (r: Rule) => {
    for (let id: string | undefined = r.id; id && !wrote.has(id); id = byId.get(id)?.parent) {
      wrote.add(id);
    }
  };
  const restamp = (target: string, list: { prefix: string; where: string }[]) => {
    for (const { prefix, where } of [...list].sort((a, b) => b.prefix.length - a.prefix.length)) {
      if (target === prefix || target.startsWith(`${prefix}.`)) {
        target = `${prefix}.${where}${target.slice(prefix.length)}`;
      }
    }
    return target;
  };
  /** FHIR condition root -> path relative to the resource ("" = the resource itself) */
  const fhirRoot = (r: Rule, root: string): string => {
    const parent = r.parent ? byId.get(r.parent) : undefined;
    const scope = parent
      ? (parent.referenceResourceType && ownerOf(r) === parent ? "" : relOf(parent))
      : "";
    const m = /^\$(resource|fhirRoot)(?:\.(.*))?$/.exec(root);
    const base = m ? (m[1] === "resource" ? "" : scope) : scope;
    const tail = m ? m[2] ?? "" : root;
    return [base, tail].filter(Boolean).join(".");
  };
  /** Values of an openEHR condition attribute below the (absolute) condition root. */
  const openehrValues = (abs: string, attr: string, rmType = false): (string | undefined)[] => {
    const segs = attr.split("/").filter(Boolean);
    let k = 0;
    while (k < segs.length && segs[k].includes("[")) k++;
    const nodes = select([abs, ...segs.slice(0, k)].join("/"));
    let rmPart = segs.slice(k).join("/");
    return nodes.map((n) => {
      if (rmType) {
        const t = canonicalValue(n)?._type;
        return typeof t === "string" ? t : undefined;
      }
      if (n.rmType === "ELEMENT") rmPart = rmPart.replace(/^value(\/|$)/, "");
      const v = canonicalValue(n);
      return rmPart ? jsonAt(v, rmPart) : (v?.value as string | undefined);
    });
  };
  /** false when an openehrCondition excludes the rule; throws ConditionError on unknown shapes */
  const openehrOk = (r: Rule): boolean => {
    const list = conditionsOf(r.openehrCondition).map(normalise);
    const res = (r as { conditionResolutions?: { path: string }[] }).conditionResolutions ?? [];
    if (list.length !== res.length) {
      throw new ConditionError(`${list.length} openehrCondition(s), ${res.length} resolved roots`);
    }
    if (!tracer) {
      return list.every((c: Cond, i) =>
        holds(c, c.attributes.flatMap((a) => openehrValues(res[i].path, a, c.operator === "type")))
      );
    }
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const rootPath = res[i].path;
      for (const a of c.attributes) {
        tracer.addReadPath(r.id, a ? `${rootPath === "/" ? "" : rootPath}/${a}` : rootPath);
      }
      if (c.attributes.length === 0) tracer.addReadPath(r.id, rootPath);
      const passed = holds(
        c,
        c.attributes.flatMap((a) => openehrValues(rootPath, a, c.operator === "type")),
      );
      tracer.addConditionVerdict(r.id, "openehr", c.operator, passed, `oe#${i}`);
      if (!passed) return false;
    }
    return true;
  };

  /** nearest enclosing split owner (`reference` or direct `slotArchetype` rule) of a rule, for nested split passes */
  const splitOwnerOf = (r: Rule): string | undefined => {
    for (let p: Rule | undefined = r; p; p = p.parent ? byId.get(p.parent) : undefined) {
      if (pass?.nested?.owners.has(p.id)) return p.id;
    }
    return undefined;
  };
  for (const r of program.rules as Rule[]) {
    if (r.direction === "fhir->openehr") {
      if (tracer) tracer.setOutcome(r.id, "skipped-direction");
      continue;
    }
    const { openehrPath: effOpen } = resolveRulePaths(r);
    if (pass?.nested) {
      const o = splitOwnerOf(r);
      if (o ? o !== pass.nested.owner : !pass.nested.first) continue;
      inSplit = o !== undefined;
    }
    // D79: skip nested Medication/Substance under wirkstoffrelation (and their children).
    {
      const own = ownerOf(r);
      if (own && isIngredientShellRef(own)) {
        skipped.add(r.id);
        if (tracer) tracer.setOutcome(r.id, "skipped-condition");
        continue;
      }
      if (r.referenceResourceType && isIngredientShellRef(r)) {
        skipped.add(r.id);
        if (tracer) tracer.setOutcome(r.id, "skipped-condition");
        continue;
      }
    }
    if (r.parent && skipped.has(r.parent)) {
      skipped.add(r.id);
      if (tracer) tracer.setOutcome(r.id, "skipped-condition");
      continue;
    }
    const inherited = r.parent ? stamps.get(r.parent) ?? [] : [];
    if (inherited.length) stamps.set(r.id, inherited);
    const hasManualFhir = !r.manual || r.manual.some((m) => m.fhir?.length);
    if (r.openehrCondition || (r.fhirCondition && hasManualFhir)) {
      try {
        if (r.openehrCondition && !openehrOk(r)) {
          skipped.add(r.id);
          if (tracer) tracer.setOutcome(r.id, "skipped-condition");
          continue;
        }
        const own: { prefix: string; where: string }[] = [];
        for (
          const c of r.fhirCondition && hasManualFhir
            ? conditionsOf(r.fhirCondition).map(normalise)
            : []
        ) {
          const where = stampWhere(c);
          if (!where) continue; // empty / not empty / not of: nothing to stamp when creating
          const root = fhirRoot(r, c.root);
          const t = relOf(r);
          if (t === root || t.startsWith(`${root}.`)) {
            if (!inherited.some((x) => x.prefix === root && x.where === where)) {
              own.push({ prefix: root, where });
            }
          } else {
            pending.push({ id: r.id, root, attr: c.attributes[0], value: c.criteria[0], rule: r });
          }
        }
        if (own.length) stamps.set(r.id, [...inherited, ...own]);
      } catch (e) {
        if (!(e instanceof ConditionError)) throw e;
        unsupported(r, e.message);
        skipped.add(r.id);
        if (tracer) tracer.setOutcome(r.id, "error");
        continue;
      }
    }
    const target = restamp(relOf(r), stamps.get(r.id) ?? []);
    if (r.mappingCode) {
      const codeName = extractMappingCode(String(r.mappingCode)).code;
      if (tracer) tracer.setCodec(r.id, codeName);
      const handler = resolveMappingCode(String(r.mappingCode), options.hooks?.mappingCode);
      if (!handler?.toFhir) {
        const sev = options.unknownMappingCode ?? defaults.unknownMappingCode;
        diagnostics.push({
          severity: sev === "error" ? "error" : "warning",
          code: sev === "error" ? "fc-engine-mapping-code" : "fc-engine-unsupported-rule",
          message: `${r.name ?? r.id}: mappingCode ${codeName}`,
          file: r.origin.file,
          yamlPath: r.origin.yamlPath,
          mapping: r.name,
        });
        if (tracer) tracer.setOutcome(r.id, "error");
        continue;
      }
      const selected = effOpen ? selectRule(r, effOpen) : [];
      // Leaf rules skip quietly when the openEHR path matches nothing. generateNarrative (and
      // other codes that read the FHIR side) still run once with an empty node list.
      const needsOpenEhr = codeName !== "generateNarrative";
      if (needsOpenEhr && effOpen && selected.length === 0) {
        if (tracer) tracer.setOutcome(r.id, "skipped-empty");
        continue;
      }
      const passes = selected.length > 0 ? selected : [undefined];
      const stampMode = options.mappingCodeFhirStamp ?? defaults.mappingCodeFhirStamp;
      const selectRel = (path: string, from?: OpenEhrValue) => {
        if (tracer) tracer.addReadPath(r.id, from?.path?.path ? `${from.path.path}/${path}` : path);
        return [...source.select(path, from)].filter((n) => {
          if (!pass || (pass.nested && !inSplit)) return true;
          const own = pass.all.find((o) => under(n.path, o));
          return !own || pass.keep.some((k) => under(n.path, k));
        });
      };
      let anyOk = false;
      let wroteAny = false;
      let hadWriteErr = false;
      for (let occ = 0; occ < passes.length; occ++) {
        const node = passes[occ];
        const nodes = node ? [node] : [];
        const resourceObj = (): Obj | undefined => {
          const h = handleFor(r, node) as { rec?: { obj?: Obj } };
          return h.rec?.obj;
        };
        /** D100: owning BackboneElement (e.g. Composition.section.where(...)) for narrative entry. */
        const focusObj = (): Obj | undefined => {
          if (stampMode === "bare") return resourceObj();
          const parentPath = target.includes(".") ? target.slice(0, target.lastIndexOf(".")) : "";
          if (!parentPath) return resourceObj();
          try {
            const h = b.ensure(handleFor(r, node), parentPath, [0]) as { obj?: Obj };
            return h.obj ?? resourceObj();
          } catch {
            return resourceObj();
          }
        };
        const ok = handler.toFhir({
          rule: r as unknown as MappingCodeRule,
          composition: composition as Obj,
          template,
          nodes,
          select: selectRel,
          write: (fp, value, writeOcc = occ) => {
            const relPath = rel(fp, ownerOf(r)?.referenceResourceType ?? resourceType);
            try {
              // D100: inherit parent fhirCondition where() stamps (section.where(...).text).
              const stamped = stampMode === "bare"
                ? relPath
                : restamp(relPath, stamps.get(r.id) ?? []);
              const pinned = familyPath(r, stamped, writeOcc);
              const h = b.ensure(handleFor(r, node), pinned.path, [pinned.occ]);
              // Merge object values into an existing complex element so sibling mappingCodes
              // (timingToDaily + dosageDuration → Timing.repeat) compose instead of replacing.
              if (value && typeof value === "object" && !Array.isArray(value)) {
                const cur = (h as { obj?: Obj }).obj;
                if (cur && typeof cur === "object") {
                  const hadKeys = tracer ? Object.keys(cur).length > 0 : false;
                  Object.assign(cur, value as Obj);
                  if (tracer) {
                    tracer.registerFhirRec((h as { rec?: { uuid?: string; obj?: Obj } }).rec);
                    if (hadKeys) {
                      for (const k of Object.keys(value as Obj)) tracer.addPropWrite(r.id, cur, k);
                    } else {
                      tracer.addFhirHandle(r.id, h);
                    }
                  }
                } else {
                  b.set(h, "", value as never);
                  if (tracer) tracer.addFhirHandle(r.id, h);
                }
              } else {
                b.set(h, "", value as never);
                if (tracer) tracer.addFhirHandle(r.id, h);
              }
              wroteAny = true;
              markWrote(r);
            } catch (err) {
              if (!(err instanceof FhirError)) throw err;
              hadWriteErr = true;
              diagnostics.push({
                severity: "warning",
                code: "fc-engine-fhir-element",
                message: err.message,
                mapping: r.name,
              });
            }
          },
          currentResource: codeName === "generateNarrative" ? focusObj : resourceObj,
          bundleResources: () => b.resources() as Obj[],
          bundleEntries: () =>
            (b.bundle("collection").entry ?? []) as {
              fullUrl?: string;
              resource?: Obj;
            }[],
          narrativeStyle: options.narrativeStyle ?? defaults.narrativeStyle,
          narrativeFailure: options.narrativeFailure ?? defaults.narrativeFailure,
          narrativeEntryScope: options.narrativeEntryScope ?? defaults.narrativeEntryScope,
          narrativeDeviceColumn: options.narrativeDeviceColumn ?? defaults.narrativeDeviceColumn,
          emptyNarrative: options.emptyNarrative ?? defaults.emptyNarrative,
          narrativeXml: options.narrativeXml ?? defaults.narrativeXml,
          timingEventWhen: options.timingEventWhen ?? defaults.timingEventWhen,
          ratioToFhir: options.ratioToFhir ?? defaults.ratioToFhir,
          dosageDurationToFhir: options.dosageDurationToFhir ?? defaults.dosageDurationToFhir,
          diagnostics,
        });
        if (ok) anyOk = true;
      }
      if (!anyOk) {
        // D68: handler declined (missing children / unconvertible value) vs D60 unknown code.
        const empty = options.mappingCodeEmpty ?? defaults.mappingCodeEmpty;
        if (empty === "skip") {
          if (tracer) tracer.setOutcome(r.id, hadWriteErr ? "error" : "skipped-empty");
          continue;
        }
        const tgtType = ownerOf(r)?.referenceResourceType ?? resourceType;
        const mandatory = empty === "error" || (fhir.isRequired?.(tgtType, target) ?? true);
        diagnostics.push({
          severity: mandatory ? "error" : "warning",
          code: mandatory ? "fc-engine-mapping-code" : "fc-engine-mapping-code-empty",
          message: `${r.name ?? r.id}: mappingCode ${codeName} wrote nothing${
            mandatory ? "" : " (optional target skipped)"
          }`,
          mapping: r.name,
        });
        if (tracer) tracer.setOutcome(r.id, mandatory || hadWriteErr ? "error" : "skipped-empty");
      } else if (tracer) {
        tracer.setOutcome(
          r.id,
          wroteAny ? "applied" : hadWriteErr ? "error" : "skipped-empty",
        );
      }
      continue;
    }
    if (r.link && (options.linkRules ?? defaults.linkRules) === "ignore") {
      diagnostics.push({
        severity: "info",
        code: "fc-engine-link-ignored",
        message: `${r.name ?? r.id}: link rule not executed (linkRules: ignore)`,
        file: r.origin.file,
        yamlPath: r.origin.yamlPath,
        mapping: r.name,
      });
      if (tracer) tracer.setOutcome(r.id, "skipped-condition");
      continue;
    }
    if (r.link) {
      if (tracer) tracer.setCodec(r.id, "DV_EHR_URI|Reference");
      if (!effOpen) {
        if (tracer) tracer.setOutcome(r.id, "skipped-empty");
        continue;
      }
      const spec = r.link as LinkSpec;
      const linkSelectPath = effOpen.replace(/\/links$/, "") || "/";
      const found = selectRule(r, linkSelectPath);
      if (found.length === 0) {
        if (tracer) tracer.setOutcome(r.id, "skipped-empty");
        continue;
      }
      const all = options.occurrences === "first" ? found.slice(0, 1) : found;
      const bundleMid = finish(b.bundle("collection"), pruneShells);
      let refOcc = 0;
      let linkWrote = false;
      let linkErr = false;
      for (const node of all) {
        const canon = canonicalValue(node);
        let links = linksOnCanonical(canon);
        const absPath = node.path.path;
        if (links.length === 0 && absPath.endsWith("/links")) {
          const parent = select(absPath.replace(/\/links$/, "") || "/");
          if (parent[0]) links = linksOnCanonical(canonicalValue(parent[0]));
        }
        const refs = readLinksToReferences(links, spec, bundleMid, cctx(effOpen));
        for (const ref of refs) {
          try {
            const h = b.ensure(handleFor(r), target, [refOcc++]);
            b.set(h, "", ref as never);
            if (tracer) tracer.addFhirHandle(r.id, h);
            linkWrote = true;
            markWrote(r);
          } catch (err) {
            if (!(err instanceof FhirError)) throw err;
            linkErr = true;
            diagnostics.push({
              severity: "warning",
              code: "fc-engine-fhir-element",
              message: err.message,
              mapping: r.name,
            });
          }
        }
      }
      if (tracer) {
        tracer.setOutcome(r.id, linkWrote ? "applied" : linkErr ? "error" : "skipped-empty");
      }
      continue;
    }
    if (r.referenceResourceType) continue; // structural: the referenced resource is created on first write
    if (r.hierarchy) {
      unsupported(r, "hierarchy");
      if (tracer) tracer.setOutcome(r.id, "error");
      continue;
    }
    // structural parents; a `manual` block on a structural rule (`type: NONE`) still applies
    if ((r.slotArchetype || r.withType === "NONE" || parents.has(r.id)) && !r.manual) {
      if (effOpen) selectRule(r, effOpen);
      // D141 `map`: a followedBy parent on an ELEMENT also writes the element's own value
      if (
        parentValueMode === "map" && parents.has(r.id) && !r.slotArchetype &&
        r.withType !== "NONE" && effOpen && target && !/^\$/.test(effOpen)
      ) {
        const found = selectRule(r, effOpen).filter((n) => n.rmType === "ELEMENT");
        for (let occ = 0; occ < found.length; occ++) {
          if (!canonicalValue(found[occ])?._type) continue;
          const pinned = familyPath(r, target, occ);
          try {
            mapValue(r, pinned.path, found[occ], pinned.occ);
          } catch (err) {
            // the parent path is a structure the children fill; its value does not fit there
            if (!(err instanceof FhirError)) throw err;
          }
        }
      }
      continue;
    }
    if (r.manual) {
      if (!r.manual.some((m) => m.fhir?.length)) {
        if (tracer) tracer.setOutcome(r.id, "skipped-direction");
        continue; // openEHR-side manual values (to-openEHR only)
      }
      const gateNodes = effOpen ? selectRule(r, effOpen) : [];
      if (effOpen && gateNodes.length === 0) {
        if (tracer) tracer.setOutcome(r.id, "skipped-empty");
        continue;
      }
      // manual items that carry openEHR values are selected by the actual openEHR value
      const gateValue = gateNodes[0] ? canonicalValue(gateNodes[0]) : undefined;
      let manualCondErr = false;
      const entries = r.manual.flatMap((m, mi) => {
        const conds = (m as { openehr?: { path: string; value: unknown }[] }).openehr ?? [];
        if (conds.length) {
          let allMatch = true;
          for (const c of conds) {
            const passed = c.path === "value" || jsonAt(gateValue, c.path) === String(c.value);
            if (tracer) {
              tracer.addConditionVerdict(r.id, "openehr", "one of", passed, `man#${mi}#${c.path}`);
            }
            if (!passed) {
              allMatch = false;
              if (!tracer) break;
            }
          }
          if (!allMatch) return [];
        }
        // the entry's own openehrCondition selects it by the openEHR value
        const own = conditionsOf((m as { openehrCondition?: unknown }).openehrCondition);
        if (own.length) {
          const roots = (r as { manualConditionRoots?: (string | undefined)[][] })
            .manualConditionRoots?.[mi] ?? [];
          try {
            const normOwn = own.map(normalise);
            let ok = true;
            for (let i = 0; i < normOwn.length; i++) {
              const c = normOwn[i];
              if (tracer && roots[i] !== undefined) tracer.addReadPath(r.id, roots[i]);
              const passed = roots[i] !== undefined &&
                holds(
                  c,
                  c.attributes.flatMap((a) => openehrValues(roots[i]!, a, c.operator === "type")),
                );
              if (tracer) {
                tracer.addConditionVerdict(
                  r.id,
                  "openehr",
                  c.operator,
                  passed,
                  `manCond#${mi}#${i}`,
                );
              }
              if (!passed) {
                ok = false;
                break;
              }
            }
            if (!ok) return [];
          } catch (e) {
            if (!(e instanceof ConditionError)) throw e;
            unsupported(r, e.message);
            manualCondErr = true;
            return [];
          }
        }
        const entryStamps: { prefix: string; where: string }[] = [];
        const entryPending: { root: string; attr: string; value: string }[] = [];
        const fc = (m as { fhirCondition?: unknown }).fhirCondition;
        if (fc) {
          try {
            for (const c of conditionsOf(fc).map(normalise)) {
              const where = stampWhere(c);
              if (!where) continue;
              const root = fhirRoot(r, c.root);
              const t = relOf(r);
              if (t === root || t.startsWith(`${root}.`)) {
                entryStamps.push({ prefix: root, where });
              } else {
                entryPending.push({ root, attr: c.attributes[0], value: c.criteria[0] });
              }
            }
          } catch (e) {
            if (!(e instanceof ConditionError)) throw e;
            unsupported(r, e.message);
            manualCondErr = true;
            return [];
          }
        }
        return (m.fhir ?? []).map((e) => ({ e, entryStamps, entryPending }));
      });
      if (entries.length === 0) {
        if (tracer) tracer.setOutcome(r.id, manualCondErr ? "error" : "skipped-condition");
        continue;
      }
      // several manual rules on one repeating target append (distinct elements), D20-style merge only within a rule
      let n: number | undefined;
      // FollowedBy.adoc: a manual block below a repeating parent runs once per parent occurrence
      // (one `code.coding` per component), the same occurrence its leaf siblings write.
      // Only constant stamps: entries selected by an openEHR value pick their own occurrence.
      const constant = !r.openehrCondition &&
        r.manual.every((m) =>
          !((m as { openehr?: unknown[] }).openehr?.length) &&
          !conditionsOf((m as { openehrCondition?: unknown }).openehrCondition).length
        );
      const occs = constant && gateNodes.length > 1 && options.occurrences !== "first"
        ? gateNodes.map((_, i) => i)
        : [0];
      let manualWrote = false;
      let manualErr = false;
      for (const occ of occs) {
        n ??= nextManualCount(handleFor(r), target);
        for (const { e, entryStamps, entryPending } of entries) {
          try {
            const ep = e.path ?? "";
            const mp0 =
              ep === "$fhirRoot" || ep.startsWith("$fhirRoot.") || ep.startsWith("$fhirRoot[")
                ? (target
                  ? `${target}${ep.slice("$fhirRoot".length)}`
                  : ep.slice("$fhirRoot".length).replace(/^\./, ""))
                : ep === "$resource" || ep.startsWith("$resource.") || ep.startsWith("$resource[")
                ? ep.slice("$resource".length).replace(/^\./, "")
                : [target, ep].filter(Boolean).join(".");
            const mp = entryStamps.length ? restamp(mp0, entryStamps) : mp0;
            const h = b.ensure(handleFor(r), mp, [occ, n]);
            b.set(h, "", e.value as never);
            if (tracer) tracer.addFhirHandle(r.id, h);
            manualWrote = true;
            markWrote(r);
            for (const p of entryPending) {
              const ph = b.ensure(handleFor(r), [p.root, p.attr].filter(Boolean).join("."));
              b.set(ph, "", p.value as never);
              if (tracer) tracer.addFhirHandle(r.id, ph);
            }
          } catch (err) {
            if (!(err instanceof FhirError)) throw err;
            manualErr = true;
            diagnostics.push({
              severity: "warning",
              code: "fc-engine-fhir-element",
              message: err.message,
              mapping: r.name,
            });
          }
        }
      }
      if (tracer) {
        tracer.setOutcome(r.id, manualWrote ? "applied" : manualErr ? "error" : "skipped-empty");
      }
      continue;
    }
    if (!effOpen || !target) {
      if (tracer) tracer.setOutcome(r.id, "skipped-empty");
      continue;
    }
    const found = selectRule(r, effOpen);
    if (found.length === 0) {
      if (tracer) tracer.setOutcome(r.id, "skipped-empty");
      continue;
    }
    const all = options.occurrences === "first" ? found.slice(0, 1) : found; // D14
    // D33 (observed): `x.as(Period)` parts are deferred; the Period is dropped when another type filled `x[x]`
    const pm = /^(.*\.(?:as|ofType)\(Period\))\.(start|end)$/.exec(target);
    if (pm) {
      const g = periods.get(pm[1]) ?? new Map();
      g.set(pm[2], { r, target, all });
      periods.set(pm[1], g);
      continue;
    }
    for (let occ = 0; occ < all.length; occ++) {
      const pinned = familyPath(r, target, occ);
      mapValue(r, pinned.path, all[occ], pinned.occ);
    }
  }
  for (const [pbase, g] of periods) {
    // D33 (observed): openFHIR drops the Period when another type already filled the same choice element
    const choice = rel(pbase.replace(/\.(?:as|ofType)\(Period\)$/, ""));
    const built = b.resources()[firstOwn] as Obj;
    if (
      Object.keys(built).some((k) =>
        k.startsWith(choice) && k !== `${choice}Period` && k.length > choice.length
      )
    ) {
      if (tracer) { for (const { r } of g.values()) tracer.setOutcome(r.id, "skipped-condition"); }
      continue;
    }
    for (const { r, target, all } of g.values()) {
      for (let occ = 0; occ < all.length; occ++) {
        const pinned = familyPath(r, target, occ);
        mapValue(r, pinned.path, all[occ], pinned.occ);
      }
    }
  }
  for (const p of pending) {
    if (!wrote.has(p.id)) continue;
    try {
      const h = handleFor(p.rule);
      const sh = b.ensure(h, [p.root, p.attr].filter(Boolean).join("."));
      b.set(sh, "", p.value as never);
      if (tracer) tracer.addFhirHandle(p.id, sh);
    } catch (err) {
      if (!(err instanceof FhirError)) throw err;
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-fhir-element",
        message: `fhirCondition stamp: ${err.message}`,
        mapping: byId.get(p.id)?.name,
      });
    }
  }
  if (tracer) {
    for (const r of program.rules as Rule[]) {
      if (wrote.has(r.id)) tracer.setOutcome(r.id, "applied");
    }
  }
  const bundle = emitBundle(b, resourceType, options, defaults, pruneShells, program);
  if (tracer && !pass) {
    return { bundle, diagnostics, trace: tracer.finalizeFhir(bundle) };
  }
  return { bundle, diagnostics };

  function mapValue(r: Rule, target: string, node: OpenEhrValue, occ: number): void {
    const dv = canonicalValue(node);
    const rm = dv?._type as string | undefined;
    if (!dv || !rm) {
      if (node.rmType === "ELEMENT" && node.value && typeof node.value === "object") {
        const elCanon = JSON.parse(ser.serialize(node.value as never)) as Obj;
        if (isRec(elCanon.null_flavour)) {
          const nfRes = defaultRegistry.get("NULL_FLAVOUR", "code")?.toFhir(
            elCanon,
            cctx(r.openehrPath),
          );
          if (nfRes) diagnostics.push(...nfRes.diagnostics);
          if (nfRes?.ok) {
            try {
              const darPath = `${
                target.replace(/\.(?:as|ofType)\([^)]*\)$/, "")
              }.extension('http://hl7.org/fhir/StructureDefinition/data-absent-reason').valueCode`;
              const h = b.ensure(handleFor(r, node), darPath, [occ]);
              b.set(h, "", nfRes.value as never);
              if (tracer) {
                tracer.addFhirHandle(r.id, h);
                tracer.setCodec(r.id, "NULL_FLAVOUR|code");
                tracer.setOutcome(r.id, "applied");
              }
              markWrote(r);
              return;
            } catch (e) {
              if (!(e instanceof FhirError)) throw e;
              if (tracer) tracer.setOutcome(r.id, "error");
              diagnostics.push({
                severity: "warning",
                code: "fc-engine-fhir-element",
                message: e.message,
                mapping: r.name,
              });
              return;
            }
          }
        }
      }
      if (tracer) tracer.setOutcome(r.id, "skipped-empty");
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-no-value",
        message: `${r.openehrPath}: node has no typed value`,
        mapping: r.name,
      });
      return;
    }
    let done = false;
    // Enumeration → code (HAPI), DateTimeType → dateTime, …
    const pre = /^(.*)\.(?:as|ofType)\((\w+?)(?:Type)?\)$/.exec(target);
    const fixed = pre ? normalizeFhirpathType(pre[2]) : undefined;
    let candidates = fixed
      ? defaultRegistry.fhirTypesFor(rm).filter((t) => t.toLowerCase() === fixed.toLowerCase())
      : defaultRegistry.fhirTypesFor(rm);
    // D96: abstract EVENT with `width` → Period (INTERVAL_EVENT), not point-in-time first.
    if (
      !fixed && rm === "EVENT" && isRec(dv) && dv.width !== undefined &&
      (options.eventEffective ?? defaults.eventEffective) === "period-when-width"
    ) {
      candidates = [
        ...candidates.filter((t) => t === "Period"),
        ...candidates.filter((t) => t !== "Period"),
      ];
    }
    // D94: percent DV_PROPORTION -> Quantity before Ratio when proportionQuantity is "percent".
    if (
      !fixed && rm === "DV_PROPORTION" && isRec(dv) &&
      (dv.type === 2 || dv.type === "percent") &&
      (options.proportionQuantity ?? defaults.proportionQuantity) === "percent"
    ) {
      candidates = [
        ...candidates.filter((t) => t === "Quantity"),
        ...candidates.filter((t) => t !== "Quantity"),
      ];
    }
    // D25: under a reference fan-out, each parent occurrence owns a resource; leaf fields are
    // singular on that resource (do not index code[i] across analytes onto one Observation).
    const refOwner = ownerOf(r);
    let fanOut = false;
    if (refOwner && perParent && !pass?.nested) {
      let drive: Rule | undefined = refOwner.parent ? byId.get(refOwner.parent) : undefined;
      while (
        drive &&
        (!drive.openehrPath || /^\$/.test(drive.openehrPath) || drive.openehrPath === "/")
      ) {
        drive = drive.parent ? byId.get(drive.parent) : undefined;
      }
      fanOut = !!(drive?.openehrPath && select(drive.openehrPath).length > 1);
    }
    for (const t of candidates) {
      let handle: ReturnType<typeof b.ensure> | undefined;
      const typed = pre ? `${pre[1]}.ofType(${t})` : `${target}.ofType(${t})`;
      // convert first: a referenced resource is only created once a value is actually written
      const out = defaultRegistry.get(rm, t)!.toFhir(dv, cctx(r.openehrPath));
      let fanOutState: { map: Map<string, number>; occ: number } | undefined;
      if (out.ok) {
        let writeOcc = occ;
        try {
          // D67 both: if timingToDaily already filled `when`, append rather than overwrite.
          if (fanOut) {
            const rh = handleFor(r, node);
            const hKey = ((rh as { rec?: object }).rec ?? rh) as object;
            let ruleCounts = fanOutOccs.get(hKey);
            if (!ruleCounts) {
              ruleCounts = new Map();
              fanOutOccs.set(hKey, ruleCounts);
            }
            writeOcc = ruleCounts.get(r.id) ?? 0;
            fanOutState = { map: ruleCounts, occ: writeOcc };
          }
          if (
            (options.timingEventWhen ?? defaults.timingEventWhen) === "both" &&
            t === "code" &&
            /(?:^|\.)when(?:\.|$)/.test(target)
          ) {
            const root = (handleFor(r, node) as { rec?: { obj?: Obj } }).rec?.obj;
            const whenPath = (pre ? pre[1] : target).replace(/\.(?:as|ofType)\([^)]*\)$/, "");
            let cur: unknown = root;
            for (const raw of whenPath.split(".").filter(Boolean)) {
              const sm = /^([^[]+)(?:\[(\d+)\])?$/.exec(raw);
              if (!sm || !cur || typeof cur !== "object") {
                cur = undefined;
                break;
              }
              cur = (cur as Obj)[sm[1]];
              if (sm[2] !== undefined) {
                cur = Array.isArray(cur) ? cur[Number(sm[2])] : undefined;
              } else if (Array.isArray(cur) && raw !== whenPath.split(".").pop()) {
                cur = cur[0];
              }
            }
            if (Array.isArray(cur) && cur.length > writeOcc) writeOcc = cur.length;
          }
          handle = b.ensure(handleFor(r, node), typed, [writeOcc]);
        } catch (e) {
          if (e instanceof FhirError && e.code === "fc-fhir-choice-type") {
            if (!pre && rm === "DV_INTERVAL" && t === "Range") {
              try {
                const candidate = b.ensure(handleFor(r, node), target, [writeOcc]);
                const cType = (candidate as { ctx?: { type?: string } }).ctx?.type;
                if (
                  cType === "BackboneElement" ||
                  /(?:^|\.)referenceRange(?:\[\d+\])?$/.test(target)
                ) {
                  handle = candidate;
                }
              } catch {
                // fall through to continue
              }
            }
            if (!handle) continue;
          } else if (
            e instanceof FhirError &&
            (e.code === "fc-fhir-unknown-element" || e.code === "fc-fhir-choice-filled")
          ) {
            if (tracer) tracer.setOutcome(r.id, "error");
            diagnostics.push({
              severity: "warning",
              code: "fc-engine-fhir-element",
              message: e.message,
              mapping: r.name,
            });
            done = true;
            break;
          } else {
            throw e;
          }
        }
      }
      diagnostics.push(...out.diagnostics);
      if (out.ok) {
        let v: unknown = out.value;
        // D32: invent Coding.display from DV_CODED_TEXT.value when preferred_term is absent
        if (
          (options.inventCodingDisplay ?? defaults.inventCodingDisplay) === "value" &&
          rm === "DV_CODED_TEXT" && t === "CodeableConcept"
        ) {
          v = structuredClone(v);
          for (const c of ((v as Obj).coding as Obj[] | undefined) ?? []) {
            c.display ??= dv.value;
          }
        }
        const termHook = options.hooks?.terminology;
        if (
          termHook && (rm === "DV_CODED_TEXT" || rm === "CODE_PHRASE") &&
          (t === "CodeableConcept" || t === "Coding" || t === "code")
        ) {
          const oeBase = r.openehrPath?.replace(/\/value$/, "");
          const tplNode = r.openehrPath
            ? (template.nodes.get(r.openehrPath) ?? template.resolve(r.openehrPath)[0])
            : undefined;
          const tplVal = oeBase
            ? (template.nodes.get(`${oeBase}/value`) ?? template.resolve(`${oeBase}/value`)[0])
            : undefined;
          const vs = tplVal?.referenceSet ?? tplNode?.referenceSet ??
            tplVal?.valueSet?.terminology ?? tplNode?.valueSet?.terminology;
          const targetSys = options.terminologies?.[target] ??
            options.terminologies?.[r.fhirPath] ??
            options.terminologies?.[target.replace(/^[A-Z]\w*\./, "")] ??
            options.terminologies?.[r.fhirPath.replace(/^[A-Z]\w*\./, "")];
          let codeStr: string | undefined;
          let sysStr: string | undefined;
          let dispStr: string | undefined;
          let primary: Obj | undefined;
          if (t === "code") {
            codeStr = typeof v === "string" ? v : undefined;
            const cp = rm === "DV_CODED_TEXT" ? (dv.defining_code as Obj | undefined) : (dv as Obj);
            const tid = isRec(cp?.terminology_id) ? String(cp.terminology_id.value ?? "") : "";
            sysStr = tid || undefined;
            dispStr = rm === "DV_CODED_TEXT"
              ? (typeof dv.value === "string" ? dv.value : undefined)
              : (typeof cp?.preferred_term === "string" ? cp.preferred_term : undefined);
          } else if (t === "Coding") {
            v = structuredClone(v);
            const vo = v as Obj;
            codeStr = typeof vo.code === "string" ? vo.code : undefined;
            sysStr = typeof vo.system === "string" ? vo.system : undefined;
            dispStr = typeof vo.display === "string" ? vo.display : undefined;
          } else {
            v = structuredClone(v);
            const vo = v as Obj;
            const codings = Array.isArray(vo.coding) ? (vo.coding as Obj[]) : [];
            primary = codings[0];
            codeStr = typeof primary?.code === "string" ? primary.code : undefined;
            sysStr = typeof primary?.system === "string" ? primary.system : undefined;
            dispStr = typeof primary?.display === "string" ? primary.display : undefined;
          }
          const applyFhirPatch = (
            patch: { system?: string; code?: string; display?: string },
            fallbackSys?: string,
          ) => {
            const nextSys = patch.system ?? fallbackSys;
            if (nextSys) sysStr = nextSys;
            if (patch.code) codeStr = patch.code;
            if (patch.display) dispStr = patch.display;
            if (t === "code") {
              if (patch.code) v = patch.code;
            } else if (t === "Coding") {
              const vo = v as Obj;
              if (nextSys) vo.system = nextSys;
              if (patch.code) vo.code = patch.code;
              if (patch.display) vo.display = patch.display;
            } else if (primary) {
              const vo = v as Obj;
              if (nextSys) primary.system = nextSys;
              if (patch.code) primary.code = patch.code;
              if (patch.display) {
                primary.display = patch.display;
                vo.text ??= patch.display;
              }
            }
          };
          if (codeStr) {
            if (termHook.resolve && (!sysStr || !dispStr)) {
              const r0 = syncResult(termHook.resolve({
                code: codeStr,
                system: sysStr,
                valueSet: vs ?? targetSys,
                dataPath: r.fhirPath,
                direction: "toFhir",
              }));
              if (r0) applyFhirPatch(r0);
            }
            if (termHook.translate && targetSys && sysStr !== targetSys) {
              const t0 = syncResult(termHook.translate(
                { system: sysStr, code: codeStr, display: dispStr },
                targetSys,
              ));
              if (t0) {
                applyFhirPatch(t0, targetSys);
                if (termHook.resolve && (!dispStr || !sysStr)) {
                  const r1 = syncResult(termHook.resolve({
                    code: codeStr,
                    system: sysStr,
                    valueSet: vs ?? targetSys,
                    dataPath: r.fhirPath,
                    direction: "toFhir",
                  }));
                  if (r1) applyFhirPatch(r1);
                }
              }
            }
            if (termHook.validate && vs) {
              const valid = syncResult(termHook.validate(
                { system: sysStr, code: codeStr, display: dispStr },
                vs,
              ));
              if (valid === false) {
                diagnostics.push({
                  severity: "warning",
                  code: "fc-terminology-invalid",
                  message: `${r.name ?? r.id}: code '${codeStr}' failed validation against '${vs}'`,
                  mapping: r.name,
                  file: r.origin.file,
                  yamlPath: r.origin.yamlPath,
                });
              }
            }
          }
        }
        b.set(handle!, "", v as never);
        if (tracer) {
          tracer.addFhirHandle(r.id, handle!);
          tracer.setCodec(r.id, `${rm}|${t}`);
          tracer.setOutcome(r.id, "applied");
        }
        if (fanOutState) fanOutState.map.set(r.id, fanOutState.occ + 1);
        markWrote(r);
        done = true;
        break;
      }
      // D94/D95: a gated codec may refuse; try the next FHIR type (e.g. Ratio before Quantity).
    }
    if (!done) {
      if (tracer) tracer.setOutcome(r.id, "error");
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-no-codec",
        message: `no codec pairs ${rm} with ${r.fhirPath}`,
        mapping: r.name,
      });
    }
  }
}
