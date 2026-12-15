/**
 * FHIR -> openEHR rule tree (WP8). Walks `CompiledProgram.rules` as a tree (`parent`), the same
 * structure toFhir reads: each rule selects its FHIR nodes relative to the node its parent matched
 * (per-parent iteration, spec `followedBy`), slotted models are children of their slot rule, and a
 * `reference` rule continues in the referenced resource of the Bundle. Each FHIR match gets its own
 * occurrence of the deepest repeating openEHR node the rule adds below its parent's node.
 *
 * Leaves convert with the codec registry (`packages/datatypes`). `manual` openEHR entries and
 * `openehrCondition` (`one of`) write constants on the openEHR side. `fhirCondition` filters the
 * FHIR matches. Unsupported shapes (`link`, `mappingCode`, ...) are reported, never dropped.
 */
import { meta } from "ehrtslib";
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";
import { type FhirBundle, type FhirSourceEx, splitParentSteps } from "@fhirconnect/fhir";
import { type CodecCtx, defaultRegistry } from "@fhirconnect/datatypes";
import type { CompositionBuilder, OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { type Cond, ConditionError, conditionsOf, holds, normalise } from "../conditions.ts";
import { writeLinkFromReference } from "../link.ts";
import { extractMappingCode, type MappingCodeRule, resolveMappingCode } from "../mappingcodes.ts";
import { syncResult } from "../terminology.ts";
import type { TraceOutcome, Tracer } from "../trace.ts";
import type { Hooks } from "../types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Obj = Record<string, unknown>;
type Rule = CompiledRule & {
  parent?: string;
  name?: string;
  manual?: { name?: string; openehr?: { path: string; value: unknown }[]; fhir?: unknown[] }[];
  referenceResourceType?: string;
  withType?: string;
  mappingCode?: string;
  participationsFunction?: string;
  link?: unknown;
  value?: unknown;
  slotArchetype?: string;
  /** Preconditions.adoc preprocessor fhirCondition(s) of the slotted model (AND). */
  slotFhirCondition?: unknown;
  openehrResolution?: {
    kind: string;
    nodes: { path: string; rmType: string }[];
    remainder?: string;
  };
  conditionResolutions?: { path: string }[];
};

export interface TreeInput {
  program: CompiledProgram;
  template: OpenEhrTemplateIndex;
  builder: CompositionBuilder;
  src: FhirSourceEx;
  resource: Obj;
  /** All entries of the input Bundle (for `reference` rules). */
  bundle: { resource: Obj; fullUrl?: string }[];
  codecCtx: Omit<CodecCtx, "dataPath" | "hints">;
  lexicalDecimals?: ReadonlyMap<string, string>;
  terminologies?: Record<string, string>;
  /**
   * Reverse split: this resource is the `index`-th occurrence of the split `path`; only what is
   * written at or below `path` is kept (composition-level fields stay those of the first resource).
   */
  join?: { path: string; index: number };
  /** D38 / D91 */
  textWithoutDisplay: "error" | "skip" | "code";
  codeTerminology: "mapping" | "template";
  /** D90: derive HL7 CodeSystem from OPT ValueSet/$expand referenceSetUri. */
  codeFromHl7ValueSet: "none" | "hl7-system";
  codeTerminologyFallback: "error" | "local";
  nonIntegerCount: "error" | "skip";
  conceptWithoutCoding: "error" | "text";
  siblingCoding: "ignore" | "sibling";
  unknownMappingCode: "error" | "warn";
  /** D68 / D92: registered mappingCode that declines (toOpenEhr). */
  mappingCodeEmpty: "warn-optional" | "error" | "skip";
  /** D97 */
  referenceFanOut?: "occurrence" | "merge";
  /** D98 */
  textNodeCoding?: "mappings" | "coded";
  /** D99 */
  asOnCollection?: "error" | "filter";
  unresolvedLink: "error" | "warn";
  linkRules: "map" | "ignore";
  /** D66 */
  dosageRateUnits: "any" | "kds";
  hooks?: Hooks;
  diagnostics: Diagnostic[];
  tracer?: Tracer;
}

function isExtension(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && typeof (v as Obj).url === "string" &&
    !("resourceType" in (v as Obj));
}

/** FHIR R4 Extension JSON uses `valueCoding` etc., not `value`. */
function extensionPayload(ext: Obj): unknown {
  return extensionPayloadTyped(ext)?.[1] ?? ext.value;
}

function extensionPayloadTyped(ext: Obj): [type: string, value: unknown] | undefined {
  for (const k of Object.keys(ext)) {
    if (k.startsWith("value") && k.length > 5 && ext[k] != null) return [k.slice(5), ext[k]];
  }
  return undefined;
}

/** `as(T)` / `ofType(T)` at the head of a path: the type and the rest of the path. */
function leadingTypeFilter(rel: string): [type: string, rest: string] | undefined {
  const m = /^(?:as|ofType)\((\w+)\)(?:\.(.*))?$/.exec(rel);
  return m ? [m[1], m[2] ?? ""] : undefined;
}

/** D98: a Coding / CodeableConcept that carries a code and a text a DV_TEXT would accept. */
function hasCode(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const o = v as Obj;
  const codings = (Array.isArray(o.coding) ? o.coding : [o]) as Obj[];
  const coded = codings.some((c) => typeof c?.code === "string");
  // display-less codings stay with D38 (`textWithoutDisplay`)
  const text = typeof o.text === "string" || codings.some((c) => typeof c?.display === "string");
  return coded && text;
}

interface Ctx {
  fhir: unknown;
  /** Absolute FHIR path of `fhir` (`Condition.code.coding`). */
  fhirPath: string;
  resource: Obj;
  /** Concrete openEHR path of the parent's node. */
  oePath: string;
  /** Occurrence per list-valued openEHR prefix, set by ancestors. */
  idx: ReadonlyMap<string, number>;
  /**
   * Occurrence of an ancestor's fan-out (several FHIR matches) that added no repeating openEHR
   * node of its own (`openehr: $reference`): the first descendant that does takes it.
   */
  fan?: number;
  /** Parent execution context for runtime `^` resolution (D07). */
  parent?: Ctx;
}

/** FHIRconnect `with.type` (upper case) -> FHIR type name. */
const WITH_TYPE: Record<string, string> = {
  CODING: "Coding",
  CODEABLECONCEPT: "CodeableConcept",
  QUANTITY: "Quantity",
  IDENTIFIER: "Identifier",
  STRING: "string",
  DATETIME: "dateTime",
  DATE: "date",
  TIME: "time",
  BOOLEAN: "boolean",
  INTEGER: "integer",
  DECIMAL: "decimal",
  PERIOD: "Period",
  RANGE: "Range",
  RATIO: "Ratio",
  REFERENCE: "Reference",
  ATTACHMENT: "Attachment",
  CODE: "code",
  URI: "uri",
};

/** Best-effort FHIR type name for condition operator `type`. */
function fhirTypeOf(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== "object") return typeof v;
  const o = v as Obj;
  if (typeof o.resourceType === "string") return o.resourceType;
  if (
    "url" in o && ("valueCoding" in o || "valueCodeableConcept" in o || "valueString" in o ||
      "valueCode" in o || "valueBoolean" in o || "valueInteger" in o || "value" in o)
  ) {
    return "Extension";
  }
  for (
    const t of [
      "HumanName",
      "CodeableConcept",
      "Coding",
      "Quantity",
      "Range",
      "Ratio",
      "Period",
      "Reference",
      "Identifier",
      "Attachment",
      "boolean",
      "integer",
      "decimal",
      "string",
      "dateTime",
      "date",
      "time",
      "code",
      "uri",
    ]
  ) {
    if (looksLike(t, v)) return t;
  }
  return undefined;
}

/** Does `v` look like a value of FHIR type `t`? (fhirpath.js results carry no type) */
function looksLike(t: string, v: unknown): boolean {
  if (v === null || v === undefined) return false;
  const o = v as Obj;
  const nonResource = typeof v === "object" && !Array.isArray(v) && !("resourceType" in o);
  switch (t) {
    case "string":
    case "code":
    case "uri":
    case "url":
      return typeof v === "string";
    case "dateTime":
    case "instant":
      return typeof v === "string" && /^\d{4}(-\d\d(-\d\d(T.*)?)?)?$/.test(v);
    case "date":
      return typeof v === "string" && /^\d{4}(-\d\d(-\d\d)?)?$/.test(v);
    case "time":
      return typeof v === "string" && /^\d\d:\d\d/.test(v);
    case "boolean":
      return typeof v === "boolean";
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "decimal":
      return typeof v === "number";
    case "HumanName":
      return nonResource &&
        (typeof o.family === "string" || Array.isArray(o.given) || Array.isArray(o.prefix) ||
          Array.isArray(o.suffix));
    case "CodeableConcept":
      return nonResource &&
        (Array.isArray(o.coding) ||
          (typeof o.text === "string" && !("value" in o) && !("family" in o) && !("given" in o) &&
            !("prefix" in o) && !("suffix" in o)));
    case "Coding":
      return nonResource &&
        (typeof o.code === "string" || typeof o.system === "string" ||
          typeof o.display === "string") &&
        !("coding" in o) && !("value" in o);
    case "Quantity":
    case "Count":
    case "Duration":
      return nonResource && typeof o.value === "number";
    case "Identifier":
      return nonResource && typeof o.value === "string";
    case "Reference":
      return nonResource &&
        (typeof o.reference === "string" || typeof o.display === "string" ||
          (o.identifier !== null && typeof o.identifier === "object" &&
            !Array.isArray(o.identifier)));
    case "Period":
      return nonResource && (typeof o.start === "string" || typeof o.end === "string");
    case "Range":
      return nonResource &&
        ((o.low !== null && typeof o.low === "object") ||
          (o.high !== null && typeof o.high === "object"));
    case "Ratio":
      return nonResource &&
        ((o.numerator !== null && typeof o.numerator === "object") ||
          (o.denominator !== null && typeof o.denominator === "object"));
    case "Attachment":
      return nonResource &&
        (typeof o.contentType === "string" || typeof o.data === "string" ||
          typeof o.url === "string");
    case "BackboneElement":
      return nonResource &&
        ("performer" in o || "actor" in o || "individual" in o ||
          "function" in o || "mode" in o || "period" in o);
  }
  return false;
}

/** FHIR element path usable as a fhirpath.js type base (functions stripped). */
const cleanBase = (p: string) =>
  p.replace(/^.*\.resolve\(\)\.(?:as|ofType)\((\w+)\)/, "$1")
    .replace(/\.(where|ofType|as)\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[\d+\]/g, "");

