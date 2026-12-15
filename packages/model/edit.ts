import {
  Document,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Pair,
  parseAllDocuments,
  type ParsedNode,
  Scalar,
  stringify,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { d31Offsets, parseMappingFile } from "./loader.ts";
import type {
  ConditionSpec,
  Diagnostic,
  DirectionFilter,
  FileKind,
  MappingFile,
  MappingRule,
  ParseOptions,
} from "./types.ts";

/** A `MappingFile` with a retained `yaml` CST `Document.Parsed`. */
export interface EditableMappingFile extends MappingFile {
  readonly doc: Document.Parsed;
}

/** Result of a surgical edit helper. */
export interface EditResult {
  text: string;
  file: EditableMappingFile;
  diagnostics: Diagnostic[];
  changed: boolean;
}

/** Options for {@link upsertRule}. */
export interface UpsertRuleOptions {
  mode?: "insert" | "replace" | "appendToExtension";
  index?: number;
}

type RulePatchBase = Omit<Partial<MappingRule>, "followedBy"> & {
  followedBy?: { mappings: readonly RulePatch[] } | { mappings: MappingRule[] } | null;
};

/** Partial mapping rule accepted by {@link upsertRule}. */
export type RulePatch = RulePatchBase | (RulePatchBase & Record<string, unknown>);

/** Initialization payload for {@link scaffoldMappingFile}. */
export interface ScaffoldInit {
  name: string;
  version?: string;
  [k: string]: unknown;
}

const RULE_KEY_ORDER = [
  "name",
  "type",
  "extension",
  "appendTo",
  "unidirectional",
  "with",
  "fhirCondition",
  "openehrCondition",
  "slotArchetype",
  "slotContext",
  "mappingCode",
  "participationsFunction",
  "link",
  "terminology",
  "hierarchy",
  "manual",
  "followedBy",
  "reference",
];

const WITH_KEY_ORDER = ["fhir", "openehr", "type", "value"];

const CONDITION_KEY_ORDER = [
  "targetRoot",
  "targetAttribute",
  "targetAttributes",
  "operator",
  "criteria",
  "criterias",
  "identifying",
];

const REFERENCE_KEY_ORDER = ["resourceType", "mappings"];

const CONTEXT_KEY_ORDER = [
  "scope",
  "profile",
  "template",
  "archetypes",
  "extensions",
  "contexts",
  "operational",
  "start",
];

const SPEC_KEY_ORDER = [
  "system",
  "version",
  "extends",
  "extension",
  "appendTo",
  "openEhrConfig",
  "fhirConfig",
  "unidirectional",
  "mappings",
];

const SCAFFOLD_KNOWN_INIT_KEYS = new Set([
  "grammar",
  "type",
  "name",
  "version",
  "metadata",
  "spec",
  "preprocessor",
  "mappings",
  "context",
  "system",
  "openEhrConfig",
  "fhirConfig",
  "archetype",
  "structureDefinition",
  "extends",
  "extension",
  "appendTo",
  "unidirectional",
  "profile",
  "template",
  "archetypes",
  "extensions",
  "contexts",
  "operational",
  "start",
  "scope",
]);

const savedParseOpts = new WeakMap<MappingFile, ParseOptions>();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  }
  const ao = a as Obj;
  const bo = b as Obj;
  const ak = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const bk = Object.keys(bo).filter((k) => bo[k] !== undefined);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && jsonEqual(ao[k], bo[k]));
}

function orderObject(obj: Obj, keyOrder: string[]): Obj {
  const out: Obj = {};
  for (const k of keyOrder) {
    if (k in obj && obj[k] !== undefined) out[k] = obj[k];
  }
  for (const [k, v] of Object.entries(obj)) {
    if (!(k in out) && v !== undefined) out[k] = v;
  }
  return out;
}

function normalizeConditionValue(c: ConditionSpec | ConditionSpec[]): unknown {
  if (Array.isArray(c)) {
    return c.map((item) => normalizeConditionValue(item));
  }
  return orderObject(c as unknown as Obj, CONDITION_KEY_ORDER);
}

function normalizeRuleObject(patch: RulePatch): Obj {
  const src: Obj = { ...patch };
  delete src.line;
  delete src.column;
  const extraRaw = isObj(src.extra) ? src.extra : undefined;
  delete src.extra;

  const extraWith: Obj = {};
  if (extraRaw) {
    for (const [ek, ev] of Object.entries(extraRaw)) {
      if (ev === undefined) continue;
      if (ek.startsWith("with.")) {
        const sub = ek.slice(5);
        if (sub) extraWith[sub] = ev;
      } else if (!(ek in src)) {
        src[ek] = ev;
      }
    }
  }

  if (isObj(src.with) || Object.keys(extraWith).length > 0) {
    src.with = orderObject(
      { ...extraWith, ...(isObj(src.with) ? src.with : {}) },
      WITH_KEY_ORDER,
    );
  }
  if (src.fhirCondition !== undefined && src.fhirCondition !== null) {
    src.fhirCondition = normalizeConditionValue(
      src.fhirCondition as ConditionSpec | ConditionSpec[],
    );
  }
  if (src.openehrCondition !== undefined && src.openehrCondition !== null) {
    src.openehrCondition = normalizeConditionValue(
      src.openehrCondition as ConditionSpec | ConditionSpec[],
    );
  }
  if (isObj(src.followedBy)) {
    const fb: Obj = { ...src.followedBy };
    if (Array.isArray(fb.mappings)) {
      fb.mappings = fb.mappings.map((m) => isObj(m) ? normalizeRuleObject(m as RulePatch) : m);
    }
    src.followedBy = fb;
  }
  if (isObj(src.reference)) {
    const ref: Obj = { ...src.reference };
    if (Array.isArray(ref.mappings)) {
      ref.mappings = ref.mappings.map((m) => isObj(m) ? normalizeRuleObject(m as RulePatch) : m);
    }
    src.reference = orderObject(ref, REFERENCE_KEY_ORDER);
  }

  return orderObject(src, RULE_KEY_ORDER);
}

interface EditState {
  text: string;
  doc: Document.Parsed;
  offsets: number[];
}

