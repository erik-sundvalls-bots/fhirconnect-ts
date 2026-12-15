/**
 * FHIR instance / Bundle validator against an indexed `FhirProfileIndex` (`@fhirconnect/fhir/profile`).
 * Produces `Diagnostic` items with `fc-profile-*` codes and RFC 6901 JSON pointers (`dataPath`).
 */
import type { Diagnostic } from "@fhirconnect/model";
import {
  type FhirProfileDiscriminator,
  type FhirProfileIndex,
  type FhirProfileNode,
  getProfileNodeMeta,
} from "./profile_index.ts";

type Obj = Record<string, unknown>;

const INT_TYPES = new Set(["integer", "positiveInt", "unsignedInt"]);
const STRING_PRIMITIVES = new Set([
  "base64Binary",
  "canonical",
  "code",
  "date",
  "dateTime",
  "id",
  "instant",
  "markdown",
  "oid",
  "string",
  "time",
  "uri",
  "url",
  "uuid",
  "xhtml",
]);

const CHOICE_PRIMITIVE_SUFFIX: Record<string, string> = {
  base64binary: "base64Binary",
  boolean: "boolean",
  canonical: "canonical",
  code: "code",
  date: "date",
  datetime: "dateTime",
  decimal: "decimal",
  id: "id",
  instant: "instant",
  integer: "integer",
  integer64: "integer64",
  markdown: "markdown",
  oid: "oid",
  positiveint: "positiveInt",
  string: "string",
  time: "time",
  unsignedint: "unsignedInt",
  uri: "uri",
  url: "url",
  uuid: "uuid",
};

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function escapePtr(seg: string): string {
  return seg.replace(/~/g, "~0").replace(/\//g, "~1");
}

function joinPtr(base: string, seg: string): string {
  return `${base}/${escapePtr(seg)}`;
}

function normalizeChoiceSuffixType(rawSuffix: string): string {
  return CHOICE_PRIMITIVE_SUFFIX[rawSuffix.toLowerCase()] ?? rawSuffix;
}

function typeAllowed(allowed: ReadonlyArray<{ code: string }>, actualType: string): boolean {
  if (allowed.length === 0) return true;
  const low = actualType.toLowerCase();
  for (const t of allowed) {
    if (t.code.toLowerCase() === low) return true;
    if (low === "quantity" && (t.code === "SimpleQuantity" || t.code === "MoneyQuantity")) {
      return true;
    }
    if (t.code === "Resource" || t.code === "DomainResource") return true;
  }
  return false;
}

function matchesJsType(value: unknown, fhirType: string): boolean {
  if (fhirType === "boolean") return typeof value === "boolean";
  if (INT_TYPES.has(fhirType)) {
    if (typeof value !== "number" || !Number.isInteger(value)) return false;
    if (fhirType === "positiveInt") return value >= 1;
    if (fhirType === "unsignedInt") return value >= 0;
    return true;
  }
  if (fhirType === "integer64") {
    return (typeof value === "string" && /^-?\d+$/.test(value)) ||
      (typeof value === "number" && Number.isInteger(value));
  }
  if (fhirType === "decimal") return typeof value === "number" && Number.isFinite(value);
  if (STRING_PRIMITIVES.has(fhirType)) return typeof value === "string";
  return isObj(value);
}

function exactEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === null || expected === null) return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((v, i) => exactEqual(actual[i], v));
  }
  if (typeof expected === "object") {
    if (typeof actual !== "object" || Array.isArray(actual)) return false;
    const aObj = actual as Obj;
    const eObj = expected as Obj;
    const aKeys = Object.keys(aObj);
    const eKeys = Object.keys(eObj);
    if (aKeys.length !== eKeys.length) return false;
    return eKeys.every((k) => k in aObj && exactEqual(aObj[k], eObj[k]));
  }
  return false;
}

function patternMatch(actual: unknown, pattern: unknown): boolean {
  if (pattern === null || typeof pattern !== "object") {
    return actual === pattern;
  }
  if (Array.isArray(pattern)) {
    if (!Array.isArray(actual)) return false;
    return pattern.every((pItem) => actual.some((aItem) => patternMatch(aItem, pItem)));
  }
  if (!isObj(actual)) return false;
  for (const [k, pVal] of Object.entries(pattern as Obj)) {
    if (!(k in actual) || !patternMatch(actual[k], pVal)) return false;
  }
  return true;
}

function matchesFixedOrPattern(
  actual: unknown,
  expected: unknown,
  kind: "fixed" | "pattern" | undefined,
): boolean {
  if (kind === "fixed") return exactEqual(actual, expected);
  return patternMatch(actual, expected);
}

interface FieldGroup {
  fieldName: string;
  isChoice: boolean;
  choiceBase: string;
  base?: ValNode;
  slices: ValNode[];
}

interface ValNode {
  path: string;
  fieldName: string;
  sliceName?: string;
  profile?: FhirProfileNode;
  children: Map<string, FieldGroup>;
}

function splitFieldSeg(seg: string): { fieldName: string; sliceName?: string } {
  const colon = seg.indexOf(":");
  if (colon < 0) return { fieldName: seg };
  return { fieldName: seg.slice(0, colon), sliceName: seg.slice(colon + 1) };
}

