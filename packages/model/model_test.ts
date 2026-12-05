import { assertThrows } from "@std/assert";
import { parseMappingFile } from "./mod.ts";

Deno.test("parseMappingFile is a loud stub until WP1", () => {
  assertThrows(() => parseMappingFile("a.yml", ""), Error, "fc-not-implemented");
});