/** Match RFC 6901 JSON pointer in `lexicalDecimals` to a FHIR Quantity/decimal at `path`. */
function lookupLexicalDecimal(
  map: ReadonlyMap<string, string>,
  path: string,
  val: unknown,
  bundleIndex?: number,
): string | undefined {
  const numVal = typeof val === "number"
    ? val
    : val && typeof val === "object" && typeof (val as Obj).value === "number"
    ? (val as Obj).value as number
    : undefined;
  if (numVal === undefined) return undefined;
  const rel = cleanBase(path).replace(/^[A-Z]\w*(?:\.|$)/, "");
  const want = rel ? rel.split(".").filter(Boolean) : [];
  if (val !== null && typeof val === "object") want.push("value");
  if (want.length === 0) return undefined;
  for (const [ptr, lex] of map) {
    if (Number(lex) !== numVal) continue;
    let rest = ptr;
    const bm = /^\/entry\/(\d+)\/resource(\/.*)$/.exec(ptr);
    if (bm) {
      if (bundleIndex !== undefined && bundleIndex >= 0 && Number(bm[1]) !== bundleIndex) continue;
      rest = bm[2];
    }
    const segs = rest.split("/").filter((s) => s.length > 0 && !/^\d+$/.test(s));
    if (segs.length !== want.length) continue;
    if (
      segs.every((s, i) => s === want[i] || s.startsWith(want[i]))
    ) {
      return lex;
    }
  }
  return undefined;
}

/**
 * Resolve an RM attribute name. openFHIR mappings sometimes spell attributes with a leading
 * underscore (`_end_time`, FLAT style); the RM name has no underscore.
 */
function rmAttr(rmType: string, name: string): Any {
  const attrs = meta.attributesFor(rmType);
  const a = attrs.find((x: Any) => x.name === name) ??
    (name.startsWith("_") ? attrs.find((x: Any) => x.name === name.slice(1)) : undefined);
  if (!a) throw new Error(`${rmType} has no RM attribute '${name}'`);
  return a;
}

/** RM type of an attribute path below `rmType` (`context/start_time` -> DV_DATE_TIME). */
function attrChain(
  rmType: string,
  path: string,
  valueRmType?: string,
): { name: string; type: string; list: boolean }[] {
  const out: { name: string; type: string; list: boolean }[] = [];
  let t = rmType;
  const segs = path.split("/").filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    const name = segs[i];
    // When the next attribute is defining_code, treat DATA_VALUE / DV_TEXT as DV_CODED_TEXT
    // so rmAttr succeeds (Laborauftrag manuals). Do not rewrite earlier segments.
    if ((t === "DATA_VALUE" || t === "DV_TEXT") && name === "defining_code") {
      t = "DV_CODED_TEXT";
    } else if (t === "DATA_VALUE") {
      const cand = valueRmType && valueRmType !== "DATA_VALUE"
        ? concrete(valueRmType)
        : "DV_QUANTITY";
      t = meta.attributesFor(cand).some((x: Any) => x.name === name) ? cand : "DV_QUANTITY";
    }
    const a = rmAttr(t, name);
    const raw = String(a.typeName).trim();
    const list = raw.startsWith("List<") || (a.multiplicity?.max ?? 2) !== 1;
    const inner = raw.replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
    out.push({ name: a.name, type: inner, list });
    t = inner;
  }
  return out;
}

/** True when the openEHR mappingCode target is mandatory (min >= 1) in the template / RM. */
function isMandatoryOpenEhrTarget(
  template: OpenEhrTemplateIndex,
  tgt: { node: string; rmType: string; rest: string },
): boolean {
  if (tgt.rest) {
    const sub = template.nodes.get(`${tgt.node}/${tgt.rest}`) ??
      template.resolve(`${tgt.node}/${tgt.rest}`)[0];
    if (sub) return sub.occurrences.min >= 1;
    try {
      let curType = tgt.rmType;
      for (const seg of tgt.rest.split("/").filter(Boolean)) {
        const a = rmAttr(curType, seg);
        if (!a.mandatory && (a.multiplicity?.min ?? 0) < 1) return false;
        const raw = String(a.typeName).trim();
        curType = raw.replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
      }
    } catch {
      return false;
    }
  }
  const node = template.nodes.get(tgt.node) ?? template.resolve(tgt.node)[0];
  return (node?.occurrences.min ?? 0) >= 1;
}

/** Concrete RM class for a slot typed by an abstract class. */
const CONCRETE: Record<string, string> = {
  PARTY_PROXY: "PARTY_IDENTIFIED",
  ITEM_STRUCTURE: "ITEM_TREE",
  DATA_VALUE: "DV_TEXT",
  OBJECT_ID: "GENERIC_ID",
  UID_BASED_ID: "HIER_OBJECT_ID",
  EVENT: "POINT_EVENT",
};
const concrete = (t: string) => (meta.isAbstractType(t) ? CONCRETE[t] ?? t : t);
const PRIMITIVE = new Set(["String", "Integer", "Boolean", "Real", "Double", "Integer64"]);

/**
 * Resolve a FHIR Reference string to a resource of `wantType`. Looks in Bundle entries, each
 * entry's `contained`, and the current resource's `contained` (local `#id` refs).
 */
function resolveReference(
  ref: string,
  wantType: string,
  bundle: { resource: Obj; fullUrl?: string }[],
  current?: Obj,
): Obj | undefined {
  if (!ref) return undefined;
  const matches = (x: Obj, fullUrl?: string): boolean =>
    x.resourceType === wantType && (
      ref === `${x.resourceType}/${x.id}` ||
      (fullUrl !== undefined && ref === fullUrl) ||
      (ref.startsWith("#") && ref.slice(1) === x.id) ||
      ref.endsWith(`/${x.resourceType}/${x.id}`)
    );
  for (const { resource: x, fullUrl } of bundle) {
    if (matches(x, fullUrl)) return x;
    for (const c of (x.contained as Obj[] | undefined) ?? []) {
      if (c && matches(c)) return c;
    }
  }
  if (current) {
    if (matches(current)) return current;
    for (const c of (current.contained as Obj[] | undefined) ?? []) {
      if (c && matches(c)) return c;
    }
  }
  return undefined;
}

/** Resolve a Reference string without a declared resource type (PARTY_IDENTIFIED demographics). */
function resolveReferenceAny(
  ref: string,
  bundle: { resource: Obj; fullUrl?: string }[],
  current?: Obj,
): Obj | undefined {
  if (!ref) return undefined;
  const typeHint = /^([A-Z][A-Za-z]+)\//.exec(ref)?.[1];
  if (typeHint) return resolveReference(ref, typeHint, bundle, current);
  // `#id` contained / same-bundle id: try every resource type present
  const seen = new Set<string>();
  const tryType = (t: string) => {
    if (seen.has(t)) return undefined;
    seen.add(t);
    return resolveReference(ref, t, bundle, current);
  };
  if (current?.resourceType) {
    const hit = tryType(String(current.resourceType));
    if (hit) return hit;
    for (const c of (current.contained as Obj[] | undefined) ?? []) {
      if (c?.resourceType) {
        const h = tryType(String(c.resourceType));
        if (h) return h;
      }
    }
  }
  for (const { resource: x } of bundle) {
    if (!x?.resourceType) continue;
    const hit = tryType(String(x.resourceType));
    if (hit) return hit;
  }
  return undefined;
}

/** Human name from Patient / Practitioner / RelatedPerson name arrays, or Organization.name. */
function partyNameOf(resource: Obj): string | undefined {
  if (typeof resource.name === "string" && resource.name) return resource.name;
  const names = Array.isArray(resource.name) ? resource.name : [];
  for (const n of names) {
    if (!n || typeof n !== "object") continue;
    const o = n as Obj;
    if (typeof o.text === "string" && o.text) return o.text;
    const given = Array.isArray(o.given) ? o.given.filter((g) => typeof g === "string") : [];
    const family = typeof o.family === "string" ? o.family : undefined;
    const parts = [...given, family].filter(Boolean) as string[];
    if (parts.length) return parts.join(" ");
  }
  return undefined;
}

/**
 * Spec `demographics.adoc` / `PARTY_IDENTIFIED.adoc`: a bare Reference is resolved via the
 * Bundle (or contained) target, or its embedded `?identifier=` query — not invented as
 * `external_ref` (that is D40 `referenceParty: externalRef`).
 */