function getOrCreateGroup(parent: ValNode, fieldName: string): FieldGroup {
  let g = parent.children.get(fieldName);
  if (!g) {
    const isChoice = fieldName.endsWith("[x]");
    g = {
      fieldName,
      isChoice,
      choiceBase: isChoice ? fieldName.slice(0, -3) : fieldName,
      slices: [],
    };
    parent.children.set(fieldName, g);
  }
  return g;
}

function buildValidationTree(
  index: FhirProfileIndex,
): { root: ValNode; byPath: Map<string, ValNode> } {
  const root: ValNode = {
    path: index.resourceType,
    fieldName: index.resourceType,
    profile: index.nodes.get(index.resourceType),
    children: new Map(),
  };
  const byPath = new Map<string, ValNode>();
  byPath.set(index.resourceType, root);

  const ensureNode = (fullPath: string): ValNode => {
    const existing = byPath.get(fullPath);
    if (existing) return existing;
    const segs = fullPath.split(".");
    if (segs[0] !== index.resourceType) {
      // Fallback node rooted outside resourceType (e.g. DataType profile)
      if (segs.length === 1) {
        const alt: ValNode = {
          path: fullPath,
          fieldName: fullPath,
          profile: index.nodes.get(fullPath),
          children: new Map(),
        };
        byPath.set(fullPath, alt);
        return alt;
      }
    }
    let cur = byPath.get(segs[0]);
    if (!cur) {
      cur = {
        path: segs[0],
        fieldName: segs[0],
        profile: index.nodes.get(segs[0]),
        children: new Map(),
      };
      byPath.set(segs[0], cur);
    }
    let curPath = segs[0];
    for (let i = 1; i < segs.length; i++) {
      const seg = segs[i];
      curPath += `.${seg}`;
      let next = byPath.get(curPath);
      if (!next) {
        const { fieldName, sliceName } = splitFieldSeg(seg);
        const group = getOrCreateGroup(cur, fieldName);
        next = {
          path: curPath,
          fieldName,
          ...(sliceName ? { sliceName } : {}),
          children: new Map(),
        };
        if (sliceName) group.slices.push(next);
        else group.base = next;
        byPath.set(curPath, next);
      }
      cur = next;
    }
    return cur;
  };

  for (const node of index.nodes.values()) {
    const vn = ensureNode(node.path);
    vn.profile = node;
    if (node.sliceName && !vn.sliceName) vn.sliceName = node.sliceName;
  }

  return { root, byPath };
}

