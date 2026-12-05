import { assertEquals, assertThrows } from "@std/assert";
import { SPEC_DEFAULTS, toFhir, toOpenEhr } from "./mod.ts";

Deno.test("spec profile defaults are the spec's (strict, deterministic ids, lexical dates)", () => {
  assertEquals(SPEC_DEFAULTS.profile, "spec");
  assertEquals(SPEC_DEFAULTS.strictness, "fail");
  assertEquals(SPEC_DEFAULTS.idStrategy, "deterministic");
  assertEquals(SPEC_DEFAULTS.dateTimeNormalisation, "lexical");
  assertEquals(SPEC_DEFAULTS.proportionExtensions, false);
});

Deno.test("stubs fail loudly until WP7/WP8 land", () => {
  assertThrows(() => toFhir({}, {} as never), Error, "fc-not-implemented");
  assertThrows(
    () => toOpenEhr({ resourceType: "X" }, {} as never, {} as never),
    Error,
    "fc-not-implemented",
  );
});
