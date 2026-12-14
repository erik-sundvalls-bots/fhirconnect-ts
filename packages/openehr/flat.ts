/**
 * FLAT -> canonical JSON, an edge adapter: the engine's only internal model stays canonical JSON.
 *
 * A FLAT composition is a path -> value map (`ctx/language`, `bp/any_event:0/systolic|magnitude`).
 * It is expanded with ehrtslib's FLAT deserializer against the Web Template built from the OPT the
 * template index came from, then serialised to canonical JSON. `dialect` picks how FLAT keys are
 * named and read: `ehrtslib` (spec default) or `ehrbase` (the EHRbase SDK's naming, input and output
 * variants; docs/NOTES.md D16). Unknown or invalid keys throw, never skip.
 */
import { serialization } from "ehrtslib";
import { directWebTemplateOf, parsedOptOf } from "./template_index.ts";
import type { CanonicalJson, OpenEhrTemplateIndex } from "./types.ts";

export type FlatDialect = "ehrbase" | "ehrtslib";
export type FlatTreeRootId = "template" | "archetype" | "name";
export type FlatFlavor = "output" | "input";
export type FlatCdrProfile = "ehrbase" | "better" | "ferroehr";

export interface FlatOptions {
  dialect?: FlatDialect;
  treeRootId?: FlatTreeRootId;
  flavor?: FlatFlavor;
  cdrProfile?: FlatCdrProfile;
  locatableName?: "path" | "omit";
}

// deno-lint-ignore no-explicit-any
type Any = any;

const webTemplates = new WeakMap<object, Map<string, Any>>();

/**
 * True for a FLAT payload: a plain object, not canonical (`_type`, `archetype_node_id`), whose keys
 * are paths (`ctx/...`, `.../x|magnitude`, `name/...`).
 */
export function isFlat(input: unknown): boolean {
  if (typeof input === "string") {
    try {
      return isFlat(JSON.parse(input));
    } catch {
      return false;
    }
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  if (input.constructor !== Object) return false;
  const o = input as Record<string, unknown>;
  if ("_type" in o || "archetype_node_id" in o) return false;
  return Object.keys(o).some((k) => k.includes("/") || k.includes("|"));
}

function webTemplateOf(template: OpenEhrTemplateIndex, options: FlatOptions): Any {
  const dialect = options.dialect ?? "ehrtslib";
  const direct = template && directWebTemplateOf(template);
  if (
    direct && !options.treeRootId && !options.cdrProfile &&
    (options.dialect === undefined || options.dialect === "ehrtslib")
  ) {
    return direct;
  }
  const opt = template && parsedOptOf(template);
  if (!opt) {
    if (direct) return direct;
    throw new Error(
      "fc-flat-no-template: FLAT needs EngineOptions.template, built from an OPT (indexOptXml) or WebTemplate",
    );
  }
  const key = `${dialect}|${options.treeRootId ?? ""}|${options.cdrProfile ?? ""}`;
  let cache = webTemplates.get(template);
  if (!cache) {
    cache = new Map();
    webTemplates.set(template, cache);
  }
  let wt = cache.get(key);
  if (!wt) {
    wt = serialization.buildWebTemplate(opt, {
      dialect,
      ...(options.treeRootId ? { treeRootId: options.treeRootId } : {}),
      ...(options.cdrProfile ? { cdrProfile: options.cdrProfile } : {}),
    });
    cache.set(key, wt);
  }
  return wt;
}

/** Expand FLAT to canonical JSON. Throws `fc-flat-*` errors; ehrtslib's own errors pass through. */
export function flatToCanonical(
  input: string | Record<string, unknown>,
  template: OpenEhrTemplateIndex,
  options: FlatOptions = {},
): CanonicalJson {
  const dialect = options.dialect ?? "ehrtslib";
  const wt = webTemplateOf(template, { ...options, dialect });
  const flat = typeof input === "string" ? JSON.parse(input) : input;
  const rm = serialization.deserializeFromFlat(flat, wt, {
    dialect,
    ...(options.cdrProfile ? { cdrProfile: options.cdrProfile } : {}),
  });
  return JSON.parse(new serialization.JsonCanonicalSerializer().serialize(rm));
}

/**
 * Serialize an ehrtslib RM COMPOSITION (or canonical JSON of one) to FLAT. The Web Template is built
 * with the same options as the reader (`dialect`, `treeRootId`, `cdrProfile`, `flavor`, `locatableName`).
 * Throws `fc-flat-*` errors.
 */
export function compositionToFlat(
  composition: unknown,
  template: OpenEhrTemplateIndex,
  options: FlatOptions = {},
): Record<string, unknown> {
  const dialect = options.dialect ?? "ehrtslib";
  const wt = webTemplateOf(template, { ...options, dialect });
  let rm = composition;
  // canonical JSON has no methods; rehydrate so FlatSerializer walks RM attributes
  if (
    rm !== null && typeof rm === "object" && !Array.isArray(rm) &&
    (rm as { constructor?: { name?: string } }).constructor?.name === "Object"
  ) {
    rm = new serialization.JsonConfigurableDeserializer(
      serialization.CANONICAL_JSON_DESERIALIZE_CONFIG,
    ).deserialize(JSON.stringify(rm));
  }
  const serOpts: Record<string, unknown> = {};
  if (options.cdrProfile) serOpts.cdrProfile = options.cdrProfile;
  if (options.flavor) serOpts.flavor = options.flavor;
  if (options.locatableName) serOpts.locatableName = options.locatableName;
  const flat = serialization.serializeToFlat(
    rm,
    wt,
    Object.keys(serOpts).length ? serOpts as Any : undefined,
  );
  return typeof flat === "string" ? JSON.parse(flat) : flat as Record<string, unknown>;
}
