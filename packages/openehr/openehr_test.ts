import { assert, assertEquals, assertThrows } from "@std/assert";
import { parser, serialization } from "ehrtslib";
import {
  compositionToFlat,
  deserializeCanonical,
  type FlatOptions,
  flatToCanonical,
  indexOptXml,
  indexWebTemplate,
  isFlat,
  openEhrModel,
  templateLanguageOf,
} from "./mod.ts";
import type { OpenEhrTemplateIndex } from "./mod.ts";

const OPT_DIR = new URL("../../fixtures/opt/", import.meta.url);

interface OptEntry {
  file: string;
  sources: { path: string }[];
}

async function gunzipText(url: URL): Promise<string> {
  const stream = (await Deno.open(url)).readable.pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

const manifest: OptEntry[] = JSON.parse(
  await Deno.readTextFile(new URL("manifest.json", OPT_DIR)),
);
const indexes = new Map<string, OpenEhrTemplateIndex>();
for (const m of manifest) {
  indexes.set(m.file, indexOptXml(await gunzipText(new URL(m.file, OPT_DIR))));
}

Deno.test("fixture set: 35 distinct OPTs at 36 public paths", () => {
  assertEquals(manifest.length, 35);
  assertEquals(manifest.reduce((n, m) => n + m.sources.length, 0), 36);
  assertEquals(indexes.size, 35);
});

Deno.test("every public OPT is indexed with a consistent node table", () => {
  for (const [file, idx] of indexes) {
    assert(idx.templateId.length > 0, file);
    const root = idx.nodes.get("/");
    assert(root, `${file}: no root`);
    assertEquals(root.rmType, "COMPOSITION", file);
    assert(idx.nodes.size > 5, `${file}: only ${idx.nodes.size} nodes`);
    let archetypeRoots = 0;
    for (const [path, node] of idx.nodes) {
      assertEquals(node.path, path, file);
      assert(path === "/" || path.startsWith("/"), `${file}: ${path}`);
      assert(node.rmType.length > 0, `${file}: ${path} has no rmType`);
      assert(node.occurrences.min >= 0, `${file}: ${path}`);
      assert(
        node.occurrences.max === null || node.occurrences.max >= node.occurrences.min,
        `${file}: ${path} occurrences ${JSON.stringify(node.occurrences)}`,
      );
      if (node.nodeId?.startsWith("openEHR-EHR-")) archetypeRoots++;
      // every node is found again by its own path, and by its path with predicates dropped
      assert(idx.resolve(path).includes(node), `${file}: ${path} does not resolve to itself`);
    }
    assert(archetypeRoots >= 1, `${file}: no archetype roots`);
  }
});

function kds(): OpenEhrTemplateIndex {
  const e = manifest.find((m) => m.file.includes("KDS_Vitalstatus"));
  assert(e);
  return indexes.get(e.file)!;
}

Deno.test("KDS_Vitalstatus: exact nodes", () => {
  const idx = kds();
  assertEquals(idx.templateId, "KDS_Vitalstatus");
  assertEquals(idx.nodes.size, 25);
  const ev = "/content[openEHR-EHR-EVALUATION.vital_status.v1]";
  assertEquals(idx.nodes.get(ev), {
    path: ev,
    rmType: "EVALUATION",
    nodeId: "openEHR-EHR-EVALUATION.vital_status.v1",
    name: "Vitalstatus",
    label: "Vitalstatus",
    description:
      'Zur Darstellung des Vitalstatus ("Letzter bekannter Lebenszeitpunkt") eines Patienten, der mindestens bei der Aufnahme oder Entlassung festgestellt wird.',
    labels: { de: "Vitalstatus" },
    occurrences: { min: 0, max: 1 },
  });
  const comment = idx.nodes.get(`${ev}/data[at0001]/items[at0013]`)!;
  assertEquals(comment.rmType, "ELEMENT");
  assertEquals(comment.name, "Kommentar");
  assertEquals(comment.occurrences, { min: 0, max: null });
  // the intermediate ITEM_TREE node is indexed (the web template drops it)
  assertEquals(idx.nodes.get(`${ev}/data[at0001]`)?.rmType, "ITEM_TREE");
  // value choice
  const when = idx.nodes.get(`${ev}/protocol[at0002]/items[at0018]/value`)!;
  assertEquals(when.valueTypes, ["DV_DATE_TIME", "DV_DURATION"]);
  // value set
  assertEquals(idx.nodes.get("/category")?.valueSet, { terminology: "openehr", codes: ["433"] });
});

Deno.test("resolve: relative, predicate-less and unknown paths", () => {
  const idx = kds();
  const ev = "/content[openEHR-EHR-EVALUATION.vital_status.v1]";
  assertEquals(
    idx.resolve("data[at0001]/items[at0013]").map((n) => n.path),
    [`${ev}/data[at0001]/items[at0013]`],
  );
  assertEquals(
    idx.resolve(`${ev}/data/items[at0013]/value`).map((n) => n.path),
    [`${ev}/data[at0001]/items[at0013]/value`],
  );
  // `items[at0001]` occurs in two places (inside a cluster and ...): relative path finds all
  const hits = idx.resolve("items[at0001]").map((n) => n.path);
  assert(hits.length >= 1);
  assertEquals(idx.resolve("/content[openEHR-EHR-EVALUATION.nope.v1]"), []);
});

Deno.test("name-constrained nodes keep the constraint in the path", () => {
  let found = 0;
  for (const idx of indexes.values()) {
    for (const [path, node] of idx.nodes) {
      const m = /\[(at\d+) and name\/value='([^']+)'\]$/.exec(path);
      if (!m) continue;
      found++;
      assertEquals(node.nodeId, m[1]);
      assertEquals(node.name, m[2]);
      // plain `[atNNNN]` reaches the name-constrained variant
      assert(idx.resolve(path.replace(/ and name\/value='[^']+'/, "")).includes(node), path);
    }
  }
  assert(found > 0, "no name-constrained node in any public OPT");
});

Deno.test("malformed OPT fails loudly", () => {
  assertThrows(() => indexOptXml("<template/>"));
});

// ---------------------------------------------------------------------------
// Canonical deserializer wiring (D15)
// ---------------------------------------------------------------------------

function stripLineComments(s: string): string {
  return s.replace(/^\s*\/\/.*$/gm, "");
}

Deno.test("canonical deserializer: all 172 golden canonical compositions (implied _type)", async () => {
  const root = new URL("../../fixtures/golden/", import.meta.url);
  const man: { dir: string; direction: string }[] = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", root)),
  );
  let canonical = 0;
  for (const m of man.filter((x) => x.direction === "tofhir")) {
    const text = stripLineComments(
      await Deno.readTextFile(new URL(`../../${m.dir}/input.json`, import.meta.url)),
    );
    const doc = JSON.parse(text);
    if (doc._type !== "COMPOSITION") continue; // FLAT inputs
    canonical++;
    const c = deserializeCanonical(text);
    assert(c.archetype_details, m.dir);
    assertEquals(serialization.openEhrTypeName(c.archetype_details), "ARCHETYPED", m.dir);
  }
  // 172 of the 189 canonical oracle jobs have a golden pair (the oracle failed on the other 17).
  assertEquals(canonical, 172);
});

Deno.test("canonical deserializer: abstract slot without _type is an error", () => {
  assertThrows(
    () =>
      deserializeCanonical({
        _type: "COMPOSITION",
        archetype_node_id: "openEHR-EHR-COMPOSITION.x.v1",
        composer: { name: "x" },
      }),
    Error,
    "_type",
  );
});

Deno.test("#68: indexWebTemplate and openEhrModel.index({ webTemplate }) parity across all 35 OPTs", async () => {
  for (const m of manifest) {
    const xml = await gunzipText(new URL(m.file, OPT_DIR));
    const { operationalTemplate } = parser.parseOptXml(xml) as { operationalTemplate: unknown };
    const wt = serialization.buildWebTemplate(operationalTemplate as never, {
      dialect: "ehrtslib",
    });
    const optIdx = indexes.get(m.file)!;
    const wtIdx = openEhrModel.index({ webTemplate: wt });
    assertEquals(wtIdx.templateId, optIdx.templateId, m.file);
    assertEquals(templateLanguageOf(wtIdx), templateLanguageOf(optIdx), m.file);
    assertEquals(wtIdx.nodes.get("/")?.rmType, "COMPOSITION", m.file);
  }
  const vitalOptEntry = manifest.find((m) => m.file.includes("KDS_Vitalstatus"))!;
  const vitalXml = await gunzipText(new URL(vitalOptEntry.file, OPT_DIR));
  const vitalOpt = (parser.parseOptXml(vitalXml) as { operationalTemplate: unknown })
    .operationalTemplate;
  const vitalWt = serialization.buildWebTemplate(vitalOpt as never, { dialect: "ehrtslib" });
  const wtFromObj = openEhrModel.index({ webTemplate: vitalWt });
  const wtFromStr = indexWebTemplate(JSON.stringify(vitalWt));
  const optVital = kds();
  for (const [path, node] of optVital.nodes) {
    const wtNode = wtFromObj.nodes.get(path);
    assert(wtNode, `missing node in webTemplate index: ${path}`);
    assertEquals(wtNode.rmType, node.rmType, path);
    assertEquals(wtFromStr.nodes.get(path)?.rmType, node.rmType, path);
  }
});

Deno.test("#68: FlatOptions treeRootId, flavor, dialect, and golden FLAT round-trip", async () => {
  const vitalIdx = kds();
  const rootUrl = new URL("../../fixtures/golden/", import.meta.url);
  const man: { dir: string; direction: string; context: string }[] = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", rootUrl)),
  );
  const targets = ["KDS_Vitalstatus", "KDS_Todesursache", "procedure", "KDS_fall_einfach"];
  const idxByTemplateId = new Map<string, OpenEhrTemplateIndex>();
  for (const idx of indexes.values()) {
    if (!idxByTemplateId.has(idx.templateId)) idxByTemplateId.set(idx.templateId, idx);
  }

  for (const name of targets) {
    const entry = man.find((m) => m.direction === "tofhir" && m.context.includes(name));
    assert(entry, `golden entry for ${name}`);
    const text = stripLineComments(
      await Deno.readTextFile(new URL(`../../${entry.dir}/input.json`, import.meta.url)),
    );
    const canon = JSON.parse(text) as Record<string, unknown>;
    const tid = (canon.archetype_details as { template_id?: { value?: string } })?.template_id
      ?.value;
    const idx = (tid ? idxByTemplateId.get(tid) : undefined) ?? vitalIdx;
    assert(tid && idxByTemplateId.has(tid), `template index for ${name} (${tid})`);

    for (
      const opts of [
        { dialect: "ehrtslib", treeRootId: "template" },
        { dialect: "ehrtslib", treeRootId: "archetype" },
        { dialect: "ehrbase", treeRootId: "name" },
        { dialect: "ehrbase", flavor: "input" },
        { dialect: "ehrbase", flavor: "output" },
      ] satisfies FlatOptions[]
    ) {
      const flat = compositionToFlat(canon, idx, opts);
      assert(isFlat(flat), `${name} ${JSON.stringify(opts)}`);
      if (opts.flavor !== "input") {
        const back = flatToCanonical(flat, idx, opts) as Record<string, unknown>;
        assertEquals(back._type, "COMPOSITION");
        assertEquals(
          (back.archetype_details as { template_id?: { value?: string } })?.template_id?.value,
          tid,
        );
      }
    }
  }

  // Distinct treeRootId options yield distinct root path prefixes on the same composition
  const vitalEntry = man.find((m) =>
    m.direction === "tofhir" && m.context.includes("KDS_Vitalstatus")
  )!;
  const vitalCanon = JSON.parse(
    stripLineComments(
      await Deno.readTextFile(new URL(`../../${vitalEntry.dir}/input.json`, import.meta.url)),
    ),
  );
  const fTpl = compositionToFlat(vitalCanon, vitalIdx, {
    dialect: "ehrtslib",
    treeRootId: "template",
  });
  const fArch = compositionToFlat(vitalCanon, vitalIdx, {
    dialect: "ehrtslib",
    treeRootId: "archetype",
  });
  const hasPrefix = (f: Record<string, unknown>, prefix: string) =>
    Object.keys(f).some((k) => k.startsWith(prefix));
  assert(hasPrefix(fTpl, "kds_vitalstatus/"), JSON.stringify(Object.keys(fTpl)));
  assert(!hasPrefix(fArch, "kds_vitalstatus/"), JSON.stringify(Object.keys(fArch)));
  assert(hasPrefix(fArch, "report/"), JSON.stringify(Object.keys(fArch)));
});