/** D90: `ValueSet/$expand?url=http://hl7.org/fhir/ValueSet/X` → `http://hl7.org/fhir/X`. */
function hl7CodeSystemFromReferenceSet(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  const m = /ValueSet\/\$expand\?url=(https?:\/\/hl7\.org\/fhir\/ValueSet\/([^&?#]+))/i.exec(uri) ??
    /^(https?:\/\/hl7\.org\/fhir\/ValueSet\/([^&?#]+))$/i.exec(uri);
  if (!m) return undefined;
  return `http://hl7.org/fhir/${m[2]}`;
}

function enrichPartyReference(
  ref: Obj,
  bundle: { resource: Obj; fullUrl?: string }[],
  current?: Obj,
): Obj {
  if (ref.display != null || ref.identifier != null) return ref;
  const reference = typeof ref.reference === "string" ? ref.reference : undefined;
  if (!reference) return ref;
  const q = /[?&]identifier=([^|&]+)(?:\|([^&]*))?/.exec(reference);
  if (q) {
    const system = decodeURIComponent(q[1]);
    const value = q[2] !== undefined ? decodeURIComponent(q[2]) : undefined;
    if (value) {
      return {
        ...ref,
        identifier: system ? { system, value } : { value },
      };
    }
  }
  const target = resolveReferenceAny(reference, bundle, current);
  if (!target) return ref;
  const out: Obj = { ...ref };
  const name = partyNameOf(target);
  if (name) out.display = name;
  const ids = Array.isArray(target.identifier)
    ? target.identifier.filter((x) => x && typeof x === "object")
    : [];
  if (ids.length) out.identifier = ids[0] as Obj;
  else if (typeof target.id === "string" && target.id) {
    // demographics.adoc: without a demographics service, use the engine FHIR-server ids
    out.identifier = {
      system: typeof target.resourceType === "string"
        ? `urn:ietf:rfc:3986:${target.resourceType}`
        : undefined,
      value: target.id,
    };
  }
  return out;
}

export function runTree(t: TreeInput): void {
  const { program, template, builder, src, diagnostics, tracer } = t;
  const rules = (program.rules as Rule[]).filter((r) => r.direction !== "openehr->fhir");
  const byId = tracer ? new Map(rules.map((r) => [r.id, r])) : undefined;
  const kids = new Map<string | undefined, Rule[]>();
  const ids = new Set(rules.map((r) => r.id));
  for (const r of rules) {
    const p = r.parent && ids.has(r.parent) ? r.parent : r.parent ? "\u0000orphan" : undefined;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(r);
  }
  const markWrote = (r: Rule) => {
    if (!tracer) return;
    tracer.setOutcome(r.id, "applied");
    let pid = r.parent;
    while (pid && byId) {
      tracer.setOutcome(pid, "applied");
      pid = byId.get(pid)?.parent;
    }
  };
  const markSubtree = (ruleId: string, outcome: TraceOutcome) => {
    if (!tracer) return;
    for (const c of kids.get(ruleId) ?? []) {
      tracer.setOutcome(c.id, outcome);
      markSubtree(c.id, outcome);
    }
  };
  const info = (
    r: Rule,
    msg: string,
    code = "fc-engine-unsupported-rule",
    sev: Diagnostic["severity"] = "info",
  ): void => {
    if (tracer && sev === "error") tracer.setOutcome(r.id, "error");
    diagnostics.push({
      severity: sev,
      code,
      message: `${r.name ?? r.id}: ${msg}`,
      file: r.origin.file,
      yamlPath: r.origin.yamlPath,
      mapping: r.name,
    });
  };
  const resourceType = String(t.resource.resourceType);

  /**
   * fhirpath.js select below a non-resource node, typed by its absolute path `base`.
   * Extension JSON uses `valueCoding` not `value`: walk those locally. Deep `*.extension` bases
   * also collapse to `Extension` inside FhirSource (`fhirpathTypeBase`). `as(DateTime)` aliases
   * are normalised in FhirSource.
   */
  const run = (
    root: unknown,
    rel: string,
    base: string,
    curResource: Obj = t.resource,
  ): unknown[] => {
    if (isExtension(root)) {
      if (rel === "extension" || rel.startsWith("extension.")) {
        const subs = Array.isArray(root.extension) ? root.extension : [];
        if (rel === "extension") return subs;
        const tail = rel.slice("extension.".length);
        return subs.flatMap((e) => run(e, tail, `${base}.extension`, curResource));
      }
      if (rel === "value" || rel.startsWith("value.")) {
        const val = extensionPayload(root);
        if (val === undefined || val === null) return [];
        if (rel === "value") return [val];
        const tail = rel.slice("value.".length);
        const typed = leadingTypeFilter(tail);
        if (typed) {
          const [ty] = extensionPayloadTyped(root) ?? [];
          if (!ty || ty.toLowerCase() !== typed[0].toLowerCase()) return [];
          return typed[1] ? run(val, typed[1], ty, curResource) : [val];
        }
        return run(val, tail, `${base}.value`, curResource);
      }
    }
    if (!rel) return [root];
    const rm = /^(.*?)(?:^|\.)resolve\(\)(?:\.(.*))?$/.exec(rel);
    if (rm) {
      const head = rm[1];
      const tail = rm[2] ?? "";
      const refs = head ? run(root, head, base, curResource) : [root];
      const out: unknown[] = [];
      for (const item of refs) {
        const ref = item && typeof item === "object" && typeof (item as Obj).reference === "string"
          ? String((item as Obj).reference)
          : typeof item === "string"
          ? item
          : undefined;
        if (!ref) continue;
        const resolved = resolveReferenceAny(ref, t.bundle, curResource);
        if (!resolved || !resolved.resourceType) continue;
        const rt = String(resolved.resourceType);
        if (!tail) {
          out.push(resolved);
          continue;
        }
        const typed = leadingTypeFilter(tail);
        if (typed) {
          if (rt.toLowerCase() !== typed[0].toLowerCase()) continue;
          if (!typed[1]) {
            out.push(resolved);
            continue;
          }
          out.push(...run(resolved, typed[1], rt, resolved));
        } else {
          out.push(...run(resolved, tail, rt, resolved));
        }
      }
      return out;
    }
    const isDarObj = (x: unknown): x is Obj =>
      x !== null && typeof x === "object" && !Array.isArray(x) &&
      Array.isArray((x as Obj).extension) &&
      Object.keys(x as Obj).every((k) => k === "extension" || k === "id") &&
      ((x as Obj).extension as unknown[]).some((e: unknown) =>
        isExtension(e) &&
        e.url === "http://hl7.org/fhir/StructureDefinition/data-absent-reason" &&
        typeof e.valueCode === "string"
      );
    // a type base lets fhirpath.js resolve choice elements; drop trailing steps it cannot type
    const segs = cleanBase(base).split(".");
    for (let n = segs.length; n >= 1; n--) {
      try {
        const out = src.select(root, rel, segs.slice(0, n).join("."));
        const pm = /^(?:(.+)\.)?([a-z][A-Za-z0-9]*)$/.exec(rel);
        if (pm) {
          const prefixPath = pm[1];
          const field = pm[2];
          const uKey = `_${field}`;
          const parents = prefixPath ? run(root, prefixPath, base, curResource) : [root];
          if (parents.some((p) => p !== null && typeof p === "object" && uKey in (p as Obj))) {
            const merged: unknown[] = [];
            let usedDar = false;
            for (const p of parents) {
              if (p === null || typeof p !== "object") continue;
              const po = p as Obj;
              const pv = po[field];
              const uv = po[uKey];
              if (Array.isArray(uv)) {
                const va = Array.isArray(pv) ? pv : pv != null ? [pv] : [];
                const len = Math.max(va.length, uv.length);
                for (let i = 0; i < len; i++) {
                  if (va[i] !== null && va[i] !== undefined) merged.push(va[i]);
                  else if (isDarObj(uv[i])) {
                    merged.push(uv[i]);
                    usedDar = true;
                  }
                }
              } else if (pv !== null && pv !== undefined) {
                if (Array.isArray(pv)) merged.push(...pv);
                else merged.push(pv);
              } else if (isDarObj(uv)) {
                merged.push(uv);
                usedDar = true;
              }
            }
            if (usedDar) return merged;
          }
        }
        return out;
      } catch (e) {
        // D99: FHIRPath `as(T)` needs a singleton; on a repeating element (Timing.repeat.when)
        // `filter` evaluates it per item like `ofType(T)`.
        if (
          t.asOnCollection === "filter" && /singleton on left side of 'as'/.test(String(e)) &&
          /\bas\(/.test(rel)
        ) {
          return run(root, rel.replace(/\bas\(/g, "ofType("), base, curResource);
        }
        if (n === 1) throw e;
      }
    }
    return [];
  };

  /** FHIR nodes a rule selects, relative to the parent's node. */
  const select = (r: Rule, ctx: Ctx): { nodes: unknown[]; path: string; resource: Obj } => {
    let fp = r.fhirPath;
    const rt = String(ctx.resource.resourceType);
    if (fp.startsWith("^")) {
      const { up, rest } = splitParentSteps(fp);
      let cur: Ctx | undefined = ctx;
      let rem = up;
      while (rem > 0 && cur?.parent) {
        cur = cur.parent;
        rem--;
      }
      if (rem === 0 && cur) {
        const nodes = rest ? run(cur.fhir, rest, cur.fhirPath, cur.resource) : [cur.fhir];
        return {
          nodes,
          path: rest ? `${cur.fhirPath}.${rest}` : cur.fhirPath,
          resource: cur.resource,
        };
      }
      const baseSegs = ctx.fhirPath.split(".").filter(Boolean);
      const popped = baseSegs.slice(0, Math.max(1, baseSegs.length - up));
      const basePath = popped.join(".");
      const relBase = popped.slice(1).join(".");
      const roots = relBase ? run(ctx.resource, relBase, rt, ctx.resource) : [ctx.resource];
      const nodes = rest ? roots.flatMap((n) => run(n, rest, basePath, ctx.resource)) : roots;
      return { nodes, path: rest ? `${basePath}.${rest}` : basePath, resource: ctx.resource };
    }
    if (/(?:^|\.)\^(?:\.|$)/.test(fp)) {
      const expanded = fp.startsWith("$fhirRoot")
        ? `${ctx.fhirPath}${fp.slice("$fhirRoot".length)}`
        : fp.startsWith("$resource")
        ? `${rt}${fp.slice("$resource".length)}`
        : fp;
      const outSegs: string[] = [];
      for (const seg of expanded.split(".").filter(Boolean)) {
        if (seg === "^") {
          if (outSegs.length > 1) outSegs.pop();
        } else {
          outSegs.push(seg);
        }
      }
      fp = outSegs.join(".");
    }
    if (fp === ctx.fhirPath) return { nodes: [ctx.fhir], path: fp, resource: ctx.resource };
    if (fp.startsWith(`${ctx.fhirPath}.`)) {
      return {
        nodes: run(ctx.fhir, fp.slice(ctx.fhirPath.length + 1), ctx.fhirPath, ctx.resource),
        path: fp,
        resource: ctx.resource,
      };
    }
    if (fp === rt) return { nodes: [ctx.resource], path: fp, resource: ctx.resource };
    if (fp.startsWith(`${rt}.`)) {
      return {
        nodes: run(ctx.resource, fp.slice(rt.length + 1), rt, ctx.resource),
        path: fp,
        resource: ctx.resource,
      };
    }
    return { nodes: [], path: fp, resource: ctx.resource };
  };

  /** Absolute FHIR path of a condition root, seen from rule `r` in `ctx`. */
  const condRoot = (root: string, ctx: Ctx): string => {
    const m = /^\$(resource|fhirRoot)(?:\.(.*))?$/.exec(root);
    if (m) {
      const base = m[1] === "resource" ? String(ctx.resource.resourceType) : ctx.fhirPath;
      return m[2] ? `${base}.${m[2]}` : base;
    }
    return root ? `${ctx.fhirPath}.${root}` : ctx.fhirPath;
  };

  /** Values a condition observes on FHIR node `n` (operator `type` observes FHIR type names). */
  const observed = (
    c: Cond,
    n: unknown,
    rootAbs: string,
    curResource: Obj = t.resource,
  ): (string | undefined)[] => {
    if (c.operator === "type") {
      if (c.attributes.length === 0) {
        const ty = fhirTypeOf(n);
        return ty ? [ty] : [];
      }
      return c.attributes.flatMap((a) =>
        run(n, a, rootAbs, curResource).flatMap((v) => {
          const ty = fhirTypeOf(v);
          return ty ? [ty] : [];
        })
      );
    }
    return c.attributes.flatMap((a) =>
      run(n, a, rootAbs, curResource).map((v) =>
        v === null || v === undefined ? undefined : String(v)
      )
    );
  };

  /**
   * Does condition `c` hold for the match `n` at `path`? A condition rooted at the match itself is
   * evaluated on `n`; one rooted above or beside it (`$resource`, an ancestor) gives one verdict
   * for the rule in this context.
   */
  const condHolds = (c: Cond, ctx: Ctx, n: unknown, path: string): boolean => {
    const rootAbs = condRoot(c.root, ctx);
    if (cleanBase(rootAbs) === cleanBase(path)) {
      return holds(c, observed(c, n, rootAbs, ctx.resource));
    }
    const fromCtx = rootAbs === ctx.fhirPath || rootAbs.startsWith(`${ctx.fhirPath}.`);
    const rel = fromCtx
      ? rootAbs.slice(ctx.fhirPath.length + 1)
      : rootAbs.slice(String(ctx.resource.resourceType).length + 1);
    const base = fromCtx ? ctx.fhir : ctx.resource;
    const roots = rel
      ? run(base, rel, fromCtx ? ctx.fhirPath : String(ctx.resource.resourceType), ctx.resource)
      : [base];
    return holds(c, roots.flatMap((x) => observed(c, x, rootAbs, ctx.resource)));
  };

  /** Keep the FHIR matches that satisfy the rule's fhirConditions. */
  const filterFhir = (r: Rule, ctx: Ctx, nodes: unknown[], path: string): unknown[] | undefined => {
    let conds: Cond[];
    try {
      conds = conditionsOf(r.fhirCondition).map(normalise);
    } catch (e) {
      if (!(e instanceof ConditionError)) throw e;
      if (tracer) tracer.setOutcome(r.id, "error");
      info(r, e.message);
      return undefined;
    }
    let out = nodes;
    for (let ci = 0; ci < conds.length; ci++) {
      const c = conds[ci];
      if (tracer) {
        const rootAbs = condRoot(c.root, ctx);
        for (const a of c.attributes) {
          tracer.addReadPath(r.id, a ? `${rootAbs}.${a}` : rootAbs);
        }
        if (c.attributes.length === 0) tracer.addReadPath(r.id, rootAbs);
        const had = out.length > 0;
        let anyPassed = false;
        out = out.filter((n) => {
          const passed = condHolds(c, ctx, n, path);
          if (passed) anyPassed = true;
          return passed;
        });
        if (had) {
          tracer.addConditionVerdict(
            r.id,
            "fhir",
            c.operator,
            anyPassed,
            `fhir:${ci}:${c.operator}`,
          );
        }
      } else {
        out = out.filter((n) => condHolds(c, ctx, n, path));
      }
    }
    return out;
  };

  /** openEHR target of a rule: concrete node path plus RM-attribute remainder. */
  const targetOf = (
    r: Rule,
    ctx: Ctx,
  ): { node: string; rmType: string; rest: string } | undefined => {
    const rawOp = r.openehrPath;
    if (
      rawOp &&
      (rawOp.startsWith("^") || rawOp.startsWith("..") || /(?:^|\/)(?:\^|\.\.)(?:\/|$)/.test(rawOp))
    ) {
      const splitOe = (p: string): string[] => {
        const out: string[] = [];
        let buf = "", depth = 0, q = "";
        for (const ch of p) {
          if (q) {
            if (ch === q) q = "";
          } else if (ch === "'" || ch === '"') q = ch;
          else if (ch === "[") depth++;
          else if (ch === "]") depth = Math.max(0, depth - 1);
          else if (ch === "/" && depth === 0) {
            if (buf) out.push(buf);
            buf = "";
            continue;
          }
          buf += ch;
        }
        if (buf) out.push(buf);
        return out;
      };
      const cleaned = rawOp.replace(/^\$openehrRoot(?:\/|$)/, "");
      const startFromCtx = cleaned.startsWith("^") || cleaned.startsWith("..") ||
        rawOp.startsWith("$openehrRoot");
      const outSegs = startFromCtx && ctx.oePath && ctx.oePath !== "/" ? splitOe(ctx.oePath) : [];
      for (const seg of splitOe(cleaned)) {
        if (seg === "^" || seg === "..") {
          if (outSegs.length > 0) outSegs.pop();
        } else {
          outSegs.push(seg);
        }
      }
      const restSegs: string[] = [];
      const curSegs = [...outSegs];
      while (curSegs.length > 0) {
        const candidate = "/" + curSegs.join("/");
        const hit = template.nodes.get(candidate) ?? template.resolve(candidate)[0];
        if (hit) {
          return { node: hit.path, rmType: hit.rmType, rest: restSegs.join("/") };
        }
        restSegs.unshift(curSegs.pop()!);
      }
      const rootNode = template.nodes.get("/") ?? template.resolve("/")[0];
      if (rootNode) {
        return { node: rootNode.path, rmType: rootNode.rmType, rest: restSegs.join("/") };
      }
      return undefined;
    }
    const res = r.openehrResolution;
    if (!res || res.nodes.length === 0) return undefined;
    // several template nodes (descendant paths): prefer under the parent, then shallowest
    const under = res.nodes.filter((x) =>
      x.path === ctx.oePath ||
      x.path.startsWith(ctx.oePath === "/" ? "/" : `${ctx.oePath}/`)
    );
    const pick = (xs: typeof res.nodes) =>
      xs.reduce((a, b) =>
        a.path.split("/").filter(Boolean).length <= b.path.split("/").filter(Boolean).length ? a : b
      );
    const n = under.length ? pick(under) : pick(res.nodes);
    if (res.kind === "node") return { node: n.path, rmType: n.rmType, rest: "" };
    if (res.kind === "attribute") {
      return { node: n.path, rmType: n.rmType, rest: res.remainder ?? "" };
    }
    return undefined;
  };

  /** Occurrence vector of `path` under `idx`. */
  const occOf = (path: string, idx: ReadonlyMap<string, number>) =>
    builder.listPrefixes(path).map((p) => idx.get(p) ?? 0);
  /** ensure, appending where an earlier match wrote nothing (no gaps between occurrences) */
  const ensure = (path: string, idx: ReadonlyMap<string, number>) =>
    builder.ensure(path, occOf(path, idx), { clampGaps: true });

  /**
   * Object at `node` + RM attribute path `rest`, creating what is missing. Returns the container
   * and key for the final attribute (so a data value can replace it), or the node itself.
   */
  const reach = (
    node: string,
    rmType: string,
    rest: string,
    idx: ReadonlyMap<string, number>,
    valueRmType?: string,
  ): { obj: Any; type: string; parent?: Any; key?: string | number } => {
    let obj = builder.objectOf(ensure(node, idx));
    let type = obj._type ?? rmType;
    let parent: Any, key: string | number | undefined;
    let prefix = node;
    const chain = rest ? attrChain(type, rest, valueRmType) : [];
    for (let i = 0; i < chain.length; i++) {
      const a = chain[i];
      prefix += `/${a.name}`;
      const nextName = chain[i + 1]?.name;
      const forcedValueType = a.name === "value" && a.type === "DATA_VALUE"
        ? (valueRmType && valueRmType !== "DATA_VALUE" ? concrete(valueRmType) : nextName &&
            [
              "normal_range",
              "other_reference_ranges",
              "normal_status",
              "magnitude",
              "units",
              "precision",
            ]
              .includes(nextName)
          ? "DV_QUANTITY"
          : undefined)
        : undefined;
      const ct = forcedValueType ?? concrete(a.type);
      if (a.list) {
        const arr: Any[] = (obj[a.name] ??= []);
        const iOcc = idx.get(prefix) ?? 0;
        while (arr.length <= iOcc) arr.push(PRIMITIVE.has(ct) ? undefined : { _type: ct });
        parent = arr;
        key = iOcc;
        obj = arr[iOcc];
      } else {
        if (PRIMITIVE.has(ct)) {
          parent = obj;
          key = a.name;
          obj = obj[a.name];
          type = ct;
          continue;
        }
        parent = obj;
        key = a.name;
        obj = obj[a.name] ??= { _type: ct };
      }
      // A prior DV_TEXT write must upgrade before defining_code is attached (Laborauftrag /
      // Diagnose manuals). attrChain already returns DV_CODED_TEXT for that walk.
      if (
        obj && typeof obj === "object" && obj._type === "DV_TEXT" &&
        (ct === "DV_CODED_TEXT" || chain.slice(i + 1).some((x) => x.name === "defining_code"))
      ) {
        obj._type = "DV_CODED_TEXT";
      }
      if (obj && typeof obj === "object" && !obj._type && ct) obj._type = ct;
      type = obj?._type ?? ct;
    }
    return { obj, type, parent, key };
  };

  /** Write a constant at `path` (RM attributes) below the rule's target node. */
  const writeConst = (
    r: Rule,
    tgt: { node: string; rmType: string; rest: string },
    path: string,
    value: unknown,
    idx: ReadonlyMap<string, number>,
  ) => {
    try {
      let p = path === "$openehrRoot" ? "" : path.replace(/^\$openehrRoot\//, "");
      if (tgt.rmType === "ELEMENT" && !tgt.rest) {
        if (p === "terminology_id") p = "defining_code/terminology_id/value";
        else if (p === "defining_code") p = "defining_code/code_string";
      }
      let rest = [tgt.rest, p].filter(Boolean).join("/");
      if (!rest && tgt.rmType !== "ELEMENT") rest = "value";
      const node = tgt.node;
      // an ELEMENT's constants are about its value (`defining_code/...`, `value`)
      if (tgt.rmType === "ELEMENT" && !/^(value|null_flavour|name)(\/|$)/.test(rest)) {
        rest = `value/${rest}`;
      }
      if (tgt.rmType === "ELEMENT" && rest.startsWith("value")) {
        const vt = template.nodes.get(`${node}/value`)?.rmType;
        const el = builder.objectOf(ensure(node, idx));
        if (!el.value && vt) {
          el.value = {
            _type: concrete(vt) === "DV_TEXT" && /defining_code/.test(rest)
              ? "DV_CODED_TEXT"
              : concrete(vt),
          };
        }
        if (/defining_code/.test(rest) && el.value?._type === "DV_TEXT") {
          el.value._type = "DV_CODED_TEXT";
        }
      }
      const segs = rest.split("/").filter(Boolean);
      const last = segs.pop()!;
      const at = reach(node, tgt.rmType, segs.join("/"), idx);
      // Defining_code forces DV_CODED_TEXT even when a prior leaf wrote DV_TEXT into the same ELEMENT.
      if (/defining_code/.test(rest) && tgt.rmType === "ELEMENT") {
        const el = builder.objectOf(ensure(node, idx));
        if (el.value && el.value._type === "DV_TEXT") el.value._type = "DV_CODED_TEXT";
      }
      if (/defining_code/.test(rest) && at.obj && at.obj._type === "DV_TEXT") {
        at.obj._type = "DV_CODED_TEXT";
      }
      const a = rmAttr(
        at.obj?._type === "DV_CODED_TEXT" ? "DV_CODED_TEXT" : at.type,
        last,
      );
      const ct = concrete(String(a.typeName).replace(/<.*>$/, ""));
      if (PRIMITIVE.has(ct)) {
        at.obj[a.name] = ct === "Integer"
          ? Number(value)
          : ct === "Boolean"
          ? value === true || value === "true"
          : String(value);
        if (tracer) tracer.addPropWrite(r.id, at.obj, a.name);
        markWrote(r);
      } else if (meta.attributesFor(ct).some((x: Any) => x.name === "value")) {
        const prev = at.obj[a.name];
        const next = { ...(prev ?? {}), _type: ct, value: String(value) };
        at.obj[a.name] = next;
        if (tracer) {
          if (prev && typeof prev === "object") tracer.alias(prev, next);
          tracer.addPropWrite(r.id, at.obj, a.name);
        }
        markWrote(r);
      } else throw new Error(`cannot write a constant into ${ct} (${a.name})`);
      // Final guard: never leave defining_code on a DV_TEXT (ehrtslib rejects it).
      if (tgt.rmType === "ELEMENT") {
        const el = builder.objectOf(ensure(node, idx));
        if (el.value?.defining_code && el.value._type === "DV_TEXT") {
          el.value._type = "DV_CODED_TEXT";
        }
      }
    } catch (e) {
      if (tracer) tracer.setOutcome(r.id, "error");
      info(r, `constant ${path}: ${(e as Error).message}`, "fc-engine-openehr-write", "warning");
    }
  };

  /** Convert one FHIR value and write it at the rule's target. */
  const writeValue = (
    r: Rule,
    tgt: { node: string; rmType: string; rest: string },
    v: unknown,
    idx: ReadonlyMap<string, number>,
    path: string,
    resource: Obj = t.resource,
  ) => {
    let effectiveRest = tgt.rest;
    if (
      tgt.rmType === "ELEMENT" && effectiveRest &&
      !/^(value|null_flavour|name)(\/|$)/.test(effectiveRest)
    ) {
      effectiveRest = `value/${effectiveRest}`;
    }
    const elementValueNode = tgt.rmType === "ELEMENT"
      ? (template.nodes.get(`${tgt.node}/value`) ?? template.resolve(`${tgt.node}/value`)[0])
      : undefined;
    let targetType: string;
    let isElement = false;
    let valueTypes: string[] | undefined;
    if (effectiveRest) {
      const chain = attrChain(tgt.rmType, effectiveRest, elementValueNode?.rmType);
      targetType = chain[chain.length - 1].type;
    } else if (tgt.rmType === "ELEMENT") {
      isElement = true;
      targetType = elementValueNode?.rmType ?? "DV_TEXT";
      valueTypes = elementValueNode?.valueTypes;
    } else targetType = tgt.rmType;
    if (isElement && !effectiveRest && v !== null && typeof v === "object" && !Array.isArray(v)) {
      const darUrl = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
      const vo = v as Obj;
      const dar = isExtension(vo) && vo.url === darUrl && typeof vo.valueCode === "string"
        ? vo
        : Array.isArray(vo.extension) &&
            Object.keys(vo).every((k) => k === "extension" || k === "id")
        ? vo.extension.find((e: unknown) =>
          isExtension(e) && e.url === darUrl && typeof e.valueCode === "string"
        ) as Obj | undefined
        : undefined;
      if (dar) {
        if (tracer) tracer.setCodec(r.id, "NULL_FLAVOUR|code");
        const nf = defaultRegistry.get("NULL_FLAVOUR", "code")?.toOpenEhr(dar.valueCode, {
          ...t.codecCtx,
          dataPath: path,
        });
        if (nf) {
          diagnostics.push(...nf.diagnostics);
          if (!nf.ok) {
            if (tracer) tracer.setOutcome(r.id, "error");
            return;
          }
          try {
            const el = builder.objectOf(ensure(tgt.node, idx));
            const nfVal = nf.value as Obj;
            if (nfVal.null_flavour !== undefined) {
              el.null_flavour = nfVal.null_flavour;
              if (tracer) tracer.addPropWrite(r.id, el, "null_flavour");
            }
            if (nfVal.null_reason !== undefined) {
              el.null_reason = nfVal.null_reason;
              if (tracer) tracer.addPropWrite(r.id, el, "null_reason");
            }
            markWrote(r);
          } catch (e) {
            if (tracer) tracer.setOutcome(r.id, "error");
            info(r, (e as Error).message, "fc-engine-openehr-write", "warning");
          }
          return;
        }
      }
    }
    // PARTY_IDENTIFIED / PARTY_RELATED / PARTY_PROXY: enrich bare References from Bundle
    // (demographics.adoc) before the codec runs. Skip when D40 externalRef is on — that path
    // intentionally keeps only `reference` as external_ref.
    if (
      !t.codecCtx.referenceExternalRef &&
      v !== null && typeof v === "object" &&
      typeof (v as Obj).reference === "string" &&
      (targetType === "PARTY_IDENTIFIED" || targetType === "PARTY_RELATED" ||
        targetType === "PARTY_PROXY" ||
        (valueTypes?.some((x) => /PARTY_/.test(x)) ?? false))
    ) {
      v = enrichPartyReference(v as Obj, t.bundle, resource);
    }
    if (PRIMITIVE.has(targetType)) {
      if (typeof v === "object") {
        if (tracer) tracer.setOutcome(r.id, "error");
        return info(r, `object into ${targetType}`, "fc-datatype-unpaired", "warning");
      }
      writeConst(r, { node: tgt.node, rmType: tgt.rmType, rest: "" }, effectiveRest, v, idx);
      return;
    }
    const rmCandidates0 = targetType === "PARTY_PROXY"
      ? ["PARTY_IDENTIFIED"]
      : targetType === "DATA_VALUE"
      ? [
        "DV_TEXT",
        "DV_CODED_TEXT",
        "DV_QUANTITY",
        "DV_DATE_TIME",
        "DV_BOOLEAN",
        "DV_COUNT",
        "DV_IDENTIFIER",
      ]
      : targetType === "EVENT"
      ? ["INTERVAL_EVENT", "POINT_EVENT", "EVENT"]
      : valueTypes && valueTypes.length > 1
      ? valueTypes
      : targetType === "DV_TEXT" && t.textNodeCoding === "coded" && hasCode(v)
      // D98: a DV_TEXT node admits its subtype DV_CODED_TEXT (RM substitutability)
      ? ["DV_CODED_TEXT", "DV_TEXT"]
      : [targetType];
    // D98 `coded`: a coded concept into a DV_TEXT / DATA_VALUE node prefers DV_CODED_TEXT (RM subtype)
    const rmCandidates = t.textNodeCoding === "coded" && rmCandidates0.includes("DV_TEXT") &&
        isCodedConcept(v) && (rmCandidates0.length === 1 || rmCandidates0.includes("DV_CODED_TEXT"))
      ? ["DV_CODED_TEXT", ...rmCandidates0.filter((x) => x !== "DV_CODED_TEXT")]
      : rmCandidates0;
    const hinted = r.withType ? WITH_TYPE[String(r.withType).toUpperCase()] : undefined;
    const asType = /\.(?:as|ofType)\((\w+)\)$/.exec(path)?.[1];
    let picked: { rm: string; ft: string; codec: Any } | undefined;
    // CodeableConcept.text / Coding.display are plain strings: DV_TEXT, not a code
    const plainText = /\.(?:text|display)$/.test(path) && typeof v === "string";
    for (
      const rm of plainText && rmCandidates.includes("DV_CODED_TEXT") ? ["DV_TEXT"] : rmCandidates
    ) {
      const fts = defaultRegistry.fhirTypesFor(rm);
      const ft = (asType && fts.find((x) => x.toLowerCase() === asType.toLowerCase())) ??
        (hinted && fts.includes(hinted) && looksLike(hinted, v) ? hinted : undefined) ??
        fts.find((x) => looksLike(x, v));
      if (ft) {
        picked = { rm, ft, codec: defaultRegistry.get(rm, ft) };
        break;
      }
    }
    if (!picked?.codec) {
      if (tracer) tracer.setOutcome(r.id, "error");
      return info(
        r,
        `no codec ${targetType} <- ${
          typeof v === "object" ? Object.keys(v as Obj).join(",") : typeof v
        }`,
        "fc-datatype-unpaired",
        "warning",
      );
    }
    if (tracer) tracer.setCodec(r.id, `${picked.rm}|${picked.ft}`);
    const hints: Record<string, string> = {};
    // D45: `...coding.code` -> the Coding's own system, and the CodeableConcept's text as the value
    let sibling: string | undefined;
    if (
      t.siblingCoding === "sibling" && picked.rm === "DV_CODED_TEXT" && typeof v === "string" &&
      /\.coding\.code$/.test(path)
    ) {
      const type = String(resource.resourceType);
      const rel = (p: string) => p.replace(new RegExp(`^${type}\\.?`), "");
      try {
        const parent = path.replace(/\.code$/, "");
        if (tracer) {
          tracer.addReadPath(r.id, parent);
          tracer.addReadPath(r.id, parent.replace(/\.coding$/, ".text"));
        }
        const hit = run(resource, rel(parent), type, resource).find((c) =>
          (c as Obj | undefined)?.code === v
        ) as Obj | undefined;
        if (typeof hit?.system === "string") sibling = hit.system;
        const text = run(resource, rel(parent.replace(/\.coding$/, ".text")), type, resource)[0];
        if (typeof text === "string") hints.value = text;
      } catch {
        // no sibling to read
      }
    }
    const valueNode = template.nodes.get(`${tgt.node}/value`) ??
      template.resolve(`${tgt.node}/value`)[0];
    const referenceSet = valueNode?.referenceSet ??
      template.nodes.get(`${tgt.node}/value/defining_code`)?.referenceSet ??
      template.nodes.get(tgt.node)?.referenceSet;
    const nodeVsTerminology = valueNode?.valueSet?.terminology ??
      template.nodes.get(`${tgt.node}/value/defining_code`)?.valueSet?.terminology;
    const targetTerminology = nodeVsTerminology ??
      t.terminologies?.[path] ?? t.terminologies?.[path.replace(/^[A-Z]\w*\./, "")];
    let terminology = targetTerminology ?? sibling;
    let vEff: unknown = v;
    const termHook = t.hooks?.terminology;
    if (termHook && (picked.rm === "DV_CODED_TEXT" || picked.rm === "CODE_PHRASE")) {
      const vs = referenceSet ?? nodeVsTerminology;
      let rawCode: string | undefined;
      let rawSystem: string | undefined;
      let rawDisplay: string | undefined;
      let kind: "string" | "coding" | "cc" | undefined;
      let ccDefIdx = -1;
      if (typeof vEff === "string") {
        kind = "string";
        rawCode = vEff;
        rawSystem = sibling ?? terminology;
        rawDisplay = hints.value;
      } else if (vEff !== null && typeof vEff === "object" && !Array.isArray(vEff)) {
        const o = vEff as Obj;
        if (Array.isArray(o.coding)) {
          const codings = o.coding as Obj[];
          ccDefIdx = terminology
            ? codings.findIndex((c) => c?.system === terminology && typeof c?.code === "string")
            : -1;
          if (ccDefIdx < 0) {
            ccDefIdx = codings.findIndex((c) => typeof c?.code === "string");
          }
          if (ccDefIdx >= 0) {
            kind = "cc";
            const c = codings[ccDefIdx];
            rawCode = String(c.code);
            rawSystem = typeof c.system === "string" ? c.system : terminology;
            rawDisplay = typeof c.display === "string"
              ? c.display
              : (typeof o.text === "string" ? o.text : undefined);
          }
        } else if (typeof o.code === "string") {
          kind = "coding";
          rawCode = o.code;
          rawSystem = typeof o.system === "string" ? o.system : terminology;
          rawDisplay = typeof o.display === "string" ? o.display : undefined;
        }
      }
      const applyPatch = (
        patch: { system?: string; code?: string; display?: string },
        fallbackSys?: string,
      ) => {
        const nextSys = patch.system ?? fallbackSys;
        if (nextSys) rawSystem = nextSys;
        if (patch.code) rawCode = patch.code;
        if (patch.display) rawDisplay = patch.display;
        if (kind === "string") {
          if (patch.code) vEff = patch.code;
          if (nextSys) terminology = nextSys;
          if (patch.display) hints.value = patch.display;
        } else if (kind === "coding" && vEff && typeof vEff === "object") {
          const cur = vEff as Obj;
          vEff = {
            ...cur,
            ...(nextSys ? { system: nextSys } : {}),
            ...(patch.code ? { code: patch.code } : {}),
            ...(patch.display ? { display: patch.display } : {}),
          };
          if (nextSys && !terminology) terminology = nextSys;
        } else if (kind === "cc" && vEff && typeof vEff === "object" && ccDefIdx >= 0) {
          const cur = vEff as Obj;
          const nextCodings = [...(cur.coding as Obj[])];
          const prev = nextCodings[ccDefIdx];
          nextCodings[ccDefIdx] = {
            ...prev,
            ...(nextSys ? { system: nextSys } : {}),
            ...(patch.code ? { code: patch.code } : {}),
            ...(patch.display ? { display: patch.display } : {}),
          };
          vEff = { ...cur, coding: nextCodings };
          if (nextSys && !terminology) terminology = nextSys;
        }
      };
      if (kind && rawCode) {
        if (termHook.resolve && (!rawSystem || !rawDisplay)) {
          const r0 = syncResult(termHook.resolve({
            code: rawCode,
            system: rawSystem,
            valueSet: vs,
            dataPath: path,
            direction: "toOpenEhr",
          }));
          if (r0) applyPatch(r0);
        }
        const explicitTarget = t.terminologies?.[path] ??
          t.terminologies?.[path.replace(/^[A-Z]\w*\./, "")];
        const translateTarget = explicitTarget ??
          (nodeVsTerminology && nodeVsTerminology !== "local" && nodeVsTerminology !== "openehr"
            ? nodeVsTerminology
            : undefined);
        if (
          termHook.translate && translateTarget && rawSystem !== translateTarget
        ) {
          const t0 = syncResult(termHook.translate(
            { system: rawSystem, code: rawCode, display: rawDisplay },
            translateTarget,
          ));
          if (t0) {
            applyPatch(t0, translateTarget);
            terminology = t0.system ?? translateTarget;
            if (termHook.resolve && (!rawDisplay || !rawSystem)) {
              const r1 = syncResult(termHook.resolve({
                code: rawCode,
                system: rawSystem,
                valueSet: vs,
                dataPath: path,
                direction: "toOpenEhr",
              }));
              if (r1) applyPatch(r1);
            }
          }
        }
        if (termHook.validate && vs) {
          const valid = syncResult(termHook.validate(
            { system: rawSystem ?? terminology, code: rawCode, display: rawDisplay },
            vs,
          ));
          if (valid === false) {
            info(
              r,
              `code '${rawCode}' failed validation against '${vs}'`,
              "fc-terminology-invalid",
              "warning",
            );
          }
        }
      }
    }
    terminology ??= (t.codeTerminology === "template" ? referenceSet : undefined) ??
      (t.codeFromHl7ValueSet === "hl7-system"
        ? hl7CodeSystemFromReferenceSet(referenceSet)
        : undefined);
    if (terminology) hints.terminology = terminology;
    else if (t.codeTerminologyFallback === "local" && picked.rm === "DV_CODED_TEXT") {
      hints.terminology = "local";
    }
    const openEhrValueType = isElement ? (valueNode?.rmType ?? "DV_TEXT") : targetType;
    if (
      targetType === "DV_INTERVAL" && elementValueNode?.rmType &&
      (elementValueNode.rmType === "DV_COUNT" || elementValueNode.rmType === "DV_QUANTITY")
    ) {
      hints.intervalOf = elementValueNode.rmType;
    }
    const bundleIdx = t.bundle.findIndex((e) => e.resource === resource);
    const lexicalValue = t.lexicalDecimals && picked.rm === "DV_QUANTITY"
      ? lookupLexicalDecimal(
        t.lexicalDecimals,
        path,
        vEff,
        bundleIdx >= 0 ? bundleIdx : undefined,
      )
      : undefined;
    const cctx = {
      ...t.codecCtx,
      hints,
      dataPath: path,
      ...(lexicalValue !== undefined ? { lexicalValue } : {}),
    };
    let res = picked.codec.toOpenEhr(vEff, cctx);
    if (
      !res.ok && t.conceptWithoutCoding === "text" && picked.rm === "DV_CODED_TEXT" &&
      res.diagnostics.some((d: Diagnostic) => /without coding/.test(d.message))
    ) {
      if (openEhrValueType === "DV_CODED_TEXT") {
        if (tracer) tracer.setOutcome(r.id, "skipped-condition");
        return info(
          r,
          "CodeableConcept without coding left out of DV_CODED_TEXT (D44)",
          "fc-datatype-skipped",
          "warning",
        );
      }
      const text = defaultRegistry.get("DV_TEXT", "CodeableConcept")?.toOpenEhr(vEff, cctx);
      if (text?.ok) {
        res = text;
        if (tracer) tracer.setCodec(r.id, "DV_TEXT|CodeableConcept");
        info(
          r,
          "CodeableConcept without coding written as DV_TEXT (D44)",
          "fc-datatype-text-fallback",
          "info",
        );
      }
    }
    if (
      !res.ok && t.nonIntegerCount === "skip" && picked.rm === "DV_COUNT" &&
      res.diagnostics.some((d: Diagnostic) => /integer magnitude/.test(d.message))
    ) {
      if (tracer) tracer.setOutcome(r.id, "skipped-condition");
      return info(
        r,
        "fractional Quantity left out of DV_COUNT (D43 skip)",
        "fc-datatype-skipped",
        "warning",
      );
    }
    if (
      !res.ok && picked.rm === "DV_TEXT" &&
      res.diagnostics.some((d: Diagnostic) => /without `display`/.test(d.message))
    ) {
      if (t.textWithoutDisplay === "skip") {
        if (tracer) tracer.setOutcome(r.id, "skipped-condition");
        return info(
          r,
          "Coding without display left out of DV_TEXT (D38 skip)",
          "fc-datatype-skipped",
          "warning",
        );
      }
      // D91: Coding.code → DV_TEXT.value (analogy with DV_CODED_TEXT.adoc when display empty).
      if (
        t.textWithoutDisplay === "code" && vEff !== null && typeof vEff === "object" &&
        !Array.isArray(vEff) && typeof (vEff as Obj).code === "string" && (vEff as Obj).code
      ) {
        const fromCode = picked.codec.toOpenEhr(
          { ...(vEff as Obj), display: (vEff as Obj).code },
          cctx,
        );
        if (fromCode.ok) {
          res = {
            ok: true,
            value: fromCode.value,
            diagnostics: [
              ...fromCode.diagnostics,
              {
                severity: "info",
                code: "fc-datatype-text-from-code",
                message: "Coding without display: DV_TEXT.value from code (D91)",
                dataPath: path,
              },
            ],
          };
        }
      }
    }
    diagnostics.push(...res.diagnostics);
    if (!res.ok) {
      if (tracer) tracer.setOutcome(r.id, "error");
      return;
    }
    try {
      if (isElement) {
        const el = builder.objectOf(ensure(tgt.node, idx));
        const prev = el.value;
        const prevRange = prev?.normal_range;
        const prevOther = prev?.other_reference_ranges;
        const nextVal = typeof res.value === "object" && res.value !== null &&
            (prevRange !== undefined || prevOther !== undefined)
          ? {
            ...(prevRange !== undefined ? { normal_range: prevRange } : {}),
            ...(prevOther !== undefined ? { other_reference_ranges: prevOther } : {}),
            ...(res.value as Obj),
          }
          : res.value;
        el.value = nextVal;
        if (tracer) {
          if (prev && typeof prev === "object" && nextVal && typeof nextVal === "object") {
            tracer.alias(prev, nextVal);
          }
          tracer.addPropWrite(r.id, el, "value");
        }
        markWrote(r);
      } else if (effectiveRest) {
        const at = reach(tgt.node, tgt.rmType, effectiveRest, idx, elementValueNode?.rmType);
        if (at.parent === undefined) throw new Error("no attribute to write");
        at.parent[at.key!] = res.value;
        if (tracer) tracer.addPropWrite(r.id, at.parent, at.key!);
        markWrote(r);
      } else if (
        typeof res.value === "object" && res.value &&
        /^(POINT_|INTERVAL_)?EVENT$/.test(String((res.value as Obj)._type ?? tgt.rmType))
      ) {
        // Whole-object EVENT codec (eventTime → $openehrRoot): merge time/width/math_function
        // into the existing EVENT node without replacing data/state written by siblings.
        // Builder defaults EVENT → POINT_EVENT; a Period input must upgrade to INTERVAL_EVENT
        // before `width` is written (POINT_EVENT has no width).
        const node = builder.objectOf(ensure(tgt.node, idx));
        const v = res.value as Obj;
        if (typeof v._type === "string") node._type = v._type;
        if (v.time !== undefined) {
          node.time = v.time;
          if (tracer) tracer.addPropWrite(r.id, node, "time");
        }
        if (v.math_function !== undefined) {
          node.math_function = v.math_function;
          if (tracer) tracer.addPropWrite(r.id, node, "math_function");
        }
        if (v.width !== undefined && node._type === "INTERVAL_EVENT") {
          node.width = v.width;
          if (tracer) tracer.addPropWrite(r.id, node, "width");
        }
        markWrote(r);
      } else {
        if (tracer) tracer.setOutcome(r.id, "error");
        info(r, `value into ${tgt.rmType} node`, "fc-engine-openehr-write", "warning");
      }
    } catch (e) {
      if (tracer) tracer.setOutcome(r.id, "error");
      info(r, (e as Error).message, "fc-engine-openehr-write", "warning");
    }
  };

  /** openehrCondition `one of`: the condition's attribute carries the criterion. */
  const stampOpenEhr = (r: Rule, ctx: Ctx, idx: ReadonlyMap<string, number>) => {
    if (!r.openehrCondition) return;
    let conds: Cond[];
    try {
      conds = conditionsOf(r.openehrCondition).map(normalise);
    } catch (e) {
      if (!(e instanceof ConditionError)) throw e;
      return info(r, e.message);
    }
    const roots = r.conditionResolutions ?? [];
    conds.forEach((c, i) => {
      if (c.operator !== "one of" || c.attributes.length !== 1 || !roots[i]) return;
      const rootRes = template.resolve(roots[i].path);
      const root = rootRes[0]?.path ?? roots[i].path;
      const attr = c.attributes[0];
      const segs = attr.split("/").filter(Boolean);
      let k = 0;
      while (k < segs.length && segs[k].includes("[")) k++;
      const nodePath = [root === "/" ? "" : root, ...segs.slice(0, k)].join("/") || "/";
      const node = template.nodes.get(nodePath) ?? template.resolve(nodePath)[0];
      if (!node) return info(r, `openehrCondition root ${nodePath} not in template`);
      if (tracer) {
        tracer.addConditionVerdict(
          r.id,
          "openehr",
          c.operator,
          true,
          `oe-stamp:${i}:${c.operator}`,
        );
      }
      writeConst(
        r,
        { node: node.path, rmType: node.rmType, rest: "" },
        segs.slice(k).join("/"),
        c.criteria[0],
        idx,
      );
      void ctx;
    });
  };

  const visit = (r: Rule, ctx: Ctx): void => {
    if (r.hierarchy) {
      if (tracer) tracer.setOutcome(r.id, "error");
      return info(r, "hierarchy");
    }
    if (r.link && t.linkRules === "ignore") {
      if (tracer) tracer.setOutcome(r.id, "skipped-condition");
      return info(r, "link rule not executed (linkRules: ignore)", "fc-engine-link-ignored");
    }
    // Preconditions.adoc §preprocessor: a slotted model runs only when its fhirCondition(s) hold
    // on the current FHIR resource (NEWS2: one Observation code per Bundle.entry × slot).
    if (r.slotArchetype && r.slotFhirCondition) {
      try {
        const conds = conditionsOf(r.slotFhirCondition).map(normalise);
        const rt = String(ctx.resource.resourceType);
        if (tracer) {
          let ok = true;
          for (let ci = 0; ci < conds.length; ci++) {
            const c = conds[ci];
            const rootAbs = condRoot(c.root, ctx);
            for (const a of c.attributes) {
              tracer.addReadPath(r.id, a ? `${rootAbs}.${a}` : rootAbs);
            }
            if (c.attributes.length === 0) tracer.addReadPath(r.id, rootAbs);
            const passed = condHolds(c, ctx, ctx.resource, rt);
            tracer.addConditionVerdict(
              r.id,
              "fhir",
              c.operator,
              passed,
              `slot:${ci}:${c.operator}`,
            );
            if (!passed) ok = false;
          }
          if (!ok) {
            tracer.setOutcome(r.id, "skipped-condition");
            markSubtree(r.id, "skipped-condition");
            return;
          }
        } else {
          const ok = conds.every((c) => condHolds(c, ctx, ctx.resource, rt));
          if (!ok) return;
        }
      } catch (e) {
        if (!(e instanceof ConditionError)) throw e;
        if (tracer) {
          tracer.setOutcome(r.id, "error");
          markSubtree(r.id, "error");
        }
        return info(r, e.message);
      }
    }
    if (r.mappingCode) {
      const codeName = extractMappingCode(String(r.mappingCode)).code;
      const handler = resolveMappingCode(String(r.mappingCode), t.hooks?.mappingCode);
      if (!handler?.toOpenEhr) {
        if (tracer) {
          tracer.setOutcome(r.id, "error");
          markSubtree(r.id, "error");
        }
        const sev = t.unknownMappingCode === "error" ? "error" : "warning";
        return info(
          r,
          `mappingCode ${codeName}`,
          sev === "error" ? "fc-engine-mapping-code" : "fc-engine-unsupported-rule",
          sev,
        );
      }
      if (tracer) tracer.setCodec(r.id, codeName);
      let sel: ReturnType<typeof select>;
      try {
        sel = select(r, ctx);
      } catch (e) {
        if (tracer) {
          tracer.setOutcome(r.id, "error");
          markSubtree(r.id, "error");
        }
        return info(r, (e as Error).message, "fc-engine-fhir-path", "warning");
      }
      if (tracer) tracer.addReadPath(r.id, sel.path);
      let nodes: unknown[] = sel.nodes.filter((n) => n !== undefined && n !== null);
      const hadBeforeFilter = nodes.length > 0;
      if (
        r.fhirCondition &&
        !(r.manual && !r.manual.some((m) => m.openehr?.length) &&
          (kids.get(r.id)?.length ?? 0) === 0)
      ) {
        const f = filterFhir(r, ctx, nodes, sel.path);
        if (f === undefined) {
          if (tracer) markSubtree(r.id, "error");
          return;
        }
        nodes = f;
      }
      const tgt = targetOf(r, ctx);
      if (!tgt || nodes.length === 0) {
        if (tracer) {
          const out: TraceOutcome = hadBeforeFilter && nodes.length === 0
            ? "skipped-condition"
            : "skipped-empty";
          tracer.setOutcome(r.id, out);
          markSubtree(r.id, out);
        }
        return;
      }
      const idx = new Map(ctx.idx);
      let ok = false;
      for (let i = 0; i < nodes.length; i++) {
        const occIdx = new Map(idx);
        if (nodes.length > 1) {
          for (const p of builder.listPrefixes(tgt.node)) occIdx.set(p, (ctx.idx.get(p) ?? 0) + i);
        }
        if (tracer) tracer.setActiveRule(r.id);
        let ran = false;
        try {
          ran = handler.toOpenEhr({
            rule: r as unknown as MappingCodeRule,
            fhirValue: nodes[i],
            fhirPath: sel.path,
            resource: ctx.resource,
            target: tgt,
            builder,
            idx: occIdx,
            template,
            dosageRateUnits: t.dosageRateUnits,
            diagnostics,
          });
        } finally {
          if (tracer) tracer.setActiveRule(undefined);
        }
        ok = ran || ok;
      }
      if (ok) {
        markWrote(r);
      } else {
        // D92: empty registered mappingCode (same option as D68 toFhir).
        const empty = t.mappingCodeEmpty;
        if (empty === "skip") {
          if (tracer) tracer.setOutcome(r.id, "skipped-empty");
          info(
            r,
            `mappingCode ${codeName} wrote nothing`,
            "fc-engine-mapping-code",
            "warning",
          );
        } else if (empty === "warn-optional" && !isMandatoryOpenEhrTarget(template, tgt)) {
          if (tracer) tracer.setOutcome(r.id, "skipped-empty");
          info(
            r,
            `mappingCode ${codeName} wrote nothing (optional target skipped)`,
            "fc-engine-mapping-code-empty",
            "warning",
          );
        } else {
          if (tracer) tracer.setOutcome(r.id, "error");
          info(
            r,
            `mappingCode ${codeName} wrote nothing`,
            "fc-engine-mapping-code",
            "error",
          );
        }
      }
      const children = kids.get(r.id) ?? [];
      nodes.forEach((n, i) => {
        const occIdx = new Map(ctx.idx);
        if (tgt && nodes.length > 1) {
          for (const p of builder.listPrefixes(tgt.node)) {
            occIdx.set(p, (ctx.idx.get(p) ?? 0) + i);
          }
        }
        const child: Ctx = {
          fhir: n,
          fhirPath: sel.path,
          resource: ctx.resource,
          oePath: tgt ? [tgt.node, tgt.rest].filter(Boolean).join("/") : ctx.oePath,
          idx: occIdx,
          parent: ctx,
        };
        for (const c of children) visit(c, child);
      });
      return;
    }
    let sel: ReturnType<typeof select>;
    try {
      sel = select(r, ctx);
    } catch (e) {
      if (tracer) {
        tracer.setOutcome(r.id, "error");
        markSubtree(r.id, "error");
      }
      return info(r, (e as Error).message, "fc-engine-fhir-path", "warning");
    }
    if (tracer) tracer.addReadPath(r.id, sel.path);
    let nodes: unknown[] = sel.nodes.filter((n) => n !== undefined && n !== null);
    const hadBeforeFilter = nodes.length > 0;
    if (
      r.fhirCondition &&
      !(r.manual && !r.manual.some((m) => m.openehr?.length) && (kids.get(r.id)?.length ?? 0) === 0)
    ) {
      const f = filterFhir(r, ctx, nodes, sel.path);
      if (f === undefined) {
        if (tracer) markSubtree(r.id, "error");
        return;
      }
      nodes = f;
    }
    if (nodes.length === 0) {
      if (tracer) {
        const out: TraceOutcome = hadBeforeFilter ? "skipped-condition" : "skipped-empty";
        tracer.setOutcome(r.id, out);
        markSubtree(r.id, out);
      }
      return;
    }
    // reference: continue in the referenced resource(s)
    let next: { node: unknown; path: string; resource: Obj }[] = nodes.map((n) => ({
      node: n,
      path: sel.path,
      resource: sel.resource,
    }));
    if (r.referenceResourceType) {
      next = nodes.flatMap((n) => {
        // a Bundle entry (`Bundle.entry` rules) holds the resource itself
        const inline = (n as Obj)?.resource as Obj | undefined;
        if (inline?.resourceType === r.referenceResourceType) {
          return [{
            node: inline as unknown,
            path: r.referenceResourceType!,
            resource: inline as Obj,
          }];
        }
        if ((n as Obj)?.resourceType === r.referenceResourceType) {
          return [{ node: n, path: r.referenceResourceType!, resource: n as Obj }];
        }
        const ref = String((n as Obj)?.reference ?? "");
        const hit = resolveReference(
          ref,
          r.referenceResourceType!,
          t.bundle,
          sel.resource,
        );
        return hit
          ? [{ node: hit as unknown, path: r.referenceResourceType!, resource: hit as Obj }]
          : [];
      });
      if (next.length === 0) {
        if (tracer) {
          tracer.setOutcome(r.id, "skipped-empty");
          markSubtree(r.id, "skipped-empty");
        }
        return;
      }
    }
    const tgt = targetOf(r, ctx);
    // openehrCondition `type`: the rule only applies to a node whose value has one of the types
    if (tgt && r.openehrCondition) {
      try {
        for (const c of conditionsOf(r.openehrCondition).map(normalise)) {
          if (c.operator !== "type" || c.attributes.some((a) => a.includes("/"))) continue;
          const vt = (template.nodes.get(`${tgt.node}/value`) ??
            template.resolve(`${tgt.node}/value`)[0])?.rmType ?? tgt.rmType;
          const passed = c.criteria.some((x) => x.toUpperCase() === vt.toUpperCase());
          if (tracer) {
            tracer.addReadPath(r.id, `${tgt.node}/value`);
            tracer.addConditionVerdict(r.id, "openehr", c.operator, passed, `oe:${c.operator}`);
            if (!passed) {
              tracer.setOutcome(r.id, "skipped-condition");
              markSubtree(r.id, "skipped-condition");
              return;
            }
          } else if (!passed) {
            return;
          }
        }
      } catch (e) {
        if (!(e instanceof ConditionError)) throw e;
      }
    }
    const children = kids.get(r.id) ?? [];
    let partInfo: { prefix: string; rest: string; baseOcc: number } | undefined;
    const mayWrite = !t.join || !tgt || tgt.node === t.join.path ||
      tgt.node.startsWith(`${t.join.path}/`);
    if (tgt && mayWrite && r.participationsFunction) {
      const pm = /^(.*?(?:other_)?participations)(?:\/(.*))?$/.exec(tgt.rest);
      if (pm) {
        const partRest = pm[1];
        const partLeaf = pm[2];
        const partPrefix = `${tgt.node}/${partRest}`;
        if (!ctx.idx.has(partPrefix)) {
          const partSegs = partRest.split("/").filter(Boolean);
          const partAttr = partSegs.pop()!;
          const parentRest = partSegs.join("/");
          const parentNode = reach(tgt.node, tgt.rmType, parentRest, ctx.idx).obj;
          const arr = Array.isArray(parentNode?.[partAttr]) ? parentNode[partAttr] as Obj[] : [];
          const leafKey = partLeaf ? partLeaf.split("/")[0]! : "performer";
          const matchIdx = arr.findIndex((p) =>
            (p?.function as Obj | undefined)?.value === r.participationsFunction &&
            p[leafKey] === undefined
          );
          partInfo = {
            prefix: partPrefix,
            rest: partRest,
            baseOcc: matchIdx >= 0 ? matchIdx : arr.length,
          };
        }
      }
    }
    next.forEach((m, i) => {
      const idx = new Map(ctx.idx);
      // FollowedBy.adoc / recurrence: each of 0..n matches is its own occurrence. A match that
      // adds no repeating node itself hands its ordinal to the first descendant that does.
      let fan: number | undefined = ctx.fan;
      let ownSet = false;
      if (tgt) {
        // the match's own occurrence: deepest repeating node this rule adds below its parent
        const own = builder.listPrefixes(tgt.node).filter((p) =>
          ctx.oePath === "/" || p.length > ctx.oePath.length
        );
        // the deepest node the template lets repeat (Timing `when` → one at0039 CLUSTER each,
        // not a second at0026 ELEMENT, max 1, inside one CLUSTER)
        const repeats = own.filter((p) => {
          const max = template.nodes.get(p)?.occurrences.max;
          return max === undefined || max === null || max > 1;
        });
        const slot = (repeats.length ? repeats : own).at(-1);
        if (!r.link && slot && (next.length > 1 || fan !== undefined)) {
          const k = fan === undefined ? i : fan * next.length + i;
          idx.set(slot, (ctx.idx.get(slot) ?? 0) + k);
          ownSet = true;
        }
        if (partInfo) {
          idx.set(partInfo.prefix, partInfo.baseOcc + i);
        }
        if (tgt.rest && next.length > 1) {
          const restEff = tgt.rmType === "ELEMENT" &&
              !/^(value|null_flavour|name)(\/|$)/.test(tgt.rest)
            ? `value/${tgt.rest}`
            : tgt.rest;
          const vt = tgt.rmType === "ELEMENT"
            ? (template.nodes.get(`${tgt.node}/value`) ??
              template.resolve(`${tgt.node}/value`)[0])?.rmType
            : undefined;
          let prefix = tgt.node;
          for (const a of attrChain(tgt.rmType, restEff, vt)) {
            prefix += `/${a.name}`;
            if (a.list && !idx.has(prefix)) idx.set(prefix, i);
          }
        }
      }
      // reverse split: later resources write only inside the split path
      const writes = !t.join || !tgt || tgt.node === t.join.path ||
        tgt.node.startsWith(`${t.join.path}/`);
      try {
        if (!writes) {
          // composition-level rule of a joined resource: nothing to write
        } else if (r.manual) {
          const hasOe = r.manual.some((x) => (x.openehr?.length ?? 0) > 0);
          if (!hasOe) {
            if (tracer) tracer.setOutcome(r.id, "skipped-direction");
          } else {
            // a manual entry with its own fhirCondition applies only when the matched node satisfies it
            const holdsFhir = (me: NonNullable<Rule["manual"]>[number], mi: number) => {
              const fc = (me as { fhirCondition?: unknown }).fhirCondition;
              if (!fc) return true;
              try {
                const conds = conditionsOf(fc).map(normalise);
                if (!tracer) {
                  return conds.every((c) => {
                    // inside `manual`, `$fhirRoot` (or no root) is the node the rule matched
                    if (c.root === "" || c.root === "$fhirRoot") {
                      return holds(c, observed(c, m.node, m.path, m.resource));
                    }
                    return condHolds(c, ctx, m.node, m.path);
                  });
                }
                let ok = true;
                for (let ci = 0; ci < conds.length; ci++) {
                  const c = conds[ci];
                  const rootAbs = c.root === "" || c.root === "$fhirRoot"
                    ? m.path
                    : condRoot(c.root, ctx);
                  for (const a of c.attributes) {
                    tracer.addReadPath(r.id, a ? `${rootAbs}.${a}` : rootAbs);
                  }
                  if (c.attributes.length === 0) tracer.addReadPath(r.id, rootAbs);
                  const passed = c.root === "" || c.root === "$fhirRoot"
                    ? holds(c, observed(c, m.node, m.path, m.resource))
                    : condHolds(c, ctx, m.node, m.path);
                  tracer.addConditionVerdict(
                    r.id,
                    "fhir",
                    c.operator,
                    passed,
                    `manual:${mi}:${ci}:${c.operator}`,
                  );
                  if (!passed) ok = false;
                }
                return ok;
              } catch (e) {
                if (!(e instanceof ConditionError)) throw e;
                if (tracer) tracer.setOutcome(r.id, "error");
                info(r, e.message);
                return false;
              }
            };
            const matched = r.manual.filter((x, mi) => holdsFhir(x, mi));
            for (const e of matched.flatMap((x) => x.openehr ?? [])) {
              if (tgt) writeConst(r, tgt, e.path === "value" ? "" : e.path, e.value, idx);
            }
            if (tracer && matched.length === 0) tracer.setOutcome(r.id, "skipped-condition");
          }
        } else if (r.value !== undefined && tgt) {
          writeConst(r, tgt, "", r.value, idx);
        } else if (r.link && tgt) {
          const spec = r.link as { meaning?: string; type?: string };
          const ref = m.node as Obj;
          if (ref && typeof ref === "object") {
            if (tracer) {
              tracer.setCodec(r.id, "DV_EHR_URI|Reference");
              tracer.setActiveRule(r.id);
            }
            let wroteLink = false;
            try {
              wroteLink = writeLinkFromReference(
                builder,
                tgt.node.endsWith("/links") ? tgt.node : `${tgt.node}/links`,
                idx,
                spec,
                ref,
                {
                  entry: t.bundle.map((e) => ({ resource: e.resource, fullUrl: e.fullUrl })),
                } as FhirBundle,
                t.unresolvedLink,
                diagnostics,
                r.name,
              );
            } finally {
              if (tracer) tracer.setActiveRule(undefined);
            }
            if (wroteLink) markWrote(r);
            else if (tracer) {
              tracer.setOutcome(r.id, t.unresolvedLink === "error" ? "error" : "skipped-empty");
            }
          }
        } else if (
          r.withType !== "NONE" && !r.slotArchetype && !r.referenceResourceType && tgt &&
          (children.length === 0 || (tgt.rmType === "ELEMENT" && !tgt.rest))
        ) {
          // a parent whose target is an ELEMENT also carries the value (openFHIR does the same)
          writeValue(r, tgt, m.node, idx, m.path, m.resource);
        }
        if (tgt && writes) {
          stampOpenEhr(r, ctx, idx);
          if (r.participationsFunction) {
            const partRest = partInfo?.rest ??
              /^(.*?(?:other_)?participations)(?:\/(.*))?$/.exec(tgt.rest)?.[1];
            const partObj = partRest
              ? reach(tgt.node, tgt.rmType, partRest, idx).obj
              : /(?:^|\/)(?:other_)?participations$/.test(tgt.node)
              ? builder.objectOf(ensure(tgt.node, idx))
              : undefined;
            if (partObj && typeof partObj === "object") {
              partObj.function ??= { _type: "DV_TEXT", value: r.participationsFunction };
              if (tracer) tracer.addPropWrite(r.id, partObj, "function");
              markWrote(r);
            }
          }
        }
      } catch (e) {
        if (tracer) tracer.setOutcome(r.id, "error");
        info(r, (e as Error).message, "fc-engine-openehr-write", "warning");
      }
      if (ownSet) fan = undefined;
      else if (next.length > 1 && t.referenceFanOut !== "merge") {
        fan = fan === undefined ? i : fan * next.length + i;
      }
      const child: Ctx = {
        fhir: m.node,
        fhirPath: m.path,
        resource: m.resource,
        oePath: tgt ? [tgt.node, tgt.rest].filter(Boolean).join("/") : ctx.oePath,
        idx,
        parent: ctx,
        ...(fan !== undefined ? { fan } : {}),
      };
      for (const c of children) visit(c, child);
    });
  };

  const seed = new Map<string, number>();
  if (t.join) {
    const lists = builder.listPrefixes(t.join.path);
    if (lists.length) seed.set(lists[lists.length - 1], t.join.index);
  }
  const root: Ctx = {
    fhir: t.resource,
    fhirPath: resourceType,
    resource: t.resource,
    oePath: "/",
    idx: seed,
  };
  for (const r of kids.get(undefined) ?? []) visit(r, root);
  for (const r of kids.get("\u0000orphan") ?? []) {
    if (tracer) tracer.setOutcome(r.id, "skipped-direction");
    info(r, "parent rule not in this direction");
  }
}

/** A FHIR Coding, or a CodeableConcept with a coding, that has `system` and `code` (D98). */
function isCodedConcept(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Obj;
  if (typeof o.code === "string" && typeof o.system === "string") return true;
  const codings = o.coding;
  return Array.isArray(codings) &&
    codings.some((c) =>
      c !== null && typeof c === "object" && typeof (c as Obj).code === "string" &&
      typeof (c as Obj).system === "string"
    );
}
