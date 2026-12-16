import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { compile, type CompiledRule } from "@fhirconnect/compile";
import { experimentalCombos } from "../../packages/compile/corpus.ts";
import { computeBidirectionalCoverage } from "@fhirconnect/compile/coverage";
import { defaultRegistry } from "@fhirconnect/datatypes";
import { initEngine, toFhir, toOpenEhr } from "@fhirconnect/engine";
import { semanticDiff, validateRoundTrip } from "@fhirconnect/engine/roundtrip";
import { rulesForOutputPointer } from "@fhirconnect/engine/trace";
import { indexStructureDefinition, validateAgainstProfile } from "@fhirconnect/fhir/profile";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { parseEditableMappingFile, setRuleDirection } from "@fhirconnect/model/edit";
import { indexOptXml } from "@fhirconnect/openehr";
import { loadExperimentalJobs } from "../bench/corpus.ts";

const ROOT = fromFileUrl(new URL("../..", import.meta.url));
const GENOMICS_DIR = join(ROOT, "fixtures/experimental/se-genomics");

async function walkYamlFiles(dir: string, prefix = ""): Promise<{ rel: string; text: string }[]> {
  const out: { rel: string; text: string }[] = [];
  for await (const e of Deno.readDir(dir)) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    const abs = join(dir, e.name);
    if (e.isDirectory) out.push(...await walkYamlFiles(abs, rel));
    else if (/\.ya?ml$/i.test(e.name)) {
      out.push({ rel, text: await Deno.readTextFile(abs) });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

Deno.test("se-genomics experimental corpus loaders and CST edit (#72)", async () => {
  const combos = await experimentalCombos();
  assertEquals(combos.length, 2);
  assert(combos.every((c) => c.corpus === "experimental"));

  const loadedJobs = await loadExperimentalJobs(ROOT, { withExpected: true });
  assertEquals(loadedJobs.problems, []);
  assertEquals(loadedJobs.jobs.length, 4);

  const yamlRaw = await walkYamlFiles(join(GENOMICS_DIR, "fhirconnect"));
  assertEquals(yamlRaw.length, 15);
  for (const f of yamlRaw) {
    const parsed = parseMappingFile(f.rel, f.text, { schema: "source-patched" });
    const errors = parsed.diagnostics.filter((d) => d.severity === "error");
    assertEquals(errors, [], `parse errors in ${f.rel}`);
  }

  const ext = yamlRaw.find((f) => f.rel === "projects/se-genomics/report/se_genomic_report.yml")!;
  const editable = parseEditableMappingFile(ext.text, ext.rel, { schema: "source-patched" });
  const commentLines = ext.text.split("\n").filter((l) => l.trimStart().startsWith("#"));
  assert(commentLines.length > 0, "fixture has YAML comments");

  const forwardEdit = setRuleDirection(editable, "/mappings/0", "openehr->fhir");
  assertEquals(forwardEdit.changed, true);
  assert(forwardEdit.text.includes("unidirectional: openehr->fhir"));
  for (const c of commentLines) {
    assert(forwardEdit.text.includes(c), `comment lost after edit: ${c}`);
  }

  const restored = setRuleDirection(forwardEdit.file, "/mappings/0", "both");
  assertEquals(restored.text, ext.text);
});

Deno.test("se-genomics compile, conversion, trace (#74), profile (#73), coverage (#75), and roundtrip (#76)", async () => {
  await initEngine({
    resourceTypes: [
      "Bundle",
      "DiagnosticReport",
      "Observation",
      "Specimen",
      "Organization",
      "ServiceRequest",
      "Condition",
      "Patient",
      "Practitioner",
      "CarePlan",
      "Composition",
      "Encounter",
    ],
  });

  const yamlRaw = await walkYamlFiles(join(GENOMICS_DIR, "fhirconnect"));
  const files: MappingFile[] = [];
  for (const f of yamlRaw) {
    const parsed = parseMappingFile(f.rel, f.text, { schema: "source-patched" });
    if (parsed.file) files.push(parsed.file);
  }
  const set = { files };

  const optT1 = indexOptXml(
    await Deno.readTextFile(
      join(GENOMICS_DIR, "templates/opt14/openEHR-EHR-COMPOSITION.t_genomics_cancer_report.opt"),
    ),
  );
  const optT2 = indexOptXml(
    await Deno.readTextFile(
      join(GENOMICS_DIR, "templates/opt14/openEHR-EHR-COMPOSITION.t_genomics_request.opt"),
    ),
  );

  // Localized template labels (en + sv) (#75)
  for (const [label, tpl] of [["T1", optT1], ["T2", optT2]] as const) {
    const langs = new Set<string>();
    for (const node of tpl.nodes.values()) {
      if (node.labels) {
        for (const k of Object.keys(node.labels)) langs.add(k);
      }
    }
    assert(langs.has("en") && langs.has("sv"), `${label} should expose en and sv labels`);
  }

  const compT1 = compile(set, "SE_genomics_report.context", optT1);
  assert(compT1.program);
  assertEquals(compT1.program.rules.length, 112);
  assertEquals(compT1.diagnostics, []);
  const ruleKinds = new Set(compT1.program.rules.map((r: CompiledRule) => r.ruleKind));
  for (const k of ["with", "followedBy", "manual", "reference", "slotArchetype", "link"] as const) {
    assert(ruleKinds.has(k), `missing ruleKind ${k}`);
  }
  assert(
    compT1.program.rules.some((r) => (r.extensionChain?.length ?? 0) > 1),
    "expected multi-step extensionChain in T1",
  );

  const compT2 = compile(set, "SE_genomics_request.context", optT2);
  assert(compT2.program);
  assertEquals(compT2.program.rules.length, 38);

  // Codec compatibility sanity (#75)
  assertEquals(defaultRegistry.isCompatiblePair("DV_QUANTITY", "Quantity"), true);
  assert(defaultRegistry.openehrTypesFor("CodeableConcept").includes("DV_CODED_TEXT"));

  const t1FhirIn = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "examples/fhir/T1-report-bundle.json")),
  );
  const t1OeIn = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "examples/openehr/T1-report.canonical.json")),
  );
  const t1Oracle = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "oracle/T1-report.tofhir.bundle.json")),
  );

  const t2FhirIn = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "examples/fhir/T2-request-bundle.json")),
  );
  const t2OeIn = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "examples/openehr/T2-request.canonical.json")),
  );
  const t2Oracle = JSON.parse(
    await Deno.readTextFile(join(GENOMICS_DIR, "oracle/T2-request.tofhir.bundle.json")),
  );

  // Conversions + Trace (#74)
  const t1ToOe = toOpenEhr(t1FhirIn, compT1.program, optT1, {
    profile: "openfhir-compat",
    trace: true,
    emitFlat: true,
  });
  assert(semanticDiff(t1OeIn, t1ToOe.canonicalJson).f1 >= 0.94);
  const t1FlatKeys = Object.keys(t1ToOe.flat ?? {});
  assert(t1FlatKeys.length >= 70, `expected >=70 FLAT keys, got ${t1FlatKeys.length}`);
  assert(t1ToOe.trace && t1ToOe.trace.some((t) => t.outcome === "applied"));
  const flatProbe =
    t1ToOe.trace.flatMap((t) => t.writtenPointers.filter((p) => !p.startsWith("/")))[0];
  assert(flatProbe, "expected traced FLAT pointer");
  const flatOwners = rulesForOutputPointer(t1ToOe.trace, flatProbe);
  assert(flatOwners.length > 0 && flatOwners[0].origin.file.length > 0);

  const t1ToFhir = toFhir(t1OeIn, compT1.program, {
    profile: "openfhir-compat",
    trace: true,
    idStrategy: "none",
  });
  assertEquals(
    (t1ToFhir.bundle.entry ?? []).map((e) => e.resource?.resourceType),
    ["DiagnosticReport", "Specimen", "Observation", "Observation", "Organization"],
  );
  assert(semanticDiff(t1Oracle, t1ToFhir.bundle).f1 >= 0.85);
  assert(t1ToFhir.trace && t1ToFhir.trace.some((t) => t.outcome === "applied"));
  const jsonProbe =
    t1ToFhir.trace.flatMap((t) => t.writtenPointers.filter((p) => p.startsWith("/entry/")))[0];
  assert(jsonProbe, "expected traced JSON pointer");
  const jsonOwners = rulesForOutputPointer(t1ToFhir.trace, jsonProbe);
  assert(jsonOwners.length > 0 && jsonOwners[0].origin.yamlPath.length > 0);

  const t2ToOe = toOpenEhr(t2FhirIn, compT2.program, optT2, {
    profile: "openfhir-compat",
    trace: true,
    emitFlat: true,
  });
  assert(semanticDiff(t2OeIn, t2ToOe.canonicalJson).f1 >= 0.97);

  const t2ToFhir = toFhir(t2OeIn, compT2.program, {
    profile: "openfhir-compat",
    trace: true,
    idStrategy: "none",
  });
  assertEquals(
    (t2ToFhir.bundle.entry ?? []).map((e) => e.resource?.resourceType),
    ["ServiceRequest", "Organization", "Condition"],
  );
  assert(semanticDiff(t2Oracle, t2ToFhir.bundle).f1 >= 0.92);

  // Profiles (#73) + Coverage (#75)
  const sdNames = [
    "StructureDefinition-se-genomic-report.json",
    "StructureDefinition-se-variant.json",
    "StructureDefinition-se-genomics-specimen.json",
    "StructureDefinition-se-genomics-laboratory.json",
    "StructureDefinition-se-genomics-servicerequest.json",
    "StructureDefinition-se-genomics-referring-diagnosis.json",
  ];
  const profiles = new Map(
    await Promise.all(sdNames.map(async (name) => {
      const raw = JSON.parse(await Deno.readTextFile(join(GENOMICS_DIR, "profiles", name)));
      return [name, indexStructureDefinition(raw)] as const;
    })),
  );
  assertEquals(profiles.size, 6);

  assertEquals(
    validateAgainstProfile(t1FhirIn, profiles.get("StructureDefinition-se-genomic-report.json")!),
    [],
  );
  assertEquals(
    validateAgainstProfile(
      t1FhirIn,
      profiles.get("StructureDefinition-se-genomics-specimen.json")!,
    ),
    [],
  );
  assertEquals(
    validateAgainstProfile(
      t2ToFhir.bundle,
      profiles.get("StructureDefinition-se-genomics-servicerequest.json")!,
    ),
    [],
  );
  assertEquals(
    validateAgainstProfile(
      t2ToFhir.bundle,
      profiles.get("StructureDefinition-se-genomics-referring-diagnosis.json")!,
    ),
    [],
  );
  const t1ReportToFhirDiags = validateAgainstProfile(
    t1ToFhir.bundle,
    profiles.get("StructureDefinition-se-genomic-report.json")!,
  );
  assert(
    t1ReportToFhirDiags.some((d) =>
      d.code === "fc-profile-missing-required" && d.dataPath === "/entry/0/resource/subject"
    ),
  );

  const covT1 = computeBidirectionalCoverage(
    compT1.program,
    optT1,
    profiles.get("StructureDefinition-se-genomic-report.json")!,
  );
  assertEquals(covT1.fhir?.mappedCount, 9);
  assertEquals(covT1.fhir?.totalNodes, 11);
  assert(covT1.openehr.mapped.some((m) => Boolean(m.label)));

  const covT2 = computeBidirectionalCoverage(
    compT2.program,
    optT2,
    profiles.get("StructureDefinition-se-genomics-servicerequest.json")!,
  );
  assertEquals(covT2.fhir?.mappedCount, 8);
  assertEquals(covT2.fhir?.totalNodes, 9);
  assertEquals(covT2.fhir?.unmappedMandatory.length, 0);

  // Round-trip validation (#76)
  const rtT1Oe = validateRoundTrip(t1OeIn, "from-openehr", compT1.program, optT1, {
    profile: "openfhir-compat",
  });
  assert(rtT1Oe.f1 >= 0.85, `expected T1 from-openehr F1 >= 0.85, got ${rtT1Oe.f1}`);

  const rtT2Oe = validateRoundTrip(t2OeIn, "from-openehr", compT2.program, optT2, {
    profile: "openfhir-compat",
  });
  assert(rtT2Oe.f1 >= 0.90, `expected T2 from-openehr F1 >= 0.90, got ${rtT2Oe.f1}`);

  const rtT1Fhir = validateRoundTrip(t1FhirIn, "from-fhir", compT1.program, optT1, {
    profile: "openfhir-compat",
  });
  assert(rtT1Fhir.summary.counts.exact > 0);
  assert(rtT1Fhir.missing.length > 0 && rtT1Fhir.missing.every((d) => Boolean(d.classification)));
  assert(rtT1Fhir.extra.length > 0 && rtT1Fhir.extra.every((d) => Boolean(d.classification)));
});
