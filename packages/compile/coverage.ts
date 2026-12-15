/**
 * `@fhirconnect/compile/coverage` sub-entry: bidirectional mapping coverage analysis.
 * Kept separate from `@fhirconnect/compile` and `@fhirconnect/engine` so core bundles stay lean.
 */
import type { ConditionSpec } from "@fhirconnect/model";
import type { OpenEhrTemplateIndex, TemplateNode } from "@fhirconnect/openehr";
import type { FhirProfileIndex, FhirProfileNode } from "@fhirconnect/fhir/profile";
import type { CompiledProgram, CompiledRule } from "./types.ts";

export type RuleDirection = CompiledRule["direction"];

export interface DirectionBreakdown {
  readonly both: number;
  readonly "openehr->fhir": number;
  readonly "fhir->openehr": number;
}

export interface OpenEhrNodeCoverage {
  readonly path: string;
  readonly rmType: string;
  readonly nodeId?: string;
  readonly name?: string;
  readonly label?: string;
  readonly occurrences: { readonly min: number; readonly max: number | null };
  readonly direction?: RuleDirection;
  readonly ruleIds: readonly string[];
}

export interface OpenEhrProhibitedCoverage extends OpenEhrNodeCoverage {
  readonly mapped: boolean;
}

export interface OpenEhrCoverageReport {
  readonly templateId: string;
  readonly totalNodes: number;
  readonly mappedCount: number;
  readonly unmappedCount: number;
  readonly byDirection: DirectionBreakdown;
  readonly mapped: readonly OpenEhrNodeCoverage[];
  readonly unmappedMandatory: readonly OpenEhrNodeCoverage[];
  readonly prohibited: readonly OpenEhrProhibitedCoverage[];
  readonly mappedProhibited: readonly OpenEhrProhibitedCoverage[];
  readonly unmappedProhibited: readonly OpenEhrProhibitedCoverage[];
}

export interface FhirNodeCoverage {
  readonly path: string;
  readonly id: string;
  readonly sliceName?: string;
  readonly min: number;
  readonly max: string;
  readonly mustSupport: boolean;
  readonly types: readonly string[];
  readonly direction?: RuleDirection;
  readonly ruleIds: readonly string[];
}

export interface FhirProhibitedCoverage extends FhirNodeCoverage {
  readonly mapped: boolean;
}

export interface FhirCoverageReport {
  readonly url: string;
  readonly resourceType: string;
  readonly totalNodes: number;
  readonly mappedCount: number;
  readonly unmappedCount: number;
  readonly byDirection: DirectionBreakdown;
  readonly mapped: readonly FhirNodeCoverage[];
  readonly unmappedMandatory: readonly FhirNodeCoverage[];
  readonly unmappedMustSupport: readonly FhirNodeCoverage[];
  readonly prohibited: readonly FhirProhibitedCoverage[];
  readonly mappedProhibited: readonly FhirProhibitedCoverage[];
  readonly unmappedProhibited: readonly FhirProhibitedCoverage[];
}

export interface BidirectionalCoverageReport {
  readonly templateId: string;
  readonly contextName: string;
  readonly fhirVersion: CompiledProgram["fhirVersion"];
  readonly openehr: OpenEhrCoverageReport;
  readonly fhir?: FhirCoverageReport;
}

function combineDirection(rules: readonly CompiledRule[]): RuleDirection | undefined {
  if (rules.length === 0) return undefined;
  let hasForward = false;
  let hasReverse = false;
  for (const r of rules) {
    if (r.direction === "both") return "both";
    if (r.direction === "openehr->fhir") hasForward = true;
    else if (r.direction === "fhir->openehr") hasReverse = true;
    if (hasForward && hasReverse) return "both";
  }
  return hasForward ? "openehr->fhir" : "fhir->openehr";
}

function addRuleHit(map: Map<string, CompiledRule[]>, path: string, rule: CompiledRule): void {
  const existing = map.get(path);
  if (!existing) {
    map.set(path, [rule]);
    return;
  }
  if (!existing.some((r) => r.id === rule.id)) existing.push(rule);
}

// ---------------------------------------------------------------------------
// openEHR coverage
// ---------------------------------------------------------------------------

