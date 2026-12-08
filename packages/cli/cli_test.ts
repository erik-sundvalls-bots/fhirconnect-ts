import { assertEquals, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { helpText, parseArgs } from "./mod.ts";
import { main } from "./main.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));

Deno.test("parseArgs: check / run / help", () => {
  assertEquals(parseArgs(["help"]).command, "help");
  assertEquals(parseArgs(["check", "--models", "m", "--context", "c", "--opt", "o"]), {
    command: "check",
    models: "m",
    context: "c",
    opt: "o",
    input: undefined,
    out: undefined,
    direction: undefined,
    profile: "spec",
    format: "json",
    emitProvenance: false,
  });
  assertEquals(
    parseArgs([
      "run",
      "--direction",
      "tofhir",
      "--models",
      "m",
      "--context",
      "c",
      "--opt",
      "o",
      "--input",
      "in.json",
      "--profile",
      "openfhir-compat",
      "--emit-provenance",
    ]).emitProvenance,
    true,
  );
  assertThrows(() => parseArgs(["nope"]), Error, "unknown command");
  assertThrows(() => parseArgs(["run", "--direction", "sideways"]), Error, "--direction");
});

Deno.test("helpText names the binary", () => {
  assertEquals(helpText().includes("fhirconnect-ts"), true);
  assertEquals(helpText().includes("check"), true);
  assertEquals(helpText().includes("run"), true);
});

Deno.test("cli check: KDS Vitalstatus compiles under openfhir-compat", async () => {
  // Narrow models dir: the whole lib tree has an empty YAML document that is skipped,
  // but a focused folder is enough for Vitalstatus.
  const code = await main([
    "check",
    "--models",
    join(root, "fixtures/stage/lib"),
    "--context",
    join(
      root,
      "fixtures/stage/lib/projects/org.highmed/KDS/vitalstatus/KDS_Vitalstatus.context.yaml",
    ),
    "--opt",
    join(
      root,
      "fixtures/stage/lib/projects/org.highmed/KDS/resources/openehr/templates/KDS_Vitalstatus.opt",
    ),
    "--profile",
    "openfhir-compat",
  ]);
  assertEquals(code, 0);
});

Deno.test("cli check: dangling name fails under spec (D37)", async () => {
  const code = await main([
    "check",
    "--models",
    join(root, "fixtures/stage/core/kds/core"),
    "--context",
    join(
      root,
      "fixtures/stage/core/kds/core/projects/org.highmed/KDS/person/person.context.yaml",
    ),
    "--opt",
    join(root, "fixtures/stage/core/kds/person/KDS_Person.opt"),
    "--profile",
    "spec",
  ]);
  assertEquals(code, 1);
});