function reparseDoc(text: string): EditState {
  let lc = new LineCounter();
  let docs = parseAllDocuments(text, { lineCounter: lc, keepSourceTokens: true });
  const spacing = (e: { code: string; message: string; pos: [number, number] }) =>
    e.code === "MISSING_CHAR" && e.message.startsWith("Comments must be separated");
  let insertedOffsets: number[] = [];
  if (docs[0] && docs[0].errors.length > 0 && docs[0].errors.every(spacing)) {
    const offsets = docs[0].errors.map((e) => e.pos[0]).sort((a, b) => b - a);
    let fixed = text;
    for (const o of offsets) fixed = fixed.slice(0, o) + " " + fixed.slice(o);
    insertedOffsets = [...offsets].reverse();
    lc = new LineCounter();
    docs = parseAllDocuments(fixed, { lineCounter: lc, keepSourceTokens: true });
  }
  const d0 = docs[0];
  if (!d0 || !d0.contents) {
    throw new Error("Internal YAML edit error: failed to re-parse mutated document");
  }
  return { text, doc: d0, offsets: insertedOffsets };
}

function stateFromFile(file: EditableMappingFile): EditState {
  if (!file.doc || !file.doc.contents) {
    throw new Error(
      "MappingFile has no retained YAML document; parse with parseEditableMappingFile or { keepDocument: true }",
    );
  }
  return {
    text: file.source.text,
    doc: file.doc,
    offsets: d31Offsets.get(file.doc) ?? [],
  };
}

function mapOffset(state: EditState, posInParsed: number): number {
  if (state.offsets.length === 0) return posInParsed;
  let shift = 0;
  for (let k = 0; k < state.offsets.length; k++) {
    if (state.offsets[k] + k < posInParsed) shift++;
    else break;
  }
  return posInParsed - shift;
}

function applySlice(state: EditState, start: number, end: number, replacement: string): EditState {
  const nextText = state.text.slice(0, start) + replacement + state.text.slice(end);
  if (nextText === state.text) return state;
  return reparseDoc(nextText);
}

function lineStart(text: string, offset: number): number {
  const nl = text.lastIndexOf("\n", Math.max(0, offset - 1));
  return nl < 0 ? 0 : nl + 1;
}

function lineEnd(text: string, offset: number): number {
  const nl = text.indexOf("\n", offset);
  return nl < 0 ? text.length : nl + 1;
}

function detectIndentStep(doc: Document.Parsed, text: string): number {
  if (isMap(doc.contents)) {
    for (const key of ["metadata", "spec", "context"]) {
      const pair = findPair(doc.contents, key);
      if (pair && isMap(pair.value) && pair.value.items.length > 0 && !pair.value.flow) {
        const ind = mapIndent(pair.value, text, []);
        if (ind > 0) return ind;
      }
    }
  }
  return 2;
}

function parsePointer(yamlPath: string): (string | number)[] {
  if (yamlPath === "" || yamlPath === "/") return [];
  if (!yamlPath.startsWith("/")) {
    throw new Error(`Invalid yamlPath "${yamlPath}": must start with "/"`);
  }
  return yamlPath
    .slice(1)
    .split("/")
    .map((s) => {
      const unescaped = s.replaceAll("~1", "/").replaceAll("~0", "~");
      return /^\d+$/.test(unescaped) ? Number(unescaped) : unescaped;
    });
}

function keyString(node: unknown): string {
  if (isScalar(node)) return String(node.value);
  if (node && typeof node === "object" && "value" in node) {
    return String((node as { value: unknown }).value);
  }
  return String(node);
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((p) => keyString(p.key) === key);
}

function resolveSegments(doc: Document.Parsed, rawSegs: (string | number)[]): (string | number)[] {
  if (!isMap(doc.contents) || rawSegs.length === 0) return rawSegs;
  if (rawSegs[0] === "mappings" && !findPair(doc.contents, "mappings")) {
    const specPair = findPair(doc.contents, "spec");
    if (specPair && isMap(specPair.value) && findPair(specPair.value, "mappings")) {
      return ["spec", ...rawSegs];
    }
  }
  if (rawSegs[0] === "spec" && rawSegs[1] === "mappings") {
    const specPair = findPair(doc.contents, "spec");
    const hasSpecMappings = specPair && isMap(specPair.value) &&
      !!findPair(specPair.value, "mappings");
    if (!hasSpecMappings && findPair(doc.contents, "mappings")) {
      return rawSegs.slice(1);
    }
  }
  return rawSegs;
}

interface LookupResult {
  node: ParsedNode | null | undefined;
  parent: YAMLMap | YAMLSeq | undefined;
  pair: Pair | undefined;
  index: number | undefined;
}

function lookupAt(doc: Document.Parsed, segs: (string | number)[]): LookupResult | undefined {
  let cur: unknown = doc.contents;
  let parent: YAMLMap | YAMLSeq | undefined;
  let pair: Pair | undefined;
  let index: number | undefined;
  for (const seg of segs) {
    if (typeof seg === "number") {
      if (!isSeq(cur) || seg < 0 || seg >= cur.items.length) return undefined;
      parent = cur;
      pair = undefined;
      index = seg;
      cur = cur.items[seg];
    } else {
      if (!isMap(cur)) return undefined;
      const p = findPair(cur, seg);
      if (!p) return undefined;
      parent = cur;
      pair = p;
      index = undefined;
      cur = p.value;
    }
  }
  return {
    node: cur as ParsedNode | null | undefined,
    parent,
    pair,
    index,
  };
}

function formatScalar(val: unknown, preferredType?: Scalar.Type): string {
  const d = new Document(val);
  if (
    d.contents instanceof Scalar &&
    preferredType &&
    preferredType !== Scalar.BLOCK_LITERAL &&
    preferredType !== Scalar.BLOCK_FOLDED &&
    typeof val === "string"
  ) {
    d.contents.type = preferredType;
  }
  return d.toString({ lineWidth: 0, directives: false }).replace(/\n$/, "");
}

function formatFlowValue(val: unknown): string {
  const d = new Document(val);
  if (isCollection(d.contents)) {
    d.contents.flow = true;
  }
  return d.toString({ lineWidth: 0, directives: false }).replace(/\n$/, "");
}

function indentBlock(yamlText: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return yamlText
    .split("\n")
    .map((line) => (line.length > 0 ? pad + line : line))
    .join("\n");
}

function formatBlockSeqItem(ruleObj: Obj, seqIndent: number): string {
  const raw = stringify([ruleObj], { lineWidth: 0 });
  return indentBlock(raw, seqIndent);
}

function formatBlockPair(key: string, value: unknown, mapIndentVal: number): string {
  const raw = stringify({ [key]: value }, { lineWidth: 0 });
  return indentBlock(raw, mapIndentVal);
}

function mapIndent(mapNode: YAMLMap, text: string, offsets: number[]): number {
  const st = mapNode.srcToken as { type?: string; indent?: number } | undefined;
  if (st && st.type === "block-map" && typeof st.indent === "number") {
    return st.indent;
  }
  if (mapNode.items.length > 0) {
    const k = mapNode.items[0].key as ParsedNode | null | undefined;
    if (k?.range) {
      const off = offsets.length
        ? mapOffset({ text, doc: undefined as never, offsets }, k.range[0])
        : k.range[0];
      return off - lineStart(text, off);
    }
  }
  return 0;
}