function splitOpenEhrSegments(path: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of path) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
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

function parentOpenEhrPath(
  path: string,
  nodes: ReadonlyMap<string, TemplateNode>,
): string | undefined {
  if (path === "/") return undefined;
  const segs = splitOpenEhrSegments(path);
  for (let k = segs.length - 1; k >= 1; k--) {
    const cand = "/" + segs.slice(0, k).join("/");
    if (nodes.has(cand)) return cand;
  }
  return nodes.has("/") ? "/" : undefined;
}

function isOpenEhrProhibited(node: TemplateNode): boolean {
  return node.occurrences.max === 0 || String(node.occurrences.max) === "0";
}

function isOpenEhrLeafNode(node: TemplateNode): boolean {
  return node.rmType === "ELEMENT" || node.rmType.startsWith("DV_") ||
    node.rmType === "CODE_PHRASE";
}

function resolveOpenEhrRulePaths(
  rule: CompiledRule,
  template: OpenEhrTemplateIndex,
): string[] {
  const hits: string[] = [];
  const push = (p: string) => {
    if (template.nodes.has(p) && !hits.includes(p)) hits.push(p);
  };
  const res = rule.openehrResolution;
  if (res) {
    if (res.kind === "node" || res.kind === "attribute") {
      for (const n of res.nodes) push(n.path);
    }
  } else if (rule.openehrPath && !rule.openehrPath.startsWith("$")) {
    if (template.nodes.has(rule.openehrPath)) {
      push(rule.openehrPath);
    } else {
      try {
        for (const n of template.resolve(rule.openehrPath)) push(n.path);
      } catch {
        // Malformed paths do not resolve to template nodes.
      }
    }
  }
  if (Array.isArray(rule.manual)) {
    for (const entry of rule.manual) {
      const oeList = (entry as { openehr?: { path?: string }[] } | null)?.openehr;
      if (!Array.isArray(oeList)) continue;
      for (const item of oeList) {
        if (typeof item?.path === "string" && item.path.startsWith("/")) {
          push(item.path);
        }
      }
    }
  }
  return hits;
}

function toOpenEhrEntry(node: TemplateNode, rules: readonly CompiledRule[]): OpenEhrNodeCoverage {
  const direction = combineDirection(rules);
  return {
    path: node.path,
    rmType: node.rmType,
    ...(node.nodeId !== undefined ? { nodeId: node.nodeId } : {}),
    ...(node.name !== undefined ? { name: node.name } : {}),
    ...(node.label !== undefined ? { label: node.label } : {}),
    occurrences: { min: node.occurrences.min, max: node.occurrences.max },
    ...(direction !== undefined ? { direction } : {}),
    ruleIds: rules.map((r) => r.id),
  };
}

