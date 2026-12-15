/**
 * StructureDefinition indexer (`@fhirconnect/fhir/profile`).
 * Parses FHIR R4/R4B/R5 StructureDefinition JSON (snapshot or differential) into `FhirProfileIndex`.
 */
import { FhirError } from "./errors.ts";
import { isPrimitive, type Tables } from "./tables.ts";

export interface FhirProfileDiscriminator {
  type: string;
  path: string;
}

export interface FhirProfileType {
  code: string;
  targetProfile?: string[];
  profile?: string[];
}

export interface FhirProfileBinding {
  strength: "required" | "extensible" | "preferred" | "example";
  valueSet?: string;
}

export interface FhirProfileNode {
  path: string; // e.g. Observation.component:systolic.value[x]
  id: string;
  sliceName?: string;
  discriminators?: ReadonlyArray<{ type: string; path: string }>;
  types: ReadonlyArray<{ code: string; targetProfile?: string[]; profile?: string[] }>;
  min: number;
  max: string; // e.g. "0", "1", "*"
  mustSupport: boolean;
  fixedOrPattern?: unknown;
  extensionUrl?: string; // extracted for extension slices + nested sub-extensions
  short?: string;
  definition?: string;
  binding?: { strength: "required" | "extensible" | "preferred" | "example"; valueSet?: string };
}

export interface FhirProfileIndex {
  readonly url: string;
  readonly version?: string;
  readonly resourceType: string;
  readonly nodes: ReadonlyMap<string, FhirProfileNode>;
  resolve(pathOrSlice: string): FhirProfileNode[];
}

export interface IndexStructureDefinitionOptions {
  baseTables?: Tables;
  extensions?: Record<string, unknown>;
}

/** @internal Metadata kept outside public FhirProfileNode shape so nodes stay clean plain objects. */
export interface ProfileNodeMeta {
  rawPath: string;
  fixedKind?: "fixed" | "pattern";
  baseMax?: string;
  explicitMax?: boolean;
  slicingRules?: "open" | "closed" | "openAtEnd";
  contentReference?: string;
}

const NODE_META = new WeakMap<FhirProfileNode, ProfileNodeMeta>();

/** @internal Access internal element metadata when validating instances. */
export function getProfileNodeMeta(node: FhirProfileNode): ProfileNodeMeta | undefined {
  return NODE_META.get(node);
}

type Obj = Record<string, unknown>;

const FP_SYSTEM_PREFIX = "http://hl7.org/fhirpath/System.";
const SD_PREFIX = "http://hl7.org/fhir/StructureDefinition/";
const BINDING_STRENGTHS = new Set(["required", "extensible", "preferred", "example"]);
const SLICING_RULES = new Set(["open", "closed", "openAtEnd"]);

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function normalizeTypeCode(code: string): string {
  if (code.startsWith(FP_SYSTEM_PREFIX)) {
    const tail = code.slice(FP_SYSTEM_PREFIX.length);
    return tail ? tail[0].toLowerCase() + tail.slice(1) : code;
  }
  return code;
}

function stripSlices(p: string): string {
  return p.replace(/:[^.]+/g, "");
}

function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.length > 0);
  return out.length ? out : undefined;
}

function extractTypes(el: Obj): FhirProfileType[] {
  if (!Array.isArray(el.type)) return [];
  const out: FhirProfileType[] = [];
  for (const t of el.type) {
    if (!isObj(t) || typeof t.code !== "string" || !t.code) continue;
    const targetProfile = stringList(t.targetProfile);
    const profile = stringList(t.profile);
    out.push({
      code: normalizeTypeCode(t.code),
      ...(targetProfile ? { targetProfile } : {}),
      ...(profile ? { profile } : {}),
    });
  }
  return out;
}

