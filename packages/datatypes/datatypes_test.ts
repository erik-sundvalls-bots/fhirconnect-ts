// deno-lint-ignore-file no-explicit-any -- test assertions navigate untyped JSON
import { assert, assertEquals } from "@std/assert";
import {
  decimalPrecision,
  defaultRegistry as reg,
  extractLexicalDecimals,
  PROPORTION_KIND_EXTENSION,
  TERM_MAPPING_MATCH_EXTENSION,
} from "./mod.ts";
import type { Codec, CodecCtx, Result } from "./types.ts";

const ctx = (over: Partial<CodecCtx> = {}): CodecCtx => ({
  dateTimeNormalisation: "lexical",
  proportionExtensions: false,
  ...over,
});
function codec(o: string, f: string): Codec<any, any> {
  const c = reg.get(o, f);
  assert(c, `no codec for ${o} <-> ${f}`);
  return c;
}
function good<T>(r: Result<T>): { value: T; codes: string[] } {
  assert(r.ok, `expected ok, got ${JSON.stringify(r.diagnostics)}`);
  return { value: r.value, codes: r.diagnostics.map((d) => d.code) };
}
function bad<T>(r: Result<T>): string[] {
  assert(!r.ok, `expected failure, got ${JSON.stringify(r)}`);
  return r.diagnostics.map((d) => d.code);
}
/** openEHR -> FHIR -> openEHR must reproduce the input (lossless cases). */
function roundTrip(o: string, f: string, v: unknown, c = ctx()) {
  const cd = codec(o, f);
  const there = good(cd.toFhir(v, c));
  const back = good(cd.toOpenEhr(there.value, c));
  assertEquals(back.value, v);
}

const FEVER = {
  _type: "DV_CODED_TEXT",
  value: "Fever1",
  defining_code: {
    _type: "CODE_PHRASE",
    terminology_id: { _type: "TERMINOLOGY_ID", value: "http://loinc.org" },
    code_string: "LP74849-8",
    preferred_term: "Fever2",
  },
  mappings: [{
    _type: "TERM_MAPPING",
    match: "=",
    target: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "http://snomed.info/sct" },
      code_string: "386661006",
      preferred_term: "Fever3",
    },
  }],
};

Deno.test("registry: exact pairs, unpaired is undefined, no duplicates", () => {
  assertEquals(reg.get("DV_QUANTITY", "Quantity")?.fhirType, "Quantity");
  assertEquals(reg.get("DV_QUANTITY", "Period"), undefined);
  assertEquals(reg.get("DV_SCALE", "string"), undefined);
  assert(reg.fhirTypesFor("DV_QUANTITY").includes("integer"));
  assertEquals(
    new Set(reg.list().map((c) => `${c.openehrType}|${c.fhirType}`)).size,
    reg.list().length,
  );
});

Deno.test("DV_CODED_TEXT <-> CodeableConcept (spec example, both directions)", () => {
  const fhir = {
    coding: [{ system: "http://loinc.org", code: "LP74849-8", display: "Fever2" }, {
      system: "http://snomed.info/sct",
      code: "386661006",
      display: "Fever3",
    }],
    text: "Fever1",
  };
  const c = codec("DV_CODED_TEXT", "CodeableConcept");
  assertEquals(good(c.toFhir(FEVER, ctx())).value, fhir);
  assertEquals(good(c.toOpenEhr(fhir, ctx())).value, FEVER);
});

Deno.test("DV_CODED_TEXT <-> CodeableConcept: defining_code prefers the required terminology", () => {
  const fhir = {
    coding: [{ system: "http://loinc.org", code: "A" }, {
      system: "http://snomed.info/sct",
      code: "B",
      display: "b",
    }],
    text: "t",
  };
  const r = good(
    codec("DV_CODED_TEXT", "CodeableConcept").toOpenEhr(
      fhir,
      ctx({ terminology: "http://snomed.info/sct" }),
    ),
  ).value as any;
  assertEquals(r.defining_code.code_string, "B");
  assertEquals(r.mappings[0].target.code_string, "A");
  const first = good(codec("DV_CODED_TEXT", "CodeableConcept").toOpenEhr(fhir, ctx())).value as any;
  assertEquals(first.defining_code.code_string, "A");
});

Deno.test("DV_CODED_TEXT: value fallbacks and loss diagnostics (D27, R02)", () => {
  const c = codec("DV_CODED_TEXT", "CodeableConcept");
  const noText = good(
    c.toOpenEhr({ coding: [{ system: "s", code: "x", userSelected: true }] }, ctx()),
  );
  assertEquals((noText.value as any).value, "x");
  assertEquals(noText.codes.sort(), ["fc-datatype-defaulted", "fc-datatype-lossy"]);
  assert(bad(c.toOpenEhr({ text: "only text" }, ctx())).includes("fc-datatype-invalid"));
  const withLang = { ...FEVER, language: { _type: "CODE_PHRASE" }, encoding: {} };
  assertEquals(
    good(c.toFhir(withLang, ctx())).codes.filter((x) => x === "fc-datatype-lossy").length,
    2,
  );
  const d = c.toFhir(withLang, ctx({ dataPath: "/content[0]/value" }));
  assertEquals(d.diagnostics[0].dataPath, "/content[0]/value");
});

Deno.test("DV_CODED_TEXT <-> Identifier (case identification)", () => {
  const c = codec("DV_CODED_TEXT", "Identifier");
  const back = good(
    c.toOpenEhr({ system: "http://hospital.smarthealthit.org", value: "encounter-id-1245" }, ctx()),
  ).value as any;
  assertEquals(back, {
    _type: "DV_CODED_TEXT",
    value: "encounter-id-1245",
    defining_code: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "http://hospital.smarthealthit.org" },
      code_string: "encounter-id-1245",
    },
  });
  assertEquals(good(c.toFhir(back, ctx())).value, {
    system: "http://hospital.smarthealthit.org",
    value: "encounter-id-1245",
  });
});

Deno.test("DV_CODED_TEXT <-> Coding and code", () => {
  const cd = codec("DV_CODED_TEXT", "Coding");
  assertEquals(good(cd.toFhir(FEVER, ctx())).value, {
    system: "http://loinc.org",
    code: "LP74849-8",
    display: "Fever1",
  });
  const back = good(
    cd.toOpenEhr({
      system: "http://loinc.org",
      version: "2.7",
      code: "LP74849-8",
      display: "Fever",
    }, ctx()),
  ).value as any;
  assertEquals(back.defining_code.terminology_id.value, "http://loinc.org(2.7)");
  // D70: openFHIR writes a space before `(version)`
  const spaced = good(
    cd.toOpenEhr({
      system: "http://loinc.org",
      version: "2.7",
      code: "LP74849-8",
      display: "Fever",
    }, ctx({ terminologyIdSpaced: true })),
  ).value as any;
  assertEquals(spaced.defining_code.terminology_id.value, "http://loinc.org (2.7)");
  // D71: SNOMED edition URI -> date only (openFHIR)
  const snomedUri = "http://snomed.info/sct/900000000000207008/version/20230731";
  const kept = good(
    cd.toOpenEhr({
      system: "http://snomed.info/sct",
      version: snomedUri,
      code: "122555007",
      display: "Venous blood",
    }, ctx({ terminologyIdSpaced: true })),
  ).value as any;
  assertEquals(
    kept.defining_code.terminology_id.value,
    `http://snomed.info/sct (${snomedUri})`,
  );
  const dated = good(
    cd.toOpenEhr({
      system: "http://snomed.info/sct",
      version: snomedUri,
      code: "122555007",
      display: "Venous blood",
    }, ctx({ terminologyIdSpaced: true, snomedVersionDate: true })),
  ).value as any;
  assertEquals(dated.defining_code.terminology_id.value, "http://snomed.info/sct (20230731)");
  const cc = codec("DV_CODED_TEXT", "code");
  assertEquals(good(cc.toFhir(FEVER, ctx())).value, "LP74849-8");
  assert(bad(cc.toOpenEhr("final", ctx())).includes("fc-datatype-missing-hint"));
  const r = good(
    cc.toOpenEhr(
      "final",
      ctx({ terminology: "http://hl7.org/fhir/observation-status" }),
    ),
  ).value as any;
  assertEquals(r.defining_code.code_string, "final");
});