function computeOpenEhrCoverage(
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
): OpenEhrCoverageReport {
  const ruleMap = new Map<string, CompiledRule[]>();
  for (const rule of program.rules) {
    for (const p of resolveOpenEhrRulePaths(rule, template)) {
      addRuleHit(ruleMap, p, rule);
    }
  }

  const reachedByDescendant = new Set<string>();
  const coveredByLeafAncestor = new Set<string>();

  for (const path of ruleMap.keys()) {
    let cur = parentOpenEhrPath(path, template.nodes);
    while (cur !== undefined) {
      reachedByDescendant.add(cur);
      cur = parentOpenEhrPath(cur, template.nodes);
    }
    const node = template.nodes.get(path);
    if (node && isOpenEhrLeafNode(node)) {
      const prefix = path === "/" ? "/" : `${path}/`;
      for (const candidate of template.nodes.keys()) {
        if (candidate !== path && candidate.startsWith(prefix)) {
          coveredByLeafAncestor.add(candidate);
        }
      }
    }
  }

  const isCovered = (path: string) =>
    ruleMap.has(path) || reachedByDescendant.has(path) || coveredByLeafAncestor.has(path);

  const byDirection = { both: 0, "openehr->fhir": 0, "fhir->openehr": 0 };
  const mapped: OpenEhrNodeCoverage[] = [];
  const unmappedMandatory: OpenEhrNodeCoverage[] = [];
  const prohibited: OpenEhrProhibitedCoverage[] = [];

  for (const [path, node] of template.nodes) {
    const rules = ruleMap.get(path) ?? [];
    if (rules.length > 0) {
      const entry = toOpenEhrEntry(node, rules);
      mapped.push(entry);
      if (entry.direction) byDirection[entry.direction]++;
    }

    if (isOpenEhrProhibited(node)) {
      const isMapped = ruleMap.has(path) || reachedByDescendant.has(path);
      prohibited.push({ ...toOpenEhrEntry(node, rules), mapped: isMapped });
      continue;
    }

    if (path !== "/" && !isCovered(path) && node.occurrences.min >= 1) {
      let ok = true;
      let cur = parentOpenEhrPath(path, template.nodes);
      while (cur !== undefined && cur !== "/") {
        const anc = template.nodes.get(cur);
        if (!anc) {
          ok = false;
          break;
        }
        if (isOpenEhrProhibited(anc)) {
          ok = false;
          break;
        }
        if (isCovered(cur)) {
          ok = true;
          break;
        }
        if (anc.occurrences.min < 1) {
          ok = false;
          break;
        }
        cur = parentOpenEhrPath(cur, template.nodes);
      }
      if (ok && cur === "/") {
        const rootNode = template.nodes.get("/");
        if (rootNode && isOpenEhrProhibited(rootNode)) ok = false;
      }
      if (ok) {
        unmappedMandatory.push(toOpenEhrEntry(node, []));
      }
    }
  }

  return {
    templateId: template.templateId,
    totalNodes: template.nodes.size,
    mappedCount: mapped.length,
    unmappedCount: template.nodes.size - mapped.length,
    byDirection,
    mapped,
    unmappedMandatory,
    prohibited,
    mappedProhibited: prohibited.filter((p) => p.mapped),
    unmappedProhibited: prohibited.filter((p) => !p.mapped),
  };
}

// ---------------------------------------------------------------------------
// FHIR coverage
// ---------------------------------------------------------------------------

function splitFhirSegments(path: string): string[] {
  const rawSegs: string[] = [];
  let buf = "", depth = 0, q = "";
  for (const ch of path.trim()) {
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
    if (/^(?:where|ofType|as|first|resolve|exists|empty)\s*\(/.test(s) && grouped.length > 0) {
      grouped[grouped.length - 1] += `.${s}`;
    } else {
      grouped.push(s);
    }
  }
  return grouped;
}

interface ParsedFhirStep {
  field: string;
  sliceName?: string;
  asType?: string;
  extUrl?: string;
  whereClauses: Array<{ path: string; value: string }>;
}

function parseFhirStep(rawSeg: string): ParsedFhirStep {
  let s = rawSeg.replace(/\[\d+\]/g, "").trim();
  let asType: string | undefined;
  let extUrl: string | undefined;
  const whereClauses: Array<{ path: string; value: string }> = [];

  const extCall = /^extension\(\s*['"]([^'"]*)['"]\s*\)(.*)$/.exec(s);
  if (extCall) {
    extUrl = extCall[1];
    s = `extension${extCall[2]}`;
  }

  const typeMatch = /\.(?:as|ofType)\(\s*([A-Za-z0-9_]+)\s*\)/.exec(s);
  if (typeMatch) {
    asType = typeMatch[1];
    s = s.replace(typeMatch[0], "");
  }

  for (
    const m of s.matchAll(
      /\.where\(\s*([A-Za-z0-9_.]+)\s*=\s*(?:'([^']*)'|"([^"]*)")\s*\)/g,
    )
  ) {
    const val = m[2] ?? m[3] ?? "";
    if (m[1] === "url") extUrl = val;
    whereClauses.push({ path: m[1], value: val });
  }
  s = s.replace(/\.where\([^)]*\)/g, "");
  s = s.replace(/\.(?:first|resolve|exists|empty)\(\s*\)/g, "");

  const colon = s.indexOf(":");
  if (colon > 0) {
    return {
      field: s.slice(0, colon),
      sliceName: s.slice(colon + 1),
      ...(asType ? { asType } : {}),
      ...(extUrl ? { extUrl } : {}),
      whereClauses,
    };
  }
  return {
    field: s,
    ...(asType ? { asType } : {}),
    ...(extUrl ? { extUrl } : {}),
    whereClauses,
  };
}

