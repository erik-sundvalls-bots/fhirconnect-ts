import { assertEquals } from "@std/assert";
import { BASE_IGNORE, diff, emptyActualDiff, ignoreSet, leaves, normScalar } from "./semdiff.ts";

Deno.test("identical documents score F1 1", () => {
  const doc = { a: 1, b: { c: "x" }, d: [1, 2] };
  const r = diff(doc, doc);
  assertEquals(r.f1, 1);
  assertEquals(r.recall, 1);
  assertEquals(r.precision, 1);
  assertEquals(r.missing, []);
  assertEquals(r.extra, []);
});

Deno.test("order-insensitive arrays (default)", () => {
  const r = diff({ x: [1, 2, 3] }, { x: [3, 1, 2] });
  assertEquals(r.f1, 1);
  const ordered = diff({ x: [1, 2, 3] }, { x: [3, 1, 2] }, { ordered: true });
  assertEquals(ordered.f1 < 1, true);
});

Deno.test("missing and extra leaves", () => {
  const r = diff({ a: 1, b: 2 }, { a: 1, c: 3 });
  assertEquals(r.common, 1);
  assertEquals(r.expectedLeaves, 2);
  assertEquals(r.actualLeaves, 2);
  assertEquals(r.recall, 0.5);
  assertEquals(r.precision, 0.5);
  assertEquals(r.missing, [["/b", 2, 1]]);
  assertEquals(r.extra, [["/c", 3, 1]]);
});

Deno.test("drops BASE_IGNORE keys and empty values", () => {
  const exp = { id: "abc", _type: "X", value: 1, meta: { v: 1 }, text: "n" };
  const act = { id: "zzz", _type: "Y", value: 1, extra: "" };
  const r = diff(exp, act);
  assertEquals(r.f1, 1);
  assertEquals([...leaves(exp, "", BASE_IGNORE)].map(([, v]) => v.leaf), [
    ["/value", 1],
  ]);
});

Deno.test("normalises UUID strings including #uuid oracle ids (D13)", () => {
  assertEquals(
    normScalar("550e8400-e29b-41d4-a716-446655440000"),
    "<uuid>",
  );
  assertEquals(
    normScalar("#550e8400-e29b-41d4-a716-446655440000"),
    "#<uuid>",
  );
  const r = diff(
    {
      fullUrl: "urn:uuid:550e8400-e29b-41d4-a716-446655440000",
      ref: "#550e8400-e29b-41d4-a716-446655440000",
    },
    { fullUrl: "other", ref: "#aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
  );
  // fullUrl ignored; remaining #uuid refs normalise equal
  assertEquals(r.f1, 1);
});

Deno.test("integer-valued floats match ints", () => {
  const r = diff({ n: 1.0 }, { n: 1 });
  assertEquals(r.f1, 1);
});

Deno.test("openfhir-compat ignores territory=DE (D10); spec profile does not", () => {
  const oracle = {
    territory: {
      terminology_id: { value: "ISO_3166-1" },
      code_string: "DE",
    },
    language: { code_string: "de" },
    value: 42,
  };
  const ours = { language: { code_string: "de" }, value: 42 };
  const spec = diff(oracle, ours, { profile: "spec" });
  assertEquals(spec.f1 < 1, true);
  assertEquals(spec.missing.some((m) => m[0].includes("territory")), true);
  const compat = diff(oracle, ours, { profile: "openfhir-compat" });
  assertEquals(compat.f1, 1);
});

Deno.test("roundtrip profile also drops language/encoding/feeder_audit", () => {
  const orig = {
    language: { code_string: "en" },
    territory: { code_string: "SE" },
    feeder_audit: { origin: "x" },
    value: "ok",
  };
  const back = { value: "ok", language: { code_string: "de" } };
  const r = diff(orig, back, { profile: "roundtrip" });
  assertEquals(r.f1, 1);
});

Deno.test("empty actual against non-empty expected is F1 0", () => {
  const r = emptyActualDiff({ a: 1, b: 2 });
  assertEquals(r.expectedLeaves, 2);
  assertEquals(r.actualLeaves, 0);
  assertEquals(r.recall, 0);
  assertEquals(r.precision, 1);
  assertEquals(r.f1, 0);
});

Deno.test("ignoreSet merges extra keys", () => {
  const r = diff({ a: 1, b: 2 }, { a: 1 }, { ignore: ["b"] });
  assertEquals(r.f1, 1);
  const s = ignoreSet("spec", ["foo"]);
  assertEquals(s.has("id"), true);
  assertEquals(s.has("foo"), true);
  assertEquals(s.has("territory"), false);
});