function seqIndent(seqNode: YAMLSeq, text: string, offsets: number[]): number {
  const st = seqNode.srcToken as { type?: string; indent?: number } | undefined;
  if (st && st.type === "block-seq" && typeof st.indent === "number") {
    return st.indent;
  }
  if (seqNode.items.length > 0) {
    const dashOff = findSeqItemDashOffset(seqNode, 0);
    if (dashOff !== undefined) {
      const off = offsets.length
        ? mapOffset({ text, doc: undefined as never, offsets }, dashOff)
        : dashOff;
      return off - lineStart(text, off);
    }
  }
  return 2;
}

function isEmptyScalar(node: unknown): boolean {
  return node === null || node === undefined ||
    (isScalar(node) && (node as { source?: string }).source === "");
}

function pairColonOffset(state: EditState, pair: Pair): number {
  const st = pair.srcToken as { sep?: Array<{ type: string; offset: number }> } | undefined;
  const ind = st?.sep?.find((t) => t.type === "map-value-ind");
  if (ind) return mapOffset(state, ind.offset) + 1;
  const keyNode = pair.key as ParsedNode;
  const keyEnd = mapOffset(state, keyNode.range[1]);
  const idx = state.text.indexOf(":", keyEnd);
  return idx >= 0 ? idx + 1 : keyEnd;
}

function pairValueEnd(state: EditState, pair: Pair): number {
  const val = pair.value as ParsedNode | null | undefined;
  if (isEmptyScalar(val)) {
    return lineEnd(state.text, pairColonOffset(state, pair));
  }
  if (isScalar(val) || (isCollection(val) && val.flow)) {
    return lineEnd(state.text, mapOffset(state, val!.range![1]));
  }
  const end = mapOffset(state, val!.range![1]);
  if (end < state.text.length && state.text[end - 1] !== "\n") {
    return lineEnd(state.text, end);
  }
  return end;
}

function findSeqItemDashOffset(seqNode: YAMLSeq, index: number): number | undefined {
  const st = seqNode.srcToken as {
    type?: string;
    items?: Array<{ start?: Array<{ type: string; offset: number }>; value?: unknown }>;
  } | undefined;
  if (!st || st.type !== "block-seq" || !Array.isArray(st.items)) return undefined;
  const item = seqNode.items[index] as ParsedNode | undefined;
  const itemSrc = item?.srcToken;
  let tokenItem = itemSrc ? st.items.find((ci) => ci.value === itemSrc) : undefined;
  if (!tokenItem) {
    const valued = st.items.filter((ci) => ci.value !== undefined);
    tokenItem = valued[index];
  }
  const dash = tokenItem?.start?.find((t) => t.type === "seq-item-ind");
  return dash?.offset;
}

function seqItemEnd(state: EditState, item: unknown): number {
  const node = item as ParsedNode;
  if (!node.range) return state.text.length;
  if (isScalar(node) || (isCollection(node) && node.flow)) {
    return lineEnd(state.text, mapOffset(state, node.range[1]));
  }
  const end = mapOffset(state, node.range[1]);
  if (end < state.text.length && state.text[end - 1] !== "\n") {
    return lineEnd(state.text, end);
  }
  return end;
}

function replaceScalarNode(
  state: EditState,
  scalarNode: Scalar.Parsed,
  newValue: unknown,
): EditState {
  if (scalarNode.value === newValue) return state;
  const start = mapOffset(state, scalarNode.range[0]);
  const end = mapOffset(state, scalarNode.range[1]);
  const formatted = formatScalar(newValue, scalarNode.type);
  return applySlice(state, start, end, formatted);
}

function deletePairInMap(state: EditState, mapNode: YAMLMap, key: string): EditState {
  const idx = mapNode.items.findIndex((p) => keyString(p.key) === key);
  if (idx < 0) return state;
  const pair = mapNode.items[idx];

  if (mapNode.flow) {
    const flowStart = mapOffset(state, (mapNode as ParsedNode).range![0]);
    const flowEnd = mapOffset(state, (mapNode as ParsedNode).range![1]);
    if (mapNode.items.length === 1) {
      return applySlice(state, flowStart + 1, flowEnd - 1, "");
    }
    if (idx === 0) {
      const pStart = mapOffset(state, (pair.key as ParsedNode).range[0]);
      const nextStart = mapOffset(state, (mapNode.items[1].key as ParsedNode).range[0]);
      return applySlice(state, pStart, nextStart, "");
    }
    const prev = mapNode.items[idx - 1];
    const prevEnd = isEmptyScalar(prev.value)
      ? pairColonOffset(state, prev)
      : mapOffset(state, (prev.value as ParsedNode).range![1]);
    const curEnd = isEmptyScalar(pair.value)
      ? pairColonOffset(state, pair)
      : mapOffset(state, (pair.value as ParsedNode).range![1]);
    return applySlice(state, prevEnd, curEnd, "");
  }

  const pKeyStart = mapOffset(state, (pair.key as ParsedNode).range[0]);
  const pLineStart = lineStart(state.text, pKeyStart);
  const pEnd = pairValueEnd(state, pair);
  const prefix = state.text.slice(pLineStart, pKeyStart);

  // Case: first pair sits on the `- ` line of a sequence item
  if (!/^\s*$/.test(prefix)) {
    if (mapNode.items.length === 1) {
      const trail = pEnd <= state.text.length && state.text[pEnd - 1] === "\n" ? "\n" : "";
      return applySlice(state, pKeyStart, pEnd, `{}${trail}`);
    }
    const nextPair = mapNode.items[1];
    const nextKeyStart = mapOffset(state, (nextPair.key as ParsedNode).range[0]);
    const gap = state.text.slice(pEnd, nextKeyStart);
    if (/^\s*$/.test(gap)) {
      return applySlice(state, pKeyStart, nextKeyStart, "");
    }
    return applySlice(state, pKeyStart, pEnd, "\n");
  }

  return applySlice(state, pLineStart, pEnd, "");
}