function extractDiscriminators(el: Obj): {
  discriminators?: FhirProfileDiscriminator[];
  slicingRules?: "open" | "closed" | "openAtEnd";
} {
  if (!isObj(el.slicing)) return {};
  const slicing = el.slicing;
  const slicingRules = typeof slicing.rules === "string" && SLICING_RULES.has(slicing.rules)
    ? (slicing.rules as "open" | "closed" | "openAtEnd")
    : undefined;
  if (!Array.isArray(slicing.discriminator)) return { slicingRules };
  const discs: FhirProfileDiscriminator[] = [];
  for (const d of slicing.discriminator) {
    if (!isObj(d)) continue;
    if (typeof d.type === "string" && typeof d.path === "string") {
      discs.push({ type: d.type, path: d.path });
    }
  }
  return {
    ...(discs.length ? { discriminators: discs } : {}),
    ...(slicingRules ? { slicingRules } : {}),
  };
}

function extractFixedOrPattern(
  el: Obj,
): { value: unknown; kind: "fixed" | "pattern" } | undefined {
  for (const [k, v] of Object.entries(el)) {
    if (v === undefined) continue;
    if (/^fixed[A-Z][A-Za-z0-9]*$/.test(k)) {
      return { value: structuredClone(v), kind: "fixed" };
    }
  }
  for (const [k, v] of Object.entries(el)) {
    if (v === undefined) continue;
    if (/^pattern[A-Z][A-Za-z0-9]*$/.test(k)) {
      return { value: structuredClone(v), kind: "pattern" };
    }
  }
  return undefined;
}

function extractBinding(el: Obj): FhirProfileBinding | undefined {
  if (!isObj(el.binding)) return undefined;
  const b = el.binding;
  if (typeof b.strength !== "string" || !BINDING_STRENGTHS.has(b.strength)) return undefined;
  let valueSet: string | undefined;
  if (typeof b.valueSet === "string" && b.valueSet) valueSet = b.valueSet;
  else if (typeof b.valueSetUri === "string" && b.valueSetUri) valueSet = b.valueSetUri;
  else if (isObj(b.valueSetReference) && typeof b.valueSetReference.reference === "string") {
    valueSet = b.valueSetReference.reference;
  }
  return {
    strength: b.strength as FhirProfileBinding["strength"],
    ...(valueSet !== undefined ? { valueSet } : {}),
  };
}

function normalizeResourceType(sdJson: Obj, elements: Obj[]): string {
  if (typeof sdJson.type === "string" && sdJson.type) {
    return sdJson.type.startsWith(SD_PREFIX) ? sdJson.type.slice(SD_PREFIX.length) : sdJson.type;
  }
  for (const el of elements) {
    if (typeof el.path === "string" && el.path) {
      return stripSlices(el.path.split(".")[0]);
    }
  }
  return "";
}

