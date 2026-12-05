import { assertThrows } from "@std/assert";
import { compile } from "./mod.ts";

Deno.test("compile is a loud stub until WP2", () => {
  assertThrows(() => compile({ files: [] }, "x", {} as never), Error, "fc-not-implemented");
});