function insertPairInMap(
  state: EditState,
  mapNode: YAMLMap,
  key: string,
  value: unknown,
  keyOrder: string[],
): EditState {
  if (mapNode.flow) {
    const flowEnd = mapOffset(state, (mapNode as ParsedNode).range![1]);
    const valStr = typeof value === "object" && value !== null
      ? formatFlowValue(value)
      : formatScalar(value);
    const kvStr = `${formatScalar(key)}: ${valStr}`;
    if (mapNode.items.length === 0) {
      const flowStart = mapOffset(state, (mapNode as ParsedNode).range![0]);
      return applySlice(state, flowStart, flowEnd, `{ ${kvStr} }`);
    }
    const last = mapNode.items[mapNode.items.length - 1];
    const lastEnd = isEmptyScalar(last.value)
      ? pairColonOffset(state, last)
      : mapOffset(state, (last.value as ParsedNode).range![1]);
    return applySlice(state, lastEnd, lastEnd, `, ${kvStr}`);
  }

  const ind = mapIndent(mapNode, state.text, state.offsets);
  if (mapNode.items.length === 0) {
    const mStart = mapOffset(state, (mapNode as ParsedNode).range![0]);
    return applySlice(state, mStart, mStart, formatBlockPair(key, value, ind));
  }

  const rank = (k: string): number => {
    const i = keyOrder.indexOf(k);
    return i >= 0 ? i : Number.MAX_SAFE_INTEGER;
  };
  const targetRank = rank(key);
  let prevPair: Pair | undefined;
  for (const p of mapNode.items) {
    if (rank(keyString(p.key)) <= targetRank) {
      prevPair = p;
    } else {
      break;
    }
  }

  if (prevPair) {
    const ins = pairValueEnd(state, prevPair);
    const formatted = formatBlockPair(key, value, ind);
    const needsLeadNl = ins > 0 && state.text[ins - 1] !== "\n";
    const hadTrailNl = state.text.endsWith("\n");
    let insertStr = (needsLeadNl ? "\n" : "") + formatted;
    if (ins === state.text.length && !hadTrailNl) {
      insertStr = insertStr.replace(/\n$/, "");
    }
    return applySlice(state, ins, ins, insertStr);
  }

  // Insert before items[0]
  const first = mapNode.items[0];
  const fKeyStart = mapOffset(state, (first.key as ParsedNode).range[0]);
  const fLineStart = lineStart(state.text, fKeyStart);
  const prefix = state.text.slice(fLineStart, fKeyStart);
  const formatted = formatBlockPair(key, value, ind);
  if (!/^\s*$/.test(prefix)) {
    // First pair sits on a `- ` line
    const withoutLead = formatted.slice(ind);
    return applySlice(state, fKeyStart, fKeyStart, withoutLead + " ".repeat(ind));
  }
  return applySlice(state, fLineStart, fLineStart, formatted);
}

function setPairInMap(
  state: EditState,
  mapNode: YAMLMap,
  key: string,
  value: unknown,
  keyOrder: string[],
): EditState {
  const pair = findPair(mapNode, key);
  if (!pair) return insertPairInMap(state, mapNode, key, value, keyOrder);

  const curVal = pair.value as ParsedNode | null | undefined;

  if (mapNode.flow) {
    const curJs = curVal && !isEmptyScalar(curVal) ? curVal.toJS(state.doc) : null;
    if (jsonEqual(curJs, value)) return state;
    const valStr = typeof value === "object" && value !== null
      ? formatFlowValue(value)
      : formatScalar(value, isScalar(curVal) ? curVal.type : undefined);
    if (isEmptyScalar(curVal)) {
      const colEnd = pairColonOffset(state, pair);
      return applySlice(state, colEnd, colEnd, ` ${valStr}`);
    }
    const vStart = mapOffset(state, curVal!.range![0]);
    const vEnd = mapOffset(state, curVal!.range![1]);
    return applySlice(state, vStart, vEnd, valStr);
  }

  // Block map
  const isCompound = typeof value === "object" && value !== null;

  if (isEmptyScalar(curVal)) {
    if (value === null) return state;
    const colEnd = pairColonOffset(state, pair);
    if (!isCompound) {
      return applySlice(state, colEnd, colEnd, ` ${formatScalar(value)}`);
    }
    const lEnd = lineEnd(state.text, colEnd);
    const ind = mapIndent(mapNode, state.text, state.offsets) +
      detectIndentStep(state.doc, state.text);
    const blockStr = indentBlock(stringify(value, { lineWidth: 0 }), ind);
    const needsLeadNl = lEnd > 0 && state.text[lEnd - 1] !== "\n";
    return applySlice(state, lEnd, lEnd, (needsLeadNl ? "\n" : "") + blockStr);
  }

  if (isScalar(curVal) && !isCompound) {
    return replaceScalarNode(state, curVal, value);
  }

  const curJs = curVal!.toJS(state.doc);
  if (jsonEqual(curJs, value)) return state;

  const colEnd = pairColonOffset(state, pair);
  const isEmptyCompound = isCompound &&
    ((Array.isArray(value) && value.length === 0) ||
      (isObj(value) && Object.keys(value).length === 0));
  if (isScalar(curVal) || (isCollection(curVal) && curVal.flow)) {
    const vStart = mapOffset(state, curVal!.range![0]);
    const vEnd = mapOffset(state, curVal!.range![1]);
    if (!isCompound || isEmptyCompound) {
      const formatted = isEmptyCompound
        ? (Array.isArray(value) ? "[]" : "{}")
        : formatScalar(value, isScalar(curVal) ? curVal.type : undefined);
      return applySlice(state, vStart, vEnd, formatted);
    }
    // Replace flow/scalar value with block collection, keeping any inline comment on key line
    const lEnd = lineEnd(state.text, vEnd);
    const commentTrail = state.text.slice(vEnd, lEnd);
    const ind = mapIndent(mapNode, state.text, state.offsets) +
      detectIndentStep(state.doc, state.text);
    const blockStr = indentBlock(stringify(value, { lineWidth: 0 }), ind);
    const needsCommentNl = commentTrail.length > 0 && !commentTrail.endsWith("\n");
    const prefix = commentTrail.length > 0 ? commentTrail + (needsCommentNl ? "\n" : "") : "\n";
    return applySlice(state, colEnd, lEnd, prefix + blockStr);
  }

  // curVal is block collection
  const vStart = mapOffset(state, curVal!.range![0]);
  const vEnd = pairValueEnd(state, pair);
  if (!isCompound || isEmptyCompound) {
    const lEnd = lineEnd(state.text, colEnd);
    const commentTrail = state.text.slice(colEnd, lEnd);
    const tail = commentTrail.trimStart().startsWith("#") ? commentTrail : "\n";
    const endTail = vEnd === state.text.length && !state.text.endsWith("\n") && tail === "\n"
      ? ""
      : tail;
    const inlineVal = isEmptyCompound ? (Array.isArray(value) ? "[]" : "{}") : formatScalar(value);
    return applySlice(state, colEnd, vEnd, ` ${inlineVal}${endTail}`);
  }

  const blockLineStart = lineStart(state.text, vStart);
  const ind = isMap(curVal)
    ? mapIndent(curVal, state.text, state.offsets)
    : seqIndent(curVal as YAMLSeq, state.text, state.offsets);
  let blockStr = indentBlock(stringify(value, { lineWidth: 0 }), ind);
  if (vEnd === state.text.length && !state.text.endsWith("\n")) {
    blockStr = blockStr.replace(/\n$/, "");
  }
  return applySlice(state, blockLineStart, vEnd, blockStr);
}

