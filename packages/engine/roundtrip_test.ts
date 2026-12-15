/**
 * Tests for `@fhirconnect/engine/roundtrip` (#76):
 * - Exact score parity of `semanticDiff` against `bench/semdiff.py` (golden pairs + edge cases)
 * - `orderedArrays` and custom `ignoreKeys`
 * - `validateRoundTrip` in both `"from-openehr"` (canonical + FLAT) and `"from-fhir"` (single resource + Bundle)
 * - Classification of `"exact"`, `"expected-unidirectional"`, `"unmapped-input"`,
 *   `"known-divergence"` (`D08`, `D34`, `D40`, `D73`, `D74`, `D147`, `D150`), and
 *   `"unexpected-loss"` (with #74 `ruleId` trace attribution)
 * - Browser-safety verification (zero `Deno.` / `node:` imports in `roundtrip.ts`)
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { compile, type CompiledProgram } from "@fhirconnect/compile";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { flatToCanonical, indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { initEngine, rulesForOutputPointer } from "@fhirconnect/engine";
import {
  DEFAULT_IGNORE_KEYS,
  type RoundTripReport,
  semanticDiff,
  validateRoundTrip,
} from "@fhirconnect/engine/roundtrip";
import * as roundtripDirect from "./roundtrip.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";
import { combos, load } from "../compile/corpus.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
const allCombos = await combos();

await initEngine({
  resourceTypes: [
    "Bundle",
    "Composition",
    "Observation",
    "Condition",
    "Patient",
    "Practitioner",
    "MedicationStatement",
  ],
});

const bpCombo = allCombos.find((x) => x.contextPath.includes("simple-blood-pressure"))!;
const bpLoaded = await load(bpCombo);
const BP_ARCH = "openEHR-EHR-OBSERVATION.blood_pressure.v2";

function buildProg(
  files: Record<string, string>,
  contextName: string,
  index: OpenEhrTemplateIndex,
): CompiledProgram {
  const parsed: MappingFile[] = [];
  for (const [k, v] of Object.entries(files)) {
    const res = parseMappingFile(k, v);
    assert(res.file, `parse failed for ${k}: ${JSON.stringify(res.diagnostics)}`);
    parsed.push(res.file);
  }
  const c = compile({ files: parsed }, contextName, index, { resolution: "first-wins" });
  assert(c.program, `compile failed: ${JSON.stringify(c.diagnostics)}`);
  return c.program;
}

const bpCtxYaml = (name = "rt-bp-ctx") =>
  `grammar: FHIRConnect/v1.0.0
type: context
metadata:
  name: ${name}
  version: 1.0.0
spec:
  system: FHIR
  version: R4
context:
  template:
    id: ${bpLoaded.index.templateId}
  archetypes:
    - BpModel
  start: BpModel
`;

const bpModelYaml = (mappingsBody: string) =>
  `grammar: FHIRConnect/v1.0.0
type: model
metadata:
  name: BpModel
  version: 1.0.0
spec:
  system: FHIR
  version: R4
  openEhrConfig:
    archetype: ${BP_ARCH}
  fhirConfig:
    structureDefinition: http://hl7.org/fhir/StructureDefinition/Observation
mappings:
${mappingsBody}`;

function bpComp(
  items: unknown[],
  extra: {
    time?: string;
    composer?: Record<string, unknown>;
    participations?: unknown[];
    links?: unknown[];
  } = {},
): Record<string, unknown> {
  return {
    _type: "COMPOSITION",
    name: { _type: "DV_TEXT", value: "Blood Pressure" },
    archetype_details: {
      _type: "ARCHETYPED",
      archetype_id: { _type: "ARCHETYPE_ID", value: "openEHR-EHR-COMPOSITION.blood_pressure.v0" },
      template_id: { _type: "TEMPLATE_ID", value: bpLoaded.index.templateId },
      rm_version: "1.0.4",
    },
    archetype_node_id: "openEHR-EHR-COMPOSITION.blood_pressure.v0",
    language: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_639-1" },
      code_string: "en",
    },
    territory: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_3166-1" },
      code_string: "SE",
    },
    category: {
      _type: "DV_CODED_TEXT",
      value: "event",
      defining_code: {
        _type: "CODE_PHRASE",
        terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
        code_string: "433",
      },
    },
    composer: extra.composer ?? { _type: "PARTY_IDENTIFIED", name: "fhirconnect-ts" },
    ...(extra.participations
      ? {
        context: {
          _type: "EVENT_CONTEXT",
          start_time: { _type: "DV_DATE_TIME", value: extra.time ?? "2024-06-15T10:00:00Z" },
          setting: {
            _type: "DV_CODED_TEXT",
            value: "other care",
            defining_code: {
              _type: "CODE_PHRASE",
              terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
              code_string: "238",
            },
          },
          participations: extra.participations,
        },
      }
      : {}),
    ...(extra.links ? { links: extra.links } : {}),
    content: [
      {
        _type: "OBSERVATION",
        archetype_node_id: BP_ARCH,
        name: { _type: "DV_TEXT", value: "Blood pressure" },
        archetype_details: {
          _type: "ARCHETYPED",
          archetype_id: { _type: "ARCHETYPE_ID", value: BP_ARCH },
          rm_version: "1.0.4",
        },
        language: {
          _type: "CODE_PHRASE",
          terminology_id: { _type: "TERMINOLOGY_ID", value: "ISO_639-1" },
          code_string: "en",
        },
        encoding: {
          _type: "CODE_PHRASE",
          terminology_id: { _type: "TERMINOLOGY_ID", value: "IANA_character-sets" },
          code_string: "UTF-8",
        },
        subject: { _type: "PARTY_SELF" },
        data: {
          _type: "HISTORY",
          archetype_node_id: "at0001",
          name: { _type: "DV_TEXT", value: "History" },
          origin: { _type: "DV_DATE_TIME", value: extra.time ?? "2024-06-15T10:00:00Z" },
          events: [
            {
              _type: "POINT_EVENT",
              archetype_node_id: "at0006",
              name: { _type: "DV_TEXT", value: "Any event" },
              time: { _type: "DV_DATE_TIME", value: extra.time ?? "2024-06-15T10:00:00Z" },
              data: {
                _type: "ITEM_TREE",
                archetype_node_id: "at0003",
                name: { _type: "DV_TEXT", value: "blood pressure" },
                items,
              },
            },
          ],
        },
      },
    ],
  };
}

function assertSummaryReconciles(report: RoundTripReport): void {
  const missSum = report.missing.reduce((a, d) => a + d.count, 0);
  const extraSum = report.extra.reduce((a, d) => a + d.count, 0);
  assertEquals(
    missSum,
    report.expectedLeaves - report.common,
    "missing sum must equal expected - common",
  );
  assertEquals(
    extraSum,
    report.actualLeaves - report.common,
    "extra sum must equal actual - common",
  );
  assertEquals(report.summary.counts.exact, report.common);
  const mTotal = report.summary.missing["expected-unidirectional"] +
    report.summary.missing["unmapped-input"] +
    report.summary.missing["known-divergence"] +
    report.summary.missing["unexpected-loss"];
  const eTotal = report.summary.extra["expected-unidirectional"] +
    report.summary.extra["unmapped-input"] +
    report.summary.extra["known-divergence"] +
    report.summary.extra["unexpected-loss"];
  assertEquals(mTotal, missSum);
  assertEquals(eTotal, extraSum);
}

async function runPythonSemdiff(
  expected: unknown,
  actual: unknown,
  opts: { ordered?: boolean; ignore?: string[] } = {},
): Promise<{
  expected_leaves: number;
  actual_leaves: number;
  common: number;
  recall: number;
  precision: number;
  f1: number;
}> {
  const tmpDir = await Deno.makeTempDir();
  try {
    const expPath = join(tmpDir, "exp.json");
    const actPath = join(tmpDir, "act.json");
    await Deno.writeTextFile(expPath, JSON.stringify(expected));
    await Deno.writeTextFile(actPath, JSON.stringify(actual));
    const args = ["bench/semdiff.py", expPath, actPath];
    if (opts.ordered) args.push("--ordered");
    if (opts.ignore?.length) args.push("--ignore", opts.ignore.join(","));
    const out = await new Deno.Command("python3", {
      args,
      cwd: root,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      out.success,
      true,
      `python3 bench/semdiff.py failed: ${new TextDecoder().decode(out.stderr)}`,
    );
    return JSON.parse(new TextDecoder().decode(out.stdout));
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
}

Deno.test("subpath export @fhirconnect/engine/roundtrip and browser-safety invariants", async () => {
  assertEquals(semanticDiff, roundtripDirect.semanticDiff);
  assertEquals(validateRoundTrip, roundtripDirect.validateRoundTrip);
  assertEquals(DEFAULT_IGNORE_KEYS, roundtripDirect.DEFAULT_IGNORE_KEYS);

  const src = await Deno.readTextFile(new URL("./roundtrip.ts", import.meta.url));
  assertEquals(/\bDeno\./.test(src), false, "roundtrip.ts must not reference Deno.*");
  assertEquals(/["']node:/.test(src), false, "roundtrip.ts must not import node:*");

  const modSrc = await Deno.readTextFile(new URL("./mod.ts", import.meta.url));
  assertEquals(modSrc.includes("roundtrip"), false, "mod.ts must not import roundtrip.ts");
});

Deno.test("semanticDiff achieves exact parity with bench/semdiff.py across golden pairs, orderedArrays, and ignoreKeys", async () => {
  // Representative golden pairs across openEHR canonical outputs and FHIR Bundles
  const pairs: Array<{ label: string; expPath: string; actPath: string }> = [
    {
      label: "KDS_diagnose toopenehr 000 vs 001",
      expPath:
        "fixtures/golden/core/s_kds_core_projects_org_highmed_KDS_diagnose_KDS_diagnose_context_yaml/toopenehr/000/oracle-output.json",
      actPath:
        "fixtures/golden/core/s_kds_core_projects_org_highmed_KDS_diagnose_KDS_diagnose_context_yaml/toopenehr/001/oracle-output.json",
    },
    {
      label: "KDS_Vitalstatus tofhir 000 vs 001",
      expPath:
        "fixtures/golden/core/ds_core_projects_org_highmed_KDS_vitalstatus_KDS_Vitalstatus_context_y/tofhir/000/oracle-output.json",
      actPath:
        "fixtures/golden/core/ds_core_projects_org_highmed_KDS_vitalstatus_KDS_Vitalstatus_context_y/tofhir/001/oracle-output.json",
    },
    {
      label: "KDS_medikationseintrag toopenehr 000 vs 001",
      expPath:
        "fixtures/golden/core/ds_core_projects_org_highmed_KDS_medikationseintrag_KDS_medikationsein/toopenehr/000/oracle-output.json",
      actPath:
        "fixtures/golden/core/ds_core_projects_org_highmed_KDS_medikationseintrag_KDS_medikationsein/toopenehr/001/oracle-output.json",
    },
    {
      label: "KDS_person tofhir 002 vs 003",
      expPath:
        "fixtures/golden/core/resources_kds_core_projects_org_highmed_KDS_person_person_context_yaml/tofhir/002/oracle-output.json",
      actPath:
        "fixtures/golden/core/resources_kds_core_projects_org_highmed_KDS_person_person_context_yaml/tofhir/003/oracle-output.json",
    },
    {
      label: "KDS_diagnose toopenehr input FHIR Bundles 000 vs 001",
      expPath:
        "fixtures/golden/core/s_kds_core_projects_org_highmed_KDS_diagnose_KDS_diagnose_context_yaml/toopenehr/000/input.json",
      actPath:
        "fixtures/golden/core/s_kds_core_projects_org_highmed_KDS_diagnose_KDS_diagnose_context_yaml/toopenehr/001/input.json",
    },
    {
      label: "identical golden self-diff",
      expPath:
        "fixtures/golden/core/nfhir_core_src_test_resources_news2_NEWS2_Context_Mapping_context_yaml/toopenehr/000/oracle-output.json",
      actPath:
        "fixtures/golden/core/nfhir_core_src_test_resources_news2_NEWS2_Context_Mapping_context_yaml/toopenehr/000/oracle-output.json",
    },
  ];

  for (const pair of pairs) {
    const exp = JSON.parse(await Deno.readTextFile(join(root, pair.expPath)));
    const act = JSON.parse(await Deno.readTextFile(join(root, pair.actPath)));

    const pyUnordered = await runPythonSemdiff(exp, act);
    const tsUnordered = semanticDiff(exp, act);
    assertEquals(tsUnordered.expectedLeaves, pyUnordered.expected_leaves, `${pair.label} ne`);
    assertEquals(tsUnordered.actualLeaves, pyUnordered.actual_leaves, `${pair.label} na`);
    assertEquals(tsUnordered.common, pyUnordered.common, `${pair.label} common`);
    assertEquals(tsUnordered.recall, pyUnordered.recall, `${pair.label} recall`);
    assertEquals(tsUnordered.precision, pyUnordered.precision, `${pair.label} precision`);
    assertEquals(tsUnordered.f1, pyUnordered.f1, `${pair.label} f1`);

    const pyOrdered = await runPythonSemdiff(exp, act, { ordered: true });
    const tsOrdered = semanticDiff(exp, act, { orderedArrays: true });
    assertEquals(tsOrdered.expectedLeaves, pyOrdered.expected_leaves, `${pair.label} ordered ne`);
    assertEquals(tsOrdered.actualLeaves, pyOrdered.actual_leaves, `${pair.label} ordered na`);
    assertEquals(tsOrdered.common, pyOrdered.common, `${pair.label} ordered common`);
    assertEquals(tsOrdered.recall, pyOrdered.recall, `${pair.label} ordered recall`);
    assertEquals(tsOrdered.precision, pyOrdered.precision, `${pair.label} ordered precision`);
    assertEquals(tsOrdered.f1, pyOrdered.f1, `${pair.label} ordered f1`);
  }

  // Verify custom ignoreKeys & Python round-half-to-even edge cases vs bench/semdiff.py
  const edgeExp = {
    id: "exp-id",
    custom: "drop-me",
    items: Array.from({ length: 32 }, (_, i) => ({ val: i === 0 ? 1.0 : i + 0.5 })),
    _given: [null, { extension: [{ url: "http://example.org", valueString: "x" }] }],
    uuidRef: "urn:uuid:550E8400-E29B-41D4-A716-446655440000",
  };
  const edgeAct = {
    id: "act-id",
    items: [{ val: 1 }, ...Array.from({ length: 31 }, (_, i) => ({ val: 900 + i }))],
    _given: [null, { extension: [{ url: "http://example.org", valueString: "x" }] }],
    uuidRef: "urn:uuid:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  };
  const pyEdge = await runPythonSemdiff(edgeExp, edgeAct, { ignore: ["custom"] });
  const tsEdge = semanticDiff(edgeExp, edgeAct, {
    ignoreKeys: new Set([...DEFAULT_IGNORE_KEYS, "custom"]),
  });
  assertEquals(tsEdge.expectedLeaves, pyEdge.expected_leaves);
  assertEquals(tsEdge.actualLeaves, pyEdge.actual_leaves);
  assertEquals(tsEdge.common, pyEdge.common);
  assertEquals(tsEdge.recall, pyEdge.recall);
  assertEquals(tsEdge.precision, pyEdge.precision);
  assertEquals(tsEdge.f1, pyEdge.f1);

  // Verify exact Python banker's rounding (1/32 = 0.03125 -> 0.0312)
  const pyBanker = await runPythonSemdiff(
    { arr: Array.from({ length: 32 }, (_, i) => i) },
    { arr: [0, ...Array.from({ length: 31 }, (_, i) => 100 + i)] },
  );
  const tsBanker = semanticDiff(
    { arr: Array.from({ length: 32 }, (_, i) => i) },
    { arr: [0, ...Array.from({ length: 31 }, (_, i) => 100 + i)] },
  );
  assertEquals(pyBanker.recall, 0.0312);
  assertEquals(tsBanker.recall, 0.0312);
  assertEquals(tsBanker.f1, pyBanker.f1);

  // Verify orderedArrays: true detects permutation while default unordered scores f1 === 1
  assertEquals(semanticDiff({ a: [1, 2, 3] }, { a: [3, 1, 2] }).f1, 1);
  assert(semanticDiff({ a: [1, 2, 3] }, { a: [3, 1, 2] }, { orderedArrays: true }).f1 < 1);

  // Verify no 50-item truncation on missing/extra
  const manyMissing = semanticDiff(
    { arr: Array.from({ length: 75 }, (_, i) => `k-${i}`) },
    { arr: [] },
  );
  assertEquals(manyMissing.missing.length, 75);
});

Deno.test("validateRoundTrip exact round-trip (f1 === 1) in both from-openehr (canonical + FLAT) and from-fhir (single + Bundle)", () => {
  const prog = buildProg(
    {
      "ctx.yml": bpCtxYaml(),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"
  - name: status
    with:
      fhir: "$resource.status"
      openehr: "$archetype/protocol[at0011]/items[at1035]"`),
    },
    "rt-bp-ctx",
    bpLoaded.index,
  );

  // 1. from-openehr canonical JSON exact
  const oeInput = bpComp([
    {
      _type: "ELEMENT",
      archetype_node_id: "at0004",
      name: { _type: "DV_TEXT", value: "Systolic" },
      value: {
        _type: "DV_QUANTITY",
        magnitude: 120,
        units: "mm[Hg]",
        units_system: "http://unitsofmeasure.org",
      },
    },
  ]);
  const rOe = validateRoundTrip(oeInput, "from-openehr", prog, bpLoaded.index, {
    profile: "spec",
  });
  assertEquals(rOe.f1, 1);
  assertEquals(rOe.missing, []);
  assertEquals(rOe.extra, []);
  assertEquals(rOe.summary.classification, "exact");
  assertEquals(rOe.summary.isExact, true);
  assertEquals(rOe.summary.counts.exact, rOe.expectedLeaves);
  assertSummaryReconciles(rOe);

  // 2. from-openehr FLAT input exact (with compositionDefaults matching FLAT)
  const flatProg = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-bp-flat"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"
  - name: ctxStart
    with:
      fhir: "$resource.issued"
      openehr: "$composition/context/start_time"`),
    },
    "rt-bp-flat",
    bpLoaded.index,
  );
  const flatInput = {
    "blood_pressure/category|code": "433",
    "blood_pressure/category|value": "event",
    "blood_pressure/category|terminology": "openehr",
    "blood_pressure/language|code": "en",
    "blood_pressure/language|terminology": "ISO_639-1",
    "blood_pressure/territory|code": "SE",
    "blood_pressure/territory|terminology": "ISO_3166-1",
    "blood_pressure/composer|name": "fhirconnect-ts",
    "blood_pressure/context/start_time": "2024-06-15T10:00:00Z",
    "blood_pressure/blood_pressure/language|code": "en",
    "blood_pressure/blood_pressure/language|terminology": "ISO_639-1",
    "blood_pressure/blood_pressure/encoding|code": "UTF-8",
    "blood_pressure/blood_pressure/encoding|terminology": "IANA_character-sets",
    "blood_pressure/blood_pressure/any_event:0/time": "2024-06-15T10:00:00Z",
    "blood_pressure/blood_pressure/any_event:0/systolic|magnitude": 120,
    "blood_pressure/blood_pressure/any_event:0/systolic|unit": "mm[Hg]",
  };
  const rFlat = validateRoundTrip(flatInput, "from-openehr", flatProg, bpLoaded.index, {
    profile: "spec",
    flatDialect: "ehrbase",
    quantityUnitsSystem: "omit",
    compositionDefaults: {
      setting: { code: "238", value: "other care" },
    },
  });
  // Verify flatToCanonical baseline was used (expected matches canonical form)
  const expectedFromFlat = flatToCanonical(flatInput, bpLoaded.index, { dialect: "ehrbase" });
  assertEquals(rFlat.expected, expectedFromFlat);
  // All clinical and context leaves match; only RM envelope rm_version (1.1.0 vs 1.0.4) differs
  assert(rFlat.f1 > 0.9, `expected high f1 on FLAT roundtrip, got ${rFlat.f1}`);
  assert(
    rFlat.missing.every((d) => d.pointer.endsWith("/rm_version")),
    `unexpected missing leaves in FLAT roundtrip: ${JSON.stringify(rFlat.missing)}`,
  );
  assert(
    rFlat.extra.every((d) => d.pointer.endsWith("/rm_version")),
    `unexpected extra leaves in FLAT roundtrip: ${JSON.stringify(rFlat.extra)}`,
  );
  assertSummaryReconciles(rFlat);

  // 3. from-fhir single Observation exact
  const fhirSingle = {
    resourceType: "Observation",
    effectiveDateTime: "2024-06-15T10:00:00Z",
    valueQuantity: {
      value: 120,
      unit: "mm[Hg]",
      system: "http://unitsofmeasure.org",
      code: "mm[Hg]",
    },
  };
  const rFhirSingle = validateRoundTrip(fhirSingle, "from-fhir", flatProg, bpLoaded.index, {
    profile: "spec",
  });
  assertEquals(rFhirSingle.f1, 1);
  assertEquals(rFhirSingle.missing, []);
  assertEquals(rFhirSingle.extra, []);
  assertEquals(rFhirSingle.summary.classification, "exact");
  assertSummaryReconciles(rFhirSingle);

  // 4. from-fhir Bundle exact
  const fhirBundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [{ resource: fhirSingle }],
  };
  const rFhirBundle = validateRoundTrip(fhirBundle, "from-fhir", flatProg, bpLoaded.index, {
    profile: "spec",
  });
  assertEquals(rFhirBundle.f1, 1);
  assertEquals(rFhirBundle.missing, []);
  assertEquals(rFhirBundle.extra, []);
  assertEquals(rFhirBundle.summary.classification, "exact");
  assertSummaryReconciles(rFhirBundle);
});

Deno.test("validateRoundTrip classifies expected-unidirectional and unmapped-input in both directions", () => {
  const prog = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-dir-unmapped"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"
  - name: diastolicOneWayToFhir
    unidirectional: "openehr->fhir"
    with:
      fhir: "$resource.note.text"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0033]"
  - name: interpOneWayToOpenEhr
    unidirectional: "fhir->openehr"
    with:
      fhir: "$resource.interpretation"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at1005]"
  - name: statusConstFhirOnly
    with:
      fhir: "$resource.status"
      openehr: "$archetype"
      type: NONE
    manual:
      - name: finalStatus
        fhir:
          - path: ""
            value: "final"`),
    },
    "rt-dir-unmapped",
    bpLoaded.index,
  );

  // from-openehr: at0033 (openehr->fhir only -> expected-unidirectional),
  // at0005 (no rule -> unmapped-input)
  const oeIn = bpComp([
    {
      _type: "ELEMENT",
      archetype_node_id: "at0004",
      name: { _type: "DV_TEXT", value: "Systolic" },
      value: {
        _type: "DV_QUANTITY",
        magnitude: 120,
        units: "mm[Hg]",
        units_system: "http://unitsofmeasure.org",
      },
    },
    {
      _type: "ELEMENT",
      archetype_node_id: "at0033",
      name: { _type: "DV_TEXT", value: "Comment" },
      value: { _type: "DV_TEXT", value: "one-way comment" },
    },
    {
      _type: "ELEMENT",
      archetype_node_id: "at0005",
      name: { _type: "DV_TEXT", value: "Diastolic" },
      value: {
        _type: "DV_QUANTITY",
        magnitude: 80,
        units: "mm[Hg]",
        units_system: "http://unitsofmeasure.org",
      },
    },
  ]);

  const rOe = validateRoundTrip(oeIn, "from-openehr", prog, bpLoaded.index, { profile: "spec" });
  assertSummaryReconciles(rOe);
  const uniOe = rOe.missing.filter((d) => d.value === "one-way comment");
  assertEquals(uniOe.length, 1);
  assertEquals(uniOe[0].classification, "expected-unidirectional");
  assert(uniOe[0].ruleId?.includes("BpModel"), `expected ruleId, got ${uniOe[0].ruleId}`);

  const unmappedOe = rOe.missing.filter((d) => d.value === 80);
  assertEquals(unmappedOe.length, 1);
  assertEquals(unmappedOe[0].classification, "unmapped-input");

  // from-fhir: interpretation.coding (fhir->openehr only -> missing expected-unidirectional),
  // status = "final" (manual fhir-only -> extra expected-unidirectional),
  // method.coding (no rule -> missing unmapped-input)
  const fhirIn = {
    resourceType: "Observation",
    effectiveDateTime: "2024-06-15T10:00:00Z",
    valueQuantity: {
      value: 120,
      unit: "mm[Hg]",
      system: "http://unitsofmeasure.org",
      code: "mm[Hg]",
    },
    interpretation: [{
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
        code: "H",
        display: "High",
      }],
    }],
    method: {
      coding: [{
        system: "http://snomed.info/sct",
        code: "37931006",
        display: "Auscultation",
      }],
    },
  };
  const rFhir = validateRoundTrip(fhirIn, "from-fhir", prog, bpLoaded.index, { profile: "spec" });
  assertSummaryReconciles(rFhir);

  const uniFhirMiss = rFhir.missing.filter((d) => d.pointer.includes("interpretation"));
  assert(
    uniFhirMiss.length >= 1,
    `expected interpretation missing, got ${JSON.stringify(rFhir.missing)}`,
  );
  for (const d of uniFhirMiss) {
    assertEquals(d.classification, "expected-unidirectional");
    assert(d.ruleId);
  }

  const uniFhirExtra = rFhir.extra.filter((d) => d.pointer === "/status");
  assertEquals(uniFhirExtra.length, 1);
  assertEquals(uniFhirExtra[0].classification, "expected-unidirectional");
  assert(uniFhirExtra[0].ruleId);

  const unmappedFhir = rFhir.missing.filter((d) => d.pointer.includes("method"));
  assert(unmappedFhir.length >= 1);
  for (const d of unmappedFhir) {
    assertEquals(d.classification, "unmapped-input");
  }
});

Deno.test("validateRoundTrip classifies known-divergence D08, D34, D40, D73, D74, D147, D150 with exact divergenceId", () => {
  // 1. D08 (dateTimeNormalisation: "normalised") in both directions
  const dtProg = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-d08"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"`),
    },
    "rt-d08",
    bpLoaded.index,
  );
  const d08Oe = validateRoundTrip(
    bpComp(
      [
        {
          _type: "ELEMENT",
          archetype_node_id: "at0004",
          name: { _type: "DV_TEXT", value: "Systolic" },
          value: {
            _type: "DV_QUANTITY",
            magnitude: 120,
            units: "mm[Hg]",
            units_system: "http://unitsofmeasure.org",
          },
        },
      ],
      { time: "2024-06-15T14:30:00+02:00" },
    ),
    "from-openehr",
    dtProg,
    bpLoaded.index,
    { profile: "spec", dateTimeNormalisation: { toFhir: "normalised", toOpenEhr: "lexical" } },
  );
  assertSummaryReconciles(d08Oe);
  assert(
    d08Oe.missing.some((d) => d.classification === "known-divergence" && d.divergenceId === "D08"),
  );
  assert(
    d08Oe.extra.some((d) => d.classification === "known-divergence" && d.divergenceId === "D08"),
  );

  const d08Fhir = validateRoundTrip(
    {
      resourceType: "Observation",
      effectiveDateTime: "2024-06-15T14:30:00+02:00",
      valueQuantity: {
        value: 120,
        unit: "mm[Hg]",
        system: "http://unitsofmeasure.org",
        code: "mm[Hg]",
      },
    },
    "from-fhir",
    dtProg,
    bpLoaded.index,
    { profile: "spec", dateTimeNormalisation: "normalised" },
  );
  assertSummaryReconciles(d08Fhir);
  assert(
    d08Fhir.missing.some((d) =>
      d.classification === "known-divergence" && d.divergenceId === "D08"
    ),
  );
  assert(
    d08Fhir.extra.some((d) => d.classification === "known-divergence" && d.divergenceId === "D08"),
  );

  // 2. D34 (definingCodePreferredTerm: "omit") on DV_CODED_TEXT (at0008 Position)
  const d34Prog = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-d34"),
      "m.yml": bpModelYaml(`  - name: position
    with:
      fhir: "$resource.bodySite"
      openehr: "$archetype/data[at0001]/events[at0006]/state[at0007]/items[at0008]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"`),
    },
    "rt-d34",
    bpLoaded.index,
  );
  const d34Input: Record<string, unknown> = bpComp([]);
  const obsNode = (d34Input.content as Record<string, unknown>[])[0];
  const evNode = ((obsNode.data as Record<string, unknown>).events as Record<string, unknown>[])[0];
  evNode.state = {
    _type: "ITEM_TREE",
    archetype_node_id: "at0007",
    name: { _type: "DV_TEXT", value: "state structure" },
    items: [
      {
        _type: "ELEMENT",
        archetype_node_id: "at0008",
        name: { _type: "DV_TEXT", value: "Position" },
        value: {
          _type: "DV_CODED_TEXT",
          value: "Standing",
          defining_code: {
            _type: "CODE_PHRASE",
            terminology_id: { _type: "TERMINOLOGY_ID", value: "http://snomed.info/sct" },
            code_string: "10904000",
            preferred_term: "Orthostatic body position",
          },
        },
      },
    ],
  };
  const d34Res = validateRoundTrip(d34Input, "from-openehr", d34Prog, bpLoaded.index, {
    profile: "spec",
    definingCodePreferredTerm: "omit",
  });
  assertSummaryReconciles(d34Res);
  const d34Delta = d34Res.missing.find((d) => d.pointer.endsWith("/defining_code/preferred_term"));
  assert(d34Delta, `expected preferred_term missing delta, got ${JSON.stringify(d34Res.missing)}`);
  assertEquals(d34Delta.classification, "known-divergence");
  assertEquals(d34Delta.divergenceId, "D34");
  assert(d34Delta.ruleId);

  // 3. D40 (referenceParty: "externalRef") in from-fhir
  const d40Prog = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-d40"),
      "m.yml": bpModelYaml(`  - name: performer
    with:
      fhir: "$resource.performer"
      openehr: "$composition/composer"
  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"`),
    },
    "rt-d40",
    bpLoaded.index,
  );
  const d40Res = validateRoundTrip(
    {
      resourceType: "Observation",
      performer: [{ reference: "Practitioner/p-123", display: "Dr. Alice" }],
      valueQuantity: {
        value: 120,
        unit: "mm[Hg]",
        system: "http://unitsofmeasure.org",
        code: "mm[Hg]",
      },
    },
    "from-fhir",
    d40Prog,
    bpLoaded.index,
    { profile: "spec", referenceParty: "externalRef" },
  );
  assertSummaryReconciles(d40Res);
  const d40Miss = d40Res.missing.filter((d) => d.pointer.includes("performer"));
  assert(d40Miss.length >= 2, `expected performer missing deltas, got ${JSON.stringify(d40Miss)}`);
  for (const d of d40Miss) {
    assertEquals(d.classification, "known-divergence");
    assertEquals(d.divergenceId, "D40");
    assert(d.ruleId);
  }

  // 4. D73 (identifierIssuer: "lossy"), D74 (quantityUnitsSystem: "omit"),
  //    D147 (quantityUnitsDisplayName: "omit"), D150 (quantityPrecision: "omit")
  const qtyIdProg = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-qty-id"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: obsId
    with:
      fhir: "$resource.identifier"
      openehr: "$composition/context/participations/performer/identifiers"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"`),
    },
    "rt-qty-id",
    bpLoaded.index,
  );
  const dQtyRes = validateRoundTrip(
    bpComp([
      {
        _type: "ELEMENT",
        archetype_node_id: "at0004",
        name: { _type: "DV_TEXT", value: "Systolic" },
        value: {
          _type: "DV_QUANTITY",
          magnitude: 120.5,
          precision: 1,
          units: "mm[Hg]",
          units_display_name: "mmHg",
          units_system: "http://unitsofmeasure.org",
        },
      },
    ]),
    "from-openehr",
    qtyIdProg,
    bpLoaded.index,
    {
      profile: "spec",
      quantityUnitsSystem: "omit",
      quantityUnitsDisplayName: "omit",
      quantityPrecision: "omit",
    },
  );
  assertSummaryReconciles(dQtyRes);
  assertEquals(
    dQtyRes.missing.find((d) => d.pointer.endsWith("/units_system"))?.divergenceId,
    "D74",
  );
  assertEquals(
    dQtyRes.missing.find((d) => d.pointer.endsWith("/units_display_name"))?.divergenceId,
    "D147",
  );
  assertEquals(
    dQtyRes.missing.find((d) => d.pointer.endsWith("/precision"))?.divergenceId,
    "D150",
  );
  assert(dQtyRes.summary.divergenceIds.includes("D74"));
  assert(dQtyRes.summary.divergenceIds.includes("D147"));
  assert(dQtyRes.summary.divergenceIds.includes("D150"));

  // D73 in from-fhir with Identifier.system
  const d73Prog = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-d73"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: sysCommentId
    with:
      fhir: "$resource.identifier"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0033]"
    withType: IDENTIFIER`),
    },
    "rt-d73",
    bpLoaded.index,
  );
  const d73Fhir = validateRoundTrip(
    {
      resourceType: "Observation",
      identifier: [{ system: "http://example.org/ids", value: "obs-42" }],
      valueQuantity: {
        value: 120,
        unit: "mm[Hg]",
        system: "http://unitsofmeasure.org",
        code: "mm[Hg]",
      },
    },
    "from-fhir",
    d73Prog,
    bpLoaded.index,
    { profile: "spec", identifierIssuer: "lossy" },
  );
  assertSummaryReconciles(d73Fhir);
  const d73Miss = d73Fhir.missing.find((d) => d.pointer.endsWith("/identifier[]/system"));
  assert(d73Miss, `expected missing identifier system, got ${JSON.stringify(d73Fhir.missing)}`);
  assertEquals(d73Miss.classification, "known-divergence");
  assertEquals(d73Miss.divergenceId, "D73");
});

Deno.test("validateRoundTrip classifies unexpected-loss with #74 ruleId trace attribution in both directions", () => {
  const prog = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-loss"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: commentText
    with:
      fhir: "$resource.note.text"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0033]"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"`),
    },
    "rt-loss",
    bpLoaded.index,
  );

  // 1. from-openehr: DV_QUANTITY.accuracy and DV_TEXT.formatting are bidirectional mapped
  //    node sub-fields dropped without an active D-id -> unexpected-loss with ruleId from trace
  const oeIn = bpComp([
    {
      _type: "ELEMENT",
      archetype_node_id: "at0004",
      name: { _type: "DV_TEXT", value: "Systolic" },
      value: {
        _type: "DV_QUANTITY",
        magnitude: 120,
        units: "mm[Hg]",
        units_system: "http://unitsofmeasure.org",
        accuracy: 0.5,
      },
    },
    {
      _type: "ELEMENT",
      archetype_node_id: "at0033",
      name: { _type: "DV_TEXT", value: "Comment" },
      value: {
        _type: "DV_TEXT",
        value: "note text",
        formatting: "text/plain",
      },
    },
  ]);

  const rOe = validateRoundTrip(oeIn, "from-openehr", prog, bpLoaded.index, { profile: "spec" });
  assertSummaryReconciles(rOe);
  assertEquals(rOe.summary.classification, "unexpected-loss");

  const accLoss = rOe.missing.find((d) => d.pointer.endsWith("/accuracy"));
  const fmtLoss = rOe.missing.find((d) => d.pointer.endsWith("/formatting"));
  assert(accLoss && fmtLoss);
  assertEquals(accLoss.classification, "unexpected-loss");
  assertEquals(fmtLoss.classification, "unexpected-loss");
  assert(accLoss.ruleId?.includes("BpModel"), `expected systolic ruleId, got ${accLoss.ruleId}`);
  assert(fmtLoss.ruleId?.includes("BpModel"), `expected commentText ruleId, got ${fmtLoss.ruleId}`);
  assert(accLoss.ruleId !== fmtLoss.ruleId);

  // Confirm trace attribution matches #74 rulesForOutputPointer
  const sysRevHits = rulesForOutputPointer(
    rOe.reverse.trace,
    "/content/0/data/events/0/data/items/0/value/accuracy",
  );
  assert(sysRevHits.some((h) => h.ruleId === accLoss.ruleId));

  // 2. from-fhir: bidirectional Reference mapped to PARTY_IDENTIFIED where `display` round-trips
  //    via composer.name while `reference` is dropped (R11) -> unexpected-loss with #74 trace ruleId
  const partyProg = buildProg(
    {
      "ctx.yml": bpCtxYaml("rt-loss-fhir"),
      "m.yml": bpModelYaml(`  - name: systolic
    with:
      fhir: "$resource.value.as(Quantity)"
      openehr: "$archetype/data[at0001]/events[at0006]/data[at0003]/items[at0004]"
  - name: perfParty
    with:
      fhir: "$resource.performer"
      openehr: "$composition/composer"
  - name: obsTime
    with:
      fhir: "$resource.effective.as(DateTimeType)"
      openehr: "$archetype/data[at0001]/events[at0006]"`),
    },
    "rt-loss-fhir",
    bpLoaded.index,
  );
  const rFhir = validateRoundTrip(
    {
      resourceType: "Observation",
      effectiveDateTime: "2024-06-15T10:00:00Z",
      performer: [{ display: "Dr. Alice", reference: "Practitioner/p-99" }],
      valueQuantity: {
        value: 120,
        unit: "mm[Hg]",
        system: "http://unitsofmeasure.org",
        code: "mm[Hg]",
      },
    },
    "from-fhir",
    partyProg,
    bpLoaded.index,
    { profile: "spec" },
  );
  assertSummaryReconciles(rFhir);
  const refLoss = rFhir.missing.find((d) => d.pointer.endsWith("/performer[]/reference"));
  assert(refLoss, `expected performer.reference loss, got ${JSON.stringify(rFhir.missing)}`);
  assertEquals(refLoss.classification, "unexpected-loss");
  assert(refLoss.ruleId, "expected ruleId on unexpected-loss");
  const revPerfHits = rulesForOutputPointer(
    rFhir.reverse.trace,
    "/entry/0/resource/performer/0/reference",
  );
  assert(revPerfHits.some((h) => h.ruleId === refLoss.ruleId));
});

Deno.test("validateRoundTrip runs on real golden fixtures (simple-blood-pressure & KDS_Vitalstatus) with reconciling summary", async () => {
  const sbpJob = jobs.find((j) =>
    j.direction === "tofhir" && j.context.includes("simple-blood-pressure")
  )!;
  const sbpTpl = indexOptXml(await Deno.readTextFile(join(root, sbpJob.opt!)));
  const sbpFiles: MappingFile[] = [];
  for await (const e of Deno.readDir(join(root, sbpJob.modelsDir!))) {
    if (/\.ya?ml$/i.test(e.name)) {
      const p = join(root, sbpJob.modelsDir!, e.name);
      const r = parseMappingFile(p, await Deno.readTextFile(p), { schema: "source-patched" });
      if (r.file) sbpFiles.push(r.file);
    }
  }
  const sbpCtx = sbpFiles.find((f) => f.source.path === join(root, sbpJob.context))!;
  const sbpCompiled = compile({ files: sbpFiles }, sbpCtx.name, sbpTpl, {
    resolution: "first-wins",
    contextFile: join(root, sbpJob.context),
  });
  assert(sbpCompiled.program);

  const sbpReport = validateRoundTrip(
    sbpJob.input,
    "from-openehr",
    sbpCompiled.program,
    sbpTpl,
    { profile: "spec", flatDialect: "ehrbase" },
  );
  assertSummaryReconciles(sbpReport);
  assert(sbpReport.forward.trace.length > 0);
  assert(sbpReport.reverse.trace.length > 0);
  // feederAudit is unidirectional (toOpenEhr only) -> extra /feeder_audit/* classified expected-unidirectional
  assert(
    sbpReport.extra.some((d) =>
      d.pointer.includes("/feeder_audit") && d.classification === "expected-unidirectional"
    ),
  );
  // unmapped protocol/state fields in blood-pressure_flat.json -> unmapped-input
  assert(sbpReport.summary.missing["unmapped-input"] > 0);

  // KDS_Vitalstatus from-fhir golden
  const vsJob = jobs.find((j) =>
    j.direction === "toopenehr" && j.corpus === "core" && j.context.includes("KDS_Vitalstatus")
  )!;
  const vsCombo = allCombos.find((c) => c.contextPath.includes("KDS_Vitalstatus"))!;
  const vsLoaded = await load(vsCombo);
  const vsCompiled = compile({ files: vsLoaded.files }, vsLoaded.contextName, vsLoaded.index, {
    resolution: "first-wins",
    missingTemplateNode: "skip",
  });
  assert(vsCompiled.program);

  const vsReport = validateRoundTrip(
    vsJob.input,
    "from-fhir",
    vsCompiled.program,
    vsLoaded.index,
    { profile: "openfhir-compat" },
  );
  assertSummaryReconciles(vsReport);
  assert(vsReport.f1 > 0.5);
  assert(vsReport.forward.trace.length > 0);
  assert(vsReport.reverse.trace.length > 0);
});
