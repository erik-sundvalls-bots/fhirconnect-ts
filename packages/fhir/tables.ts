/** Lazy loading + lookup of the generated R4 element tables. */
import { FhirError } from "./errors.ts";
import { LOADERS, PRIMITIVE_TYPES, RESOURCE_TYPES } from "./r4/index.ts";
import type { ElementRow, ElementTable } from "./r4/schema.ts";

export { PRIMITIVE_TYPES, RESOURCE_TYPES };
const PRIM = new Set(PRIMITIVE_TYPES);
const RES = new Set(RESOURCE_TYPES);
export const isResourceType = (t: string): boolean => RES.has(t);
const STRUCTURAL = new Set(["BackboneElement", "Element", "Resource", "DomainResource"]);
export const isPrimitive = (t: string): boolean => PRIM.has(t);

export interface Resolved {
  /** JSON key (`valueQuantity` for `value[x]` + `Quantity`). */
  key: string;
  type: string;
  repeating: boolean;
  /** Table path of the element (for backbone descent) as written in the table. */
  relPath: string;
  contentRef?: string;
}

export class Tables {
  private cache = new Map<string, ElementTable>();

  /** Load the tables of `types` plus every complex type they (transitively) reference. */
  async load(types: readonly string[]): Promise<void> {
    const todo = types.length ? [...types, "Extension"] : [];
    while (todo.length) {
      const t = todo.pop()!;
      if (this.cache.has(t) || PRIM.has(t) || STRUCTURAL.has(t)) continue;
      const loader = LOADERS[t];
      if (!loader) throw new FhirError("fc-fhir-unknown-type", `no R4 element table for '${t}'`);
      const table = (await loader()).default;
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
        `R4 element table for '${type}' is not loaded; call loadFhirModel({ resourceTypes: [...] }) first`,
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
        return { key: name, type: "Extension", repeating: true, relPath: name };
      }
      if (name === "id") return { key: name, type: "string", repeating: false, relPath: name };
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
        return { key, type: choiceType, repeating: cr[1] === 1, relPath: rel };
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
        if (t) return { key: name, type: t, repeating: table[k][1] === 1, relPath: k };
      }
      // implicit elements below the root
      if (name === "extension" || name === "modifierExtension") {
        return { key: name, type: "Extension", repeating: true, relPath: full };
      }
      if (name === "id") return { key: name, type: "string", repeating: false, relPath: full };
      return undefined;
    }
    const asResource = want && row[0].includes("Resource") && RES.has(want);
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
      repeating: row[1] === 1,
      relPath: rel,
      contentRef: row[2],
    };
  }
}