Deno.test("ehrtslib#341: concrete subtype slot COMPOSITION.name deserializes without _type", async () => {
  const rootUrl = new URL("../../fixtures/golden/", import.meta.url);
  const man: { dir: string; direction: string; context: string }[] = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", rootUrl)),
  );
  const vitalEntry = man.find((m) =>
    m.direction === "tofhir" && m.context.includes("KDS_Vitalstatus")
  )!;
  const canon = JSON.parse(
    stripLineComments(
      await Deno.readTextFile(new URL(`../../${vitalEntry.dir}/input.json`, import.meta.url)),
    ),
  ) as Record<string, unknown>;
  canon.name = { value: "Vitalstatus" };
  const c = deserializeCanonical(canon);
  assertEquals(serialization.openEhrTypeName(c.name), "DV_TEXT");
  assertEquals(c.name.value, "Vitalstatus");
});

Deno.test("ehrtslib#366: all 172 canonical golden compositions round-trip through FLAT in both dialects", async () => {
  const rootUrl = new URL("../../fixtures/golden/", import.meta.url);
  const man: { dir: string; direction: string; context: string }[] = JSON.parse(
    await Deno.readTextFile(new URL("manifest.json", rootUrl)),
  );
  const idxByTemplateId = new Map<string, OpenEhrTemplateIndex>();
  for (const idx of indexes.values()) {
    if (!idxByTemplateId.has(idx.templateId)) idxByTemplateId.set(idx.templateId, idx);
  }
  let canonical = 0;
  let laborbericht = 0;
  for (const m of man.filter((x) => x.direction === "tofhir")) {
    const canon = JSON.parse(
      stripLineComments(
        await Deno.readTextFile(new URL(`../../${m.dir}/input.json`, import.meta.url)),
      ),
    ) as Record<string, unknown>;
    if (canon._type !== "COMPOSITION") continue;
    canonical++;
    const tid = (canon.archetype_details as { template_id?: { value?: string } })?.template_id
      ?.value;
    assert(tid, `missing template_id on ${m.dir}`);
    if (tid === "KDS_Laborbericht") laborbericht++;
    const idx = idxByTemplateId.get(tid);
    assert(idx, `missing OPT index for template ${tid} (${m.dir})`);
    for (const dialect of ["ehrtslib", "ehrbase"] as const) {
      const flat = compositionToFlat(canon, idx, { dialect });
      assert(isFlat(flat), `${m.dir} (${dialect})`);
      const back = flatToCanonical(flat, idx, { dialect }) as Record<string, unknown>;
      assertEquals(back._type, "COMPOSITION", `${m.dir} (${dialect})`);
      assertEquals(
        (back.archetype_details as { template_id?: { value?: string } })?.template_id?.value,
        tid,
        `${m.dir} (${dialect})`,
      );
    }
  }
  assertEquals(canonical, 172);
  assert(laborbericht >= 11, `expected >= 11 KDS_Laborbericht compositions, got ${laborbericht}`);
});

