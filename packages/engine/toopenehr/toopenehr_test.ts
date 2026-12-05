import { assertEquals } from "@std/assert";
import { parseFiles, resolveByName } from "./mod.ts";

const yaml = (name: string) =>
  `grammar: FHIRconnect/v1.0.0\ntype: extension\nmetadata:\n  name: ${name}\n  version: 1\nspec:\n  system: FHIR\n  version: R4\n  extends: X\nmappings: []\n`;

Deno.test("D03 nearest-folder: same-named files resolve to the one next to the context", () => {
  const { files } = parseFiles([
    { path: "/m/a/KDS_composition.yml", text: yaml("KDS_composition") },
    { path: "/m/b/KDS_composition.yml", text: yaml("KDS_composition") },
    { path: "/m/b/b.context.yaml", text: yaml("b.context") },
  ]);
  const byName = new Map<string, typeof files>();
  for (const f of files) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
  const contextFile = files.find((f) => f.name === "b.context")!;
  const hit = resolveByName({ contextFile, files: byName }, "KDS_composition")!;
  assertEquals(hit.source.path, "/m/b/KDS_composition.yml");
});