function splitPathRespectingParens(p: string): string[] {
  const out: string[] = [];
  let cur = "", depth = 0, q = "";
  for (const ch of p) {
    if (q) {
      cur += ch;
      if (ch === q) q = "";
    } else if (ch === "'" || ch === '"') {
      q = ch;
      cur += ch;
    } else if (ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === "." && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Evaluate a FHIRPath-like discriminator path (e.g. `code`, `coding.code`, `$this`, `value.ofType(Quantity).code`) against JSON. */
function evalDiscPath(root: unknown, rawPath: string): unknown[] {
  const cleaned = rawPath.trim();
  if (!cleaned || cleaned === "$this") return root === undefined ? [] : [root];
  const segs = splitPathRespectingParens(cleaned);
  let cur: unknown[] = root === undefined ? [] : [root];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i].trim();
    if (!seg || seg === "$this" || seg === "resolve()") continue;
    const typeFilter = /^(?:ofType|as)\(\s*([A-Za-z0-9_]+)\s*\)$/.exec(seg);
    if (typeFilter) {
      // Handled via previous choice prefix if applicable; otherwise keep objects or matching primitives
      continue;
    }
    const nextSeg = segs[i + 1]?.trim();
    const nextTypeFilter = nextSeg
      ? /^(?:ofType|as)\(\s*([A-Za-z0-9_]+)\s*\)$/.exec(nextSeg)
      : null;

    const next: unknown[] = [];
    for (const item of cur) {
      if (!isObj(item)) continue;
      if (seg.endsWith("[x]")) {
        const prefix = seg.slice(0, -3);
        for (const [k, v] of Object.entries(item)) {
          if (
            k.startsWith(prefix) && k.length > prefix.length &&
            /^[A-Z]/.test(k.slice(prefix.length))
          ) {
            if (nextTypeFilter) {
              const suf = k.slice(prefix.length);
              if (suf.toLowerCase() !== nextTypeFilter[1].toLowerCase()) continue;
            }
            if (Array.isArray(v)) next.push(...v);
            else if (v !== undefined) next.push(v);
          }
        }
      } else if (seg in item) {
        const v = item[seg];
        if (Array.isArray(v)) next.push(...v);
        else if (v !== undefined) next.push(v);
      } else {
        // Choice property referenced without `[x]`, e.g. `value.ofType(Quantity)`
        for (const [k, v] of Object.entries(item)) {
          if (k.startsWith(seg) && k.length > seg.length && /^[A-Z]/.test(k.slice(seg.length))) {
            if (nextTypeFilter) {
              const suf = k.slice(seg.length);
              if (suf.toLowerCase() !== nextTypeFilter[1].toLowerCase()) continue;
            }
            if (Array.isArray(v)) next.push(...v);
            else if (v !== undefined) next.push(v);
          }
        }
      }
    }
    if (nextTypeFilter) i++;
    cur = next;
    if (cur.length === 0) break;
  }
  return cur;
}

function normalizeRelSegs(dPath: string): string[] {
  const segs = splitPathRespectingParens(dPath.trim());
  const out: string[] = [];
  for (const s of segs) {
    const t = s.trim();
    if (!t || t === "$this" || t === "resolve()") continue;
    if (/^(?:ofType|as)\(/.test(t)) continue;
    out.push(t);
  }
  return out;
}

function findMatchingDescendants(node: ValNode, relSegs: string[]): ValNode[] {
  if (relSegs.length === 0) return [node];
  const [head, ...tail] = relSegs;
  const results: ValNode[] = [];
  const fg = node.children.get(head) ??
    (!head.endsWith("[x]") ? node.children.get(`${head}[x]`) : undefined);
  if (!fg) return results;
  const candidates: ValNode[] = [];
  if (fg.base) candidates.push(fg.base);
  candidates.push(...fg.slices);
  for (const c of candidates) {
    if (tail.length === 0) results.push(c);
    else results.push(...findMatchingDescendants(c, tail));
  }
  return results;
}

function collectFixedDescendants(
  node: ValNode,
  prefix: string[],
  out: Array<{ relPath: string; value: unknown; kind: "fixed" | "pattern" | undefined }>,
): void {
  for (const fg of node.children.values()) {
    const step = [...prefix, fg.fieldName];
    const check = (child: ValNode) => {
      if (child.profile?.fixedOrPattern !== undefined) {
        out.push({
          relPath: step.join("."),
          value: child.profile.fixedOrPattern,
          kind: getProfileNodeMeta(child.profile)?.fixedKind,
        });
      } else {
        collectFixedDescendants(child, step, out);
      }
    };
    if (fg.base) check(fg.base);
    // Only require sub-slices if the sub-slice itself has min >= 1
    for (const s of fg.slices) {
      if ((s.profile?.min ?? 0) >= 1) check(s);
    }
  }
}

function matchesSlice(
  item: unknown,
  slice: ValNode,
  discriminators: ReadonlyArray<FhirProfileDiscriminator>,
): boolean {
  if (discriminators.length === 0) {
    if (slice.profile?.extensionUrl) {
      return isObj(item) && item.url === slice.profile.extensionUrl;
    }
    if (slice.profile?.fixedOrPattern !== undefined) {
      return matchesFixedOrPattern(
        item,
        slice.profile.fixedOrPattern,
        getProfileNodeMeta(slice.profile)?.fixedKind,
      );
    }
    const fixedChildren: Array<{
      relPath: string;
      value: unknown;
      kind: "fixed" | "pattern" | undefined;
    }> = [];
    collectFixedDescendants(slice, [], fixedChildren);
    if (fixedChildren.length === 0) return false;
    return fixedChildren.every((fc) => {
      const vals = evalDiscPath(item, fc.relPath);
      return vals.some((v) => matchesFixedOrPattern(v, fc.value, fc.kind));
    });
  }

  let matchedAnyConstraint = false;

  for (const d of discriminators) {
    const segs = normalizeRelSegs(d.path);
    const targets = findMatchingDescendants(slice, segs);

    if (d.type === "value" || d.type === "pattern") {
      // Special case: extension url discriminator
      if (segs.length === 1 && segs[0] === "url" && slice.profile?.extensionUrl) {
        matchedAnyConstraint = true;
        if (!isObj(item) || item.url !== slice.profile.extensionUrl) return false;
        continue;
      }

      // Check direct target node(s) with fixedOrPattern
      const fixedTargets = targets.filter((t) => t.profile?.fixedOrPattern !== undefined);
      if (fixedTargets.length > 0) {
        matchedAnyConstraint = true;
        const actualVals = evalDiscPath(item, d.path);
        const ok = fixedTargets.some((t) => {
          const expected = t.profile!.fixedOrPattern;
          const kind = getProfileNodeMeta(t.profile!)?.fixedKind ??
            (d.type === "value" ? "fixed" : "pattern");
          return actualVals.some((av) => matchesFixedOrPattern(av, expected, kind));
        });
        if (!ok) return false;
        continue;
      }

      // Check if an ancestor prefix of d.path carries fixedOrPattern (e.g. code has patternCodeableConcept while d.path is code.coding.code)
      let matchedAncestor = false;
      for (let len = segs.length - 1; len >= 0; len--) {
        const ancTargets = findMatchingDescendants(slice, segs.slice(0, len));
        const fixedAnc = ancTargets.find((t) => t.profile?.fixedOrPattern !== undefined);
        if (fixedAnc) {
          const remPath = segs.slice(len).join(".");
          const expectedVals = evalDiscPath(fixedAnc.profile!.fixedOrPattern, remPath);
          if (expectedVals.length > 0) {
            matchedAncestor = true;
            matchedAnyConstraint = true;
            const actualVals = evalDiscPath(item, d.path);
            const kind = getProfileNodeMeta(fixedAnc.profile!)?.fixedKind ??
              (d.type === "value" ? "fixed" : "pattern");
            const ok = expectedVals.every((ev) =>
              actualVals.some((av) => matchesFixedOrPattern(av, ev, kind))
            );
            if (!ok) return false;
            break;
          }
        }
      }
      if (matchedAncestor) continue;

      // Check if target node has fixedOrPattern descendants (e.g. discriminator path = "coding" or "$this")
      if (targets.length > 0) {
        const fixedDesc: Array<{
          relPath: string;
          value: unknown;
          kind: "fixed" | "pattern" | undefined;
        }> = [];
        for (const t of targets) collectFixedDescendants(t, [], fixedDesc);
        if (fixedDesc.length > 0) {
          matchedAnyConstraint = true;
          const subVals = evalDiscPath(item, d.path);
          if (subVals.length === 0) return false;
          const ok = subVals.some((sv) =>
            fixedDesc.every((fc) => {
              const vs = evalDiscPath(sv, fc.relPath);
              return vs.some((v) => matchesFixedOrPattern(v, fc.value, fc.kind));
            })
          );
          if (!ok) return false;
        }
      }
    } else if (d.type === "exists") {
      const profTarget = targets.find((t) => t.profile !== undefined)?.profile;
      if (profTarget) {
        if (profTarget.min >= 1) {
          matchedAnyConstraint = true;
          if (evalDiscPath(item, d.path).length === 0) return false;
        } else if (profTarget.max === "0") {
          matchedAnyConstraint = true;
          if (evalDiscPath(item, d.path).length > 0) return false;
        }
      }
    } else if (d.type === "type") {
      const profTarget = targets.find((t) => t.profile && t.profile.types.length > 0)?.profile;
      if (profTarget) {
        matchedAnyConstraint = true;
        const vals = evalDiscPath(item, d.path);
        if (vals.length === 0) return false;
        const ok = vals.some((v) => profTarget.types.some((t) => matchesJsType(v, t.code)));
        if (!ok) return false;
      }
    } else if (d.type === "profile") {
      if (slice.profile?.extensionUrl) {
        matchedAnyConstraint = true;
        if (!isObj(item) || item.url !== slice.profile.extensionUrl) return false;
      } else {
        const prof = slice.profile?.types.find((t) => t.profile?.length)?.profile?.[0]?.split(
          "|",
        )[0];
        if (prof) {
          matchedAnyConstraint = true;
          const vals = evalDiscPath(item, d.path);
          const ok = vals.some((v) =>
            isObj(v) &&
            (v.url === prof ||
              (isObj(v.meta) && Array.isArray(v.meta.profile) && v.meta.profile.includes(prof)))
          );
          if (!ok) return false;
        }
      }
    }
  }

  return matchedAnyConstraint;
}

function matchesChoiceSlice(
  entry: { suffixType: string; fhirType: string; val: unknown },
  slice: ValNode,
  choiceBase: string,
  discriminators: ReadonlyArray<FhirProfileDiscriminator>,
): boolean {
  const prof = slice.profile;
  if (!prof) return false;
  // Type match from slice types or sliceName (e.g. valueQuantity)
  if (prof.types.length > 0) {
    if (!typeAllowed(prof.types, entry.fhirType)) return false;
  } else if (slice.sliceName) {
    const expectedName = `${choiceBase}${entry.suffixType}`;
    if (
      slice.sliceName.toLowerCase() !== expectedName.toLowerCase() &&
      slice.sliceName.toLowerCase() !== entry.fhirType.toLowerCase()
    ) {
      return false;
    }
  }
  const nonTypeDiscs = discriminators.filter((d) => d.type !== "type");
  if (nonTypeDiscs.length > 0) {
    return matchesSlice(entry.val, slice, nonTypeDiscs);
  }
  if (prof.fixedOrPattern !== undefined) {
    return matchesFixedOrPattern(
      entry.val,
      prof.fixedOrPattern,
      getProfileNodeMeta(prof)?.fixedKind,
    );
  }
  return true;
}

function mergeChildren(
  primary: ValNode,
  fallback: ValNode | undefined,
  byPath: Map<string, ValNode>,
): Map<string, FieldGroup> {
  const resolveChildren = (n: ValNode): Map<string, FieldGroup> => {
    if (n.children.size > 0) return n.children;
    const ref = n.profile ? getProfileNodeMeta(n.profile)?.contentReference : undefined;
    if (ref) {
      const refNode = byPath.get(ref);
      if (refNode && refNode !== n) return refNode.children;
    }
    return n.children;
  };

  const pKids = resolveChildren(primary);
  const fKids = fallback && fallback !== primary ? resolveChildren(fallback) : undefined;
  if (!fKids || fKids.size === 0) return pKids;
  if (pKids.size === 0) return fKids;

  const merged = new Map<string, FieldGroup>();
  for (const [k, fg] of fKids) {
    merged.set(k, {
      fieldName: fg.fieldName,
      isChoice: fg.isChoice,
      choiceBase: fg.choiceBase,
      base: fg.base,
      slices: [...fg.slices],
    });
  }
  for (const [k, fg] of pKids) {
    const prev = merged.get(k);
    if (!prev) {
      merged.set(k, fg);
    } else {
      merged.set(k, {
        fieldName: fg.fieldName,
        isChoice: fg.isChoice,
        choiceBase: fg.choiceBase,
        base: fg.base ?? prev.base,
        slices: fg.slices.length > 0 ? fg.slices : prev.slices,
      });
    }
  }
  return merged;
}

class Validator {
  readonly diagnostics: Diagnostic[] = [];
  readonly #seen = new Set<string>();

  constructor(private readonly byPath: Map<string, ValNode>) {}

  add(code: string, message: string, dataPath: string): void {
    const key = `${code}\u0000${dataPath}\u0000${message}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.diagnostics.push({ severity: "error", code, message, dataPath });
  }

  private checkSingleValue(
    val: unknown,
    profile: FhirProfileNode,
    ptr: string,
  ): boolean {
    if (profile.types.length > 0) {
      const ok = profile.types.some((t) => matchesJsType(val, t.code));
      if (!ok) {
        const expected = profile.types.map((t) => t.code).join("|");
        this.add(
          "fc-profile-type",
          `${profile.path}: expected ${expected}, got ${
            Array.isArray(val) ? "array" : val === null ? "null" : typeof val
          }`,
          ptr,
        );
        return false;
      }
    }
    if (profile.fixedOrPattern !== undefined) {
      const kind = getProfileNodeMeta(profile)?.fixedKind;
      if (!matchesFixedOrPattern(val, profile.fixedOrPattern, kind)) {
        this.add(
          "fc-profile-fixed-value",
          `${profile.path}: value ${JSON.stringify(val)} does not match required ${
            kind === "fixed" ? "fixed" : "pattern"
          } ${JSON.stringify(profile.fixedOrPattern)}`,
          ptr,
        );
      }
    }
    return true;
  }

  validateObject(
    obj: Obj,
    node: ValNode,
    fallbackNode: ValNode | undefined,
    ptr: string,
  ): void {
    const fields = mergeChildren(node, fallbackNode, this.byPath);
    const explicitNames = new Set<string>();
    for (const fg of fields.values()) {
      if (!fg.isChoice) explicitNames.add(fg.fieldName);
    }

    for (const fg of fields.values()) {
      if (fg.isChoice) {
        this.validateChoiceField(obj, fg, explicitNames, ptr);
      } else {
        this.validateRegularField(obj, fg, ptr);
      }
    }
  }

  private validateChoiceField(
    obj: Obj,
    fg: FieldGroup,
    explicitNames: Set<string>,
    ptr: string,
  ): void {
    const baseProfile = fg.base?.profile;
    const fieldPtr = joinPtr(ptr, fg.fieldName);

    // Collect concrete keys matching choiceBase + [A-Z]... (grouping valueX and _valueX together)
    const found = new Map<
      string,
      {
        key: string;
        ptr: string;
        suffixType: string;
        fhirType: string;
        val: unknown;
        primExt: unknown;
      }
    >();
    for (const k of Object.keys(obj)) {
      const isExt = k.startsWith("_");
      const mainKey = isExt ? k.slice(1) : k;
      if (explicitNames.has(mainKey)) continue;
      if (!mainKey.startsWith(fg.choiceBase) || mainKey.length <= fg.choiceBase.length) continue;
      const suffix = mainKey.slice(fg.choiceBase.length);
      if (!/^[A-Z]/.test(suffix)) continue;
      const v = obj[k];
      if (v === undefined || v === null) continue;
      let entry = found.get(mainKey);
      if (!entry) {
        entry = {
          key: mainKey,
          ptr: joinPtr(ptr, mainKey),
          suffixType: suffix,
          fhirType: normalizeChoiceSuffixType(suffix),
          val: isExt ? undefined : v,
          primExt: isExt ? v : undefined,
        };
        found.set(mainKey, entry);
      } else if (isExt) {
        entry.primExt = v;
      } else {
        entry.val = v;
      }
    }

    const entries = [...found.values()];
    if (entries.length === 0) {
      if (baseProfile && baseProfile.min >= 1) {
        this.add(
          "fc-profile-missing-required",
          `Missing required choice element '${baseProfile.path}' (min ${baseProfile.min})`,
          fieldPtr,
        );
      }
      for (const s of fg.slices) {
        if ((s.profile?.min ?? 0) >= 1) {
          this.add(
            "fc-profile-slice-missing",
            `Missing required slice '${s.sliceName ?? s.path}' at ${fieldPtr}`,
            fieldPtr,
          );
        }
      }
      return;
    }

    if (baseProfile?.max === "0") {
      for (const e of entries) {
        this.add(
          "fc-profile-prohibited",
          `Prohibited element '${baseProfile.path}' (${e.key}) is present (0..0)`,
          e.ptr,
        );
      }
      return;
    }

    if (baseProfile) {
      if (entries.length < baseProfile.min) {
        this.add(
          "fc-profile-cardinality",
          `'${baseProfile.path}' requires at least ${baseProfile.min} value(s), got ${entries.length}`,
          fieldPtr,
        );
      }
      if (baseProfile.max !== "*") {
        const maxNum = Number(baseProfile.max);
        if (Number.isFinite(maxNum) && entries.length > maxNum) {
          this.add(
            "fc-profile-cardinality",
            `'${baseProfile.path}' allows at most ${maxNum} value(s), got ${entries.length}`,
            fieldPtr,
          );
        }
      }
    }

    const discs = baseProfile?.discriminators ?? [];
    const slicingRules = baseProfile ? getProfileNodeMeta(baseProfile)?.slicingRules : undefined;
    const sliceCounts = new Map<ValNode, number>(fg.slices.map((s) => [s, 0]));

    for (const e of entries) {
      if (
        baseProfile && baseProfile.types.length > 0 && !typeAllowed(baseProfile.types, e.fhirType)
      ) {
        const allowed = baseProfile.types.map((t) => t.code).join("|");
        this.add(
          "fc-profile-type",
          `'${baseProfile.path}' allows [${allowed}], got '${e.fhirType}' (${e.key})`,
          e.ptr,
        );
        continue;
      }

      if (e.val !== undefined) {
        if (!matchesJsType(e.val, e.fhirType)) {
          this.add(
            "fc-profile-type",
            `'${e.key}' expected ${e.fhirType}, got ${
              Array.isArray(e.val) ? "array" : typeof e.val
            }`,
            e.ptr,
          );
          continue;
        }
        if (baseProfile?.fixedOrPattern !== undefined) {
          const kind = getProfileNodeMeta(baseProfile)?.fixedKind;
          if (!matchesFixedOrPattern(e.val, baseProfile.fixedOrPattern, kind)) {
            this.add(
              "fc-profile-fixed-value",
              `${baseProfile.path}: value ${JSON.stringify(e.val)} does not match required ${
                kind === "fixed" ? "fixed" : "pattern"
              } ${JSON.stringify(baseProfile.fixedOrPattern)}`,
              e.ptr,
            );
          }
        }
      } else if (baseProfile?.fixedOrPattern !== undefined) {
        const kind = getProfileNodeMeta(baseProfile)?.fixedKind;
        this.add(
          "fc-profile-fixed-value",
          `${baseProfile.path}: missing primitive value for required ${
            kind === "fixed" ? "fixed" : "pattern"
          } ${JSON.stringify(baseProfile.fixedOrPattern)}`,
          e.ptr,
        );
      }

      if (fg.slices.length > 0) {
        const matched = fg.slices.filter((s) => matchesChoiceSlice(e, s, fg.choiceBase, discs));
        for (const s of matched) {
          sliceCounts.set(s, (sliceCounts.get(s) ?? 0) + 1);
          if (s.profile?.max === "0") {
            this.add(
              "fc-profile-prohibited",
              `Prohibited slice '${s.sliceName ?? s.path}' (${e.key}) is present (0..0)`,
              e.ptr,
            );
            continue;
          }
          if (s.profile?.fixedOrPattern !== undefined) {
            const kind = getProfileNodeMeta(s.profile)?.fixedKind;
            if (!matchesFixedOrPattern(e.val, s.profile.fixedOrPattern, kind)) {
              this.add(
                "fc-profile-fixed-value",
                `${s.path}: value ${JSON.stringify(e.val)} does not match required ${
                  kind === "fixed" ? "fixed" : "pattern"
                } ${JSON.stringify(s.profile.fixedOrPattern)}`,
                e.ptr,
              );
            }
          }
          if (isObj(e.val)) {
            this.validateObject(e.val, s, fg.base, e.ptr);
          } else if (e.val !== undefined || isObj(e.primExt)) {
            this.validatePrimExt(
              isObj(e.primExt) ? e.primExt : {},
              s,
              fg.base,
              joinPtr(ptr, `_${e.key}`),
            );
          }
        }
        if (matched.length === 0) {
          if (slicingRules === "closed") {
            this.add(
              "fc-profile-type",
              `'${e.key}' does not match any allowed slice in closed slicing '${
                baseProfile?.path ?? fg.fieldName
              }'`,
              e.ptr,
            );
          } else if (fg.base) {
            if (isObj(e.val)) this.validateObject(e.val, fg.base, undefined, e.ptr);
            else if (e.val !== undefined || isObj(e.primExt)) {
              this.validatePrimExt(
                isObj(e.primExt) ? e.primExt : {},
                fg.base,
                undefined,
                joinPtr(ptr, `_${e.key}`),
              );
            }
          }
        }
      } else if (fg.base) {
        if (isObj(e.val)) this.validateObject(e.val, fg.base, undefined, e.ptr);
        else if (e.val !== undefined || isObj(e.primExt)) {
          this.validatePrimExt(
            isObj(e.primExt) ? e.primExt : {},
            fg.base,
            undefined,
            joinPtr(ptr, `_${e.key}`),
          );
        }
      }
    }

    for (const s of fg.slices) {
      const cnt = sliceCounts.get(s) ?? 0;
      const min = s.profile?.min ?? 0;
      if (min >= 1 && cnt === 0) {
        this.add(
          "fc-profile-slice-missing",
          `Missing required slice '${s.sliceName ?? s.path}' at ${fieldPtr}`,
          fieldPtr,
        );
      }
    }
  }

  private validatePrimExt(
    primExt: Obj,
    node: ValNode,
    fallback: ValNode | undefined,
    extPtr: string,
  ): void {
    const fields = mergeChildren(node, fallback, this.byPath);
    for (const k of ["id", "extension", "modifierExtension"]) {
      const fg = fields.get(k);
      if (fg) this.validateRegularField(primExt, fg, extPtr);
    }
  }

  private validateRegularField(obj: Obj, fg: FieldGroup, ptr: string): void {
    const prop = fg.fieldName;
    const propPtr = joinPtr(ptr, prop);
    const rawVal = obj[prop];
    const primExtVal = obj[`_${prop}`];
    const baseProfile = fg.base?.profile;
    const meta = baseProfile ? getProfileNodeMeta(baseProfile) : undefined;

    const hasRaw = rawVal !== undefined && rawVal !== null &&
      (!Array.isArray(rawVal) || rawVal.length > 0);
    const hasPrimExt = primExtVal !== undefined && primExtVal !== null &&
      (!Array.isArray(primExtVal) || primExtVal.length > 0);

    if (!hasRaw && !hasPrimExt) {
      if (baseProfile && baseProfile.min >= 1) {
        this.add(
          "fc-profile-missing-required",
          `Missing required element '${baseProfile.path}' (min ${baseProfile.min})`,
          propPtr,
        );
      }
      for (const s of fg.slices) {
        if ((s.profile?.min ?? 0) >= 1) {
          this.add(
            "fc-profile-slice-missing",
            `Missing required slice '${s.sliceName ?? s.path}' at ${propPtr}`,
            propPtr,
          );
        }
      }
      return;
    }

    if (baseProfile?.max === "0") {
      this.add(
        "fc-profile-prohibited",
        `Prohibited element '${baseProfile.path}' is present (0..0)`,
        propPtr,
      );
      return;
    }

    const baseMax = meta?.baseMax;
    const knownRepeating = baseMax === "*" ||
      fg.slices.length > 0 ||
      (baseProfile?.discriminators?.length ?? 0) > 0 ||
      (baseMax !== "1" &&
        baseProfile !== undefined &&
        (baseProfile.max === "*" || Number(baseProfile.max) > 1) &&
        Boolean(meta?.explicitMax));

    // Array vs scalar checks
    if (Array.isArray(rawVal)) {
      if (baseMax === "1") {
        this.add(
          "fc-profile-type",
          `'${baseProfile?.path ?? prop}' is non-repeating (max 1), got array`,
          propPtr,
        );
        return;
      }
      this.validateArrayItems(
        rawVal,
        Array.isArray(primExtVal) ? primExtVal : undefined,
        fg,
        propPtr,
        ptr,
      );
      return;
    }

    if (knownRepeating && hasRaw) {
      this.add(
        "fc-profile-type",
        `Expected array for repeating element '${baseProfile?.path ?? prop}'`,
        propPtr,
      );
      return;
    }

    // Scalar / single object (or primitive + _primExt)
    if (baseProfile) {
      if (baseProfile.min > 1) {
        this.add(
          "fc-profile-cardinality",
          `'${baseProfile.path}' requires at least ${baseProfile.min} item(s), got 1`,
          propPtr,
        );
      }
      if (hasRaw) {
        if (!this.checkSingleValue(rawVal, baseProfile, propPtr)) return;
      } else if (baseProfile.fixedOrPattern !== undefined) {
        const kind = meta?.fixedKind;
        this.add(
          "fc-profile-fixed-value",
          `${baseProfile.path}: missing value for required ${
            kind === "fixed" ? "fixed" : "pattern"
          } ${JSON.stringify(baseProfile.fixedOrPattern)}`,
          propPtr,
        );
      }
    }

    if (fg.base) {
      if (isObj(rawVal)) {
        this.validateObject(rawVal, fg.base, undefined, propPtr);
      } else if (hasRaw || isObj(primExtVal)) {
        this.validatePrimExt(
          isObj(primExtVal) ? primExtVal : {},
          fg.base,
          undefined,
          joinPtr(ptr, `_${prop}`),
        );
      }
    }
  }

  private validateArrayItems(
    items: unknown[],
    primExtItems: unknown[] | undefined,
    fg: FieldGroup,
    propPtr: string,
    parentPtr: string,
  ): void {
    const baseProfile = fg.base?.profile;
    const prop = fg.fieldName;

    if (baseProfile) {
      if (items.length < baseProfile.min) {
        this.add(
          "fc-profile-cardinality",
          `'${baseProfile.path}' requires at least ${baseProfile.min} item(s), got ${items.length}`,
          propPtr,
        );
      }
      if (baseProfile.max !== "*" && baseProfile.max !== "0") {
        const maxNum = Number(baseProfile.max);
        if (Number.isFinite(maxNum) && items.length > maxNum) {
          this.add(
            "fc-profile-cardinality",
            `'${baseProfile.path}' allows at most ${maxNum} item(s), got ${items.length}`,
            propPtr,
          );
        }
      }
    }

    const discs: ReadonlyArray<FhirProfileDiscriminator> = baseProfile?.discriminators?.length
      ? baseProfile.discriminators
      : prop === "extension" || prop === "modifierExtension"
      ? [{ type: "value", path: "url" }]
      : [];
    const slicingRules = baseProfile ? getProfileNodeMeta(baseProfile)?.slicingRules : undefined;
    const sliceCounts = new Map<ValNode, number>(fg.slices.map((s) => [s, 0]));

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemPtr = joinPtr(propPtr, String(i));
      const primExt = primExtItems?.[i];

      if (item === null || item === undefined) {
        if (isObj(primExt) && fg.base) {
          this.validatePrimExt(
            primExt,
            fg.base,
            undefined,
            joinPtr(joinPtr(parentPtr, `_${prop}`), String(i)),
          );
        }
        continue;
      }

      if (baseProfile && !this.checkSingleValue(item, baseProfile, itemPtr)) {
        continue;
      }

      if (fg.slices.length > 0) {
        const matched = fg.slices.filter((s) => matchesSlice(item, s, discs));
        for (const s of matched) {
          sliceCounts.set(s, (sliceCounts.get(s) ?? 0) + 1);
          if (s.profile?.max === "0") {
            this.add(
              "fc-profile-prohibited",
              `Prohibited slice '${s.sliceName ?? s.path}' is present (0..0)`,
              itemPtr,
            );
            continue;
          }
          if (s.profile) {
            if (!this.checkSingleValue(item, s.profile, itemPtr)) continue;
          }
          if (isObj(item)) {
            this.validateObject(item, s, fg.base, itemPtr);
          } else {
            this.validatePrimExt(
              isObj(primExt) ? primExt : {},
              s,
              fg.base,
              joinPtr(joinPtr(parentPtr, `_${prop}`), String(i)),
            );
          }
        }
        if (matched.length === 0) {
          if (slicingRules === "closed") {
            this.add(
              "fc-profile-prohibited",
              `Item at ${itemPtr} does not match any allowed slice in closed slicing '${
                baseProfile?.path ?? prop
              }'`,
              itemPtr,
            );
          } else if (fg.base) {
            if (isObj(item)) this.validateObject(item, fg.base, undefined, itemPtr);
            else {
              this.validatePrimExt(
                isObj(primExt) ? primExt : {},
                fg.base,
                undefined,
                joinPtr(joinPtr(parentPtr, `_${prop}`), String(i)),
              );
            }
          }
        }
      } else if (fg.base) {
        if (isObj(item)) this.validateObject(item, fg.base, undefined, itemPtr);
        else {
          this.validatePrimExt(
            isObj(primExt) ? primExt : {},
            fg.base,
            undefined,
            joinPtr(joinPtr(parentPtr, `_${prop}`), String(i)),
          );
        }
      }
    }

    for (const s of fg.slices) {
      const cnt = sliceCounts.get(s) ?? 0;
      const min = s.profile?.min ?? 0;
      const max = s.profile?.max ?? "*";
      if (min >= 1 && cnt === 0) {
        this.add(
          "fc-profile-slice-missing",
          `Missing required slice '${s.sliceName ?? s.path}' at ${propPtr}`,
          propPtr,
        );
      } else if (cnt < min) {
        this.add(
          "fc-profile-cardinality",
          `Slice '${s.sliceName ?? s.path}' requires at least ${min} item(s), got ${cnt}`,
          propPtr,
        );
      }
      if (max !== "*" && max !== "0") {
        const maxNum = Number(max);
        if (Number.isFinite(maxNum) && cnt > maxNum) {
          this.add(
            "fc-profile-cardinality",
            `Slice '${s.sliceName ?? s.path}' allows at most ${maxNum} item(s), got ${cnt}`,
            propPtr,
          );
        }
      }
    }
  }
}