function splitChoiceField(field: string): { base: string; suffix: string } | undefined {
  if (field.includes("[x]")) return undefined;
  for (let i = 1; i < field.length; i++) {
    const ch = field[i];
    if (ch >= "A" && ch <= "Z") {
      return { base: field.slice(0, i), suffix: field.slice(i) };
    }
  }
  return undefined;
}

function patternContainsValue(pattern: unknown, relSegs: string[], expected: string): boolean {
  if (relSegs.length === 0) {
    return String(pattern) === expected;
  }
  if (Array.isArray(pattern)) {
    return pattern.some((item) => patternContainsValue(item, relSegs, expected));
  }
  if (pattern && typeof pattern === "object") {
    const [head, ...tail] = relSegs;
    const val = (pattern as Record<string, unknown>)[head];
    if (val !== undefined) return patternContainsValue(val, tail, expected);
  }
  return false;
}

function sliceMatchesConstraint(
  sliceNode: FhirProfileNode,
  attrPath: string,
  expectedValue: string,
  profile: FhirProfileIndex,
): boolean {
  if (attrPath === "url" && sliceNode.extensionUrl === expectedValue) return true;
  const direct = profile.nodes.get(`${sliceNode.path}.${attrPath}`);
  if (direct?.fixedOrPattern !== undefined && String(direct.fixedOrPattern) === expectedValue) {
    return true;
  }
  const segs = attrPath.split(".").filter(Boolean);
  for (let len = segs.length; len >= 0; len--) {
    const subPath = len === 0
      ? sliceNode.path
      : `${sliceNode.path}.${segs.slice(0, len).join(".")}`;
    const sub = profile.nodes.get(subPath);
    if (sub?.fixedOrPattern !== undefined) {
      if (patternContainsValue(sub.fixedOrPattern, segs.slice(len), expectedValue)) return true;
    }
  }
  return false;
}

function collectConditionHints(
  rule: CompiledRule,
  byId: ReadonlyMap<string, CompiledRule>,
): {
  urls: string[];
  fieldConstraints: Array<{ attr: string; value: string; targetPath?: string }>;
} {
  const urls: string[] = [];
  const fieldConstraints: Array<{ attr: string; value: string; targetPath?: string }> = [];

  const addCond = (c: ConditionSpec, ownerFhirPath: string) => {
    const attrs = c.targetAttributes ?? (c.targetAttribute ? [c.targetAttribute] : []);
    const vals = c.criterias ?? (c.criteria !== undefined ? [c.criteria] : []);
    if (attrs.length === 0 || vals.length === 0) return;
    for (const attr of attrs) {
      if (attr === "url") {
        for (const v of vals) if (typeof v === "string" && v) urls.push(v);
      }
      for (const v of vals) {
        if (typeof v === "string" && v) {
          fieldConstraints.push({ attr, value: v, targetPath: ownerFhirPath });
        }
      }
    }
  };

  const seen = new Set<string>();
  let cur: CompiledRule | undefined = rule;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const list: ConditionSpec[] = [];
    if (cur.conditions?.fhir) list.push(...cur.conditions.fhir);
    else if (cur.fhirCondition) {
      const fc = cur.fhirCondition as ConditionSpec | ConditionSpec[];
      list.push(...(Array.isArray(fc) ? fc : [fc]));
    }
    for (const c of list) addCond(c, cur.fhirPath);
    const pid: string | undefined = cur.parentId ??
      (typeof cur.parent === "string" ? cur.parent : undefined);
    cur = pid ? byId.get(pid) : undefined;
  }

  if (Array.isArray(rule.manual)) {
    for (const m of rule.manual) {
      const fhirEntries = (m as { fhir?: { path?: string; value?: unknown }[] } | null)?.fhir;
      if (!Array.isArray(fhirEntries)) continue;
      for (const fe of fhirEntries) {
        if (fe?.path === "url" && typeof fe.value === "string" && fe.value) {
          urls.push(fe.value);
        }
      }
    }
  }

  return { urls, fieldConstraints };
}