Deno.test("CODE_PHRASE <-> Coding / string / STRING <-> Coding", () => {
  const cp = {
    _type: "CODE_PHRASE",
    terminology_id: { _type: "TERMINOLOGY_ID", value: "http://loinc.org" },
    code_string: "LP74849-8",
    preferred_term: "Fever",
  };
  assertEquals(good(codec("CODE_PHRASE", "Coding").toFhir(cp, ctx())).value, {
    system: "http://loinc.org",
    code: "LP74849-8",
    display: "Fever",
  });
  assertEquals(
    good(codec("CODE_PHRASE", "string").toFhir(cp, ctx())).value,
    "http://loinc.org::LP74849-8",
  );
  assertEquals(
    (good(codec("CODE_PHRASE", "string").toOpenEhr("http://loinc.org::LP74849-8", ctx()))
      .value as any).code_string,
    "LP74849-8",
  );
  assert(
    bad(codec("CODE_PHRASE", "string").toOpenEhr("plain", ctx())).includes(
      "fc-datatype-unpairable",
    ),
  );
  assertEquals(good(codec("STRING", "Coding").toFhir("http://loinc.org::X", ctx())).value, {
    system: "http://loinc.org",
    code: "X",
  });
  assertEquals(
    good(codec("STRING", "Coding").toOpenEhr({ system: "s", code: "c" }, ctx())).value,
    "s::c",
  );
});

Deno.test("TERM_MAPPING <-> Coding: match is hard coded to `=`", () => {
  const c = codec("TERM_MAPPING", "Coding");
  const tm = FEVER.mappings[0];
  assertEquals(good(c.toFhir(tm, ctx())).value, {
    system: "http://snomed.info/sct",
    code: "386661006",
    display: "Fever3",
  });
  assertEquals(
    good(
      c.toOpenEhr(
        { system: "http://snomed.info/sct", code: "386661006", display: "Fever3" },
        ctx(),
      ),
    ).value,
    tm,
  );
  const w = good(c.toFhir({ ...tm, match: ">", purpose: { value: "x" } }, ctx()));
  assertEquals(w.codes, ["fc-datatype-lossy", "fc-datatype-lossy"]);
});

Deno.test("DV_TEXT <-> string / Coding / CodeableConcept", () => {
  roundTrip("DV_TEXT", "string", { _type: "DV_TEXT", value: "hello" });
  const cc = codec("DV_TEXT", "CodeableConcept");
  const t = { _type: "DV_TEXT", value: "Fever", mappings: [FEVER.mappings[0]] };
  assertEquals(good(cc.toFhir(t, ctx())).value, {
    text: "Fever",
    coding: [{ system: "http://snomed.info/sct", code: "386661006", display: "Fever3" }],
  });
  roundTrip("DV_TEXT", "CodeableConcept", t);
  assertEquals((good(cc.toOpenEhr({ coding: [{ code: "z" }] }, ctx())).value as any).value, "z");
  const co = codec("DV_TEXT", "Coding");
  assertEquals(
    (good(co.toOpenEhr({ system: "s", code: "c", display: "D" }, ctx())).value as any).value,
    "D",
  );
  assert(bad(co.toOpenEhr({ system: "s", code: "c" }, ctx())).includes("fc-datatype-invalid"));
  assertEquals(
    good(codec("DV_TEXT", "string").toFhir({ value: "x", hyperlink: {}, formatting: "b" }, ctx()))
      .codes,
    ["fc-datatype-lossy", "fc-datatype-lossy"],
  );
});

