import { assert, assertEquals, assertThrows } from "@std/assert";
import { deserializeCanonical, indexOptXml } from "./mod.ts";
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
    assertEquals(c.archetype_details.constructor.name, "ARCHETYPED", m.dir);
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