function stepMatchesInProfile(
  curPath: string,
  step: ParsedFhirStep,
  fullPrefix: string,
  hints: ReturnType<typeof collectConditionHints>,
  profile: FhirProfileIndex,
): string[] {
  const nodes = profile.nodes;
  // 1. Explicit slice on current step
  if (step.sliceName) {
    const exactSlice = `${curPath}.${step.field}:${step.sliceName}`;
    if (nodes.has(exactSlice)) return [exactSlice];
    if (!step.field.endsWith("[x]")) {
      const choiceSlice = `${curPath}.${step.field}[x]:${step.sliceName}`;
      if (nodes.has(choiceSlice)) return [choiceSlice];
    }
  }

  // 2. Extension URL match from step or rule hints
  if (step.field === "extension" || step.field === "modifierExtension") {
    const urls = step.extUrl ? [step.extUrl] : hints.urls;
    const prefix = `${curPath}.${step.field}:`;
    const matchedExts: string[] = [];
    for (const u of urls) {
      for (const [p, n] of nodes) {
        if (p.startsWith(prefix) && !p.slice(prefix.length).includes(".") && n.extensionUrl === u) {
          if (!matchedExts.includes(p)) matchedExts.push(p);
        }
      }
    }
    if (matchedExts.length > 0) return matchedExts;
  }

  // 3. Slice discriminator match from .where(...) or ancestor fhirCondition
  const slicePrefix = `${curPath}.${step.field}:`;
  const childSlices = [...nodes.values()].filter((n) =>
    n.path.startsWith(slicePrefix) && !n.path.slice(slicePrefix.length).includes(".")
  );
  if (childSlices.length > 0) {
    const constraints: Array<{ attr: string; value: string }> = [...step.whereClauses.map((w) => ({
      attr: w.path,
      value: w.value,
    }))];
    for (const fc of hints.fieldConstraints) {
      if (
        fc.targetPath === fullPrefix ||
        fc.targetPath === `${fullPrefix}.${step.field}` ||
        fc.targetPath === curPath
      ) {
        constraints.push({ attr: fc.attr, value: fc.value });
      }
    }
    if (constraints.length > 0) {
      const hits = childSlices.filter((s) =>
        constraints.some((c) => sliceMatchesConstraint(s, c.attr, c.value, profile))
      );
      if (hits.length > 0) return hits.map((h) => h.path);
    }
  }

  // 4. Choice suffix (.as(Type) or valueQuantity)
  if (step.asType) {
    const baseField = step.field.endsWith("[x]") ? step.field.slice(0, -3) : step.field;
    const capType = step.asType[0].toUpperCase() + step.asType.slice(1);
    const sliceCand = `${curPath}.${baseField}[x]:${baseField}${capType}`;
    if (nodes.has(sliceCand)) return [sliceCand];
    const choiceCand = `${curPath}.${baseField}[x]`;
    if (nodes.has(choiceCand)) return [choiceCand];
    const concreteCand = `${curPath}.${baseField}${capType}`;
    if (nodes.has(concreteCand)) return [concreteCand];
  }

  const choice = splitChoiceField(step.field);
  if (choice) {
    const concreteCand = `${curPath}.${step.field}`;
    if (nodes.has(concreteCand)) return [concreteCand];
    const sliceCand = `${curPath}.${choice.base}[x]:${step.field}`;
    if (nodes.has(sliceCand)) return [sliceCand];
    const choiceCand = `${curPath}.${choice.base}[x]`;
    const choiceNode = nodes.get(choiceCand);
    if (
      choiceNode &&
      (choiceNode.types.length === 0 ||
        choiceNode.types.some((t) => t.code.toLowerCase() === choice.suffix.toLowerCase()))
    ) {
      return [choiceCand];
    }
  }

  // 5. Exact field or [x] choice element
  const exact = `${curPath}.${step.field}`;
  if (nodes.has(exact)) return [exact];
  if (!step.field.endsWith("[x]")) {
    const choiceCand = `${curPath}.${step.field}[x]`;
    if (nodes.has(choiceCand)) return [choiceCand];
  }

  return [];
}