Deno.test("DV_QUANTITY <-> Quantity (spec table, oracle shape)", () => {
  const c = codec("DV_QUANTITY", "Quantity");
  const q = { _type: "DV_QUANTITY", magnitude: 500, units: "mm[Hg]" };
  assertEquals(good(c.toFhir(q, ctx())).value, {
    value: 500,
    unit: "mm[Hg]",
    system: "http://unitsofmeasure.org",
    code: "mm[Hg]",
  });
  const full = good(
    c.toFhir({
      ...q,
      units_display_name: "mmHg",
      magnitude_status: "<",
      precision: 1,
      accuracy: 2,
      normal_range: {},
    }, ctx()),
  );
  assertEquals(full.value, {
    value: 500,
    comparator: "<",
    unit: "mmHg",
    system: "http://unitsofmeasure.org",
    code: "mm[Hg]",
  });
  assertEquals(full.codes, ["fc-datatype-lossy", "fc-datatype-lossy", "fc-datatype-lossy"]);
  assertEquals(good(c.toOpenEhr(full.value, ctx())).value, {
    _type: "DV_QUANTITY",
    magnitude: 500,
    units: "mm[Hg]",
    units_system: "http://unitsofmeasure.org",
    units_display_name: "mmHg",
    magnitude_status: "<",
  });
  assertEquals(good(c.toFhir({ ...q, magnitude_status: "~" }, ctx())).codes, ["fc-datatype-lossy"]);
  assertEquals(good(c.toOpenEhr({ value: 3, unit: "kg" }, ctx())).value, {
    _type: "DV_QUANTITY",
    magnitude: 3,
    units: "kg",
  });
  assertEquals(good(c.toOpenEhr({ value: 3 }, ctx())).codes, ["fc-datatype-defaulted"]);
  assert(bad(c.toOpenEhr({ unit: "kg" }, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("DV_QUANTITY <-> integer / decimal primitives: units hard coded to 1", () => {
  assertEquals(good(codec("DV_QUANTITY", "integer").toOpenEhr(5, ctx())).value, {
    _type: "DV_QUANTITY",
    magnitude: 5,
    units: "1",
  });
  assertEquals(
    good(codec("DV_QUANTITY", "decimal").toFhir({ magnitude: 2.5, units: "1" }, ctx())).value,
    2.5,
  );
  assert(
    bad(codec("DV_QUANTITY", "integer").toFhir({ magnitude: 2.5, units: "1" }, ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
  assert(
    bad(codec("DV_QUANTITY", "integer").toOpenEhr(2.5, ctx())).includes("fc-datatype-invalid"),
  );
  assertEquals(
    good(codec("DV_QUANTITY", "decimal").toFhir({ magnitude: 1, units: "kg" }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
});

Deno.test("DV_COUNT <-> integer / Quantity / Count", () => {
  roundTrip("DV_COUNT", "integer", { _type: "DV_COUNT", magnitude: 7 });
  roundTrip("DV_COUNT", "Quantity", { _type: "DV_COUNT", magnitude: 7 });
  assertEquals(good(codec("DV_COUNT", "Count").toFhir({ magnitude: 7 }, ctx())).value, {
    value: 7,
    unit: "1",
    system: "http://unitsofmeasure.org",
    code: "1",
  });
  assert(bad(codec("DV_COUNT", "integer").toOpenEhr(1.5, ctx())).includes("fc-datatype-invalid"));
  assertEquals(
    good(codec("DV_COUNT", "Quantity").toOpenEhr({ value: 2, code: "kg" }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
  assertEquals(
    good(codec("DV_COUNT", "integer").toFhir({ magnitude: 1, normal_range: {} }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
});

Deno.test("DV_BOOLEAN <-> boolean", () => {
  roundTrip("DV_BOOLEAN", "boolean", { _type: "DV_BOOLEAN", value: false });
  roundTrip("DV_BOOLEAN", "boolean", { _type: "DV_BOOLEAN", value: true });
  assert(
    bad(codec("DV_BOOLEAN", "boolean").toOpenEhr("true", ctx())).includes("fc-datatype-invalid"),
  );
});

Deno.test("DV_PROPORTION <-> Ratio (D09: refuse non-percent unless carrier)", () => {
  const c = codec("DV_PROPORTION", "Ratio");
  const pct = { _type: "DV_PROPORTION", numerator: 40, denominator: 100, type: 2 };
  assertEquals(good(c.toFhir(pct, ctx())).value, {
    numerator: { value: 40 },
    denominator: { value: 100 },
  });
  assertEquals(
    good(
      c.toOpenEhr(
        { numerator: { value: 40 }, denominator: { value: 100 } },
        ctx({ proportionType: "percent" }),
      ),
    ).value,
    pct,
  );
  const ratio = { _type: "DV_PROPORTION", numerator: 1, denominator: 3, type: 0, precision: 2 };
  const refused = c.toFhir(ratio, ctx());
  assert(!refused.ok);
  assertEquals(
    refused.diagnostics.find((d) => d.code === "fc-datatype-refused")?.divergence,
    "D09",
  );
  const carried = good(c.toFhir(ratio, ctx({ proportionExtensions: true })));
  assertEquals((carried.value as any).extension, [{
    url: PROPORTION_KIND_EXTENSION,
    valueCode: "ratio",
  }]);
  assertEquals(carried.codes, ["fc-datatype-lossy"]);
  const back = good(c.toOpenEhr(carried.value, ctx({ proportionExtensions: true }))).value as any;
  assertEquals([back.numerator, back.denominator, back.type], [1, 3, 0]);
  // without carrier option and without hint the kind is unknown
  assertEquals(bad(c.toOpenEhr(carried.value, ctx())), ["fc-datatype-refused"]);
  assertEquals(
    good(
      c.toOpenEhr(
        { numerator: { value: 1 }, denominator: { value: 2 } },
        ctx({ proportionType: 3 }),
      ),
    ).value,
    { _type: "DV_PROPORTION", numerator: 1, denominator: 2, type: 3 },
  );
  assertEquals(good(c.toFhir({ ...pct, denominator: 50 }, ctx())).codes, [
    "fc-datatype-inconsistent",
  ]);
});

Deno.test("DV_PROPORTION <-> Quantity percent (D94)", () => {
  const c = codec("DV_PROPORTION", "Quantity");
  const refused = c.toOpenEhr({ value: 93, unit: "%", code: "%" }, ctx());
  assert(!refused.ok);
  assertEquals(
    refused.diagnostics.find((d) => d.code === "fc-datatype-unpairable")?.divergence,
    "D94",
  );
  assertEquals(
    good(
      c.toOpenEhr({ value: 93, unit: "%", code: "%" }, ctx({ proportionFromQuantity: true })),
    ).value,
    { _type: "DV_PROPORTION", numerator: 93, denominator: 100, type: 2 },
  );
});

Deno.test("DV_DATE / DV_DATE_TIME / DV_TIME: lexical preservation, partials (D08, R07)", () => {
  roundTrip("DV_DATE", "date", { _type: "DV_DATE", value: "2020-05" });
  roundTrip("DV_DATE", "date", { _type: "DV_DATE", value: "2020" });
  roundTrip("DV_DATE", "date", { _type: "DV_DATE", value: "2020-05-17" });
  const dt = codec("DV_DATE_TIME", "dateTime");
  roundTrip("DV_DATE_TIME", "dateTime", {
    _type: "DV_DATE_TIME",
    value: "2020-05-17T10:11:12.345+02:00",
  });
  roundTrip("DV_DATE_TIME", "dateTime", { _type: "DV_DATE_TIME", value: "2020-05-17T10:11:12Z" });
  roundTrip("DV_DATE_TIME", "dateTime", { _type: "DV_DATE_TIME", value: "2020-05" });
  // basic format is re-rendered extended; offset stays as written (lexical)
  assertEquals(
    good(dt.toFhir({ value: "20200517T101112,5+0200" }, ctx())).value,
    "2020-05-17T10:11:12.5+02:00",
  );
  // partial time gets padded with a note; missing offset is flagged
  const p = good(dt.toFhir({ value: "2020-05-17T10:11" }, ctx()));
  assertEquals(p.value, "2020-05-17T10:11:00");
  assertEquals(p.codes.sort(), ["fc-datatype-lossy", "fc-datatype-timezone-missing"]);
  assertEquals(
    good(dt.toFhir({ value: "2020-05-17T10:11:12+01:00", accuracy: { value: 1 } }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
  assert(bad(dt.toFhir({ value: "17.05.2020" }, ctx())).includes("fc-datatype-invalid"));
  assert(bad(dt.toOpenEhr("20200517", ctx())).includes("fc-datatype-invalid"));
});

Deno.test("DV_DATE_TIME normalised option converts to UTC (D08)", () => {
  const n = ctx({ dateTimeNormalisation: "normalised" });
  const dt = codec("DV_DATE_TIME", "dateTime");
  assertEquals(
    good(dt.toFhir({ value: "2020-05-17T23:30:00.250+02:00" }, n)).value,
    "2020-05-17T21:30:00.250Z",
  );
  assertEquals(
    good(dt.toFhir({ value: "2020-12-31T23:30:00-02:00" }, n)).value,
    "2021-01-01T01:30:00Z",
  );
  assertEquals(good(dt.toFhir({ value: "2020-05" }, n)).value, "2020-05");
  assertEquals(good(dt.toOpenEhr("2020-05-17T01:00:00+02:00", n)).value, {
    _type: "DV_DATE_TIME",
    value: "2020-05-16T23:00:00Z",
  });
});

Deno.test("DV_DATE_TIME <-> instant requires a full value; DV_DATE rejects time", () => {
  const i = codec("DV_DATE_TIME", "instant");
  roundTrip("DV_DATE_TIME", "instant", { _type: "DV_DATE_TIME", value: "2020-05-17T10:11:12.5Z" });
  assert(bad(i.toFhir({ value: "2020-05-17" }, ctx())).includes("fc-datatype-invalid"));
  assert(bad(i.toFhir({ value: "2020-05-17T10:11:12" }, ctx())).includes("fc-datatype-invalid"));
  assert(
    bad(codec("DV_DATE", "date").toFhir({ value: "2020-05-17T10:00:00Z" }, ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
  assert(
    bad(codec("DV_DATE", "date").toOpenEhr("2020-05-17T10:00:00Z", ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
});

Deno.test("DV_TIME <-> time", () => {
  const t = codec("DV_TIME", "time");
  roundTrip("DV_TIME", "time", { _type: "DV_TIME", value: "10:11:12.5" });
  assertEquals(good(t.toFhir({ value: "101112" }, ctx())).value, "10:11:12");
  assertEquals(good(t.toFhir({ value: "10:11" }, ctx())).value, "10:11:00");
  assertEquals(good(t.toFhir({ value: "10:11:12+01:00" }, ctx())).codes, ["fc-datatype-lossy"]);
  assert(bad(t.toOpenEhr("10:11", ctx())).includes("fc-datatype-invalid"));
});

Deno.test("DV_DURATION <-> Duration (UCUM table; composite normalisation R06)", () => {
  const d = codec("DV_DURATION", "Duration");
  const cases: Array<[string, number, string]> = [
    ["P2Y", 2, "a"],
    ["P3M", 3, "mo"],
    ["P2W", 2, "wk"],
    ["P10D", 10, "d"],
    ["PT4H", 4, "h"],
    ["PT30M", 30, "min"],
    ["PT15S", 15, "s"],
    ["PT1.5S", 1.5, "s"],
  ];
  for (const [iso, v, u] of cases) {
    const r = good(d.toFhir({ _type: "DV_DURATION", value: iso }, ctx()));
    assertEquals(r.value, { value: v, unit: u, system: "http://unitsofmeasure.org", code: u });
    assertEquals(r.codes, []);
    roundTrip("DV_DURATION", "Duration", { _type: "DV_DURATION", value: iso });
  }
  const exact = good(d.toFhir({ value: "P1DT2H" }, ctx()));
  assertEquals(exact.value.value, 26);
  assertEquals(exact.value.code, "h");
  assertEquals(exact.codes, ["fc-datatype-lossy"]);
  const drift = d.toFhir({ value: "P1Y2M" }, ctx());
  assert(drift.ok);
  assertEquals(drift.diagnostics[0].severity, "warning");
  assertEquals((drift.value as any).code, "mo");
  assertEquals(
    good(d.toOpenEhr({ value: 500, code: "ms", system: "http://unitsofmeasure.org" }, ctx())).value,
    { _type: "DV_DURATION", value: "PT0.5S" },
  );
  assert(bad(d.toOpenEhr({ value: 1, code: "us" }, ctx())).includes("fc-datatype-invalid"));
  assert(bad(d.toOpenEhr({ value: -1, code: "d" }, ctx())).includes("fc-datatype-invalid"));
  assert(bad(d.toFhir({ value: "PT" }, ctx())).includes("fc-datatype-invalid"));
  assertEquals(good(d.toOpenEhr({ value: 3, code: "d", comparator: ">" }, ctx())).codes, [
    "fc-datatype-lossy",
  ]);
});

Deno.test("DV_IDENTIFIER <-> Identifier", () => {
  const c = codec("DV_IDENTIFIER", "Identifier");
  const id = {
    _type: "DV_IDENTIFIER",
    id: "123",
    type: "http://hl7.org/fhir/v2/0203::MR",
    assigner: "Hospital A",
  };
  const f = good(c.toFhir({ ...id, issuer: "Org" }, ctx()));
  assertEquals(f.value, {
    value: "123",
    type: { coding: [{ system: "http://hl7.org/fhir/v2/0203", code: "MR" }] },
    assigner: { display: "Hospital A" },
  });
  assertEquals(f.codes, ["fc-datatype-lossy"]);
  assertEquals(good(c.toOpenEhr(f.value, ctx())).value, id);
  const o = good(
    c.toOpenEhr({
      system: "urn:x",
      use: "official",
      value: "9",
      type: { text: "plain" },
      assigner: { reference: "Organization/1" },
    }, ctx()),
  );
  assertEquals(o.value, {
    _type: "DV_IDENTIFIER",
    id: "9",
    type: "plain",
    assigner: "Organization/1",
  });
  assertEquals(o.codes, ["fc-datatype-lossy", "fc-datatype-lossy"]);
  assert(bad(c.toOpenEhr({ system: "x" }, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("PARTY_IDENTIFIED <-> Identifier (D95)", () => {
  const c = codec("PARTY_IDENTIFIED", "Identifier");
  const party = {
    _type: "PARTY_IDENTIFIED",
    identifiers: [{ _type: "DV_IDENTIFIER", id: "123", issuer: "1.2.3" }],
  };
  const refused = c.toFhir(party, ctx());
  assert(!refused.ok);
  assertEquals(
    refused.diagnostics.find((d) => d.code === "fc-datatype-unpairable")?.divergence,
    "D95",
  );
  assertEquals(
    good(c.toFhir(party, ctx({ partyIdentifiedIdentifier: true, identifierIssuerAsSystem: true })))
      .value,
    { value: "123", system: "1.2.3" },
  );
});

Deno.test("DV_URI / DV_EHR_URI / PARTY_IDENTIFIED", () => {
  roundTrip("DV_URI", "url", { _type: "DV_URI", value: "https://example.org/a" });
  roundTrip("DV_URI", "uri", { _type: "DV_URI", value: "urn:uuid:1" });
  roundTrip("DV_EHR_URI", "Reference", { _type: "DV_EHR_URI", value: "ehr:abc/ci1" });
  assert(
    bad(codec("DV_EHR_URI", "Reference").toOpenEhr({ reference: "Patient/1" }, ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
  const p = codec("PARTY_IDENTIFIED", "Reference");
  const party = {
    _type: "PARTY_IDENTIFIED",
    name: "Dr X",
    identifiers: [{ _type: "DV_IDENTIFIER", id: "77" }],
  };
  assertEquals(good(p.toFhir(party, ctx())).value, {
    identifier: { value: "77" },
    display: "Dr X",
  });
  roundTrip("PARTY_IDENTIFIED", "Reference", party);
  assertEquals(
    good(p.toFhir({ name: "n", identifiers: [{ id: "1" }, { id: "2" }] }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
  assert(
    bad(p.toOpenEhr({ reference: "Practitioner/1" }, ctx())).includes("fc-datatype-unpairable"),
  );
  assert(bad(p.toFhir({}, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("PARTY_SELF / PARTY_RELATED / PARTICIPATION", () => {
  const self = codec("PARTY_SELF", "Reference");
  assertEquals(good(self.toFhir({ _type: "PARTY_SELF" }, ctx())).value, {});
  assertEquals(good(self.toOpenEhr({}, ctx())).value, { _type: "PARTY_SELF" });
  assertEquals(
    good(self.toOpenEhr({ reference: "Patient/1" }, ctx())).codes,
    ["fc-datatype-lossy"],
  );

  const related = codec("PARTY_RELATED", "Reference");
  const party = {
    _type: "PARTY_RELATED",
    name: "Mother",
    identifiers: [{ _type: "DV_IDENTIFIER", id: "42" }],
    relationship: {
      _type: "DV_CODED_TEXT",
      value: "mother",
      defining_code: { code_string: "10" },
    },
  };
  const rf = good(related.toFhir(party, ctx()));
  assertEquals(rf.value, { identifier: { value: "42" }, display: "Mother" });
  assertEquals(rf.codes, ["fc-datatype-lossy"]);
  assertEquals(good(related.toOpenEhr(rf.value, ctx())).value._type, "PARTY_RELATED");

  const part = codec("PARTICIPATION", "BackboneElement");
  const participation = {
    _type: "PARTICIPATION",
    function: { _type: "DV_TEXT", value: "performer" },
    performer: { _type: "PARTY_IDENTIFIED", name: "Dr X" },
  };
  assertEquals(good(part.toFhir(participation, ctx())).value, {
    function: { text: "performer" },
    performer: { display: "Dr X" },
  });
  roundTrip("PARTICIPATION", "BackboneElement", {
    _type: "PARTICIPATION",
    function: { _type: "DV_TEXT", value: "performer" },
    performer: {
      _type: "PARTY_IDENTIFIED",
      name: "Dr X",
      identifiers: [{ _type: "DV_IDENTIFIER", id: "1" }],
    },
  });
});

Deno.test("POINT_EVENT / INTERVAL_EVENT / HISTORY whole-object codecs", () => {
  const point = codec("POINT_EVENT", "dateTime");
  const pe = {
    _type: "POINT_EVENT",
    time: { _type: "DV_DATE_TIME", value: "2024-02-21T09:55:00+01:00" },
  };
  assertEquals(good(point.toFhir(pe, ctx())).value, "2024-02-21T09:55:00+01:00");
  const back = good(point.toOpenEhr("2024-02-21T09:55:00+01:00", ctx()));
  assertEquals(back.value._type, "POINT_EVENT");
  assertEquals((back.value.time as { value: string }).value, "2024-02-21T09:55:00+01:00");
  assertEquals(back.value.math_function, undefined);

  const interval = codec("INTERVAL_EVENT", "Period");
  const ie = {
    _type: "INTERVAL_EVENT",
    time: { _type: "DV_DATE_TIME", value: "2024-01-01T00:00:00Z" },
    width: { _type: "DV_DURATION", value: "P1D" },
  };
  assertEquals(good(interval.toFhir(ie, ctx())).value, {
    start: "2024-01-01T00:00:00Z",
    end: "2024-01-02T00:00:00Z",
  });
  const ib = good(
    interval.toOpenEhr(
      { start: "2024-01-01T00:00:00Z", end: "2024-01-02T00:00:00Z" },
      ctx({
        eventDefaults: true,
      }),
    ),
  );
  assertEquals(ib.value._type, "INTERVAL_EVENT");
  assertEquals((ib.value.width as { value: string }).value, "P1D");
  assertEquals((ib.value.math_function as { value: string }).value, "actual");

  const event = codec("EVENT", "Period");
  assertEquals(good(event.toOpenEhr({ start: "2020-01-01" }, ctx())).value._type, "INTERVAL_EVENT");

  const hist = codec("HISTORY", "Timing");
  const hf = good(hist.toFhir({
    _type: "HISTORY",
    origin: { _type: "DV_DATE_TIME", value: "2020-01-01T00:00:00Z" },
    events: [pe],
  }, ctx()));
  assertEquals(hf.value, { event: ["2024-02-21T09:55:00+01:00"] });
  assert(hf.codes.includes("fc-datatype-unspecified"));
  const hb = good(hist.toOpenEhr({ event: ["2020-01-01T12:00:00Z"] }, ctx()));
  assertEquals(hb.value._type, "HISTORY");
  assertEquals((hb.value.events as unknown[]).length, 1);

  // D80 refuse
  assertEquals(
    hist.toOpenEhr({ event: ["2020-01-01T12:00:00Z"] }, ctx({ historyTimingMode: "refuse" })).ok,
    false,
  );
  // D81 period-duration
  const hpd = good(hist.toOpenEhr({
    event: ["2020-01-01T12:00:00Z"],
    repeat: { period: 1, periodUnit: "d", duration: 8, durationUnit: "h" },
  }, ctx({ historyTimingFields: "period-duration" })));
  assertEquals((hpd.value.period as { value: string }).value, "P1D");
  assertEquals((hpd.value.duration as { value: string }).value, "PT8H");
});

Deno.test("DV_ORDINAL <-> Quantity (D72)", () => {
  const c = codec("DV_ORDINAL", "Quantity");
  assertEquals(
    good(
      c.toFhir({
        _type: "DV_ORDINAL",
        value: 3,
        symbol: { value: "three", defining_code: { code_string: "at0003" } },
      }, ctx()),
    ).value,
    {
      value: 3,
      unit: "three",
      code: "at0003",
    },
  );
  assertEquals(good(c.toOpenEhr({ value: 2 }, ctx())).value.value, 2);
});

Deno.test("DV_INTERVAL <-> Range (R05)", () => {
  const c = codec("DV_INTERVAL", "Range");
  const iv = {
    _type: "DV_INTERVAL",
    lower: { _type: "DV_QUANTITY", magnitude: 70, units: "mg/dL" },
    upper: { _type: "DV_QUANTITY", magnitude: 100, units: "mg/dL" },
    lower_unbounded: false,
    upper_unbounded: false,
    lower_included: true,
    upper_included: true,
  };
  const f = good(c.toFhir(iv, ctx()));
  assertEquals((f.value as any).low.value, 70);
  assertEquals((f.value as any).high.code, "mg/dL");
  const back = good(c.toOpenEhr(f.value, ctx())).value as any;
  assertEquals(back.lower.magnitude, 70);
  assertEquals([back.lower_included, back.upper_included, back.lower_unbounded], [
    true,
    true,
    false,
  ]);
  assertEquals(good(c.toFhir({ ...iv, lower_included: false }, ctx())).codes, [
    "fc-datatype-lossy",
  ]);
  const half = good(c.toOpenEhr({ high: { value: 5, unit: "kg" } }, ctx())).value as any;
  assertEquals([half.lower_unbounded, half.lower_included, half.upper_included, half.lower], [
    true,
    false,
    true,
    undefined,
  ]);
  assert(bad(c.toOpenEhr({}, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("DV_INTERVAL <-> Period is refused unless the pairing is named (D28)", () => {
  const c = codec("DV_INTERVAL", "Period");
  const iv = {
    _type: "DV_INTERVAL",
    lower: { _type: "DV_DATE_TIME", value: "2020-05-17T10:00:00Z" },
    upper: { _type: "DV_DATE_TIME", value: "2020-05-18T10:00:00Z" },
  };
  const refused = c.toFhir(iv, ctx());
  assert(!refused.ok);
  assertEquals(refused.diagnostics[0].divergence, "D28");
  assertEquals(bad(c.toOpenEhr({ start: "2020" }, ctx())), ["fc-datatype-refused"]);
  const h = ctx({ intervalOf: "DV_DATE_TIME" });
  assertEquals(good(c.toFhir(iv, h)).value, {
    start: "2020-05-17T10:00:00Z",
    end: "2020-05-18T10:00:00Z",
  });
  const back = good(c.toOpenEhr({ start: "2020-05-17T10:00:00Z", end: "2020-05-18T10:00:00Z" }, h))
    .value as any;
  assertEquals(back.lower, { _type: "DV_DATE_TIME", value: "2020-05-17T10:00:00Z" });
  assertEquals(
    good(c.toOpenEhr({ start: "2020-05-17" }, ctx({ intervalOf: "DV_DATE" }))).value,
    {
      _type: "DV_INTERVAL",
      lower_unbounded: false,
      upper_unbounded: true,
      lower_included: true,
      upper_included: false,
      lower: { _type: "DV_DATE", value: "2020-05-17" },
    },
  );
});

Deno.test("DV_ORDINAL / DV_SCALE <-> CodeableConcept (spec example; value comes from the archetype)", () => {
  const symbol = {
    _type: "DV_CODED_TEXT",
    value: "PaO₂/FiO₂ 300-399 mmHg",
    defining_code: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "local" },
      code_string: "at0002",
    },
  };
  const ord = { _type: "DV_ORDINAL", value: 4, symbol };
  const c = codec("DV_ORDINAL", "CodeableConcept");
  const f = good(c.toFhir(ord, ctx()));
  assertEquals(f.value, {
    coding: [{ system: "local", code: "at0002" }],
    text: "PaO₂/FiO₂ 300-399 mmHg",
  });
  assertEquals(f.codes, ["fc-datatype-lossy"]);
  assertEquals(bad(c.toOpenEhr(f.value, ctx())), ["fc-datatype-missing-hint"]);
  assertEquals(good(c.toOpenEhr(f.value, ctx({ ordinalValue: 4 }))).value, ord);
  assert(
    bad(c.toOpenEhr(f.value, ctx({ ordinalValue: 4.5 }))).includes(
      "fc-datatype-missing-hint",
    ),
  );
  const s = good(
    codec("DV_SCALE", "CodeableConcept").toOpenEhr(
      f.value,
      ctx({ ordinalValue: 4.5 }),
    ),
  );
  assertEquals((s.value as any).value, 4.5);
  assert(s.codes.includes("fc-datatype-unspecified"));
});

Deno.test("DV_MULTIMEDIA <-> Attachment", () => {
  const c = codec("DV_MULTIMEDIA", "Attachment");
  const cp = (t: string, v: string) => ({
    _type: "CODE_PHRASE",
    terminology_id: { _type: "TERMINOLOGY_ID", value: t },
    code_string: v,
  });
  const mm = {
    _type: "DV_MULTIMEDIA",
    media_type: cp("IANA_media-types", "image/png"),
    data: "aGVsbG8=",
    size: 5,
    integrity_check: "abc=",
    integrity_check_algorithm: cp("openehr_integrity_check_algorithms", "SHA-1"),
    alternate_text: "alt",
    compression_algorithm: cp("x", "gz"),
  };
  const f = good(c.toFhir(mm, ctx()));
  assertEquals(f.value, { contentType: "image/png", data: "aGVsbG8=", size: 5, hash: "abc=" });
  assertEquals(f.codes, ["fc-datatype-lossy", "fc-datatype-lossy"]);
  const back = good(c.toOpenEhr(f.value, ctx())).value as any;
  assertEquals([
    back.media_type.code_string,
    back.size,
    back.integrity_check,
    back.integrity_check_algorithm.code_string,
  ], ["image/png", 5, "abc=", "SHA-1"]);
  assertEquals(
    (good(c.toOpenEhr({ contentType: "text/plain", data: "aGVsbG8=" }, ctx())).value as any).size,
    5,
  );
  assertEquals(
    good(c.toFhir({ ...mm, integrity_check_algorithm: cp("x", "SHA-256") }, ctx())).value.hash,
    undefined,
  );
  assertEquals(
    good(c.toOpenEhr({ contentType: "x/y", url: "http://u", size: 1, height: 3 }, ctx())).codes,
    ["fc-datatype-lossy"],
  );
  assert(
    bad(c.toOpenEhr({ contentType: "x/y", url: "http://u" }, ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
  assert(bad(c.toOpenEhr({ data: "AA==", size: 1 }, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("DV_PARSABLE <-> Attachment", () => {
  const c = codec("DV_PARSABLE", "Attachment");
  const p = { _type: "DV_PARSABLE", value: '{"a":"å"}', formalism: "application/json" };
  const f = good(c.toFhir(p, ctx()));
  assertEquals(f.value.contentType, "application/json");
  assertEquals(good(c.toOpenEhr(f.value, ctx())).value, p);
  assert(
    bad(c.toFhir({ value: "x", formalism: "GDL" }, ctx())).includes("fc-datatype-missing-hint"),
  );
  assertEquals(
    good(c.toFhir({ value: "x", formalism: "GDL" }, ctx({ contentType: "text/plain" })))
      .value.contentType,
    "text/plain",
  );
  assert(
    bad(c.toOpenEhr({ contentType: "text/plain", data: "***" }, ctx())).includes(
      "fc-datatype-invalid",
    ),
  );
});

Deno.test("NULL_FLAVOUR <-> data-absent-reason (spec table)", () => {
  const c = codec("NULL_FLAVOUR", "code");
  const nf = (code: string, value: string) => ({
    _type: "DV_CODED_TEXT",
    value,
    defining_code: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
      code_string: code,
    },
  });
  for (
    const [code, name, fhir] of [
      ["253", "no information", "unknown"],
      ["271", "unknown", "unknown"],
      ["272", "masked", "masked"],
      ["273", "not applicable", "not-applicable"],
    ] as const
  ) {
    assertEquals(good(c.toFhir({ null_flavour: nf(code, name) }, ctx())).value, fhir);
  }
  assertEquals(
    good(
      c.toFhir(
        { null_flavour: nf("253", "no information"), null_reason: { value: "not-asked" } },
        ctx(),
      ),
    ).value,
    "not-asked",
  );
  assertEquals(
    good(
      c.toFhir(
        { null_flavour: nf("273", "not applicable"), null_reason: { value: "not-asked" } },
        ctx(),
      ),
    ).codes,
    ["fc-datatype-inconsistent"],
  );
  assertEquals(
    good(
      c.toFhir({ null_flavour: nf("271", "unknown"), null_reason: { value: "free text" } }, ctx()),
    ).codes,
    ["fc-datatype-lossy"],
  );
  assertEquals(good(c.toOpenEhr("masked", ctx())).value, { null_flavour: nf("272", "masked") });
  assertEquals(good(c.toOpenEhr("not-performed", ctx())).value, {
    null_flavour: nf("253", "no information"),
    null_reason: { _type: "DV_TEXT", value: "not-performed" },
  });
  assertEquals(good(c.toOpenEhr("unknown", ctx())).value, { null_flavour: nf("271", "unknown") });
  assert(bad(c.toOpenEhr("nonsense", ctx())).includes("fc-datatype-invalid"));
});

Deno.test("codecs never throw on junk input", () => {
  for (const c of reg.list()) {
    for (const junk of [null, 5, "x", [], {}]) {
      assertEquals(typeof c.toFhir(junk, ctx()).ok, "boolean");
      assertEquals(typeof c.toOpenEhr(junk, ctx()).ok, "boolean");
    }
  }
});

Deno.test("D27: userSelected and termMappingMatch carriers when opted in", () => {
  const on = ctx({ userSelected: true, termMappingMatch: true });
  const cp = codec("CODE_PHRASE", "Coding");
  const coding = { system: "http://loinc.org", code: "X", userSelected: true };
  const o = good(cp.toOpenEhr(coding, on));
  assertEquals((o.value as any).userSelected, true);
  assertEquals(o.codes, []);
  assertEquals(good(cp.toFhir(o.value, on)).value, coding);
  // default: report loss, do not copy
  const off = good(cp.toOpenEhr(coding, ctx()));
  assertEquals((off.value as any).userSelected, undefined);
  assertEquals(off.codes, ["fc-datatype-lossy"]);

  const tm = codec("TERM_MAPPING", "Coding");
  const src = {
    _type: "TERM_MAPPING",
    match: ">",
    target: {
      _type: "CODE_PHRASE",
      terminology_id: { _type: "TERMINOLOGY_ID", value: "s" },
      code_string: "c",
    },
  };
  const f = good(tm.toFhir(src, on));
  assertEquals((f.value as any).extension, [{ url: TERM_MAPPING_MATCH_EXTENSION, valueCode: ">" }]);
  assertEquals(f.codes, []);
  assertEquals(good(tm.toOpenEhr(f.value, on)).value, src);
  assertEquals(good(tm.toFhir(src, ctx())).codes, ["fc-datatype-lossy"]);
});

Deno.test("hints remain an escape hatch for untyped rule leftovers", () => {
  const c = codec("DV_INTERVAL", "Period");
  const iv = { _type: "DV_INTERVAL", lower: { _type: "DV_DATE", value: "2020-05-17" } };
  const viaField = good(c.toFhir(iv, ctx({ intervalOf: "DV_DATE" })));
  const viaHints = good(c.toFhir(iv, ctx({ hints: { intervalOf: "DV_DATE" } })));
  assertEquals(viaField.value, viaHints.value);
  const p = codec("DV_PROPORTION", "Ratio");
  const r = { numerator: { value: 1 }, denominator: { value: 2 } };
  assertEquals(
    good(p.toOpenEhr(r, ctx({ hints: { proportionType: "fraction" } }))).value,
    { _type: "DV_PROPORTION", numerator: 1, denominator: 2, type: 3 },
  );
  const cc = codec("DV_CODED_TEXT", "code");
  assertEquals(
    (good(
      cc.toOpenEhr(
        "final",
        ctx({ hints: { terminology: "http://hl7.org/fhir/observation-status" } }),
      ),
    ).value as any)
      .defining_code.terminology_id.value,
    "http://hl7.org/fhir/observation-status",
  );
});

Deno.test("DV_TEXT <-> code (EventTiming / when.as(Enumeration))", () => {
  const c = codec("DV_TEXT", "code");
  assertEquals(good(c.toFhir({ _type: "DV_TEXT", value: "CD" }, ctx())).value, "CD");
  assertEquals(good(c.toOpenEhr("HS", ctx())).value, { _type: "DV_TEXT", value: "HS" });
});

Deno.test("D140: a FHIR date into DV_DATE_TIME keeps its lexical form or gains T00:00:00", () => {
  const c = reg.get("DV_DATE_TIME", "dateTime")!;
  const keep = c.toOpenEhr("2024-02-14", ctx());
  const mid = c.toOpenEhr("2024-02-14", ctx({ dateOnlyMidnight: true }));
  assert(keep.ok && mid.ok);
  assertEquals((keep.value as { value: string }).value, "2024-02-14");
  assertEquals((mid.value as { value: string }).value, "2024-02-14T00:00:00");
  const full = c.toOpenEhr("2024-02-14T10:00:00+01:00", ctx({ dateOnlyMidnight: true }));
  assert(full.ok);
  assertEquals((full.value as { value: string }).value, "2024-02-14T10:00:00+01:00");
});

Deno.test("DV_TEXT <-> HumanName", () => {
  const c = codec("DV_TEXT", "HumanName");
  assertEquals(good(c.toFhir({ _type: "DV_TEXT", value: "Rahel Hirsch" }, ctx())).value, {
    text: "Rahel Hirsch",
  });
  assertEquals(
    good(c.toOpenEhr({ given: ["Rahel"], family: "Hirsch" }, ctx())).value,
    { _type: "DV_TEXT", value: "Rahel Hirsch" },
  );
  assertEquals(
    good(c.toOpenEhr({ text: "Dr. Rahel Hirsch", given: ["Rahel"], family: "Hirsch" }, ctx()))
      .value,
    { _type: "DV_TEXT", value: "Dr. Rahel Hirsch" },
  );
  assert(bad(c.toOpenEhr({}, ctx())).includes("fc-datatype-invalid"));
});

Deno.test("D94: DV_PROPORTION percent <-> Quantity with proportion-kind extension", () => {
  const c = codec("DV_PROPORTION", "Quantity");
  const f = good(
    c.toFhir(
      { _type: "DV_PROPORTION", numerator: 37.6, denominator: 100, type: 2 },
      ctx({
        proportionFromQuantity: true,
      }),
    ),
  );
  assertEquals(f.value, {
    value: 37.6,
    unit: "percent",
    system: "http://unitsofmeasure.org",
    code: "%",
    extension: [{
      url: "http://openfhir.org/StructureDefinition/proportion-kind",
      valueString: "2",
    }],
  });
  assertEquals(
    good(c.toOpenEhr(f.value, ctx({ proportionFromQuantity: true }))).value,
    { _type: "DV_PROPORTION", numerator: 37.6, denominator: 100, type: 2 },
  );
});

Deno.test("D146 / D147 / D148: openfhir assigner format, omit units_display_name, and external_ref fallback", () => {
  const idc = codec("DV_IDENTIFIER", "Identifier");
  const openfhirCtx = ctx({ identifierAssignerOpenFhir: true });
  const f1 = good(
    idc.toFhir({ _type: "DV_IDENTIFIER", id: "1", assigner: "http://org::Org1" }, openfhirCtx),
  );
  assertEquals((f1.value as { assigner: unknown }).assigner, {
    identifier: { system: "http://org", value: "Org1" },
    display: "Org1",
  });
  assertEquals(
    (good(idc.toOpenEhr(f1.value, openfhirCtx)).value as { assigner: unknown }).assigner,
    "http://org::Org1",
  );
  const f2 = good(
    idc.toFhir({ _type: "DV_IDENTIFIER", id: "2", assigner: "Example Lab" }, openfhirCtx),
  );
  assertEquals((f2.value as { assigner: unknown }).assigner, {
    identifier: { system: "http://openehr.org/identifier/assigner", value: "Example Lab" },
    display: "Example Lab",
  });
  assertEquals(
    (good(idc.toOpenEhr(f2.value, openfhirCtx)).value as { assigner: unknown }).assigner,
    "Example Lab",
  );

  // D147: omit units_display_name
  const q = codec("DV_QUANTITY", "Quantity");
  assertEquals(
    (good(q.toOpenEhr({ value: 98, unit: "percent", code: "%" }, ctx())).value as Record<
      string,
      unknown
    >).units_display_name,
    "percent",
  );
  assertEquals(
    (good(
      q.toOpenEhr(
        { value: 98, unit: "percent", code: "%" },
        ctx({ omitQuantityUnitsDisplayName: true }),
      ),
    ).value as Record<string, unknown>).units_display_name,
    undefined,
  );

  // D148: PARTY_IDENTIFIED with name + assigner-only identifier + external_ref.id
  const refc = codec("PARTY_IDENTIFIED", "Reference");
  const party = {
    _type: "PARTY_IDENTIFIED",
    name: "name0",
    external_ref: { id: { value: "value0" }, namespace: "namespace0" },
    identifiers: [{ assigner: "assigner0" }],
  };
  assertEquals(
    good(refc.toFhir(party, ctx({ partyIdentifiedExternalRefFallback: true }))).value,
    { identifier: { system: "assigner0", value: "value0" }, display: "name0" },
  );
  // In spec mode without fallback, still preserve `name` as display and warn rather than dropping
  const specParty = good(refc.toFhir(party, ctx()));
  assertEquals(specParty.value, { display: "name0" });
  assert(!specParty.codes.includes("fc-datatype-error"));
});

Deno.test("#69: PARTICIPATION coded function/mode, time <-> period, actor/individual, and PARTY_RELATED", () => {
  const c = codec("PARTICIPATION", "BackboneElement");
  const part = {
    _type: "PARTICIPATION",
    function: {
      _type: "DV_CODED_TEXT",
      value: "performer",
      defining_code: {
        _type: "CODE_PHRASE",
        terminology_id: {
          _type: "TERMINOLOGY_ID",
          value: "http://terminology.hl7.org/CodeSystem/v3-ParticipationType",
        },
        code_string: "PRF",
      },
    },
    mode: { _type: "DV_TEXT", value: "in person" },
    performer: { _type: "PARTY_RELATED", name: "Next of Kin" },
    time: {
      _type: "DV_INTERVAL",
      lower: { _type: "DV_DATE_TIME", value: "2024-03-01T10:00:00Z" },
      upper: { _type: "DV_DATE_TIME", value: "2024-03-01T11:00:00Z" },
      lower_unbounded: false,
      upper_unbounded: false,
      lower_included: true,
      upper_included: true,
    },
  };
  const f = good(c.toFhir(part, ctx()));
  assertEquals(f.value.function, {
    coding: [{
      system: "http://terminology.hl7.org/CodeSystem/v3-ParticipationType",
      code: "PRF",
    }],
    text: "performer",
  });
  assertEquals(f.value.mode, { text: "in person" });
  assertEquals(f.value.performer, { display: "Next of Kin" });
  assertEquals(f.value.period, {
    start: "2024-03-01T10:00:00Z",
    end: "2024-03-01T11:00:00Z",
  });

  const back = good(
    c.toOpenEhr(
      {
        function: f.value.function,
        mode: { text: "in person" },
        actor: { display: "Dr. Actor" },
        period: { start: "2024-03-01T10:00:00Z", end: "2024-03-01T11:00:00Z" },
      },
      ctx({ hints: { partyType: "PARTY_RELATED" } }),
    ),
  );
  assertEquals(back.value.function._type, "DV_CODED_TEXT");
  assertEquals(back.value.mode, { _type: "DV_TEXT", value: "in person" });
  assertEquals(back.value.performer, { _type: "PARTY_RELATED", name: "Dr. Actor" });
  assertEquals(back.value.time._type, "DV_INTERVAL");
  assertEquals(back.value.time.lower.value, "2024-03-01T10:00:00Z");

  // Also accepts `individual` alias (R4 CareTeam / Procedure performer variants)
  const ind = good(c.toOpenEhr({ individual: { display: "Nurse Lee" } }, ctx()));
  assertEquals(ind.value.performer, { _type: "PARTY_IDENTIFIED", name: "Nurse Lee" });
});

Deno.test("#69 / D150: decimalPrecision, extractLexicalDecimals, and quantityPrecision", () => {
  assertEquals(decimalPrecision(12.3), 1);
  assertEquals(decimalPrecision("12.30"), 2);
  assertEquals(decimalPrecision("100"), 0);
  assertEquals(decimalPrecision("1.5e-2"), 3);

  const raw =
    '{"resourceType":"Observation","valueQuantity":{"value":12.30,"unit":"mg"},"component":[{"valueQuantity":{"value":80.0}}]}';
  const lex = extractLexicalDecimals(raw);
  assertEquals(lex.get("/valueQuantity/value"), "12.30");
  assertEquals(lex.get("/component/0/valueQuantity/value"), "80.0");

  const q = codec("DV_QUANTITY", "Quantity");
  // Default spec/omit: no `precision` key invented
  assertEquals(
    good(q.toOpenEhr({ value: 12.3, unit: "mg" }, ctx())).value.precision,
    undefined,
  );
  // D150 lexical mode with raw lexeme preserving trailing zero
  assertEquals(
    good(
      q.toOpenEhr(
        { value: 12.3, unit: "mg" },
        ctx({ quantityPrecision: "lexical", lexicalValue: "12.30" }),
      ),
    ).value.precision,
    2,
  );

  // Primitive decimal -> DV_QUANTITY respects D150 too
  const d = codec("DV_QUANTITY", "decimal");
  assertEquals(good(d.toOpenEhr(5.25, ctx())).value.precision, undefined);
  assertEquals(
    good(
      d.toOpenEhr(5.2, ctx({ quantityPrecision: "lexical", lexicalValue: "5.20" })),
    ).value.precision,
    2,
  );
});

Deno.test("#69: DV_INTERVAL <-> Range handles DV_COUNT bounds and referenceRange R05 diagnostics", () => {
  const c = codec("DV_INTERVAL", "Range");
  const cntIv = {
    _type: "DV_INTERVAL",
    lower: { _type: "DV_COUNT", magnitude: 1 },
    upper: { _type: "DV_COUNT", magnitude: 5 },
    lower_unbounded: false,
    upper_unbounded: false,
    lower_included: true,
    upper_included: true,
  };
  const fhirRange = good(c.toFhir(cntIv, ctx()));
  assertEquals(fhirRange.value, { low: { value: 1 }, high: { value: 5 } });

  const backCnt = good(
    c.toOpenEhr(
      {
        low: { value: 1 },
        high: { value: 5 },
        text: "1 to 5",
        type: { coding: [{ code: "normal" }] },
      },
      ctx({ hints: { intervalOf: "DV_COUNT" } }),
    ),
  );
  assertEquals(backCnt.value.lower, { _type: "DV_COUNT", magnitude: 1 });
  assertEquals(backCnt.value.upper, { _type: "DV_COUNT", magnitude: 5 });
  assertEquals(
    backCnt.codes.filter((k) => k === "fc-datatype-lossy").length,
    2,
  );
});

Deno.test("#75: openehrTypesFor and isCompatiblePair inverse registry queries", () => {
  const ccTypes = reg.openehrTypesFor("CodeableConcept");
  assert(ccTypes.includes("DV_CODED_TEXT"));
  assert(ccTypes.includes("DV_TEXT"));
  assert(ccTypes.includes("DV_ORDINAL"));
  assert(ccTypes.includes("DV_SCALE"));
  assertEquals(new Set(ccTypes).size, ccTypes.length);

  const qtyTypes = reg.openehrTypesFor("Quantity");
  assert(qtyTypes.includes("DV_QUANTITY"));
  assert(qtyTypes.includes("DV_COUNT"));
  assert(qtyTypes.includes("DV_ORDINAL"));
  assert(qtyTypes.includes("DV_PROPORTION"));

  assertEquals(reg.openehrTypesFor("NonExistentFhirType"), []);

  // Compatible pairs
  assertEquals(reg.isCompatiblePair("DV_QUANTITY", "Quantity"), true);
  assertEquals(reg.isCompatiblePair("DV_CODED_TEXT", "CodeableConcept"), true);
  assertEquals(reg.isCompatiblePair("DV_DATE_TIME", "dateTime"), true);
  assertEquals(reg.isCompatiblePair("DV_BOOLEAN", "boolean"), true);
  assertEquals(reg.isCompatiblePair("PARTY_IDENTIFIED", "Reference"), true);

  // Incompatible / unknown pairs
  assertEquals(reg.isCompatiblePair("DV_QUANTITY", "Period"), false);
  assertEquals(reg.isCompatiblePair("DV_BOOLEAN", "Quantity"), false);
  assertEquals(reg.isCompatiblePair("DV_SCALE", "string"), false);
  assertEquals(reg.isCompatiblePair("DV_UNKNOWN", "string"), false);
  assertEquals(reg.isCompatiblePair("DV_TEXT", "UnknownType"), false);

  // Symmetry between fhirTypesFor and openehrTypesFor
  for (const c of reg.list()) {
    assert(reg.isCompatiblePair(c.openehrType, c.fhirType));
    assert(reg.fhirTypesFor(c.openehrType).includes(c.fhirType));
    assert(reg.openehrTypesFor(c.fhirType).includes(c.openehrType));
  }
});
