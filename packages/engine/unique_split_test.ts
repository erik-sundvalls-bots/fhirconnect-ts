import { assertEquals } from "@std/assert";
import { compile } from "@fhirconnect/compile";
import { combos, load } from "../compile/corpus.ts";
import { fhirWithTail, groupByUnique, uniqueKey, valueAt, withArraySlice } from "./unique_split.ts";

Deno.test("valueAt reads FHIR route.coding and openEHR ELEMENT code_string", () => {
  assertEquals(
    valueAt({ route: { coding: [{ code: "20053000", system: "edqm" }] } }, "route"),
    "20053000",
  );
  assertEquals(valueAt({ timing: { event: ["2020-01-01"] } }, "timing.event"), "2020-01-01");
  assertEquals(
    valueAt({
      data: {
        archetype_node_id: "at0003",
        items: [{
          archetype_node_id: "openEHR-EHR-CLUSTER.medication.v2",
          items: [{
            archetype_node_id: "at0132",
            value: { defining_code: { code_string: "A01" }, value: "Aspirin" },
          }],
        }],
      },
    }, "data[at0003]/items[openEHR-EHR-CLUSTER.medication.v2]/items[at0132]"),
    "A01",
  );
});

Deno.test("groupByUnique merges null-compatible keys and splits on conflict", () => {
  const items = [
    { route: "oral", event: undefined },
    { route: undefined, event: undefined },
    { route: "iv", event: "t1" },
    { route: "iv", event: "t1" },
  ];
  const groups = groupByUnique(items, (d) => uniqueKey(d, ["route", "event"]));
  assertEquals(groups.length, 2);
  assertEquals(groups[0].length, 2);
  assertEquals(groups[1].length, 2);
});

Deno.test("fhirWithTail and withArraySlice", () => {
  assertEquals(fhirWithTail("$resource.dosage", "MedicationStatement"), "dosage");
  assertEquals(fhirWithTail("$resource", "MedicationStatement"), undefined);
  const r = withArraySlice({ resourceType: "MedicationStatement", dosage: [1, 2, 3] }, "dosage", [
    2,
  ]);
  assertEquals(r.dosage, [2]);
  assertEquals(
    (r as { resourceType: string }).resourceType,
    "MedicationStatement",
  );
});

Deno.test("compiler marks medication_statement unique/event split as supported", async () => {
  const c = (await combos()).find((x) =>
    x.corpus === "core" && x.contextPath.includes("medikationseintrag")
  )!;
  const l = await load(c);
  const { program, diagnostics } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
  });
  assertEquals(diagnostics.filter((d) => d.severity === "error"), []);
  const sp = program!.splits?.find((x) => x.model.includes("medication_statement"));
  assertEquals(sp?.supported, true);
  assertEquals(sp?.fhirUnique?.[0]?.includes("at0132"), true);
  assertEquals(sp?.openehrCreate, "event");
  assertEquals(sp?.openehrUnique, ["route", "timing.event"]);
  assertEquals(sp?.fhirWith, "$resource.dosage");
});

import { assert } from "@std/assert";
import { initEngine, toOpenEhr } from "./mod.ts";

Deno.test("uniqueSplit group: conflicting dosage routes make two EVENTs (spec)", async () => {
  await initEngine({ resourceTypes: "*" });
  const c = (await combos()).find((x) =>
    x.corpus === "core" && x.contextPath.includes("medikationseintrag")
  )!;
  const l = await load(c);
  const { program } = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
  });
  assert(program);
  const input = {
    resourceType: "Bundle",
    type: "collection",
    entry: [{
      resource: {
        resourceType: "MedicationStatement",
        status: "active",
        medicationCodeableConcept: { text: "x" },
        dosage: [
          { route: { coding: [{ code: "oral", system: "x" }] }, text: "a" },
          { route: { coding: [{ code: "iv", system: "x" }] }, text: "b" },
        ],
      },
    }],
  };
  const group = toOpenEhr(input, program, l.index, { profile: "spec" });
  const ignore = toOpenEhr(input, program, l.index, { profile: "openfhir-compat" });
  const events = (c: unknown) => {
    const walk = (x: unknown): number => {
      if (!x || typeof x !== "object") return 0;
      if (Array.isArray(x)) return x.reduce((n: number, y) => n + walk(y), 0);
      const o = x as Record<string, unknown>;
      if (Array.isArray(o.events)) return o.events.length;
      return Object.values(o).reduce((n: number, y) => n + walk(y), 0);
    };
    return walk(c);
  };
  assertEquals(events(group.canonicalJson), 2);
  assertEquals(events(ignore.canonicalJson), 1);
});