function resolveFhirPathString(
  rawPath: string,
  rule: CompiledRule,
  byId: ReadonlyMap<string, CompiledRule>,
  profile: FhirProfileIndex,
): string[] {
  if (!rawPath) return [];
  const segs = splitFhirSegments(rawPath);
  if (segs.length === 0) return [];
  const firstStep = parseFhirStep(segs[0]);
  if (/^[A-Z]/.test(firstStep.field) && firstStep.field !== profile.resourceType) {
    return [];
  }

  const normalizedSegs = firstStep.field === profile.resourceType
    ? segs
    : [profile.resourceType, ...segs];

  if (normalizedSegs.length === 1) {
    return profile.nodes.has(profile.resourceType) ? [profile.resourceType] : [];
  }

  const hints = collectConditionHints(rule, byId);
  let curs = [profile.resourceType];
  let prefix = profile.resourceType;

  for (let i = 1; i < normalizedSegs.length; i++) {
    const step = parseFhirStep(normalizedSegs[i]);
    prefix = `${prefix}.${step.field}`;
    const nextCurs: string[] = [];
    for (const cur of curs) {
      for (const hit of stepMatchesInProfile(cur, step, prefix, hints, profile)) {
        if (!nextCurs.includes(hit)) nextCurs.push(hit);
      }
    }
    if (nextCurs.length === 0) {
      // If we already matched at least one non-root element (e.g. Observation.note before .text),
      // stop at that deepest matching profile node. Do not fall back to the bare resource root.
      if (i > 1) return curs;
      // Fallback to profile.resolve() for slice shorthand paths.
      const resolved = profile.resolve(normalizedSegs.join("."));
      return resolved.map((n) => n.path);
    }
    curs = nextCurs;
  }
  return curs;
}

function resolveManualFhirPaths(
  rule: CompiledRule,
  byId: ReadonlyMap<string, CompiledRule>,
  profile: FhirProfileIndex,
): string[] {
  if (!Array.isArray(rule.manual)) return [];
  const out: string[] = [];
  for (const entry of rule.manual) {
    const fhirEntries = (entry as { fhir?: { path?: string; value?: unknown }[] } | null)?.fhir;
    if (!Array.isArray(fhirEntries)) continue;
    for (const fe of fhirEntries) {
      if (typeof fe?.path !== "string" || !fe.path) continue;
      let abs: string;
      if (fe.path.startsWith("$resource")) {
        abs = profile.resourceType + fe.path.slice("$resource".length);
      } else if (fe.path.startsWith("$fhirRoot")) {
        abs = (rule.fhirPath || profile.resourceType) + fe.path.slice("$fhirRoot".length);
      } else if (
        fe.path === profile.resourceType || fe.path.startsWith(`${profile.resourceType}.`)
      ) {
        abs = fe.path;
      } else {
        const base = rule.fhirPath || profile.resourceType;
        abs = `${base}.${fe.path}`;
      }
      for (const hit of resolveFhirPathString(abs, rule, byId, profile)) {
        if (!out.includes(hit)) out.push(hit);
      }
    }
  }
  return out;
}

function resolveFhirRulePaths(
  rule: CompiledRule,
  byId: ReadonlyMap<string, CompiledRule>,
  profile: FhirProfileIndex,
): string[] {
  const manualHits = resolveManualFhirPaths(rule, byId, profile);
  const directIsRootOnly = rule.fhirPath === profile.resourceType &&
    rule.ruleKind === "manual" &&
    manualHits.length > 0;
  const hits = directIsRootOnly ? [] : resolveFhirPathString(rule.fhirPath, rule, byId, profile);
  for (const mh of manualHits) {
    if (!hits.includes(mh)) hits.push(mh);
  }
  return hits;
}

function parentFhirPath(
  path: string,
  nodes: ReadonlyMap<string, FhirProfileNode>,
  resourceType: string,
): string | undefined {
  if (path === resourceType || !path.includes(".")) return undefined;
  const segs = path.split(".");
  for (let k = segs.length - 1; k >= 1; k--) {
    const cand = segs.slice(0, k).join(".");
    if (nodes.has(cand)) return cand;
  }
  return nodes.has(resourceType) ? resourceType : undefined;
}

function isFhirProhibited(node: FhirProfileNode): boolean {
  return node.max === "0" || Number(node.max) === 0;
}

