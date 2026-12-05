import { assert, assertEquals, assertThrows } from "@std/assert";
import { parser, serialization, validation } from "ehrtslib";
import {
  CompositionBuilder,
  CompositionSource,
  deserializeCanonical,
  indexOptXml,
  openEhrModel,
} from "./mod.ts";
import type { OpenEhrTemplateIndex } from "./mod.ts";

// ---------------------------------------------------------------------------
// Fixtures: the public OPTs and the golden canonical compositions
// ---------------------------------------------------------------------------

const OPT_DIR = new URL("../../fixtures/opt/", import.meta.url);
const byTemplate = new Map<string, OpenEhrTemplateIndex>();
// deno-lint-ignore no-explicit-any
const opts = new Map<string, any>();
for (const m of JSON.parse(await Deno.readTextFile(new URL("manifest.json", OPT_DIR)))) {
  const stream = (await Deno.open(new URL(m.file, OPT_DIR))).readable.pipeThrough(
    new DecompressionStream("gzip"),
  );
  const xml = await new Response(stream).text();
  const idx = indexOptXml(xml);
  byTemplate.set(idx.templateId, idx);
  // deno-lint-ignore no-explicit-any
  opts.set(idx.templateId, (parser.parseOptXml(xml) as any).operationalTemplate);
}

// deno-lint-ignore no-explicit-any
type Any = any;
interface Golden {
  dir: string;
  text: string;
  doc: Any;
  idx: OpenEhrTemplateIndex;
}

const golden: Golden[] = [];
for (
  const m of JSON.parse(
    await Deno.readTextFile(new URL("../../fixtures/golden/manifest.json", import.meta.url)),
  ) as { dir: string; direction: string }[]
) {
  if (m.direction !== "tofhir") continue;
  const text = (await Deno.readTextFile(new URL(`../../${m.dir}/input.json`, import.meta.url)))
    .replace(/^\s*\/\/.*$/gm, "");
  if (JSON.parse(text)._type !== "COMPOSITION") continue; // FLAT input
  // the same document with every implied `_type` written out
  const doc = JSON.parse(
    new serialization.JsonConfigurableSerializer({ alwaysIncludeType: true }).serialize(
      deserializeCanonical(text),
    ),
  );
  const idx = byTemplate.get(doc.archetype_details.template_id.value);
  assert(
    idx,
    `${m.dir}: template ${doc.archetype_details.template_id.value} is not among the OPTs`,
  );
  golden.push({ dir: m.dir, text, doc, idx });
}

const hasLocatable = (v: Any): boolean =>
  Array.isArray(v) ? v.some(hasLocatable) : v !== null && typeof v === "object" &&
    (v.archetype_node_id !== undefined || Object.values(v).some(hasLocatable));

interface Found {
  path: string;
  node: Any;
}

/** Independent walk over plain JSON: every locatable node with its archetype path. */
function locatables(doc: Any): Found[] {
  const out: Found[] = [];
  const walk = (o: Any, p: string) => {
    for (const [k, v] of Object.entries(o)) {
      for (const item of Array.isArray(v) ? v : [v]) {
        if (item === null || typeof item !== "object") continue;
        if (item.archetype_node_id) {
          const q = `${p}/${k}[${item.archetype_node_id}]`;
          out.push({ path: q, node: item });
          walk(item, q);
        } else walk(item, `${p}/${k}`);
      }
    }
  };
  walk(doc, "");
  return out;
}

Deno.test("golden set: 172 canonical compositions", () => {
  assertEquals(golden.length, 172);
});

// ---------------------------------------------------------------------------
// Read side
// ---------------------------------------------------------------------------

/** Nodes of golden compositions that their own OPT does not define (data/template mismatch). */
const NON_CONFORMING =
  "/content[openEHR-EHR-INSTRUCTION.service_request.v1]/protocol[at0008]/items[openEHR-EHR-CLUSTER.organisation.v1]/items[";

Deno.test("source: every locatable node of every golden composition is selected, and is in the OPT", () => {
  let total = 0;
  const notInTemplate: string[] = [];
  for (const g of golden) {
    const src = new CompositionSource(g.text, g.idx);
    const found = locatables(g.doc);
    const expected = new Map<string, number>();
    for (const f of found) expected.set(f.path, (expected.get(f.path) ?? 0) + 1);
    for (const f of found) {
      total++;
      const sel = [...src.select(f.path)];
      assertEquals(sel.length, expected.get(f.path), `${g.dir} ${f.path}`);
      for (const s of sel) assertEquals(s.path.path, f.path);
      if (g.idx.resolve(f.path).length === 0) notInTemplate.push(`${g.idx.templateId} ${f.path}`);
    }
  }
  assertEquals(total, 3561);
  // the only nodes outside their OPT: 13 uses of two items the KDS_Laborauftrag OPT does not define
  assertEquals(notInTemplate.length, 13);
  for (const n of notInTemplate) {
    assert(n.startsWith("KDS_Laborauftrag ") && n.includes(NON_CONFORMING), n);
    assert(/items\[at000[13]\]$/.test(n), n);
  }
});