function lookupInBaseTables(
  tables: Tables | undefined,
  rootType: string,
  rawPath: string,
  slicedPath: string,
  nodes: Map<string, FhirProfileNode>,
): { types: FhirProfileType[]; min: number; max: string; contentRef?: string } | undefined {
  if (!tables || !tables.has(rootType)) return undefined;
  if (rawPath === rootType) return { types: [], min: 0, max: "*" };
  if (!rawPath.startsWith(rootType + ".")) return undefined;
  const rel = rawPath.slice(rootType.length + 1);
  const direct = tables.table(rootType)[rel];
  if (direct) {
    return {
      types: direct[0].map((code) => ({ code })),
      min: (direct[1] & 2) !== 0 ? 1 : 0,
      max: (direct[1] & 1) !== 0 ? "*" : "1",
      ...(direct[2] ? { contentRef: `${rootType}.${direct[2]}` } : {}),
    };
  }
  // Walk segment-by-segment across complex types when descending beyond the resource table.
  const segs = rel.split(".");
  const slicedRel = slicedPath.startsWith(rootType + ".")
    ? slicedPath.slice(rootType.length + 1)
    : rel;
  const slicedSegs = slicedRel.split(".");
  let curType = rootType;
  let curPrefix = "";
  let walked = rootType;
  let slicedWalked = rootType;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    walked += `.${seg}`;
    slicedWalked += `.${slicedSegs.length === segs.length ? slicedSegs[i] : seg}`;
    const profiled = nodes.get(slicedWalked) ?? nodes.get(walked);
    const want = profiled?.types.length === 1 ? profiled.types[0].code : undefined;
    if (!tables.has(curType) && curType !== "Element") return undefined;
    let resolved;
    try {
      resolved = tables.resolve(curType, curPrefix, seg, want);
    } catch {
      resolved = undefined;
    }
    if (!resolved) return undefined;
    if (i === segs.length - 1) {
      const tableRow = curType === "Element" ? undefined : tables.table(curType)[resolved.relPath];
      const types = tableRow ? tableRow[0].map((code) => ({ code })) : [{ code: resolved.type }];
      return {
        types,
        min: resolved.required ? 1 : 0,
        max: resolved.repeating ? "*" : "1",
        ...(resolved.contentRef ? { contentRef: `${curType}.${resolved.contentRef}` } : {}),
      };
    }
    if (resolved.contentRef) {
      curPrefix = resolved.contentRef;
    } else if (resolved.type === "BackboneElement" || resolved.type === "Element") {
      curPrefix = resolved.relPath;
    } else {
      curType = want ?? resolved.type;
      curPrefix = "";
      if (isPrimitive(curType, tables.version)) curType = "Element";
    }
  }
  return undefined;
}

function buildExtensionLookup(extensions: Record<string, unknown> | undefined): Map<string, Obj> {
  const map = new Map<string, Obj>();
  if (!extensions) return map;
  for (const [k, v] of Object.entries(extensions)) {
    if (!isObj(v)) continue;
    map.set(k, v);
    if (typeof v.url === "string" && v.url) map.set(v.url, v);
  }
  return map;
}

function cloneNodeWithMeta(
  src: FhirProfileNode,
  overrides: Partial<FhirProfileNode>,
  metaOverrides?: Partial<ProfileNodeMeta>,
): FhirProfileNode {
  const cloned: FhirProfileNode = {
    ...src,
    ...overrides,
    types: overrides.types ?? src.types.map((t) => ({
      code: t.code,
      ...(t.targetProfile ? { targetProfile: [...t.targetProfile] } : {}),
      ...(t.profile ? { profile: [...t.profile] } : {}),
    })),
    ...(src.discriminators ? { discriminators: src.discriminators.map((d) => ({ ...d })) } : {}),
    ...(src.fixedOrPattern !== undefined
      ? { fixedOrPattern: structuredClone(src.fixedOrPattern) }
      : {}),
    ...(src.binding ? { binding: { ...src.binding } } : {}),
  };
  const srcMeta = NODE_META.get(src);
  if (srcMeta || metaOverrides) {
    NODE_META.set(cloned, {
      rawPath: metaOverrides?.rawPath ?? srcMeta?.rawPath ?? stripSlices(cloned.path),
      ...(metaOverrides?.fixedKind ?? srcMeta?.fixedKind
        ? { fixedKind: metaOverrides?.fixedKind ?? srcMeta?.fixedKind }
        : {}),
      ...(metaOverrides?.baseMax ?? srcMeta?.baseMax
        ? { baseMax: metaOverrides?.baseMax ?? srcMeta?.baseMax }
        : {}),
      ...(metaOverrides?.explicitMax ?? srcMeta?.explicitMax
        ? { explicitMax: metaOverrides?.explicitMax ?? srcMeta?.explicitMax }
        : {}),
      ...(metaOverrides?.slicingRules ?? srcMeta?.slicingRules
        ? { slicingRules: metaOverrides?.slicingRules ?? srcMeta?.slicingRules }
        : {}),
      ...(metaOverrides?.contentReference ?? srcMeta?.contentReference
        ? { contentReference: metaOverrides?.contentReference ?? srcMeta?.contentReference }
        : {}),
    });
  }
  return cloned;
}

