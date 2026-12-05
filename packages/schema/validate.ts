/**
 * Tiny JSON Schema (draft-07 subset) interpreter. It interprets the schemas as data, so there is no
 * code generation or `eval` (browser/CSP safe). Supported keywords are exactly those used by the
 * FHIRconnect schemas: type, enum, pattern, required, properties, additionalProperties (false),
 * items, $ref (local `#/$defs/..`), oneOf, not. `format` is ignored (as the reference validator does
 * by default). Fidelity against Ajv is asserted in tests over the whole mapping corpus.
 */
export interface SchemaViolation {
  /** JSON pointer into the instance, e.g. `/mappings/3/with`. */
  instancePath: string;
  keyword: string;
  message: string;
  /** Set for `additionalProperties` violations. */
  property?: string;
}

// deno-lint-ignore no-explicit-any
type Schema = any;

function jsonType(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v === "number" && Number.isInteger(v) ? "integer" : typeof v;
}
const typeOk = (t: string, v: unknown) => {
  const jt = jsonType(v);
  return t === jt || (t === "number" && jt === "integer");
};
const esc = (k: string) => k.replaceAll("~", "~0").replaceAll("/", "~1");

export function validateSchema(root: Schema, instance: unknown): SchemaViolation[] {
  const out: SchemaViolation[] = [];
  const resolve = (ref: string): Schema => {
    if (!ref.startsWith("#/")) throw new Error(`fc-schema-ref: unsupported $ref ${ref}`);
    let n = root;
    for (const seg of ref.slice(2).split("/")) n = n[seg];
    return n;
  };
  const walk = (s: Schema, v: unknown, path: string, sink: SchemaViolation[]): void => {
    if (s.$ref) return walk(resolve(s.$ref), v, path, sink);
    const bad = (keyword: string, message: string, property?: string) =>
      sink.push({ instancePath: path, keyword, message, ...(property ? { property } : {}) });
    if (s.type !== undefined) {
      const ts: string[] = Array.isArray(s.type) ? s.type : [s.type];
      if (!ts.some((t) => typeOk(t, v))) bad("type", `must be ${ts.join(" or ")}`);
    }
    if (s.enum && !s.enum.includes(v)) bad("enum", `must be one of ${s.enum.join(", ")}`);
    if (typeof v === "string" && s.pattern && !new RegExp(s.pattern, "u").test(v)) {
      bad("pattern", `must match pattern ${s.pattern}`);
    }
    if (Array.isArray(v) && s.items) v.forEach((x, i) => walk(s.items, x, `${path}/${i}`, sink));
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      for (const r of s.required ?? []) {
        if (!(r in o)) bad("required", `must have property ${r}`, r);
      }
      for (const [k, sub] of Object.entries<Schema>(s.properties ?? {})) {
        if (k in o) walk(sub, o[k], `${path}/${esc(k)}`, sink);
      }
      if (s.additionalProperties === false) {
        for (const k of Object.keys(o)) {
          if (!(k in (s.properties ?? {}))) {
            sink.push({
              instancePath: `${path}/${esc(k)}`,
              keyword: "additionalProperties",
              message: `must not have additional property ${k}`,
              property: k,
            });
          }
        }
      }
    }
    if (s.oneOf) {
      const n = s.oneOf.filter((sub: Schema) => {
        const tmp: SchemaViolation[] = [];
        walk(sub, v, path, tmp);
        return tmp.length === 0;
      }).length;
      if (n !== 1) bad("oneOf", `must match exactly one alternative (matched ${n})`);
    }
    if (s.not) {
      const tmp: SchemaViolation[] = [];
      walk(s.not, v, path, tmp);
      if (tmp.length === 0) bad("not", "must not match the forbidden alternative");
    }
  };
  walk(root, instance, "", out);
  return out;
}
