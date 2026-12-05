// deno-lint-ignore-file no-explicit-any -- walks untyped oracle JSON
/**
 * Corpus tests: every DV_* value found in the oracle `toopenehr` outputs and every FHIR datatype
 * value found in the oracle `tofhir` outputs (fixtures/golden) must pass through its codec and back.
 */
import { assert, assertEquals } from "@std/assert";
import { defaultRegistry as reg } from "./mod.ts";
import type { CodecCtx } from "./types.ts";

const ctx: CodecCtx = {
  dateTimeNormalisation: "lexical",
  proportionExtensions: true,
  hints: { proportionType: "ratio" },
};
const root = new URL("../../fixtures/golden/", import.meta.url);

async function outputs(direction: "tofhir" | "toopenehr"): Promise<any[]> {
  const manifest = JSON.parse(await Deno.readTextFile(new URL("manifest.json", root)));
  const entries: any[] = Array.isArray(manifest)
    ? manifest
    : manifest.entries ?? Object.values(manifest);
  const out: any[] = [];
  for (const e of entries) {
    if (e.direction !== direction) continue;
    try {
      out.push(
        JSON.parse(
          await Deno.readTextFile(new URL(`../../${e.dir}/oracle-output.json`, import.meta.url)),
        ),
      );
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) throw err; // pairs without an oracle output (openFHIR failed) have no file
    }
  }
  return out;
}

function walk(n: any, f: (k: string | undefined, v: any) => void, k?: string) {
  if (Array.isArray(n)) n.forEach((x) => walk(x, f, k));
  else if (n && typeof n === "object") {
    f(k, n);
    for (const [kk, v] of Object.entries(n)) walk(v, f, kk);
  }
}

Deno.test("oracle openEHR values: DV_* -> FHIR -> DV_* keeps the mapped attributes", async () => {
  const counts: Record<string, number> = {};
  const compositions = await outputs("toopenehr");
  assert(compositions.length > 100, "oracle corpus missing");
  const targets: Record<string, string[]> = {
    DV_QUANTITY: ["Quantity", "decimal"],
    DV_COUNT: ["integer", "Quantity"],
    DV_TEXT: ["string", "CodeableConcept"],
    DV_CODED_TEXT: ["CodeableConcept", "Coding", "code"],
    DV_DATE_TIME: ["dateTime"],
    DV_DATE: ["date"],
    DV_TIME: ["time"],
    DV_BOOLEAN: ["boolean"],
    DV_DURATION: ["Duration"],
    DV_IDENTIFIER: ["Identifier"],
    DV_URI: ["url"],
    DV_PROPORTION: ["Ratio"],
    DV_ORDINAL: ["CodeableConcept"],
    DV_MULTIMEDIA: ["Attachment"],
    DV_PARSABLE: ["Attachment"],
    DV_EHR_URI: ["Reference"],
    DV_INTERVAL: ["Range"],
  };
  const keep: Record<string, string[]> = {
    DV_QUANTITY: ["magnitude", "units"],
    DV_COUNT: ["magnitude"],
    DV_TEXT: ["value"],
    DV_DATE_TIME: ["value"],
    DV_DATE: ["value"],
    DV_TIME: ["value"],
    DV_BOOLEAN: ["value"],
    DV_DURATION: ["value"],
    DV_IDENTIFIER: ["id"],
    DV_URI: ["value"],
    DV_CODED_TEXT: ["value"],
  };
  for (const comp of compositions) {
    walk(comp, (_k, v) => {
      const t = v._type as string | undefined;
      const fts = t ? targets[t] : undefined;
      if (!t || !fts) return;
      for (const ft of fts) {
        const codec = reg.get(t, ft);
        assert(codec, `${t}->${ft}`);
        if (t === "DV_CODED_TEXT" && ft === "code") continue; // needs a mapping-supplied terminology
        if (
          t === "DV_INTERVAL" &&
          !(v.lower?._type === "DV_QUANTITY" || v.upper?._type === "DV_QUANTITY")
        ) continue;
        if (t === "DV_QUANTITY" && ft === "decimal" && v.units !== "1") continue;
        if (t === "DV_COUNT" && ft === "Quantity") continue;
        if (t === "DV_TEXT" && ft === "CodeableConcept" && !v.mappings) continue;
        const r = codec.toFhir(v, ctx);
        if (!r.ok) {
          // only documented refusals/invalids are acceptable, never throws
          assert(
            r.diagnostics.every((d) => d.severity !== "error" || d.code.startsWith("fc-datatype-")),
            JSON.stringify(r.diagnostics),
          );
          // a DV_PARSABLE whose formalism is not a media type needs hints.contentType (no mapping rule here)
          assert(
            t === "DV_PARSABLE" || t === "DV_MULTIMEDIA",
            `${t} unexpectedly refused: ${JSON.stringify(r.diagnostics)}`,
          );
          counts[`${t}->${ft} refused`] = (counts[`${t}->${ft} refused`] ?? 0) + 1;
          continue;
        }
        counts[`${t}->${ft}`] = (counts[`${t}->${ft}`] ?? 0) + 1;
        const back = codec.toOpenEhr(r.value, ctx);
        if (!back.ok) {
          assert(
            t === "DV_ORDINAL" || t === "DV_INTERVAL" || t === "DV_PROPORTION",
            `${t}->${ft} back failed: ${JSON.stringify(back.diagnostics)}`,
          );
          continue;
        }
        // composite durations are normalised to one unit by design (R06)
        if (t === "DV_DURATION" && r.diagnostics.some((d) => d.code === "fc-datatype-lossy")) {
          continue;
        }
        for (const a of keep[t] ?? []) {
          if (t === "DV_CODED_TEXT" && a === "value" && ft === "Coding") continue;
          assertEquals((back.value as any)[a], v[a], `${t}->${ft}.${a}`);
        }
        if (t === "DV_CODED_TEXT") {
          assertEquals((back.value as any).defining_code.code_string, v.defining_code.code_string);
        }
      }
    });
  }
  for (const t of ["DV_QUANTITY", "DV_CODED_TEXT", "DV_TEXT", "DV_DATE_TIME"]) {
    assert(
      Object.keys(counts).some((k) => k.startsWith(`${t}->`) && !k.endsWith("refused")),
      `no ${t} in corpus: ${JSON.stringify(counts)}`,
    );
  }
  console.log(JSON.stringify(counts));
});