function applyConditionAtRule(
  state: EditState,
  ruleSegs: (string | number)[],
  side: "openehr" | "fhir",
  conditionPatch: ConditionSpec | ConditionSpec[],
): EditState {
  const key = side === "fhir" ? "fhirCondition" : "openehrCondition";
  const condSegs = [...ruleSegs, key];
  const ruleLookup = lookupAt(state.doc, ruleSegs);
  if (!ruleLookup || !isMap(ruleLookup.node)) {
    throw new Error(`Rule mapping not found at /${ruleSegs.join("/")}`);
  }
  const existingPair = findPair(ruleLookup.node, key);

  if (Array.isArray(conditionPatch)) {
    const normalized = normalizeConditionValue(conditionPatch);
    return setPairInMap(state, ruleLookup.node, key, normalized, RULE_KEY_ORDER);
  }

  const normalizedObj = orderObject(conditionPatch as unknown as Obj, CONDITION_KEY_ORDER);
  if (!existingPair || !isMap(existingPair.value)) {
    return setPairInMap(state, ruleLookup.node, key, normalizedObj, RULE_KEY_ORDER);
  }

  let cur = state;
  // Enforce mutual exclusion in schema (targetAttribute <-> targetAttributes, criteria <-> criterias)
  if ("targetAttributes" in normalizedObj) {
    const condMap = lookupAt(cur.doc, condSegs)?.node;
    if (isMap(condMap)) cur = deletePairInMap(cur, condMap, "targetAttribute");
  } else if ("targetAttribute" in normalizedObj) {
    const condMap = lookupAt(cur.doc, condSegs)?.node;
    if (isMap(condMap)) cur = deletePairInMap(cur, condMap, "targetAttributes");
  }
  if ("criterias" in normalizedObj) {
    const condMap = lookupAt(cur.doc, condSegs)?.node;
    if (isMap(condMap)) cur = deletePairInMap(cur, condMap, "criteria");
  } else if ("criteria" in normalizedObj) {
    const condMap = lookupAt(cur.doc, condSegs)?.node;
    if (isMap(condMap)) cur = deletePairInMap(cur, condMap, "criterias");
  }

  for (const [ck, cv] of Object.entries(normalizedObj)) {
    if (cv === undefined) continue;
    const condMap = lookupAt(cur.doc, condSegs)?.node;
    if (!isMap(condMap)) break;
    cur = setPairInMap(cur, condMap, ck, cv, CONDITION_KEY_ORDER);
  }
  return cur;
}

function patchRuleInPlace(
  state: EditState,
  ruleSegs: (string | number)[],
  patch: RulePatch,
): EditState {
  const normalized = normalizeRuleObject(patch);
  let cur = state;
  for (const [k, v] of Object.entries(normalized)) {
    if (v === undefined) continue;
    const ruleMap = lookupAt(cur.doc, ruleSegs)?.node;
    if (!isMap(ruleMap)) {
      throw new Error(`Rule mapping not found at /${ruleSegs.join("/")}`);
    }
    if (k === "fhirCondition" || k === "openehrCondition") {
      if (v === null) {
        cur = setPairInMap(cur, ruleMap, k, null, RULE_KEY_ORDER);
      } else {
        cur = applyConditionAtRule(
          cur,
          ruleSegs,
          k === "fhirCondition" ? "fhir" : "openehr",
          v as ConditionSpec | ConditionSpec[],
        );
      }
      continue;
    }
    if (k === "with" && isObj(v)) {
      const existingWith = findPair(ruleMap, "with");
      if (existingWith && isMap(existingWith.value)) {
        const withSegs = [...ruleSegs, "with"];
        for (const [wk, wv] of Object.entries(v)) {
          if (wv === undefined) continue;
          const wm = lookupAt(cur.doc, withSegs)?.node;
          if (!isMap(wm)) break;
          cur = setPairInMap(cur, wm, wk, wv, WITH_KEY_ORDER);
        }
        continue;
      }
    }
    cur = setPairInMap(cur, ruleMap, k, v, RULE_KEY_ORDER);
  }
  return cur;
}

