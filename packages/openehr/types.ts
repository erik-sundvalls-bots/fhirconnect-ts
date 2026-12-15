/**
 * FROZEN INTERFACE (WP0). openEHR side of the engine: template index, reader and builder.
 * Implementations sit on ehrtslib; the RM object graph is ehrtslib's (`rm.*`) and the canonical
 * JSON form is the only internal serialisation (FLAT is an edge adapter, D16).
 */

/** Archetype-path such as `/content[openEHR-EHR-OBSERVATION.blood_pressure.v2]/data[at0001]`. */
export type ArchetypePath = string;

/** Canonical (openEHR RM JSON) value; `_type` may be omitted where implied (D15). */
export type CanonicalJson = Record<string, unknown>;

export interface TemplateNode {
  path: ArchetypePath;
  rmType: string;
  nodeId?: string;
  name?: string;
  /** Human-readable display label in the template's default language. */
  label?: string;
  /** Ontology term description in the template's default language. */
  description?: string;
  /** Multilingual ontology labels keyed by language code. */
  labels?: Record<string, string>;
  /** Occurrence bounds; `max: null` = unbounded. */
  occurrences: { min: number; max: number | null };
  /** Allowed RM types for choice nodes (e.g. DV_QUANTITY | DV_COUNT). */
  valueTypes?: string[];
  /** Terminology value set for coded nodes, when constrained. */
  valueSet?: { terminology: string; codes: string[] };
  /** External value set URI of a `C_CODE_REFERENCE` constraint (`referenceSetUri`), when the template has one. */
  referenceSet?: string;
}

export interface OpenEhrTemplateIndex {
  readonly templateId: string;
  readonly nodes: ReadonlyMap<ArchetypePath, TemplateNode>;
  /** All nodes that a (possibly wildcard / relative) path can denote. */
  resolve(path: ArchetypePath, axis?: "child" | "descendant"): TemplateNode[];
}

/** Address of a node instance: path plus an occurrence index per repeated segment. */
export interface ResolvedPath {
  path: ArchetypePath;
  occurrence: number[];
}

/** A node found in a source composition (opaque handle around an ehrtslib RM object). */
export interface OpenEhrValue {
  readonly path: ResolvedPath;
  readonly rmType: string;
  readonly value: unknown;
}

export interface OpenEhrSource {
  /** Matches in document order. */
  select(path: ArchetypePath, from?: OpenEhrValue): Iterable<OpenEhrValue>;
}

export interface OpenEhrNodeHandle {
  readonly path: ResolvedPath;
}

export interface OpenEhrBuilder {
  /** Create (or return the existing) node at `path` for the given occurrence chain. */
  ensure(path: ArchetypePath, occurrence?: number[]): OpenEhrNodeHandle;
  set(handle: OpenEhrNodeHandle, attribute: string, value: unknown): void;
  /** Finish the COMPOSITION (ehrtslib RM instance); required attributes are filled from defaults. */
  finish(): unknown;
  toCanonicalJson(): CanonicalJson;
}

export interface OpenEhrModel {
  index(opt: { xml: string } | { webTemplate: unknown }): OpenEhrTemplateIndex;
  source(composition: unknown | CanonicalJson, template: OpenEhrTemplateIndex): OpenEhrSource;
  builder(template: OpenEhrTemplateIndex, defaults?: CompositionDefaults): OpenEhrBuilder;
}

/** D10: values the caller supplies when the mapping does not set them. */
export interface CompositionDefaults {
  composer?: { name: string; id?: string };
  language?: string;
  territory?: string;
  setting?: { code: string; value: string };
  category?: { code: string; value: string };
  startTime?: string;
  /**
   * RM `ARCHETYPED.template_id`: "Normally, a template would only be used at the top of a
   * top-level structure, but the possibility exists for templates at lower levels."
   * Default (omitted / false): write `template_id` only on the COMPOSITION. Set true to also
   * write it on every nested archetype root.
   */
  nestedTemplateId?: boolean;
}