Deno.test("oracle FHIR values: FHIR -> DV_* -> FHIR keeps the mapped attributes", async () => {
  const bundles = await outputs("tofhir");
  assert(bundles.length > 100, "oracle corpus missing");
  const seen: Record<string, number> = {};
  const check = (o: string, f: string, v: any, keep: (a: any, b: any) => void) => {
    const c = reg.get(o, f)!;
    const r = c.toOpenEhr(v, ctx);
    if (!r.ok) {
      assert(
        r.diagnostics.every((d) => d.code.startsWith("fc-datatype-")),
        JSON.stringify(r.diagnostics),
      );
      seen[`${o}<-${f} refused`] = (seen[`${o}<-${f} refused`] ?? 0) + 1;
      return;
    }
    const back = c.toFhir(r.value, ctx);
    assert(
      back.ok,
      `${o}<-${f} cannot go back: ${JSON.stringify(back.diagnostics)} for ${JSON.stringify(v)}`,
    );
    keep(v, back.value);
    seen[`${o}<-${f}`] = (seen[`${o}<-${f}`] ?? 0) + 1;
  };
  for (const b of bundles) {
    walk(b, (k, v) => {
      if (k === "valueQuantity" || k === "quantity") {
        if (typeof v.value !== "number") return;
        check("DV_QUANTITY", "Quantity", v, (a, z) => {
          assertEquals(z.value, a.value);
          assertEquals(z.code, a.code ?? a.unit ?? "1");
        });
      } else if (k === "valueCodeableConcept" || k === "code" || k === "category") {
        if (!Array.isArray(v.coding) && v.text === undefined) return;
        if (Array.isArray(v.coding) && v.coding.some((c: any) => typeof c.code !== "string")) {
          return;
        }
        if (Array.isArray(v.coding) && v.coding.length) {
          check("DV_CODED_TEXT", "CodeableConcept", v, (a, z) => {
            assertEquals(
              z.coding.map((c: any) => [c.system, c.code]).sort(),
              a.coding.map((c: any) => [c.system, c.code]).sort(),
            );
          });
        }
      } else if (k === "valueDateTime" || k === "effectiveDateTime") {
        // standalone primitives are strings; handled below via the parent key scan
      }
    });
    walk(b, (_k, v) => {
      for (const key of ["valueDateTime", "effectiveDateTime", "authoredOn", "issued"]) {
        if (typeof v[key] === "string" && v[key].length >= 10) {
          check("DV_DATE_TIME", "dateTime", v[key], (a, z) => assertEquals(z, a));
        }
      }
    });
  }
  for (
    const k of ["DV_QUANTITY<-Quantity", "DV_CODED_TEXT<-CodeableConcept", "DV_DATE_TIME<-dateTime"]
  ) {
    assert(seen[k] > 0, `no ${k} in corpus: ${JSON.stringify(seen)}`);
  }
  console.log(JSON.stringify(seen));
});