function firstWith(pred: (g: Golden) => boolean): Golden {
  const g = golden.find(pred);
  assert(g);
  return g;
}

Deno.test("source: occurrence chains, $archetype, $composition, '..' and predicates", () => {
  const g = firstWith((x) => x.idx.templateId === "KDS_Laborbericht");
  const src = new CompositionSource(g.text, g.idx);
  const root = [...src.select("$composition")][0];
  assertEquals(root.rmType, "COMPOSITION");
  assertEquals([...src.select("$openehrRoot/language/code_string")].map((v) => v.value), [
    g.doc.language.code_string,
  ]);
  const obs = [...src.select("/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1]")];
  assert(obs.length >= 1);
  assertEquals(obs.map((o) => o.path.occurrence), obs.map((_, i) => [i]));
  for (const o of obs) {
    assertEquals(o.rmType, "OBSERVATION");
    const items = [...src.select("$archetype/data[at0001]/events[at0002]/data[at0003]/items", o)];
    // each result sits under this observation's occurrence
    for (const it of items) assertEquals(it.path.occurrence.slice(0, 1), o.path.occurrence);
    // '..' returns to the ITEM_TREE and then to the EVENT
    const back = [...src.select("..", items[0])];
    assertEquals(back.length, 1);
    assertEquals(back[0].rmType, "ITEM_TREE");
    assertEquals(back[0].path.path.endsWith("/data[at0003]"), true);
  }
  // node id and name predicates
  const nm = (obs[0].value as Any).name.value;
  assertEquals(
    [...src.select(
      `/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1 and name/value='${nm}']`,
    )]
      .length >= 1,
    true,
  );
  assertEquals(
    [...src.select(
      "/content[openEHR-EHR-OBSERVATION.laboratory_test_result.v1 and name/value='no such name']",
    )],
    [],
  );
  // data value attributes
  assert([...src.select("/context/start_time/value")].length === 1);
});

Deno.test("source: errors are loud", () => {
  const g = golden[0];
  const src = new CompositionSource(g.text, g.idx);
  assertThrows(() => [...src.select("$reference")], Error, "$reference");
  assertThrows(() => [...src.select("$archetype/items")], Error, "from");
  assertThrows(() => [...src.select("/content[at0001 or at0002]")], Error, "predicate");
  assertThrows(() => [...src.select("..")], Error, "above the root");
});

// ---------------------------------------------------------------------------
// Write side
// ---------------------------------------------------------------------------

function strip(v: Any): Any {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).filter(([k]) => k !== "_type").sort(([a], [b]) => a < b ? -1 : 1)
        .map(([k, x]) => [k, strip(x)]),
    );
  }
  return v;
}

/** Re-create `doc` through ensure()/set(): structure from the template index, leaves copied. */
function rebuild(b: CompositionBuilder, idx: OpenEhrTemplateIndex, doc: Any): void {
  const visit = (obj: Any, path: string, occ: number[]) => {
    const h = b.ensureAs(path, occ, obj._type);
    for (const [k, v] of Object.entries(obj)) {
      if (k === "_type") continue;
      if (!hasLocatable(v)) {
        b.set(h, k, v);
        continue;
      }
      const seen = new Map<string, number>();
      for (const item of Array.isArray(v) ? v : [v]) {
        const id = item.archetype_node_id;
        let seg = id ? `${k}[${id}]` : k;
        if (id && idx.resolve(`${path}/${seg}`).length > 1) {
          seg = `${k}[${id} and name/value='${item.name.value}']`;
        }
        const n = seen.get(seg) ?? 0;
        seen.set(seg, n + 1);
        visit(item, `${path}/${seg}`, Array.isArray(v) ? [...occ, n] : occ);
      }
    }
  };
  visit(doc, "/", []);
}

