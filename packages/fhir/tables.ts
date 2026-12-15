/** Lazy loading + lookup of the generated R4 element tables (plus R4B/R5 overlays, D19). */
import { FhirError } from "./errors.ts";
import { parsePath, type Seg } from "./path.ts";
import { LOADERS, PRIMITIVE_TYPES, RESOURCE_TYPES } from "./r4/index.ts";
import type { ElementRow, ElementTable } from "./r4/schema.ts";
import type { FhirVersion } from "./types.ts";
import { R4B_RESOURCE_TYPES, VERSION_PRIMITIVES, versionTableOverlay } from "./version_deltas.ts";

export { PRIMITIVE_TYPES, RESOURCE_TYPES };
const PRIM = new Set(PRIMITIVE_TYPES);
const PRIM_R5 = new Set([...PRIMITIVE_TYPES, ...VERSION_PRIMITIVES.R5]);
const RES = new Set(RESOURCE_TYPES);
const RES_V2 = new Set([...RESOURCE_TYPES, ...R4B_RESOURCE_TYPES]);
export const isResourceType = (t: string, version: FhirVersion = "R4"): boolean =>
  version === "R4" ? RES.has(t) : RES_V2.has(t);
const STRUCTURAL = new Set(["BackboneElement", "Element", "Resource", "DomainResource"]);
export const isPrimitive = (t: string, version: FhirVersion = "R4"): boolean =>
  version === "R5" ? PRIM_R5.has(t) : PRIM.has(t);

export interface Resolved {
  /** JSON key (`valueQuantity` for `value[x]` + `Quantity`). */
  key: string;
  type: string;
  repeating: boolean;
  /** True when the FHIR StructureDefinition has `min >= 1`. */
  required: boolean;
  /** Table path of the element (for backbone descent) as written in the table. */
  relPath: string;
  contentRef?: string;
}

export class Tables {
  private cache = new Map<string, ElementTable>();

  constructor(readonly version: FhirVersion = "R4") {}

  /** Load the tables of `types` plus every complex type they (transitively) reference. */
  async load(types: readonly string[]): Promise<void> {
    const todo = types.length ? [...types, "Extension"] : [];
    while (todo.length) {
      const t = todo.pop()!;
      if (this.cache.has(t) || isPrimitive(t, this.version) || STRUCTURAL.has(t)) continue;
      const loader = LOADERS[t];
      const delta = versionTableOverlay(this.version, t);
      if (!loader && !delta.standalone) {
        throw new FhirError("fc-fhir-unknown-type", `no ${this.version} element table for '${t}'`);
      }
      const base: ElementTable = loader ? (await loader()).default : {};
      const table: ElementTable = delta.standalone
        ? { ...base, ...delta.standalone, ...(delta.table ?? {}) }
        : delta.table
        ? { ...base, ...delta.table }
        : base;
      this.cache.set(t, table);
      for (const row of Object.values(table)) for (const x of row[0]) todo.push(x);
    }
  }

  has(type: string): boolean {
    return this.cache.has(type);
  }

  table(type: string): ElementTable {
    const t = this.cache.get(type);
    if (!t) {
      throw new FhirError(
        "fc-fhir-table-not-loaded",
        `${this.version} element table for '${type}' is not loaded; call loadFhirModel({ resourceTypes: [...] }) first`,
      );
    }
    return t;
  }