function insertRuleIntoSeq(
  state: EditState,
  seqSegs: (string | number)[],
  ruleObj: Obj,
  index?: number,
): EditState {
  const target = lookupAt(state.doc, seqSegs);

  // Container sequence doesn't exist yet (or parent key has null/empty scalar)
  if (!target || !isSeq(target.node)) {
    if (seqSegs.length === 1 && seqSegs[0] === "mappings" && isMap(state.doc.contents)) {
      return setPairInMap(state, state.doc.contents, "mappings", [ruleObj], [
        "grammar",
        "type",
        "metadata",
        "spec",
        "preprocessor",
        "mappings",
      ]);
    }
    if (seqSegs.length >= 2) {
      const parentSegs = seqSegs.slice(0, -1);
      const lastKey = seqSegs[seqSegs.length - 1];
      const parentLookup = lookupAt(state.doc, parentSegs);
      if (parentLookup && isMap(parentLookup.node) && typeof lastKey === "string") {
        const order = lastKey === "mappings" ? [...SPEC_KEY_ORDER, ...REFERENCE_KEY_ORDER] : [];
        return setPairInMap(state, parentLookup.node, lastKey, [ruleObj], order);
      }
      // Also handle `/mappings/<i>/followedBy/mappings` when `followedBy` itself is absent
      if (
        seqSegs.length >= 3 &&
        lastKey === "mappings" &&
        (seqSegs[seqSegs.length - 2] === "followedBy" ||
          seqSegs[seqSegs.length - 2] === "reference")
      ) {
        const ruleSegs = seqSegs.slice(0, -2);
        const containerKey = String(seqSegs[seqSegs.length - 2]);
        const ruleLookup = lookupAt(state.doc, ruleSegs);
        if (ruleLookup && isMap(ruleLookup.node)) {
          return setPairInMap(
            state,
            ruleLookup.node,
            containerKey,
            { mappings: [ruleObj] },
            RULE_KEY_ORDER,
          );
        }
      }
    }
    throw new Error(`Target mappings sequence not found at /${seqSegs.join("/")}`);
  }

  const seqNode = target.node;
  const insertIdx = index === undefined ? seqNode.items.length : index;
  if (!Number.isInteger(insertIdx) || insertIdx < 0 || insertIdx > seqNode.items.length) {
    throw new Error(
      `Insert index ${insertIdx} out of range [0, ${seqNode.items.length}] at /${
        seqSegs.join("/")
      }`,
    );
  }

  if (seqNode.flow) {
    if (seqNode.items.length === 0 && target.parent && isMap(target.parent) && target.pair) {
      // Convert `mappings: []` cleanly into a block sequence, preserving inline comment on key line
      const colEnd = pairColonOffset(state, target.pair);
      const sEnd = mapOffset(state, seqNode.range![1]);
      const lEnd = lineEnd(state.text, sEnd);
      const commentTrail = state.text.slice(sEnd, lEnd);
      const ind = mapIndent(target.parent, state.text, state.offsets) +
        detectIndentStep(state.doc, state.text);
      const blockStr = formatBlockSeqItem(ruleObj, ind);
      const needsCommentNl = commentTrail.length > 0 && !commentTrail.endsWith("\n");
      const prefix = commentTrail.length > 0 ? commentTrail + (needsCommentNl ? "\n" : "") : "\n";
      return applySlice(state, colEnd, lEnd, prefix + blockStr);
    }
    const flowStr = formatFlowValue(ruleObj);
    if (seqNode.items.length === 0) {
      const fStart = mapOffset(state, seqNode.range![0]);
      const fEnd = mapOffset(state, seqNode.range![1]);
      return applySlice(state, fStart, fEnd, `[ ${flowStr} ]`);
    }
    if (insertIdx === seqNode.items.length) {
      const last = seqNode.items[seqNode.items.length - 1] as ParsedNode;
      const lastEnd = mapOffset(state, last.range![1]);
      return applySlice(state, lastEnd, lastEnd, `, ${flowStr}`);
    }
    const atNode = seqNode.items[insertIdx] as ParsedNode;
    const atStart = mapOffset(state, atNode.range![0]);
    return applySlice(state, atStart, atStart, `${flowStr}, `);
  }

  const ind = seqIndent(seqNode, state.text, state.offsets);
  let blockItem = formatBlockSeqItem(ruleObj, ind);

  if (seqNode.items.length === 0) {
    if (target.pair) {
      const lEnd = lineEnd(state.text, pairColonOffset(state, target.pair));
      const needsLeadNl = lEnd > 0 && state.text[lEnd - 1] !== "\n";
      return applySlice(state, lEnd, lEnd, (needsLeadNl ? "\n" : "") + blockItem);
    }
    const sStart = mapOffset(state, seqNode.range![0]);
    return applySlice(state, sStart, sStart, blockItem);
  }

  if (insertIdx < seqNode.items.length) {
    const dashOff = findSeqItemDashOffset(seqNode, insertIdx);
    const rawPos = dashOff !== undefined
      ? mapOffset(state, dashOff)
      : mapOffset(state, (seqNode.items[insertIdx] as ParsedNode).range![0]);
    const ins = lineStart(state.text, rawPos);
    return applySlice(state, ins, ins, blockItem);
  }

  // Append at end after last item
  const lastEnd = seqItemEnd(state, seqNode.items[seqNode.items.length - 1]);
  const needsLeadNl = lastEnd > 0 && state.text[lastEnd - 1] !== "\n";
  if (needsLeadNl) blockItem = "\n" + blockItem;
  if (lastEnd === state.text.length && !state.text.endsWith("\n")) {
    blockItem = blockItem.replace(/\n$/, "");
  }
  return applySlice(state, lastEnd, lastEnd, blockItem);
}

function finalizeEdit(
  origFile: EditableMappingFile,
  nextState: EditState,
): EditResult {
  const opts = savedParseOpts.get(origFile);
  const res = parseMappingFile(origFile.source.path, nextState.text, {
    ...opts,
    keepDocument: true,
  });
  if (!res.file || !res.file.doc) {
    throw new Error(
      `Edited YAML is not a valid mapping file: ${
        res.diagnostics.map((d) => d.message).join("; ")
      }`,
    );
  }
  const file = res.file as EditableMappingFile;
  if (opts) savedParseOpts.set(file, opts);
  return {
    text: nextState.text,
    file,
    diagnostics: res.diagnostics,
    changed: nextState.text !== origFile.source.text,
  };
}

/**
 * Parse YAML mapping text and retain its CST `Document.Parsed` (`file.doc`) for surgical edits.
 * Throws if fatal parse/header errors prevent building an AST.
 */
export function parseEditableMappingFile(
  text: string,
  filename: string,
  opts?: ParseOptions,
): EditableMappingFile {
  const res = parseMappingFile(filename, text, { ...opts, keepDocument: true });
  if (!res.file || !res.file.doc) {
    throw new Error(
      `Cannot parse editable mapping file "${filename}": ${
        res.diagnostics.map((d) => d.message).join("; ")
      }`,
    );
  }
  const file = res.file as EditableMappingFile;
  if (opts) savedParseOpts.set(file, opts);
  return file;
}

/**
 * Insert or patch a mapping rule in-place (preserving untouched keys, comments, blank lines, and styles).
 *
 * - `mode: "insert"` (default when `parentYamlPath` targets a `mappings` list): inserts at `opts.index` or end.
 * - `mode: "replace"` (default when `parentYamlPath` targets a rule like `/mappings/2`): patches existing rule in-place.
 * - `mode: "appendToExtension"`: validates extension file & delta verbs (`add`/`append`/`overwrite`) and upserts into the extension.
 */