function normalizeChoiceCandidate(
  query: string,
  resourceType: string,
): { prefix: string; base: string; suffixType: string } | undefined {
  const full = query.startsWith(resourceType + ".") || query === resourceType
    ? query
    : `${resourceType}.${query}`;
  const dot = full.lastIndexOf(".");
  if (dot < 0) return undefined;
  const prefix = full.slice(0, dot);
  const leaf = full.slice(dot + 1);
  if (leaf.includes("[x]") || leaf.includes(":")) return undefined;
  for (let i = 1; i < leaf.length; i++) {
    const ch = leaf[i];
    if (ch >= "A" && ch <= "Z") {
      return {
        prefix,
        base: leaf.slice(0, i),
        suffixType: leaf.slice(i),
      };
    }
  }
  return undefined;
}

function uniquePush(
  out: FhirProfileNode[],
  seen: Set<FhirProfileNode>,
  node: FhirProfileNode,
): void {
  if (!seen.has(node)) {
    seen.add(node);
    out.push(node);
  }
}

class ProfileIndex implements FhirProfileIndex {
  readonly #all: FhirProfileNode[];

  constructor(
    readonly url: string,
    readonly version: string | undefined,
    readonly resourceType: string,
    readonly nodes: ReadonlyMap<string, FhirProfileNode>,
  ) {
    this.#all = [...nodes.values()];
  }

  resolve(pathOrSlice: string): FhirProfileNode[] {
    const q = pathOrSlice.trim();
    if (!q) return [];
    const seen = new Set<FhirProfileNode>();
    const out: FhirProfileNode[] = [];

    // 1. Exact id or path match
    for (const n of this.#all) {
      if (n.id === q || n.path === q) uniquePush(out, seen, n);
    }
    if (out.length) return out;

    // 2. Normalized path (array indices stripped, optional resourceType prefix)
    const noIdx = q.replace(/\[\d+\]/g, "");
    const withPrefix = noIdx.startsWith(this.resourceType + ".") || noIdx === this.resourceType
      ? noIdx
      : `${this.resourceType}.${noIdx}`;
    for (const n of this.#all) {
      if (n.id === noIdx || n.path === noIdx || n.id === withPrefix || n.path === withPrefix) {
        uniquePush(out, seen, n);
      }
    }
    if (out.length) return out;

    // 3. Concrete choice suffix (e.g. Observation.valueQuantity -> Observation.value[x]:valueQuantity or Observation.value[x])
    const choice = normalizeChoiceCandidate(noIdx, this.resourceType);
    if (choice) {
      const choicePath = `${choice.prefix}.${choice.base}[x]`;
      const slicePath = `${choicePath}:${choice.base}${choice.suffixType}`;
      for (const n of this.#all) {
        if (n.path === slicePath) uniquePush(out, seen, n);
      }
      if (out.length) return out;
      for (const n of this.#all) {
        if (
          n.path === choicePath &&
          (n.types.length === 0 ||
            n.types.some((t) => t.code.toLowerCase() === choice.suffixType.toLowerCase()))
        ) {
          uniquePush(out, seen, n);
        }
      }
      if (out.length) return out;
    }

    // 4. Slice name or slice suffix match
    const sliceKey = noIdx.startsWith(":") ? noIdx.slice(1) : noIdx;
    for (const n of this.#all) {
      if (n.sliceName === sliceKey) uniquePush(out, seen, n);
    }
    if (out.length) return out;

    for (const n of this.#all) {
      if (n.path.endsWith(`:${sliceKey}`)) uniquePush(out, seen, n);
    }
    if (out.length) return out;

    for (const n of this.#all) {
      if (n.path.endsWith(`.${sliceKey}`)) uniquePush(out, seen, n);
    }
    if (out.length) return out;

    // 5. Unsliced raw path fallback (e.g. differential-only SD without base element entry)
    for (const n of this.#all) {
      const raw = NODE_META.get(n)?.rawPath ?? stripSlices(n.path);
      if (raw === withPrefix || raw === noIdx) uniquePush(out, seen, n);
    }
    if (out.length) return out;

    // 6. Extension URL match (e.g. url or extension('url'))
    const extMatch = /^extension\(\s*'([^']*)'\s*\)$/.exec(q);
    const urlTarget = extMatch ? extMatch[1] : q;
    for (const n of this.#all) {
      if (n.extensionUrl === urlTarget) uniquePush(out, seen, n);
    }
    return out;
  }
}

