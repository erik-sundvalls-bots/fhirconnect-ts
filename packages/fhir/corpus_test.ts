/**
 * Corpus test: every FHIR R4 resource/Bundle in the golden fixtures (openFHIR oracle outputs of
 * `tofhir` and the FHIR inputs of `toopenehr`, from the FHIRconnect mapping library and openFHIR
 * tests) is replayed into the FhirBuilder element by element and must come out identical.
 * Also checks every element is known to the generated R4 tables (no escape hatches).
 */
import { assertEquals } from "@std/assert";
import { loadFhirModel } from "./mod.ts";

const ROOT = new URL("../../fixtures/golden/", import.meta.url);
type Obj = Record<string, unknown>;

/**
 * Normalise the expected document the way the builder serialises: JSON nulls are dropped (openFHIR
 * emits `{"url": null}` extensions, see docs/FHIR.md), empties are removed, trailing null fillers
 * of `_x` arrays are trimmed.
 */
let nullsDropped = 0;
function norm(v: unknown, key = ""): unknown {
  if (v === null) {
    nullsDropped++;
    return undefined;
  }
  if (Array.isArray(v)) {
    const keep = key.startsWith("_");
    const a = v.map((x) => x === null && keep ? null : norm(x)).filter((x) =>
      x !== undefined || keep
    );
    while (keep && a.length && a[a.length - 1] == null) a.pop();
    return a.length ? a : undefined;
  }
  if (typeof v === "object") {
    const o: Obj = {};
    for (const [k, x] of Object.entries(v as Obj)) {
      const n = norm(x, k);
      if (n !== undefined) o[k] = n;
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
}

function stripLineComments(t: string): string {
  return t.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
}

async function* files(dir: URL): AsyncGenerator<URL> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) yield* files(u);
    else yield u;
  }
}

function firstDiff(a: unknown, b: unknown, p: string): string | undefined {
  if (a === b) return undefined;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${p} (length ${a.length} vs ${b.length})`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${p}[${i}]`);
      if (d) return d;
    }
    return undefined;
  }
  if (
    a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const ks = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of ks) {
      const d = firstDiff((a as Obj)[k], (b as Obj)[k], `${p}.${k}`);
      if (d) return d;
    }
    return undefined;
  }
  return `${p} (${JSON.stringify(a)} vs ${JSON.stringify(b)})`;
}

/**
 * Documents in the fixtures that are NOT valid FHIR R4 (the element tables reject them). They are
 * mapping-library example inputs (`toopenehr`); every entry must keep failing with that reason.
 */
const KNOWN_INVALID: { re: RegExp; why: string }[] = [
  {
    re: /Observation\)\.specimen\[\d+\]\.reference/,
    why: "Observation.specimen is 0..1, input has an array",
  },
  {
    re: /ServiceRequest\)\.requester\[\d+\]/,
    why: "ServiceRequest.requester is 0..1, input has an array",
  },
  {
    re: /location\.identifier\[\d+\]/,
    why: "Encounter.location.location is a Reference, identifier is 0..1",
  },
  {
    re: /Consent\.source\[x\]/,
    why: "Consent.source[x] needs sourceAttachment/sourceReference, input has `source`",
  },
  {
    re: /Patient\)\.contact\[\d+\]\.organization\[\d+\]/,
    why: "Patient.contact.organization is 0..1 Reference, input has an array",
  },
  {
    re: /AllergyIntolerance\)\.clinicalStatus: expected an object/,
    why: "clinicalStatus is a CodeableConcept, input has a string",
  },
];
const model = await loadFhirModel({ resourceTypes: "*" });

function replay(
  b: ReturnType<typeof model.builder>,
  h: ReturnType<typeof b.create>,
  node: Obj,
  path: string,
): void {
  for (const [k, v] of Object.entries(node)) {
    if (k === "resourceType" && path === "") continue;
    if (k === "resourceType") continue; // set by .ofType()
    visit(b, h, v, path ? `${path}.${k}` : k, k);
  }
}
function visit(
  b: ReturnType<typeof model.builder>,
  h: ReturnType<typeof b.create>,
  v: unknown,
  path: string,
  key: string,
): void {
  if (Array.isArray(v)) {
    v.forEach((x, i) => visit(b, h, x, `${path}[${i}]`, key));
  } else if (v && typeof v === "object") {
    const o = v as Obj;
    const p = typeof o.resourceType === "string" ? `${path}.ofType(${o.resourceType})` : path;
    replay(b, h, o, p);
  } else if (v !== null) b.set(h, path, v as never); // null = position filler in `_x` arrays
}

Deno.test("golden FHIR resources: parse → build → equal (146 R4 tables)", async () => {
  let n = 0;
  const failures: string[] = [];
  const kinds = new Map<string, number>();
  for await (const f of files(ROOT)) {
    const isOut = f.pathname.includes("/tofhir/") && f.pathname.endsWith("/oracle-output.json");
    const isIn = f.pathname.includes("/toopenehr/") && f.pathname.endsWith("/input.json");
    if (!isOut && !isIn) continue;
    const text = await Deno.readTextFile(f);
    const json = JSON.parse(isIn ? stripLineComments(text) : text);
    if (!json || typeof json !== "object" || typeof json.resourceType !== "string") continue;
    const b = model.builder({ idStrategy: "none" });
    const h = b.create(json.resourceType);
    try {
      replay(b, h, json, "");
      const d = firstDiff(norm(json), b.resources()[0], "");
      if (d) throw new Error(`not equal at ${d}`);
    } catch (e) {
      failures.push(`${f.pathname.split("/golden/")[1]}: ${(e as Error).message.split("\n")[0]}`);
      continue;
    }
    // reading side: the same document evaluates through fhirpath.js
    const src = model.source();
    assertEquals(src.select(json, "resourceType"), [json.resourceType]);
    kinds.set(json.resourceType, (kinds.get(json.resourceType) ?? 0) + 1);
    n++;
  }
  // Inputs that are not valid R4 (found by the element tables) are listed with the reason; any
  // other failure, or a listed file that stops failing, fails the test.
  const unexplained = failures.filter((f) => !KNOWN_INVALID.some((k) => k.re.test(f)));
  assertEquals(unexplained, [], "builder failures not explained by a known-invalid input");
  const stale = KNOWN_INVALID.filter((k) => !failures.some((f) => k.re.test(f))).map((k) => k.why);
  assertEquals(stale, [], "known-invalid entries that no longer fail (list is stale)");
  console.log(
    `${failures.length} documents are invalid R4 (known), ${nullsDropped} JSON nulls dropped`,
  );
  console.log(`replayed ${n} documents:`, Object.fromEntries(kinds));
  assertEquals(n >= 300, true, `only ${n} FHIR documents found; fixtures missing?`);
});
