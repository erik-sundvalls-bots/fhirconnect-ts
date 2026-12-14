/**
 * Write side of the openEHR path engine: create composition nodes by archetype path, guided by
 * the template index. The tree is plain canonical JSON with explicit `_type`; `finish()` turns it
 * into ehrtslib RM objects with the strict canonical deserializer.
 *
 * Paths are absolute (`/content[openEHR-EHR-OBSERVATION.x.v1]/data[at0001]/events[at0006]/...`)
 * and must denote a node of the template. `occurrence` holds one index per list-valued segment on
 * the path (in order); an index may equal the number of existing matching siblings (append) but
 * not exceed it.
 */
import { meta } from "ehrtslib";
import { deserializeCanonical } from "./canonical.ts";
import { parsePredicate } from "./source.ts";
import { parseSegment, splitSegments } from "./template_index.ts";
import type {
  ArchetypePath,
  CanonicalJson,
  CompositionDefaults,
  OpenEhrBuilder,
  OpenEhrNodeHandle,
  OpenEhrTemplateIndex,
  TemplateNode,
} from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const RM_VERSION = "1.0.4";

const text = (value: string) => ({ _type: "DV_TEXT", value });
const codePhrase = (terminology: string, code: string) => ({
  _type: "CODE_PHRASE",
  terminology_id: { _type: "TERMINOLOGY_ID", value: terminology },
  code_string: code,
});
const codedText = (terminology: string, code: string, value: string) => ({
  _type: "DV_CODED_TEXT",
  value,
  defining_code: codePhrase(terminology, code),
});

function isList(rmType: string, attr: string): boolean {
  const a = meta.attributesFor(rmType).find((x) => x.name === attr);
  if (!a) throw new Error(`${rmType} has no RM attribute '${attr}'`);
  return a.typeName.trim().startsWith("List") || (a.multiplicity.max ?? 2) !== 1;
}

/**
 * OPTs name some nodes by an abstract RM type whose concrete class the template cannot know
 * (`EVENT`: POINT_EVENT or INTERVAL_EVENT). Default for those; `ensureAs` overrides per node.
 */
const DEFAULT_CONCRETE: Readonly<Record<string, string>> = { EVENT: "POINT_EVENT" };

function createNode(
  node: TemplateNode,
  templateId: string,
  rmType?: string,
  nestedTemplateId = false,
): Any {
  let type = rmType ?? node.rmType;
  if (rmType === undefined && meta.isAbstractType(type)) {
    const concrete = DEFAULT_CONCRETE[type];
    if (!concrete) {
      throw new Error(`Cannot create ${node.path}: ${type} is abstract; use ensureAs()`);
    }
    type = concrete;
  }
  if (rmType !== undefined && !meta.isSubtypeOf(rmType, node.rmType)) {
    throw new Error(`${node.path}: ${rmType} is not a ${node.rmType}`);
  }
  const o: Any = { _type: type };
  if (node.nodeId && meta.isSubtypeOf(type, "LOCATABLE")) {
    o.archetype_node_id = node.nodeId;
    o.name = text(node.name ?? node.nodeId);
    if (node.nodeId.startsWith("openEHR-EHR-")) {
      o.archetype_details = {
        _type: "ARCHETYPED",
        archetype_id: { _type: "ARCHETYPE_ID", value: node.nodeId },
        rm_version: RM_VERSION,
        // RM: normally only on the top-level structure; optional at lower levels.
        ...((type === "COMPOSITION" || nestedTemplateId)
          ? { template_id: { _type: "TEMPLATE_ID", value: templateId } }
          : {}),
      };
    }
  }
  return o;
}

export class CompositionBuilder implements OpenEhrBuilder {
  readonly root: Any;
  readonly #objects = new WeakMap<OpenEhrNodeHandle, Any>();