function isFhirContainerNode(
  node: FhirProfileNode,
  nodes: ReadonlyMap<string, FhirProfileNode>,
  resourceType: string,
): boolean {
  if (node.path === resourceType || node.types.length === 0) return true;
  if (
    node.types.some((t) =>
      t.code === "BackboneElement" || t.code === "Element" || t.code === "Resource" ||
      t.code === "DomainResource"
    )
  ) {
    return true;
  }
  if (node.types.some((t) => t.code === "Extension")) {
    const subPrefix = `${node.path}.extension:`;
    for (const p of nodes.keys()) {
      if (p.startsWith(subPrefix)) return true;
    }
    return false;
  }
  return false;
}

function slicingBaseOf(
  path: string,
  nodes: ReadonlyMap<string, FhirProfileNode>,
): string | undefined {
  const lastDot = path.lastIndexOf(".");
  const lastSeg = lastDot >= 0 ? path.slice(lastDot + 1) : path;
  const colon = lastSeg.indexOf(":");
  if (colon <= 0) return undefined;
  const basePath = (lastDot >= 0 ? path.slice(0, lastDot + 1) : "") + lastSeg.slice(0, colon);
  return nodes.has(basePath) ? basePath : undefined;
}

function toFhirEntry(node: FhirProfileNode, rules: readonly CompiledRule[]): FhirNodeCoverage {
  const direction = combineDirection(rules);
  return {
    path: node.path,
    id: node.id,
    ...(node.sliceName !== undefined ? { sliceName: node.sliceName } : {}),
    min: node.min,
    max: node.max,
    mustSupport: node.mustSupport,
    types: node.types.map((t) => t.code),
    ...(direction !== undefined ? { direction } : {}),
    ruleIds: rules.map((r) => r.id),
  };
}