export function upsertRule(
  file: EditableMappingFile,
  parentYamlPath: string,
  rulePatch: RulePatch,
  opts: UpsertRuleOptions = {},
): EditResult {
  const state = stateFromFile(file);
  const segs = resolveSegments(state.doc, parsePointer(parentYamlPath));
  const target = lookupAt(state.doc, segs);

  let mode = opts.mode;
  if (!mode) {
    const lastSeg = segs[segs.length - 1];
    mode = typeof lastSeg === "number" && target && isMap(target.node) ? "replace" : "insert";
  }

  let nextState: EditState;

  if (mode === "replace") {
    let ruleSegs: (string | number)[];
    if (target && isMap(target.node)) {
      ruleSegs = segs;
    } else if (target && isSeq(target.node)) {
      let idx = opts.index;
      if (idx === undefined) {
        if (typeof rulePatch.name !== "string") {
          throw new Error(
            `upsertRule(replace) on sequence "${parentYamlPath}" requires opts.index or rulePatch.name`,
          );
        }
        idx = target.node.items.findIndex((item) => {
          if (!isMap(item)) return false;
          const np = findPair(item, "name");
          return np && isScalar(np.value) && np.value.value === rulePatch.name;
        });
        if (idx < 0) {
          throw new Error(`Rule "${rulePatch.name}" not found at ${parentYamlPath}`);
        }
      } else if (!Number.isInteger(idx) || idx < 0 || idx >= target.node.items.length) {
        throw new Error(
          `Rule index ${idx} out of range [0, ${target.node.items.length}) at ${parentYamlPath}`,
        );
      }
      ruleSegs = [...segs, idx];
    } else {
      throw new Error(`Cannot replace rule at "${parentYamlPath}": target not found`);
    }
    nextState = patchRuleInPlace(state, ruleSegs, rulePatch);
  } else if (mode === "appendToExtension") {
    if (file.kind !== "extension") {
      throw new Error(
        `mode "appendToExtension" requires an extension mapping file (got "${file.kind}")`,
      );
    }
    const patchCopy: RulePatch = { ...rulePatch };
    if (patchCopy.extension === undefined) {
      patchCopy.extension = patchCopy.appendTo !== undefined ? "append" : "add";
    }
    if (!["add", "append", "overwrite"].includes(String(patchCopy.extension))) {
      throw new Error(
        `Invalid extension verb "${
          String(patchCopy.extension)
        }": expected "add", "append", or "overwrite"`,
      );
    }
    if (patchCopy.extension === "append" && !patchCopy.appendTo) {
      throw new Error(`extension: "append" requires "appendTo"`);
    }
    const seqTarget = target && isSeq(target.node) ? target.node : undefined;
    if (opts.index === undefined && seqTarget && typeof patchCopy.name === "string") {
      const existingIdx = seqTarget.items.findIndex((item) => {
        if (!isMap(item)) return false;
        const np = findPair(item, "name");
        return np && isScalar(np.value) && np.value.value === patchCopy.name;
      });
      if (existingIdx >= 0) {
        nextState = patchRuleInPlace(state, [...segs, existingIdx], patchCopy);
      } else {
        nextState = insertRuleIntoSeq(state, segs, normalizeRuleObject(patchCopy));
      }
    } else {
      nextState = insertRuleIntoSeq(state, segs, normalizeRuleObject(patchCopy), opts.index);
    }
  } else {
    nextState = insertRuleIntoSeq(state, segs, normalizeRuleObject(rulePatch), opts.index);
  }

  return finalizeEdit(file, nextState);
}

/**
 * Remove a rule at `ruleYamlPath` (e.g. `/mappings/2` or `/spec/mappings/1/followedBy/mappings/0`).
 * Preserves all surrounding rules and comments byte-for-byte.
 */
export function removeRule(file: EditableMappingFile, ruleYamlPath: string): EditResult {
  const state = stateFromFile(file);
  const segs = resolveSegments(state.doc, parsePointer(ruleYamlPath));
  if (segs.length === 0 || typeof segs[segs.length - 1] !== "number") {
    throw new Error(
      `removeRule expects a rule item path ending in an index (got "${ruleYamlPath}")`,
    );
  }
  const idx = segs[segs.length - 1] as number;
  const seqSegs = segs.slice(0, -1);
  const seqLookup = lookupAt(state.doc, seqSegs);
  if (!seqLookup || !isSeq(seqLookup.node) || idx < 0 || idx >= seqLookup.node.items.length) {
    return finalizeEdit(file, state);
  }

  const seqNode = seqLookup.node;
  let nextState: EditState;

  if (seqNode.flow) {
    const fStart = mapOffset(state, seqNode.range![0]);
    const fEnd = mapOffset(state, seqNode.range![1]);
    if (seqNode.items.length === 1) {
      nextState = applySlice(state, fStart + 1, fEnd - 1, "");
    } else if (idx === 0) {
      const i0 = mapOffset(state, (seqNode.items[0] as ParsedNode).range![0]);
      const i1 = mapOffset(state, (seqNode.items[1] as ParsedNode).range![0]);
      nextState = applySlice(state, i0, i1, "");
    } else {
      const prevEnd = mapOffset(state, (seqNode.items[idx - 1] as ParsedNode).range![1]);
      const curEnd = mapOffset(state, (seqNode.items[idx] as ParsedNode).range![1]);
      nextState = applySlice(state, prevEnd, curEnd, "");
    }
  } else if (seqNode.items.length === 1 && seqLookup.pair) {
    // Keep `mappings: []` so schema validation (including `published` & `followedBy`) stays valid
    const colEnd = pairColonOffset(state, seqLookup.pair);
    const lEnd = lineEnd(state.text, colEnd);
    const dashOff = findSeqItemDashOffset(seqNode, 0);
    const rawPos = dashOff !== undefined
      ? mapOffset(state, dashOff)
      : mapOffset(state, (seqNode.items[0] as ParsedNode).range![0]);
    const itemLineStart = lineStart(state.text, rawPos);
    const itemEnd = seqItemEnd(state, seqNode.items[0]);
    const commentBetween = state.text.slice(lEnd, itemLineStart);
    const hasCommentBetween = /#/.test(commentBetween);
    if (hasCommentBetween) {
      // Remove only the single item line-range, and set ` []` after `mappings:`
      let s = applySlice(state, itemLineStart, itemEnd, "");
      const refreshed = lookupAt(s.doc, seqSegs);
      if (refreshed?.pair) {
        const cEnd = pairColonOffset(s, refreshed.pair);
        s = applySlice(s, cEnd, cEnd, " []");
      }
      nextState = s;
    } else {
      const trail = state.text.slice(colEnd, lEnd);
      const commentTrail = trail.trimStart().startsWith("#") ? trail : "\n";
      const endSlice =
        itemEnd === state.text.length && !state.text.endsWith("\n") && commentTrail === "\n"
          ? ""
          : commentTrail;
      nextState = applySlice(state, colEnd, itemEnd, ` []${endSlice}`);
    }
  } else {
    const dashOff = findSeqItemDashOffset(seqNode, idx);
    const rawPos = dashOff !== undefined
      ? mapOffset(state, dashOff)
      : mapOffset(state, (seqNode.items[idx] as ParsedNode).range![0]);
    const itemLineStart = lineStart(state.text, rawPos);
    const itemEnd = seqItemEnd(state, seqNode.items[idx]);
    nextState = applySlice(state, itemLineStart, itemEnd, "");
  }

  return finalizeEdit(file, nextState);
}

