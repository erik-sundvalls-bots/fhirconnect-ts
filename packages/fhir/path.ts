/** FHIRPath-like creation path parser (builder side). Only the subset FHIRconnect needs to create. */
import { FhirError } from "./errors.ts";
import { PRIMITIVE_TYPES } from "./r4/index.ts";

/**
 * Map a type name inside `as(...)` / `ofType(...)` to what fhirpath.js and the R4 tables use.
 * Spec examples and openFHIR mappings write `DateTime` / `DateTimeType`; fhirpath wants `dateTime`.
 */
const PRIM = new Set(PRIMITIVE_TYPES);
const FHIRPATH_TYPE_ALIASES: Record<string, string> = {
  // HAPI `*Type` class names and PascalCase primitives → FHIRPath camelCase
  Boolean: "boolean",
  BooleanType: "boolean",
  Integer: "integer",
  IntegerType: "integer",
  String: "string",
  StringType: "string",
  Decimal: "decimal",
  DecimalType: "decimal",
  Uri: "uri",
  UriType: "uri",
  Url: "url",
  UrlType: "url",
  Canonical: "canonical",
  CanonicalType: "canonical",
  Base64Binary: "base64Binary",
  Base64BinaryType: "base64Binary",
  Instant: "instant",
  InstantType: "instant",
  Date: "date",
  DateType: "date",
  DateTime: "dateTime",
  DateTimeType: "dateTime",
  Time: "time",
  TimeType: "time",
  Code: "code",
  CodeType: "code",
  Oid: "oid",
  OidType: "oid",
  Id: "id",
  IdType: "id",
  Markdown: "markdown",
  MarkdownType: "markdown",
  UnsignedInt: "unsignedInt",
  UnsignedIntType: "unsignedInt",
  PositiveInt: "positiveInt",
  PositiveIntType: "positiveInt",
  Uuid: "uuid",
  UuidType: "uuid",
  // HAPI enumeration wrapper (FHIR `code`)
  Enumeration: "code",
};

export function normalizeFhirpathType(name: string): string {
  if (FHIRPATH_TYPE_ALIASES[name]) return FHIRPATH_TYPE_ALIASES[name];
  if (PRIM.has(name)) return name;
  // already-normalised complex / resource type
  return name;
}

/** Rewrite every `as(T)` / `ofType(T)` type argument in a FHIRPath expression. */
export function normalizeFhirpathExpr(expr: string): string {
  return expr.replace(
    /\b(as|ofType)\(\s*([A-Za-z0-9_]+)\s*\)/g,
    (_m, f: string, ty: string) => `${f}(${normalizeFhirpathType(ty)})`,
  );
}

export type Seg =
  | { k: "name"; name: string; index?: number }
  | { k: "type"; type: string } // as(T) / ofType(T)
  | { k: "where"; assertions: Assertion[] }
  | { k: "ext"; url: string }
  | { k: "first" }
  | { k: "parent" }; // `^`, resolved by the engine, rejected by the builder

export interface Assertion {
  path: string;
  value: string | number | boolean;
}

/** Split on `.` outside parentheses and quotes. */
function split(path: string): string[] {
  const out: string[] = [];
  let depth = 0, q = "", cur = "";
  for (const ch of path) {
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
      depth--;
      cur += ch;
    } else if (ch === "." && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (q || depth !== 0) throw new FhirError("fc-fhir-path", `unbalanced path: ${path}`);
  out.push(cur);
  return out;
}

function literal(s: string, path: string): string | number | boolean {
  s = s.trim();
  if (/^'.*'$/s.test(s)) return s.slice(1, -1).replace(/\\'/g, "'");
  if (/^".*"$/s.test(s)) return s.slice(1, -1);
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  throw new FhirError("fc-fhir-path-unsupported", `literal ${s} in ${path}`);
}

/** `a = 'x' and b.c = 1` → assertions. Anything else is refused loudly. */
export function parseCondition(cond: string): Assertion[] {
  const parts: string[] = [];
  let cur = "", q = "";
  for (let i = 0; i < cond.length; i++) {
    const ch = cond[i];
    if (q) {
      cur += ch;
      if (ch === q) q = "";
    } else if (ch === "'" || ch === '"') {
      q = ch;
      cur += ch;
    } else if (/^\sand\s/.test(cond.slice(i, i + 5))) {
      parts.push(cur);
      cur = "";
      i += 4;
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => {
    const m = /^\s*([A-Za-z_$][\w.$()'\[\]x]*?)\s*=\s*(.+?)\s*$/s.exec(p);
    if (!m) {
      throw new FhirError(
        "fc-fhir-path-unsupported",
        `creation conditions support only 'path = literal [and ...]': ${cond}`,
      );
    }
    return { path: m[1], value: literal(m[2], cond) };
  });
}

export function parsePath(path: string): Seg[] {
  const segs: Seg[] = [];
  let p = path.trim();
  while (p.startsWith("^")) {
    segs.push({ k: "parent" });
    p = p.slice(1).replace(/^\./, "");
  }
  if (p === "") return segs;
  for (const raw of split(p)) {
    const s = raw.trim();
    let m: RegExpExecArray | null;
    if (s === "" || s === "$this") continue;
    if ((m = /^(as|ofType)\(\s*([A-Za-z0-9_]+)\s*\)$/.exec(s))) {
      segs.push({ k: "type", type: normalizeFhirpathType(m[2]) });
    } else if ((m = /^where\((.*)\)$/s.exec(s))) {
      segs.push({ k: "where", assertions: parseCondition(m[1]) });
    } else if ((m = /^extension\(\s*'([^']*)'\s*\)$/.exec(s))) segs.push({ k: "ext", url: m[1] });
    else if (s === "first()") segs.push({ k: "first" });
    else if ((m = /^([A-Za-z_][A-Za-z0-9_]*(?:\[x\])?)(?:\[(\d+)\])?$/.exec(s))) {
      segs.push({ k: "name", name: m[1], index: m[2] === undefined ? undefined : Number(m[2]) });
    } else throw new FhirError("fc-fhir-path-unsupported", `segment '${s}' in ${path}`);
  }
  return segs;
}

/** For the engine: split leading `^` steps from the rest of a FHIR path (`^.code` → up=1, rest=`code`). */
export function splitParentSteps(path: string): { up: number; rest: string } {
  let up = 0;
  let p = path.trim();
  while (p.startsWith("^")) {
    up++;
    p = p.slice(1).replace(/^\./, "");
  }
  return { up, rest: p };
}