function computeFhirCoverage(
  program: CompiledProgram,
  profile: FhirProfileIndex,
): FhirCoverageReport {
  const byId = new Map<string, CompiledRule>(program.rules.map((r) => [r.id, r]));
  const ruleMap = new Map<string, CompiledRule[]>();

  for (const rule of program.rules) {
    for (const p of resolveFhirRulePaths(rule, byId, profile)) {
      addRuleHit(ruleMap, p, rule);
    }
  }

  const reachedByDescendant = new Set<string>();
  const coveredByLeafAncestor = new Set<string>();
  const coveredSlicingBasesViaSlice = new Set<string>();

  for (const path of ruleMap.keys()) {
    let cur = parentFhirPath(path, profile.nodes, profile.resourceType);
    while (cur !== undefined) {
      reachedByDescendant.add(cur);
      const sb = slicingBaseOf(cur, profile.nodes);
      if (sb) {
        coveredSlicingBasesViaSlice.add(sb);
        reachedByDescendant.add(sb);
      }
      cur = parentFhirPath(cur, profile.nodes, profile.resourceType);
    }
    const sbSelf = slicingBaseOf(path, profile.nodes);
    if (sbSelf) {
      coveredSlicingBasesViaSlice.add(sbSelf);
      reachedByDescendant.add(sbSelf);
    }

    const node = profile.nodes.get(path);
    if (node && !isFhirContainerNode(node, profile.nodes, profile.resourceType)) {
      const prefix = `${path}.`;
      for (const candidate of profile.nodes.keys()) {
        if (candidate.startsWith(prefix)) coveredByLeafAncestor.add(candidate);
      }
    }
  }

  // Template children directly under a slicing base (e.g. Observation.component.code) are inherited
  // templates for slices; when slices are mapped and the unsliced base was not mapped directly,
  // do not flag those abstract template children as unmapped.
  const isCoveredSliceTemplate = (path: string): boolean => {
    for (const sb of coveredSlicingBasesViaSlice) {
      if (!ruleMap.has(sb) && path.startsWith(`${sb}.`)) return true;
    }
    return false;
  };

  // Fixed Extension.url inside an active/covered Extension is structural metadata.
  const isFixedExtensionUrl = (node: FhirProfileNode): boolean => {
    if (!node.path.endsWith(".url") || node.fixedOrPattern === undefined) return false;
    const ownerPath = node.path.slice(0, -".url".length);
    const owner = profile.nodes.get(ownerPath);
    if (!owner?.types.some((t) => t.code === "Extension")) return false;
    return ruleMap.has(ownerPath) || reachedByDescendant.has(ownerPath);
  };

  const isCovered = (path: string): boolean => {
    if (ruleMap.has(path) || reachedByDescendant.has(path) || coveredByLeafAncestor.has(path)) {
      return true;
    }
    if (isCoveredSliceTemplate(path)) return true;
    const node = profile.nodes.get(path);
    return node ? isFixedExtensionUrl(node) : false;
  };

  const hasProhibitedAncestor = (path: string): boolean => {
    let cur = parentFhirPath(path, profile.nodes, profile.resourceType);
    while (cur !== undefined) {
      const anc = profile.nodes.get(cur);
      if (anc && isFhirProhibited(anc)) return true;
      cur = parentFhirPath(cur, profile.nodes, profile.resourceType);
    }
    return false;
  };

  const byDirection = { both: 0, "openehr->fhir": 0, "fhir->openehr": 0 };
  const mapped: FhirNodeCoverage[] = [];
  const unmappedMandatory: FhirNodeCoverage[] = [];
  const unmappedMustSupport: FhirNodeCoverage[] = [];
  const prohibited: FhirProhibitedCoverage[] = [];

  for (const [path, node] of profile.nodes) {
    const rules = ruleMap.get(path) ?? [];
    if (rules.length > 0) {
      const entry = toFhirEntry(node, rules);
      mapped.push(entry);
      if (entry.direction) byDirection[entry.direction]++;
    }

    if (isFhirProhibited(node)) {
      const isMapped = ruleMap.has(path) || reachedByDescendant.has(path);
      prohibited.push({ ...toFhirEntry(node, rules), mapped: isMapped });
      continue;
    }

    if (hasProhibitedAncestor(path)) continue;

    if (node.mustSupport && !isCovered(path)) {
      unmappedMustSupport.push(toFhirEntry(node, []));
    }

    if (path !== profile.resourceType && !isCovered(path) && node.min >= 1) {
      let ok = true;
      let cur = parentFhirPath(path, profile.nodes, profile.resourceType);
      while (cur !== undefined && cur !== profile.resourceType) {
        const anc = profile.nodes.get(cur);
        if (!anc) {
          ok = false;
          break;
        }
        if (isFhirProhibited(anc)) {
          ok = false;
          break;
        }
        if (isCovered(cur)) {
          ok = true;
          break;
        }
        if (anc.min < 1) {
          ok = false;
          break;
        }
        cur = parentFhirPath(cur, profile.nodes, profile.resourceType);
      }
      if (ok && cur === profile.resourceType) {
        const rootNode = profile.nodes.get(profile.resourceType);
        if (rootNode && isFhirProhibited(rootNode)) ok = false;
      }
      if (ok) {
        unmappedMandatory.push(toFhirEntry(node, []));
      }
    }
  }

  return {
    url: profile.url,
    resourceType: profile.resourceType,
    totalNodes: profile.nodes.size,
    mappedCount: mapped.length,
    unmappedCount: profile.nodes.size - mapped.length,
    byDirection,
    mapped,
    unmappedMandatory,
    unmappedMustSupport,
    prohibited,
    mappedProhibited: prohibited.filter((p) => p.mapped),
    unmappedProhibited: prohibited.filter((p) => !p.mapped),
  };
}

/**
 * Compute bidirectional mapping coverage against an indexed openEHR template and an optional
 * indexed FHIR StructureDefinition profile.
 */
export function computeBidirectionalCoverage(
  program: CompiledProgram,
  openEhrTemplate: OpenEhrTemplateIndex,
  fhirProfile?: FhirProfileIndex,
): BidirectionalCoverageReport {
  const openehr = computeOpenEhrCoverage(program, openEhrTemplate);
  const fhir = fhirProfile ? computeFhirCoverage(program, fhirProfile) : undefined;
  return {
    templateId: program.templateId,
    contextName: program.contextName,
    fhirVersion: program.fhirVersion,
    openehr,
    ...(fhir ? { fhir } : {}),
  };
}