Deno.test("builder: select(build(x)) round trip over all conforming golden compositions", () => {
  let rebuilt = 0;
  let validAfterRebuild = 0;
  const skipped: string[] = [];
  for (const g of golden) {
    if (locatables(g.doc).some((f) => g.idx.resolve(f.path).length === 0)) {
      // uses nodes the OPT lacks: ensure() must refuse them loudly
      assertThrows(
        () => rebuild(new CompositionBuilder(g.idx), g.idx, g.doc),
        Error,
        "not a node",
      );
      skipped.push(g.dir);
      continue;
    }
    const b = new CompositionBuilder(g.idx);
    rebuild(b, g.idx, g.doc);
    const out = b.toCanonicalJson();
    assertEquals(strip(out), strip(g.doc), g.dir);
    // the strict deserializer accepts it and the read side finds every node again
    const rm = b.finish();
    const src = new CompositionSource(rm, g.idx);
    const want = locatables(g.doc).length;
    let got = 0;
    for (const f of new Set(locatables(g.doc).map((x) => x.path))) got += [...src.select(f)].length;
    assertEquals(got, want, g.dir);
    // ehrtslib's template validator reports the same violations for the rebuilt composition as
    // for the original (the builder neither adds nor hides any)
    const messages = (c: unknown) =>
      new validation.TemplateValidator().validate(c, opts.get(g.idx.templateId)).errors
        .map((e) => `${e.path}: ${e.message}`).sort();
    const before = messages(deserializeCanonical(g.text));
    assertEquals(messages(rm), before, g.dir);
    if (before.length === 0) validAfterRebuild++;
    rebuilt++;
  }
  assert(validAfterRebuild > 0, "no golden composition validates against its OPT");
  // 13 uses of items the OPT lacks sit in a few compositions: those are refused, the rest rebuild
  assertEquals(skipped.length, 11);
  assertEquals(rebuilt + skipped.length, 172);
});

const MINI_OPT_TEMPLATE = () => golden.find((g) => g.idx.templateId === "KDS_Vitalstatus")!.idx;

Deno.test("builder: defaults, occurrences and errors", () => {
  const idx = MINI_OPT_TEMPLATE();
  const ev = "/content[openEHR-EHR-EVALUATION.vital_status.v1]";
  const b = new CompositionBuilder(idx, {
    composer: { name: "Test Composer" },
    language: "sv",
    territory: "SE",
    setting: { code: "238", value: "other care" },
    startTime: "2026-01-01T10:00:00Z",
  });
  const h = b.ensure(`${ev}/data[at0001]/items[at0013]`, [0, 0]);
  b.set(h, "value", { _type: "DV_TEXT", value: "first" });
  b.set(b.ensure(`${ev}/data[at0001]/items[at0013]`, [0, 1]), "value", {
    _type: "DV_TEXT",
    value: "second",
  });
  const c = b.toCanonicalJson() as Any;
  assertEquals(c.language.code_string, "sv");
  assertEquals(c.composer.name, "Test Composer");
  assertEquals(c.archetype_details.template_id.value, "KDS_Vitalstatus");
  // RM default: template_id only on the COMPOSITION, not on nested archetype roots
  assertEquals(c.content[0].archetype_details.template_id, undefined);
  const b2 = new CompositionBuilder(idx, {
    composer: { name: "Test Composer" },
    nestedTemplateId: true,
  });
  b2.set(b2.ensure(`${ev}/data[at0001]/items[at0013]`, [0, 0]), "value", {
    _type: "DV_TEXT",
    value: "x",
  });
  assertEquals(
    (b2.toCanonicalJson() as Any).content[0].archetype_details.template_id.value,
    "KDS_Vitalstatus",
  );
  assertEquals(c.content[0].language.code_string, "sv"); // ENTRY default
  assertEquals(c.content[0].subject._type, "PARTY_SELF");
  assertEquals(c.content[0].data.items.map((i: Any) => i.value.value), ["first", "second"]);
  const rm = b.finish();
  const src = new CompositionSource(rm, idx);
  assertEquals(
    [...src.select(`${ev}/data[at0001]/items[at0013]/value/value`)].map((v) => v.value),
    ["first", "second"],
  );

  assertThrows(() => b.ensure("content", []), Error, "absolute");
  assertThrows(() => b.ensure(`${ev}/data[at0099]`, []), Error, "not a node");
  assertThrows(() => b.ensure(`${ev}/data[at0001]/items[at0013]`, [0, 5]), Error, "gap");
  assertThrows(() => b.set(h, "no_such_attribute", 1), Error, "no RM attribute");
  assertThrows(
    () => new CompositionBuilder(idx).toCanonicalJson(),
    Error,
    "composer",
  );
});

Deno.test("openEhrModel: index/source/builder wiring", () => {
  const g = golden[0];
  assertThrows(() => openEhrModel.index({ webTemplate: {} }), Error, "not implemented");
  const src = openEhrModel.source(g.text, g.idx);
  assertEquals([...src.select("/language/code_string")].length, 1);
  assert(openEhrModel.builder(g.idx, { composer: { name: "x" } }).finish());
});
