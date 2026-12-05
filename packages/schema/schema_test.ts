import { assert, assertEquals } from "@std/assert";
import { encodeHex } from "@std/encoding/hex";
import { Ajv, type ValidateFunction } from "ajv";
import { parse } from "yaml";
import { SCHEMA_PIN, schemaFor, type SchemaProfile, validateMappingDocument } from "./mod.ts";

const here = new URL(".", import.meta.url);

Deno.test("vendored schemas match the SHA-256 pin (D21)", async () => {
  assertEquals(SCHEMA_PIN.commit.length, 40);
  for (const [file, sha] of Object.entries(SCHEMA_PIN.sha256)) {
    const bytes = await Deno.readFile(new URL(`vendor/${file}`, here));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    assertEquals(encodeHex(new Uint8Array(digest)), sha, `${file} differs from the pinned commit`);
  }
});

async function* corpus() {
  const root = new URL("../../fixtures/mappings/", here);
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for await (const e of Deno.readDir(dir)) {
      const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) stack.push(u);
      else if (/\.ya?ml$/.test(e.name)) {
        let doc: unknown;
        try {
          doc = parse((await Deno.readTextFile(u)).replace(/"#/g, '" #'));
        } catch (err) {
          throw new Error(`corpus file ${u} does not parse: ${err}`);
        }
        if (doc && typeof doc === "object" && "grammar" in doc) yield { path: u.pathname, doc };
      }
    }
  }
}

Deno.test("interpreter agrees with Ajv on every corpus document and profile", async () => {
  const profiles: SchemaProfile[] = ["published", "source-patched", "strict"];
  const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
  const validators = new Map<string, ValidateFunction>();
  for (const p of profiles) {
    for (const k of ["model", "context"] as const) {
      validators.set(`${p}/${k}`, ajv.compile(structuredClone(schemaFor(p, k)) as object));
    }
  }
  let n = 0;
  for await (const { path, doc } of corpus()) {
    const kind = (doc as { type?: string }).type === "context" ? "context" : "model";
    for (const p of profiles) {
      const v = validators.get(`${p}/${kind}`)!;
      const ajvOk = v(doc) as boolean;
      const mine = validateMappingDocument(p, kind, doc);
      assertEquals(mine.length === 0, ajvOk, `${p} validity differs for ${path}`);
      if (!ajvOk) {
        const norm = (xs: { instancePath: string; keyword: string }[]) =>
          [
            ...new Set(
              xs.filter((x) => x.keyword !== "oneOf" && x.keyword !== "not").map((x) =>
                `${x.instancePath}|${x.keyword}`
              ),
            ),
          ].sort();
        const ajvTop = (v.errors ?? []).map((
          e: { keyword: string; instancePath: string; params: Record<string, unknown> },
        ) => ({
          keyword: e.keyword,
          instancePath: e.keyword === "additionalProperties"
            ? `${e.instancePath}/${
              String((e.params as { additionalProperty: string }).additionalProperty).replaceAll(
                "/",
                "~1",
              )
            }`
            : e.instancePath,
        }));
        // Ajv also reports errors from inside failed oneOf branches; compare the intersection of
        // paths we report with what Ajv reports.
        const a = new Set(norm(ajvTop));
        for (const m of norm(mine)) assert(a.has(m), `${p}: unexpected ${m} in ${path}`);
      }
      n++;
    }
  }
  assert(n >= 3 * 400, `only ${n} validations ran`);
});

Deno.test("profiles differ as documented", () => {
  const doc = {
    grammar: "FHIRConnect/v1.0.0",
    type: "model",
    metadata: { name: "a", version: "1" },
    spec: {
      system: "FHIR",
      version: "R4",
      openEhrConfig: { archetype: "x" },
      fhirConfig: { structureDefinition: "y" },
    },
    mappings: [{ name: "r", mappingCode: "f", link: { type: "partOf" } }],
  };
  assertEquals(validateMappingDocument("published", "model", doc).map((v) => v.property), [
    "mappingCode",
    "link",
  ]);
  assertEquals(validateMappingDocument("source-patched", "model", doc), []);
  assertEquals(validateMappingDocument("strict", "model", doc), []);
  const extra = { ...doc, surprise: 1 };
  assertEquals(validateMappingDocument("source-patched", "model", extra), []);
  assertEquals(validateMappingDocument("strict", "model", extra).map((v) => v.property), [
    "surprise",
  ]);
});
