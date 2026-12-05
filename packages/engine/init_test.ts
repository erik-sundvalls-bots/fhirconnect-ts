import { assertThrows } from "@std/assert";
import { toFhir } from "./mod.ts";

Deno.test("toFhir with a compiled program needs initEngine first", () => {
  assertThrows(
    () => toFhir({}, { resourceType: "Observation", rules: [] } as never),
    Error,
    "fc-engine-not-initialised",
  );
});
