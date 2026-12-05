/**
 * Vertical slice: KDS Vitalstatus openEHR -> FHIR against the openFHIR oracle pairs
 * (fixtures/golden/<set>/<vitalstatus>/tofhir), mappings from fixtures/stage (WP9), semantic diff
 * from packages/bench. compiled with the WP2 compiler against the real OPT.
 */
import { assert, assertEquals } from "@std/assert";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { diff } from "../bench/semdiff.ts";
import { compile } from "@fhirconnect/compile";
import { indexOptXml } from "@fhirconnect/openehr";
import { initEngine, toFhir } from "./mod.ts";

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

interface Ctx {
  id: string;
  context: string;
  resource: string;
  project: string;
  models: string[];
  goldenMatch: string;
  /** opt per set */
  opt: { core: string; lib: string };
  pairs: { core: number; lib: number };
  /** pinned F1 per pair (4 decimals): [openfhir-compat, spec] */
  pin: { core: [number[], number[]]; lib: [number[], number[]] };
}

const OPT_LIB = "lib/projects/org.highmed/KDS/resources/openehr/templates/";
const CONTEXTS: Ctx[] = [
  {
    id: "KDS Vitalstatus",
    context: "KDS_Vitalstatus.context",
    resource: "Observation",
    project: "projects/org.highmed/KDS/vitalstatus",
    models: [
      "model/evaluation/org.openehr/vital_status.v1.yml",
      "model/composition/org.openehr/report.v1.Observation.yml",
      "model/cluster/org.openehr/case_identification.v0.yml",
    ],
    goldenMatch: "vitalstatus",
    opt: {
      core: "core/kds/vitalstatus/KDS_Vitalstatus.opt",
      lib: `${OPT_LIB}KDS_Vitalstatus.opt`,
    },
    pairs: { core: 8, lib: 3 },
    pin: {
      core: [Array(8).fill(1), Array(8).fill(0.9565)],
      lib: [Array(3).fill(1), Array(3).fill(0.9565)],
    },
  },
  {
    id: "KDS Todesursache",
    context: "KDS_death.context",
    resource: "Condition",
    project: "projects/org.highmed/KDS/todesursache",
    models: [
      "model/evaluation/org.openehr/cause_of_death.v1.yml",
      "model/composition/org.openehr/report.v1.Condition.yml",
      "model/cluster/org.openehr/case_identification.v0.yml",
      "model/cluster/org.openehr/problem_qualifier.v2.yml",
    ],
    goldenMatch: "todesursache",
    opt: {
      core: "core/kds/todesursache/KDS_Todesursache.opt",
      lib: `${OPT_LIB}KDS_Todesursache.opt`,
    },
    pairs: { core: 3, lib: 3 },
    pin: {
      core: [[1, 1, 1], [0.9444, 0.9444, 0.9444]],
      lib: [[1, 1, 1], [0.9444, 0.9444, 0.9444]],
    },
  },
];

const r4 = (x: number) => Math.round(x * 10000) / 10000;

await initEngine({ resourceTypes: CONTEXTS.map((c) => c.resource) });
for (const ctx of CONTEXTS) {
  for (const set of ["core", "lib"] as const) {
    Deno.test(`slice: ${ctx.id} openEHR -> FHIR vs oracle (${set})`, async () => {
      const base0 = set === "core" ? "core/kds/core" : "lib";
      const files = await load(base0, [
        ctx.project,
        ...ctx.models.filter((m) => set === "core" || !m.includes("case_identification") || true),
      ]);
      const index = indexOptXml(await Deno.readTextFile(new URL(`stage/${ctx.opt[set]}`, ROOT)));
      const { program, diagnostics } = compile({ files }, ctx.context, index);
      assert(program, JSON.stringify(diagnostics));
      const golden = new URL(`golden/${set}/`, ROOT);
      const dir = [...Deno.readDirSync(golden)].find((e) =>
        e.name.toLowerCase().includes(ctx.goldenMatch)
      )!.name;
      const base = new URL(`${dir}/tofhir/`, golden);
      const seen = new Map<string, number>();
      const f1c: number[] = [], f1s: number[] = [];
      const names = [...Deno.readDirSync(base)].map((e) => e.name).sort();
      for (const name of names) {
        const input = JSON.parse(await Deno.readTextFile(new URL(`${name}/input.json`, base)));
        const oracle = JSON.parse(
          await Deno.readTextFile(new URL(`${name}/oracle-output.json`, base)),
        );
        // the oracle keeps openEHR date-times lexical on to-FHIR although OPENFHIR_COMPAT says normalised (D08, see docs/NOTES.md)
        const compat = diff(
          oracle,
          toFhir(input, program!, {
            idStrategy: "none",
            profile: "openfhir-compat",
            dateTimeNormalisation: "lexical",
            template: index,
          }).bundle,
          { profile: "openfhir-compat" },
        );
        const specRun = toFhir(input, program!, { idStrategy: "none", template: index });
        const spec = diff(oracle, specRun.bundle);
        for (const d of specRun.diagnostics) seen.set(d.code, (seen.get(d.code) ?? 0) + 1);
        f1c.push(r4(compat.f1));
        f1s.push(r4(spec.f1));
        if (Deno.env.get("SLICE_VERBOSE")) {
          console.log(
            ctx.id,
            set,
            name,
            "compat",
            compat.f1,
            JSON.stringify(compat.missing),
            JSON.stringify(compat.extra),
          );
        }
      }
      console.log(
        `${ctx.id} ${set}: diagnostics`,
        Object.fromEntries(seen),
        "F1 compat",
        f1c,
        "spec",
        f1s,
      );
      assertEquals(f1c.length, ctx.pairs[set]);
      assertEquals([f1c, f1s], ctx.pin[set], `${ctx.id} ${set}: pinned F1 changed`);
    });
  }
}
