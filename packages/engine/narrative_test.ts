/**
 * Regression tests for generateNarrative correctness (D100–D104): per-section EPS narratives,
 * DeviceUseStatement deviceName, empty omit+warn, and XML 1.0 control-character stripping.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createFhirconnectAdapter } from "../bench/adapters/fhirconnect.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";
import { escapeNarrativeText, generateNarrative } from "./mappingcodes/narrative.ts";
import type { MappingCodeToFhirCtx } from "./mappingcodes.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);

function compositionOf(bundle: unknown): Record<string, unknown> | undefined {
  const entries = (bundle as { entry?: { resource?: Record<string, unknown> }[] })?.entry ?? [];
  return entries.find((e) => e.resource?.resourceType === "Composition")?.resource;
}

Deno.test("D100: EPS patient summary writes a distinct narrative per section (compat)", async () => {
  const j = jobs.find((x) => x.direction === "tofhir" && x.id.includes("eps_patient_summary"));
  assert(j, "EPS patient summary tofhir job missing");
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j!);
  assert(r.output, r.error);
  const comp = compositionOf(r.output);
  assert(comp, "Composition missing");
  const sections = (comp.section as Record<string, unknown>[]) ?? [];
  assertEquals(sections.length, 4);
  const titles = sections.map((s) => {
    const div = (s.text as { div?: string } | undefined)?.div ?? "";
    return /<h5>(.*?)<\/h5>/.exec(div)?.[1] ?? "";
  });
  assertEquals(titles, [
    "Allergies and Intolerances",
    "Problem List",
    "Medical Devices",
    "Procedures",
  ]);
  // Procedures must not overwrite Allergies (previous bug: every narrative hit section[0]).
  assert(
    !(sections[0].text as { div?: string }).div?.includes("Appendectomy"),
    "Allergies narrative must not contain the Procedures table",
  );
  assert(
    (sections[3].text as { div?: string }).div?.includes("Appendectomy"),
    "Procedures section must keep its own narrative",
  );
});

Deno.test("D101/D102: EPS devices narrative has one DeviceUseStatement row with deviceName", async () => {
  const j = jobs.find((x) => x.direction === "tofhir" && x.id.includes("eps_patient_summary"))!;
  const r = await createFhirconnectAdapter({ profile: "openfhir-compat", root }).run(j);
  assert(r.output, r.error);
  const comp = compositionOf(r.output)!;
  const devices = ((comp.section as Record<string, unknown>[]) ?? []).find((s) =>
    String(s.title ?? "").toLowerCase().includes("device")
  );
  assert(devices, "Medical Devices section missing");
  const div = (devices.text as { div?: string }).div ?? "";
  assert(div.includes("Ceramic hip implant"), `expected deviceName in narrative, got: ${div}`);
  // Profile-scan fallback previously produced 4 Device rows; section-scoped refs → 1.
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(div)?.[1] ?? "";
  const rows = body.match(/<tr>/g)?.length ?? 0;
  assertEquals(rows, 1, `expected one device table body row, got ${rows}`);
  assert(!div.includes("focal device name") && !div.includes("used device name"));
});

Deno.test("D103: empty narrative under narrativeFailure=error writes nothing and warns", () => {
  const diagnostics: MappingCodeToFhirCtx["diagnostics"] = [];
  let wrote: unknown;
  const ctx: MappingCodeToFhirCtx = {
    rule: {
      id: "n",
      name: "narrativeText",
      mappingCode: "generateNarrative(entry, allergies)",
      origin: { file: "t.yml", yamlPath: "/mappings/0" },
      openehrPath: "/",
      fhirPath: "Composition.section.text",
    },
    composition: {},
    template: {} as MappingCodeToFhirCtx["template"],
    nodes: [],
    select: () => [],
    write: (_fp, value) => {
      wrote = value;
    },
    currentResource: () => ({ entry: [] }),
    bundleEntries: () => [],
    narrativeStyle: "minimal",
    narrativeFailure: "error",
    emptyNarrative: "omit",
    narrativeEntryScope: "section",
    diagnostics,
  };
  assertEquals(generateNarrative.toFhir!(ctx), true);
  assertEquals(wrote, undefined);
  assertEquals(diagnostics.length, 1);
  assertEquals(diagnostics[0].severity, "warning");
  assertEquals(diagnostics[0].code, "fc-engine-narrative");
});

Deno.test("D104: narrative escaper strips XML 1.0 illegal control characters", () => {
  const raw = `ok\u0001bad`;
  assertEquals(escapeNarrativeText(raw), "okbad");
  assertEquals(escapeNarrativeText(raw, "keep"), "ok\u0001bad");
  assertEquals(escapeNarrativeText(`a&b<c>"`), "a&amp;b&lt;c&gt;&quot;");
});