/**
 * Set or clear `unidirectional` on the rule at `ruleYamlPath`.
 * Setting `direction` to `"both"` removes `unidirectional`; `"openehr->fhir"` or `"fhir->openehr"` sets it.
 */
export function setRuleDirection(
  file: EditableMappingFile,
  ruleYamlPath: string,
  direction: DirectionFilter,
): EditResult {
  const state = stateFromFile(file);
  const segs = resolveSegments(state.doc, parsePointer(ruleYamlPath));
  const target = lookupAt(state.doc, segs);
  if (!target || !isMap(target.node)) {
    throw new Error(`Rule mapping not found at "${ruleYamlPath}"`);
  }
  const nextState = direction === "both"
    ? deletePairInMap(state, target.node, "unidirectional")
    : setPairInMap(state, target.node, "unidirectional", direction, RULE_KEY_ORDER);
  return finalizeEdit(file, nextState);
}

/**
 * Insert or patch `fhirCondition` or `openehrCondition` on the rule at `ruleYamlPath`.
 */
export function upsertCondition(
  file: EditableMappingFile,
  ruleYamlPath: string,
  side: "openehr" | "fhir",
  conditionPatch: ConditionSpec | ConditionSpec[],
): EditResult {
  const state = stateFromFile(file);
  const segs = resolveSegments(state.doc, parsePointer(ruleYamlPath));
  const nextState = applyConditionAtRule(state, segs, side, conditionPatch);
  return finalizeEdit(file, nextState);
}

function defaultArchetypeFor(name: string): string {
  if (name.startsWith("openEHR-EHR-")) return name;
  if (
    /^(COMPOSITION|SECTION|EVALUATION|OBSERVATION|INSTRUCTION|ACTION|ADMIN_ENTRY|CLUSTER)\./.test(
      name,
    )
  ) {
    return `openEHR-EHR-${name}`;
  }
  const slug = name.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "") || "mapping";
  return `openEHR-EHR-OBSERVATION.${slug}.v0`;
}

/**
 * Generate a new YAML mapping file in canonical `FHIRConnect/v1.0.0` key order
 * (`grammar`, `type`, `metadata`, `spec`, `preprocessor`, `mappings` / `context`).
 */
export function scaffoldMappingFile(kind: FileKind, init: ScaffoldInit): string {
  const grammar = typeof init.grammar === "string" ? init.grammar : "FHIRConnect/v1.0.0";
  const yamlType = kind === "operational" ? "model" : kind;

  const initMeta = isObj(init.metadata) ? init.metadata : {};
  const metadata: Obj = {
    ...initMeta,
    name: init.name,
    version: init.version ??
      (typeof initMeta.version === "string" ? initMeta.version : "0.0.1"),
  };

  const initSpec = isObj(init.spec) ? init.spec : {};
  const specRaw: Obj = {
    ...initSpec,
    system: typeof initSpec.system === "string"
      ? initSpec.system
      : typeof init.system === "string"
      ? init.system
      : "FHIR",
    version: typeof initSpec.version === "string" ? initSpec.version : "R4",
  };

  if (kind === "model") {
    if (!isObj(specRaw.openEhrConfig)) {
      if (isObj(init.openEhrConfig)) {
        specRaw.openEhrConfig = init.openEhrConfig;
      } else {
        specRaw.openEhrConfig = {
          archetype: typeof init.archetype === "string"
            ? init.archetype
            : defaultArchetypeFor(init.name),
        };
      }
    }
  }

  if (kind !== "context") {
    if (!isObj(specRaw.fhirConfig)) {
      if (isObj(init.fhirConfig)) {
        specRaw.fhirConfig = init.fhirConfig;
      } else if (typeof init.structureDefinition === "string") {
        specRaw.fhirConfig = { structureDefinition: init.structureDefinition };
      }
    }
    if (specRaw.unidirectional === undefined && init.unidirectional !== undefined) {
      specRaw.unidirectional = init.unidirectional;
    }
  }

  if (kind === "extension") {
    if (typeof specRaw.extends !== "string") {
      specRaw.extends = typeof init.extends === "string" ? init.extends : "";
    }
    if (specRaw.extension === undefined && init.extension !== undefined) {
      specRaw.extension = init.extension;
    }
    if (specRaw.appendTo === undefined && init.appendTo !== undefined) {
      specRaw.appendTo = init.appendTo;
    }
  }

  const spec = orderObject(specRaw, SPEC_KEY_ORDER);

  const doc: Obj = {
    grammar,
    type: yamlType,
    metadata,
    spec,
  };

  if (kind === "context") {
    const initCtx = isObj(init.context) ? init.context : {};
    const archetypes = Array.isArray(initCtx.archetypes)
      ? initCtx.archetypes
      : Array.isArray(init.archetypes)
      ? init.archetypes
      : [];
    const profile = isObj(initCtx.profile)
      ? initCtx.profile
      : isObj(init.profile)
      ? init.profile
      : typeof init.profile === "string"
      ? { url: init.profile }
      : { url: "http://hl7.org/fhir/StructureDefinition/Composition" };
    const template = isObj(initCtx.template)
      ? initCtx.template
      : isObj(init.template)
      ? init.template
      : { id: init.name };
    const start = typeof initCtx.start === "string"
      ? initCtx.start
      : typeof init.start === "string"
      ? init.start
      : typeof archetypes[0] === "string"
      ? archetypes[0]
      : "";
    const ctxRaw: Obj = {
      ...initCtx,
      ...(initCtx.scope === undefined && init.scope !== undefined ? { scope: init.scope } : {}),
      profile,
      template,
      archetypes,
      ...(initCtx.extensions === undefined && Array.isArray(init.extensions)
        ? { extensions: init.extensions }
        : {}),
      ...(initCtx.contexts === undefined && Array.isArray(init.contexts)
        ? { contexts: init.contexts }
        : {}),
      ...(initCtx.operational === undefined && Array.isArray(init.operational)
        ? { operational: init.operational }
        : {}),
      start,
    };
    doc.context = orderObject(ctxRaw, CONTEXT_KEY_ORDER);
  } else {
    if (isObj(init.preprocessor)) {
      doc.preprocessor = init.preprocessor;
    }
    const rawMappings = Array.isArray(init.mappings) ? init.mappings : [];
    doc.mappings = rawMappings.map((m) => isObj(m) ? normalizeRuleObject(m as RulePatch) : m);
  }

  for (const [k, v] of Object.entries(init)) {
    if (!SCAFFOLD_KNOWN_INIT_KEYS.has(k) && v !== undefined) {
      doc[k] = v;
    }
  }

  return stringify(doc, { lineWidth: 0 });
}
