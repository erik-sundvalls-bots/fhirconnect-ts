// Verifies the import map: ehrtslib (CDN tag), fhirpath.js and yaml resolve in Deno.
import { assert, assertEquals } from "@std/assert";
import fhirpath from "fhirpath";
import r4 from "fhirpath/fhir-context/r4";
import { parse } from "yaml";
import { EHRTSLIB_VERSION, rm } from "ehrtslib";

Deno.test("ehrtslib imports via the CDN tag", () => {
  assert(typeof EHRTSLIB_VERSION === "string");
  assert(typeof rm.COMPOSITION === "function");
});

Deno.test("fhirpath.js evaluates a FHIRPath expression", () => {
  const obs = { resourceType: "Observation", valueQuantity: { value: 120, unit: "mm[Hg]" } };
  assertEquals(fhirpath.evaluate(obs, "Observation.value.ofType(Quantity).value", undefined, r4), [
    120,
  ]);
});

Deno.test("yaml parses a FHIRconnect header", () => {
  assertEquals(parse("grammar: FHIRConnect/v1.0.0\ntype: model").type, "model");
});