  constructor(
    readonly template: OpenEhrTemplateIndex,
    readonly defaults: CompositionDefaults = {},
  ) {
    const rootNode = template.nodes.get("/");
    if (!rootNode) throw new Error("Template index has no root node");
    this.root = createNode(rootNode, template.templateId, undefined, defaults.nestedTemplateId);
    if (this.root._type !== "COMPOSITION") throw new Error("Template root is not a COMPOSITION");
  }

  #aliases = new WeakMap<object, Map<string, Map<number, Any>>>();
  #clampAlias(parent: object, prefix: string): Map<number, Any> {
    let byPath = this.#aliases.get(parent);
    if (!byPath) this.#aliases.set(parent, byPath = new Map());
    let m = byPath.get(prefix);
    if (!m) byPath.set(prefix, m = new Map());
    return m;
  }

  /** `clampGaps`: an index past the last sibling appends instead of failing. */
  ensure(
    path: ArchetypePath,
    occurrence: number[] = [],
    opts: { clampGaps?: boolean } = {},
  ): OpenEhrNodeHandle {
    return this.ensureAs(path, occurrence, undefined, opts.clampGaps);
  }

  /** Like `ensure`, creating the final node as `rmType` (a subtype of the template's type). */
  ensureAs(
    path: ArchetypePath,
    occurrence: number[],
    rmType?: string,
    clampGaps = false,
  ): OpenEhrNodeHandle {
    if (!path.startsWith("/")) throw new Error(`Builder paths are absolute, got '${path}'`);
    let cur = this.root;
    let prefix = "";
    let occ = 0;
    const segments = splitSegments(path);
    for (const [si, seg] of segments.entries()) {
      const as = si === segments.length - 1 ? rmType : undefined;
      const { attr, pred } = parseSegment(seg);
      const p = pred === undefined ? undefined : parsePredicate(pred);
      prefix += `/${seg}`;
      const hits = this.template.resolve(prefix);
      const node = this.template.nodes.get(prefix) ?? (hits.length === 1 ? hits[0] : undefined);
      if (!node) {
        throw new Error(
          `${prefix} is ${
            hits.length === 0 ? "not a node" : "ambiguous"
          } in template ${this.template.templateId}`,
        );
      }
      const matchesPred = (o: Any) =>
        !p || ((p.id === undefined || o.archetype_node_id === p.id) &&
          (p.name === undefined || o.name?.value === p.name));
      if (isList(cur._type, attr)) {
        const arr: Any[] = (cur[attr] ??= []);
        const sibs = arr.filter(matchesPred);
        let idx = occurrence[occ++] ?? 0;
        // A clamped occurrence stays bound to the node it first landed on, so every later write
        // of the same match joins it (KDS dosage[1] text and timing in one CLUSTER when
        // dosage[0] wrote nothing) instead of the second write appending a new sibling.
        const aliases = clampGaps ? this.#clampAlias(cur, prefix) : undefined;
        const bound = aliases?.get(idx);
        if (bound && arr.includes(bound)) {
          cur = bound;
          continue;
        }
        const requested = idx;
        // Overshoot (e.g. Bundle.entry index 6 when only match 0 exists) must reuse the last
        // sibling — clamping to `sibs.length` appended a new node per leaf write (NEWS2 BP
        // systolic/diastolic each spawned their own EVENT). Append remains `idx === sibs.length`.
        if (clampGaps && idx > sibs.length) idx = Math.max(0, sibs.length - 1);
        if (idx > sibs.length) {
          throw new Error(
            `Occurrence ${idx} of ${prefix} leaves a gap (only ${sibs.length} exist)`,
          );
        }
        if (idx === sibs.length) {
          const created = createNode(
            node,
            this.template.templateId,
            as,
            this.defaults.nestedTemplateId,
          );
          arr.push(created);
          cur = created;
        } else cur = sibs[idx];
        if (aliases && requested !== idx) aliases.set(requested, cur);
      } else {
        cur = cur[attr] ??= createNode(
          node,
          this.template.templateId,
          as,
          this.defaults.nestedTemplateId,
        );
      }
    }
    if (occ !== occurrence.length && occurrence.length > 0) {
      throw new Error(
        `Path ${path} has ${occ} repeated segment(s), got ${occurrence.length} indices`,
      );
    }
    const handle: OpenEhrNodeHandle = { path: { path, occurrence } };
    this.#objects.set(handle, cur);
    return handle;
  }

  /**
   * Prefixes of `path` whose last segment is list-valued, in order: the slots of `occurrence`.
   * Lets a caller key occurrences by node path rather than by position.
   */
  listPrefixes(path: ArchetypePath): string[] {
    const out: string[] = [];
    let prefix = "";
    let type = this.template.nodes.get("/")!.rmType;
    for (const seg of splitSegments(path)) {
      const { attr } = parseSegment(seg);
      if (isList(type, attr)) out.push(prefix + `/${seg}`);
      prefix += `/${seg}`;
      const hits = this.template.resolve(prefix);
      const node = this.template.nodes.get(prefix) ?? (hits.length === 1 ? hits[0] : undefined);
      if (!node) break;
      type = node.rmType;
    }
    return out;
  }

  /** The canonical JSON object behind a handle (for writers that go below template nodes). */
  objectOf(handle: OpenEhrNodeHandle): Any {
    const o = this.#objects.get(handle);
    if (!o) throw new Error("Unknown handle (not created by this builder)");
    return o;
  }

  set(handle: OpenEhrNodeHandle, attribute: string, value: unknown): void {
    const o = this.#objects.get(handle);
    if (!o) throw new Error("Unknown handle (not created by this builder)");
    if (!meta.attributesFor(o._type).some((a) => a.name === attribute)) {
      throw new Error(`${o._type} has no RM attribute '${attribute}'`);
    }
    o[attribute] = structuredClone(value);
  }

  toCanonicalJson(): CanonicalJson {
    const c = structuredClone(this.root);
    const d = this.defaults;
    const lang = d.language ?? "en";
    c.language ??= codePhrase("ISO_639-1", lang);
    c.territory ??= codePhrase("ISO_3166-1", d.territory ?? "SE");
    c.category ??= codedText("openehr", d.category?.code ?? "433", d.category?.value ?? "event");
    if (!c.composer) {
      if (!d.composer) throw new Error("COMPOSITION.composer: no value set and no default given");
      c.composer = {
        _type: "PARTY_IDENTIFIED",
        name: d.composer.name,
        ...(d.composer.id
          ? {
            external_ref: {
              _type: "PARTY_REF",
              namespace: "local",
              type: "PERSON",
              id: { _type: "GENERIC_ID", value: d.composer.id, scheme: "local" },
            },
          }
          : {}),
      };
    }
    if (d.setting || d.startTime) {
      c.context ??= { _type: "EVENT_CONTEXT" };
      if (d.startTime) c.context.start_time ??= { _type: "DV_DATE_TIME", value: d.startTime };
      if (d.setting) c.context.setting ??= codedText("openehr", d.setting.code, d.setting.value);
    }
    const fill = (o: Any) => {
      if (Array.isArray(o)) return o.forEach(fill);
      if (!o || typeof o !== "object") return;
      if (
        typeof o._type === "string" && meta.hasRmType(o._type) && meta.isSubtypeOf(o._type, "ENTRY")
      ) {
        o.language ??= codePhrase("ISO_639-1", lang);
        o.encoding ??= codePhrase("IANA_character-sets", "UTF-8");
        o.subject ??= { _type: "PARTY_SELF" };
      }
      if (o._type === "HISTORY" && o.origin === undefined && Array.isArray(o.events)) {
        const firstTime = o.events.find((e: Any) => e?.time !== undefined)?.time;
        if (firstTime !== undefined) o.origin = structuredClone(firstTime);
      }
      Object.values(o).forEach(fill);
    };
    fill(c);
    return c;
  }

  finish(): unknown {
    return deserializeCanonical(this.toCanonicalJson());
  }
}