function indexInternal(
  sdJson: Record<string, unknown>,
  opts: IndexStructureDefinitionOptions | undefined,
  visitedUrls: Set<string>,
): FhirProfileIndex {
  if (!isObj(sdJson)) {
    throw new FhirError("fc-profile-invalid", "StructureDefinition must be a JSON object");
  }
  if (typeof sdJson.resourceType === "string" && sdJson.resourceType !== "StructureDefinition") {
    throw new FhirError(
      "fc-profile-invalid",
      `Expected resourceType 'StructureDefinition', got '${sdJson.resourceType}'`,
    );
  }
  const snapEls = isObj(sdJson.snapshot) && Array.isArray(sdJson.snapshot.element)
    ? sdJson.snapshot.element.filter(isObj)
    : [];
  const diffEls = isObj(sdJson.differential) && Array.isArray(sdJson.differential.element)
    ? sdJson.differential.element.filter(isObj)
    : [];
  const usingSnapshot = snapEls.length > 0;
  const elements = usingSnapshot ? snapEls : diffEls;
  if (elements.length === 0) {
    throw new FhirError(
      "fc-profile-invalid",
      "StructureDefinition has neither snapshot.element nor differential.element",
    );
  }

  const resourceType = normalizeResourceType(sdJson, elements);
  if (!resourceType) {
    throw new FhirError("fc-profile-invalid", "StructureDefinition is missing type/root path");
  }
  const url = typeof sdJson.url === "string" && sdJson.url
    ? sdJson.url
    : typeof sdJson.id === "string" && sdJson.id
    ? sdJson.id
    : "";
  const version = typeof sdJson.version === "string" && sdJson.version ? sdJson.version : undefined;

  const nodes = new Map<string, FhirProfileNode>();

  // If differential-only and baseTables has this resourceType, seed baseline elements first.
  if (!usingSnapshot && opts?.baseTables?.has(resourceType)) {
    const rootNode: FhirProfileNode = {
      path: resourceType,
      id: resourceType,
      types: [],
      min: 0,
      max: "*",
      mustSupport: false,
    };
    NODE_META.set(rootNode, { rawPath: resourceType, baseMax: "*", explicitMax: true });
    nodes.set(resourceType, rootNode);

    const table = opts.baseTables.table(resourceType);
    for (const [rel, row] of Object.entries(table)) {
      const fullPath = `${resourceType}.${rel}`;
      const max = (row[1] & 1) !== 0 ? "*" : "1";
      const min = (row[1] & 2) !== 0 ? 1 : 0;
      const node: FhirProfileNode = {
        path: fullPath,
        id: fullPath,
        types: row[0].map((code) => ({ code })),
        min,
        max,
        mustSupport: false,
      };
      NODE_META.set(node, {
        rawPath: fullPath,
        baseMax: max,
        explicitMax: true,
        ...(row[2] ? { contentReference: `${resourceType}.${row[2]}` } : {}),
      });
      nodes.set(fullPath, node);
    }
  }

  const sliceStack: Array<{ rawPrefix: string; slicedPrefix: string }> = [];

  for (const el of elements) {
    const elPath = typeof el.path === "string" ? el.path : "";
    if (!elPath) continue;
    const rawPath = stripSlices(elPath);
    const elId = typeof el.id === "string" ? el.id : "";
    let sliceName = typeof el.sliceName === "string" && el.sliceName ? el.sliceName : undefined;

    while (sliceStack.length > 0) {
      const top = sliceStack[sliceStack.length - 1];
      if (rawPath.startsWith(top.rawPrefix + ".")) break;
      sliceStack.pop();
    }

    let slicedPath: string;
    if (elId && stripSlices(elId) === rawPath) {
      slicedPath = elId;
    } else if (elPath.includes(":")) {
      slicedPath = elPath;
    } else {
      const top = sliceStack[sliceStack.length - 1];
      const base = top ? top.slicedPrefix + rawPath.slice(top.rawPrefix.length) : rawPath;
      slicedPath = sliceName ? `${base}:${sliceName}` : base;
    }

    if (!sliceName) {
      const lastSeg = slicedPath.split(".").pop() ?? "";
      const colon = lastSeg.indexOf(":");
      if (colon > 0) sliceName = lastSeg.slice(colon + 1);
    }

    if (sliceName) {
      sliceStack.push({ rawPrefix: rawPath, slicedPrefix: slicedPath });
    }

    const existing = nodes.get(slicedPath);
    const unslicedBase = slicedPath !== rawPath ? nodes.get(rawPath) : undefined;
    const tableBase = !usingSnapshot
      ? lookupInBaseTables(opts?.baseTables, resourceType, rawPath, slicedPath, nodes)
      : undefined;
    const inherited = existing ?? unslicedBase ?? tableBase;

    const extractedTypes = extractTypes(el);
    const types = extractedTypes.length > 0 ? extractedTypes : (inherited?.types ?? []);
    const { discriminators, slicingRules } = extractDiscriminators(el);
    const fixed = extractFixedOrPattern(el);
    const binding = extractBinding(el) ?? existing?.binding;
    const short = typeof el.short === "string" ? el.short : existing?.short;
    const definition = typeof el.definition === "string" ? el.definition : existing?.definition;

    const hasExplicitMax = typeof el.max === "string" && el.max.length > 0;
    const min = typeof el.min === "number"
      ? el.min
      : sliceName
      ? (existing?.min ?? 0)
      : (inherited?.min ?? 0);
    const max = hasExplicitMax ? String(el.max) : (inherited?.max ?? "*");
    const mustSupport = typeof el.mustSupport === "boolean"
      ? el.mustSupport
      : (existing?.mustSupport ?? false);

    const elBaseMax = isObj(el.base) && typeof el.base.max === "string" ? el.base.max : undefined;
    const existingMeta = existing ? NODE_META.get(existing) : undefined;
    const unslicedMeta = unslicedBase ? NODE_META.get(unslicedBase) : undefined;
    const baseMax = elBaseMax ?? existingMeta?.baseMax ?? unslicedMeta?.baseMax ??
      tableBase?.max ?? (usingSnapshot && hasExplicitMax ? max : undefined);
    const contentReference = typeof el.contentReference === "string" && el.contentReference
      ? el.contentReference.replace(/^#/, "")
      : existingMeta?.contentReference ?? tableBase?.contentRef;

    const node: FhirProfileNode = {
      path: slicedPath,
      id: elId || slicedPath,
      ...(sliceName !== undefined ? { sliceName } : {}),
      ...(discriminators ?? existing?.discriminators
        ? { discriminators: discriminators ?? existing?.discriminators }
        : {}),
      types,
      min,
      max,
      mustSupport,
      ...(fixed !== undefined
        ? { fixedOrPattern: fixed.value }
        : existing?.fixedOrPattern !== undefined
        ? { fixedOrPattern: existing.fixedOrPattern }
        : {}),
      ...(short !== undefined ? { short } : {}),
      ...(definition !== undefined ? { definition } : {}),
      ...(binding !== undefined ? { binding } : {}),
    };

    const fixedKind = fixed?.kind ?? existingMeta?.fixedKind;
    const mergedRules = slicingRules ?? existingMeta?.slicingRules;
    const explicitMax = hasExplicitMax || Boolean(existingMeta?.explicitMax) ||
      Boolean(unslicedMeta?.explicitMax) || Boolean(tableBase);
    NODE_META.set(node, {
      rawPath,
      ...(fixedKind ? { fixedKind } : {}),
      ...(baseMax ? { baseMax } : {}),
      ...(explicitMax ? { explicitMax: true } : {}),
      ...(mergedRules ? { slicingRules: mergedRules } : {}),
      ...(contentReference ? { contentReference } : {}),
    });

    const mapKey = nodes.has(slicedPath) && existing !== nodes.get(slicedPath)
      ? (elId || slicedPath)
      : slicedPath;
    nodes.set(mapKey, node);
  }

  // Expand external extension StructureDefinitions from opts.extensions.
  const extLookup = buildExtensionLookup(opts?.extensions);
  if (extLookup.size > 0) {
    for (const [hostKey, hostNode] of [...nodes.entries()]) {
      const extType = hostNode.types.find((t) => t.code === "Extension" && t.profile?.length);
      if (!extType?.profile?.length) continue;
      const profUrl = extType.profile[0];
      const baseUrl = profUrl.split("|")[0];
      const extSd = extLookup.get(profUrl) ?? extLookup.get(baseUrl);
      if (!extSd || visitedUrls.has(baseUrl)) continue;

      const nextVisited = new Set(visitedUrls);
      nextVisited.add(baseUrl);
      const extIdx = indexInternal(extSd, opts, nextVisited);

      const urlChild = extIdx.nodes.get("Extension.url");
      const resolvedExtUrl = typeof urlChild?.fixedOrPattern === "string"
        ? urlChild.fixedOrPattern
        : extIdx.nodes.get("Extension")?.extensionUrl ?? (extIdx.url || baseUrl);

      if (!hostNode.extensionUrl && resolvedExtUrl) {
        hostNode.extensionUrl = resolvedExtUrl;
      }

      for (const [, sub] of extIdx.nodes) {
        if (sub.path === "Extension" || !sub.path.startsWith("Extension.")) continue;
        const suffix = sub.path.slice("Extension".length);
        const hostedPath = `${hostKey}${suffix}`;
        if (nodes.has(hostedPath)) continue;
        const hostedRaw = `${NODE_META.get(hostNode)?.rawPath ?? stripSlices(hostKey)}${
          stripSlices(suffix)
        }`;
        const imported = cloneNodeWithMeta(
          sub,
          { path: hostedPath, id: hostedPath },
          { rawPath: hostedRaw },
        );
        nodes.set(hostedPath, imported);
      }
    }
  }

  // Extract extensionUrl for extension slices, nested sub-extensions, and Extension roots.
  for (const node of nodes.values()) {
    const raw = NODE_META.get(node)?.rawPath ?? stripSlices(node.path);
    const isExtElement = node.path === "Extension" ||
      ((raw.endsWith(".extension") || raw.endsWith(".modifierExtension")) &&
        (node.sliceName !== undefined ||
          node.types.some((t) => t.code === "Extension" && t.profile?.length)));
    if (!isExtElement) continue;

    const urlChild = nodes.get(`${node.path}.url`);
    if (typeof urlChild?.fixedOrPattern === "string" && urlChild.fixedOrPattern) {
      node.extensionUrl = urlChild.fixedOrPattern;
      continue;
    }
    if (!node.extensionUrl) {
      const prof = node.types.find((t) => t.code === "Extension" && t.profile?.length)?.profile
        ?.[0];
      if (prof) node.extensionUrl = prof.split("|")[0];
    }
  }

  return new ProfileIndex(url, version, resourceType, nodes);
}

/**
 * Index a FHIR `StructureDefinition` JSON (`snapshot.element` or `differential.element`).
 */
export function indexStructureDefinition(
  sdJson: Record<string, unknown>,
  opts?: IndexStructureDefinitionOptions,
): FhirProfileIndex {
  return indexInternal(sdJson, opts, new Set<string>());
}