Deno.test("#75: TemplateNode label, description, and multilingual labels from OPT XML and WebTemplate", () => {
  // 1. OPT XML (single-language + constrained template name)
  const diagEntry = manifest.find((m) => m.file.includes("00070f99d0-KDS_Diagnose"))!;
  const diagIdx = indexes.get(diagEntry.file)!;
  const diagPath =
    "/content[openEHR-EHR-EVALUATION.problem_diagnosis.v1 and name/value='Diagnose']/data[at0001]/items[at0002 and name/value='Kodierte Diagnose']";
  const diagNode = diagIdx.nodes.get(diagPath)!;
  assertEquals(diagNode.name, "Kodierte Diagnose");
  assertEquals(diagNode.label, "Kodierte Diagnose");
  assert(diagNode.description && diagNode.description.length > 0);
  assertEquals(diagNode.labels?.de, "Kodierte Diagnose");

  // 2. OPT XML (multi-language: en, nb, de in 658e67c098-KDS_Laborbericht)
  const labEntry = manifest.find((m) => m.file.includes("658e67c098-KDS_Laborbericht"))!;
  const labIdx = indexes.get(labEntry.file)!;
  const labRoot = labIdx.nodes.get("/")!;
  assertEquals(labRoot.label, "Laborbericht");
  assert(labRoot.description?.includes("Document to communicate information"));
  assertEquals(labRoot.labels, {
    en: "Laborbericht",
    nb: "Laborbericht",
    de: "Laborbericht",
  });
  const labObs = labIdx.nodes.get(
    "/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1 and name/value='Laborbefund']",
  )!;
  assert(labObs.labels?.en && labObs.labels?.nb && labObs.labels?.de);
  assertEquals(labObs.label, labObs.labels?.en);
  const caseId = labIdx.nodes.get(
    "/context/other_context[at0001]/items[openEHR-EHR-CLUSTER.case_identification.v0]",
  )!;
  assertEquals(caseId.label, "Case identification");
  assertEquals(caseId.labels, {
    nb: "Case identifikasjon",
    de: "Fallidentifikation",
    en: "Case identification",
  });

  // 3. WebTemplate (localizedName, localizedNames, localizedDescriptions)
  const wt = {
    templateId: "Vitalstatus_WT",
    defaultLanguage: "en",
    languages: ["en", "sv"],
    tree: {
      id: "vitalstatus_wt",
      name: "Vital status",
      localizedName: "Vital status",
      localizedNames: { en: "Vital status", sv: "Vitalstatus" },
      localizedDescriptions: { en: "Composition root", sv: "Kompositionsrot" },
      rmType: "COMPOSITION",
      nodeId: "openEHR-EHR-COMPOSITION.report.v1",
      min: 1,
      max: 1,
      aqlPath: "/",
      children: [
        {
          id: "status",
          name: "Status",
          localizedName: "Vital Status",
          localizedNames: { en: "Vital Status", sv: "Vitalstatus" },
          localizedDescriptions: {
            en: "Current vital status of the patient.",
            sv: "Patientens aktuella vitalstatus.",
          },
          rmType: "DV_TEXT",
          nodeId: "at0006",
          min: 1,
          max: 1,
          aqlPath: "/content[openEHR-EHR-EVALUATION.vital_status.v1]/data[at0001]/items[at0006]",
        },
      ],
    },
  };
  const wtIdx = indexWebTemplate(wt);
  const wtRoot = wtIdx.nodes.get("/")!;
  assertEquals(wtRoot.label, "Vital status");
  assertEquals(wtRoot.description, "Composition root");
  assertEquals(wtRoot.labels, { en: "Vital status", sv: "Vitalstatus" });

  const wtElem = wtIdx.nodes.get(
    "/content[openEHR-EHR-EVALUATION.vital_status.v1]/data[at0001]/items[at0006]",
  )!;
  assertEquals(wtElem.label, "Vital Status");
  assertEquals(wtElem.description, "Current vital status of the patient.");
  assertEquals(wtElem.labels, { en: "Vital Status", sv: "Vitalstatus" });
});