/**
 * Validate a single FHIR resource or a FHIR `Bundle` against a `FhirProfileIndex`.
 * When `resourceOrBundle` is a `Bundle` (and the profile targets another resourceType),
 * every matching entry resource is validated with `/entry/<i>/resource/...` JSON pointers.
 */
export function validateAgainstProfile(
  resourceOrBundle: unknown,
  profileIndex: FhirProfileIndex,
): Diagnostic[] {
  if (!isObj(resourceOrBundle)) {
    return [{
      severity: "error",
      code: "fc-profile-invalid-resource",
      message: "Expected a FHIR resource or Bundle object",
      dataPath: "",
    }];
  }

  const rt = resourceOrBundle.resourceType;
  if (typeof rt !== "string" || !rt) {
    return [{
      severity: "error",
      code: "fc-profile-invalid-resource",
      message: "FHIR resource is missing 'resourceType'",
      dataPath: "/resourceType",
    }];
  }

  const { root, byPath } = buildValidationTree(profileIndex);
  const validator = new Validator(byPath);

  if (rt === "Bundle" && profileIndex.resourceType !== "Bundle") {
    const entries = Array.isArray(resourceOrBundle.entry) ? resourceOrBundle.entry : [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!isObj(entry) || !isObj(entry.resource)) continue;
      if (entry.resource.resourceType !== profileIndex.resourceType) continue;
      validator.validateObject(entry.resource, root, undefined, `/entry/${i}/resource`);
    }
    return validator.diagnostics;
  }

  if (rt !== profileIndex.resourceType) {
    return [{
      severity: "error",
      code: "fc-profile-type",
      message: `Expected resourceType '${profileIndex.resourceType}', got '${rt}'`,
      dataPath: "/resourceType",
    }];
  }

  validator.validateObject(resourceOrBundle, root, undefined, "");
  return validator.diagnostics;
}