  /**
   * Resolve `name` inside the element `prefix` of `type`. `want` selects the type of a choice
   * element (`value` + `Quantity`). Returns undefined when the table has no such element.
   */
  resolve(type: string, prefix: string, name: string, want?: string): Resolved | undefined {
    if (type === "Element") {
      // below a primitive's `_x` container only id/extension exist
      if (name === "extension") {
        return { key: name, type: "Extension", repeating: true, required: false, relPath: name };
      }
      if (name === "id") {
        return { key: name, type: "string", repeating: false, required: false, relPath: name };
      }
      return undefined;
    }
    const table = this.table(type);
    const full = prefix ? `${prefix}.${name}` : name;
    const isChoiceName = name.endsWith("[x]");
    let row: ElementRow | undefined = isChoiceName ? undefined : table[full];
    let rel = full;
    let key = name;
    let choiceType = want;
    if (!row) {
      const base = isChoiceName ? name.slice(0, -3) : name;
      const cr = table[`${prefix ? prefix + "." : ""}${base}[x]`];
      if (cr) {
        row = cr;
        rel = `${prefix ? prefix + "." : ""}${base}[x]`;
        if (!choiceType) {
          if (cr[0].length === 1) choiceType = cr[0][0];
          else {
            throw new FhirError(
              "fc-fhir-choice-ambiguous",
              `${type}.${rel} allows ${cr[0].join("|")}; add .ofType(T) to the path`,
            );
          }
        }
        if (!cr[0].includes(choiceType)) {
          throw new FhirError("fc-fhir-choice-type", `${type}.${rel} does not allow ${choiceType}`);
        }
        key = base + choiceType[0].toUpperCase() + choiceType.slice(1);
        return {
          key,
          type: choiceType,
          repeating: (cr[1] & 1) !== 0,
          required: (cr[1] & 2) !== 0,
          relPath: rel,
        };
      }
      // explicit suffix form: valueQuantity
      for (const k of Object.keys(table)) {
        if (!k.endsWith("[x]")) continue;
        const kb = k.slice(0, -3);
        const pre = prefix ? `${prefix}.` : "";
        if (!k.startsWith(pre)) continue;
        const b = kb.slice(pre.length);
        if (b.includes(".") || !name.startsWith(b) || name.length === b.length) continue;
        const rest = name.slice(b.length);
        const t = table[k][0].find((x) => x.toLowerCase() === rest.toLowerCase());
        if (t) {
          return {
            key: name,
            type: t,
            repeating: (table[k][1] & 1) !== 0,
            required: (table[k][1] & 2) !== 0,
            relPath: k,
          };
        }
      }
      // implicit elements below the root
      if (name === "extension" || name === "modifierExtension") {
        return { key: name, type: "Extension", repeating: true, required: false, relPath: full };
      }
      if (name === "id") {
        return { key: name, type: "string", repeating: false, required: false, relPath: full };
      }
      return undefined;
    }
    const asResource = want && row[0].includes("Resource") && isResourceType(want, this.version);
    // FHIR `markdown` is a string primitive for JSON; codecs register `string`, so ofType(string)
    // on Annotation.text / similar must be accepted.
    const stringy = (a: string, b: string) =>
      (a === "string" && b === "markdown") || (a === "markdown" && b === "string");
    const type0 = want ?? row[0][0];
    if (
      want && !asResource && !row[0].includes(want) &&
      !row[0].some((t) => stringy(t, want))
    ) {
      throw new FhirError("fc-fhir-choice-type", `${type}.${rel} does not allow ${want}`);
    }
    return {
      key,
      type: type0 ?? "BackboneElement",
      repeating: (row[1] & 1) !== 0,
      required: (row[1] & 2) !== 0,
      relPath: rel,
      contentRef: row[2],
    };
  }

  /**
   * True when every step from `resourceType` to the target `path` has `min >= 1` in FHIR R4.
   * Returns false when any step is optional (`min === 0`), on the resource root itself, or if a
   * path/table cannot be resolved.
   */
  isRequiredPath(resourceType: string, path: string): boolean {
    if (!this.cache.has(resourceType)) return false;
    let segs: Seg[];
    try {
      segs = parsePath(path);
    } catch {
      return false;
    }
    let type = resourceType;
    let prefix = "";
    let stepped = false;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.k === "parent" || s.k === "first" || s.k === "type" || s.k === "where") return false;
      const name = s.k === "ext" ? "extension" : s.name;
      if (i === 0 && prefix === "" && name === type) continue;
      let want: string | undefined;
      for (let next = segs[i + 1]; next; next = segs[i + 1]) {
        if (next.k === "type" && want === undefined) want = next.type;
        else if (next.k === "where" || next.k === "first") { /* skip */ }
        else break;
        i++;
      }
      if (!this.cache.has(type) && type !== "Element" && !isPrimitive(type, this.version)) {
        return false;
      }
      if (isPrimitive(type, this.version)) return false;
      let r: Resolved | undefined;
      try {
        r = this.resolve(type, prefix, name.startsWith("_") ? name.slice(1) : name, want);
      } catch {
        return false;
      }
      if (!r || !r.required) return false;
      stepped = true;
      if (isPrimitive(r.type, this.version)) {
        const nextSeg = segs[i + 1];
        if (
          nextSeg && (nextSeg.k === "ext" || (nextSeg.k === "name" && nextSeg.name === "extension"))
        ) {
          type = "Element";
          prefix = "";
        } else {
          type = r.type;
          prefix = "";
        }
      } else if (r.contentRef) {
        prefix = r.contentRef;
      } else if (r.type === "BackboneElement" || r.type === "Element") {
        prefix = r.relPath;
      } else {
        type = r.type;
        prefix = "";
      }
    }
    return stepped;
  }
}
