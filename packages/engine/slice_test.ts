/**
 * Vertical slice: KDS Vitalstatus openEHR -> FHIR against the openFHIR oracle pairs
 * (fixtures/golden/<set>/<vitalstatus>/tofhir), mappings from fixtures/stage (WP9), semantic diff
 * from packages/bench. WP2 compiler is still the internal `miniCompile` adapter (TODO).
 */
import { assert, assertEquals } from "@std/assert";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { diff } from "../bench/semdiff.ts";
import { initEngine, miniCompile, toFhir } from "./mod.ts";

const ROOT = new URL("../../fixtures/", import.meta.url);

async function load(base: string, rels: string[]): Promise<MappingFile[]> {
  const files: MappingFile[] = [];
  for (const rel of rels) {
    const url = new URL(`stage/${base}/${rel}`, ROOT);
    const isDir = (await Deno.stat(url)).isDirectory;
    const paths = isDir
      ? [...Deno.readDirSync(url)].filter((e) => /\.ya?ml$/.test(e.name)).map((e) =>
        `${rel}/${e.name}`
      )
      : [rel];
    for (const p of paths) {
      const r = parseMappingFile(p, await Deno.readTextFile(new URL(`stage/${base}/${p}`, ROOT)));
      assertEquals(r.diagnostics.filter((d) => d.severity === "error"), [], p);
      files.push(r.file!);
    }
  }
  return files;
}

const MODELS = [
  "model/evaluation/org.openehr/vital_status.v1.yml",
  "model/composition/org.openehr/report.v1.Observation.yml",
  "model/cluster/org.openehr/case_identification.v0.yml",
];
const SETS = [
  {
    name: "core",
    base: "core/kds/core",
    project: "projects/org.highmed/KDS/vitalstatus",
    golden: "core",
    pairs: 8,
  },
  {
    name: "lib",
    base: "lib",
    project: "projects/org.highmed/KDS/vitalstatus",
    golden: "lib",
    pairs: 3,
  },
];

await initEngine({ resourceTypes: ["Observation"] });

for (const set of SETS) {
  Deno.test(`slice: KDS Vitalstatus openEHR -> FHIR vs oracle (${set.name})`, async () => {
    const files = await load(set.base, [set.project, ...MODELS]);
    const { program, diagnostics } = miniCompile(
      files,
      "KDS_Vitalstatus.context",
      "KDS_Vitalstatus",
    );
    assert(program, JSON.stringify(diagnostics));
    const unsupported = [
      ...new Set(
        diagnostics.filter((d) => d.code === "fc-engine-unsupported-rule").map((d) => d.mapping),
      ),
    ];
    console.log(`${set.name}: unsupported rules (reported, not silently dropped):`, unsupported);

    const golden = new URL(`golden/${set.golden}/`, ROOT);
    const dir = [...Deno.readDirSync(golden)].find((e) => e.name.includes("vitalstatus"))!.name;
    const base = new URL(`${dir}/tofhir/`, golden);
    const f1c: number[] = [], f1s: number[] = [];
    for (const e of Deno.readDirSync(base)) {
      const input = JSON.parse(await Deno.readTextFile(new URL(`${e.name}/input.json`, base)));
      const oracle = JSON.parse(
        await Deno.readTextFile(new URL(`${e.name}/oracle-output.json`, base)),
      );
      const compat = diff(
        oracle,
        // the oracle keeps openEHR date-times lexical on to-FHIR even though OPENFHIR_COMPAT says normalised (D08): override
        toFhir(input, program!, {
          idStrategy: "none",
          profile: "openfhir-compat",
          dateTimeNormalisation: "lexical",
        }).bundle,
        {
          profile: "openfhir-compat",
        },
      );
      assertEquals([compat.f1, compat.missing, compat.extra], [1, [], []], e.name);
      // spec profile: the only difference is openFHIR's invented Coding.display (D32)
      const spec = diff(oracle, toFhir(input, program!, { idStrategy: "none" }).bundle);
      assertEquals(spec.extra, [], e.name);
      assertEquals(spec.missing.map((m) => m[0]), [
        "/entry[]/resource/valueCodeableConcept/coding[]/display",
      ], e.name);
      f1c.push(compat.f1);
      f1s.push(spec.f1);
    }
    assertEquals(f1c.length, set.pairs);
    console.log(`${set.name}: F1 openfhir-compat`, f1c, "spec", f1s.map((x) => x.toFixed(3)));
  });
}
