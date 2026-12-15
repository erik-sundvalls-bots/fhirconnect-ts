/**
 * Tests for EngineOptions.trace (#74): opt-in rule execution trace, RFC 6901 output pointers,
 * conditionVerdicts, codecs, FLAT key attribution, rulesForOutputPointer, and zero-overhead
 * invariance between trace: true / trace: false / omitted.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { compile, type CompiledProgram } from "@fhirconnect/compile";
import {
  defaultsFor,
  type EngineOptions,
  initEngine,
  rulesForOutputPointer,
  type RuleTraceEntry,
  toFhir,
  toOpenEhr,
} from "./mod.ts";
import {
  escapeJsonPointer,
  joinJsonPointer,
  pointerExists,
  rulesForOutputPointer as subpathRulesForOutputPointer,
  type RuleTraceEntry as SubpathRuleTraceEntry,
  Tracer,
} from "@fhirconnect/engine/trace";
import { type MappingFile, parseMappingFile } from "@fhirconnect/model";
import { indexOptXml, type OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import { loadGoldenJobs } from "../bench/corpus.ts";
import type { BenchJob } from "../bench/types.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
await initEngine({ resourceTypes: "*" });

const templates = new Map<string, OpenEhrTemplateIndex>();
const fileSets = new Map<string, MappingFile[]>();

async function* walkYaml(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory) yield* walkYaml(p);
    else if (/\.ya?ml$/i.test(e.name)) yield p;
  }
}

async function compileJob(
  job: BenchJob,
  profile: EngineOptions["profile"] = "spec",
): Promise<{ program: CompiledProgram; template: OpenEhrTemplateIndex }> {
  let tpl = templates.get(job.opt!);
  if (!tpl) {
    tpl = indexOptXml(await Deno.readTextFile(join(root, job.opt!)));
    templates.set(job.opt!, tpl);
  }
  let files = fileSets.get(job.modelsDir!);
  if (!files) {
    files = [];
    for await (const p of walkYaml(join(root, job.modelsDir!))) {
      const r = parseMappingFile(p, await Deno.readTextFile(p), { schema: "source-patched" });
      if (r.file) files.push(r.file);
    }
    fileSets.set(job.modelsDir!, files);
  }
  const contextPath = join(root, job.context);
  const set = [...files];
  let ctxFile = set.find((f) => f.source.path === contextPath);
  if (!ctxFile) {
    ctxFile = parseMappingFile(contextPath, await Deno.readTextFile(contextPath), {
      schema: "source-patched",
    }).file;
    if (ctxFile) set.push(ctxFile);
  }
  assert(ctxFile, `cannot parse context ${job.context}`);
  const d = defaultsFor(profile);
  const c = compile({ files: set }, ctxFile.name, tpl, {
    resolution: "first-wins",
    extensionOrder: d.extensionOrder,
    caretSemantics: d.caretSemantics,
    unresolvedName: d.unresolvedName,
    missingTemplateNode: d.missingTemplateNode,
    contextResolution: d.contextResolution,
    nameMismatchResolve: d.nameMismatchResolve,
    slotNameMismatch: d.slotNameMismatch,
    compositionSlotArchetype: d.compositionSlotArchetype,
    contextFile: contextPath,
  });
  assert(c.program, `compile failed for ${job.context}: ${JSON.stringify(c.diagnostics)}`);
  return { program: c.program, template: tpl };
}

function unescapeToken(seg: string): string {
  return seg.replace(/~1/g, "/").replace(/~0/g, "~");
}

function resolveJsonPointer(rootObj: unknown, ptr: string): unknown {
  if (ptr === "") return rootObj;
  assert(ptr.startsWith("/"), `expected RFC 6901 pointer starting with '/': ${ptr}`);
  let cur: unknown = rootObj;
  for (const rawSeg of ptr.slice(1).split("/")) {
    assert(
      cur !== null && cur !== undefined && typeof cur === "object",
      `cannot traverse segment '${rawSeg}' in pointer '${ptr}'`,
    );
    const key = unescapeToken(rawSeg);
    if (Array.isArray(cur)) {
      assert(/^\d+$/.test(key), `expected array index at '${rawSeg}' in '${ptr}'`);
      const idx = Number(key);
      assert(idx >= 0 && idx < cur.length, `array index out of bounds at '${ptr}'`);
      cur = cur[idx];
    } else {
      assert(Object.prototype.hasOwnProperty.call(cur, key), `missing key '${key}' in '${ptr}'`);
      cur = (cur as Record<string, unknown>)[key];
    }
  }
  return cur;
}

function assertAllPointersResolve(
  trace: ReadonlyArray<RuleTraceEntry>,
  canonicalOrBundle: unknown,
  flat?: Record<string, unknown>,
): void {
  for (const entry of trace) {
    assert(entry.ruleId.length > 0, "ruleId must be non-empty");
    assert(entry.origin.file.length > 0, `missing origin.file for ${entry.ruleId}`);
    assert(entry.origin.yamlPath.length > 0, `missing origin.yamlPath for ${entry.ruleId}`);
    if (entry.writtenPointers.length > 0) {
      assertEquals(
        entry.outcome,
        "applied",
        `rule ${entry.ruleId} wrote pointers (${
          entry.writtenPointers.join(", ")
        }) but outcome was ${entry.outcome}`,
      );
    }
    for (const ptr of entry.writtenPointers) {
      if (ptr.startsWith("/")) {
        const val = resolveJsonPointer(canonicalOrBundle, ptr);
        assert(val !== undefined, `pointer ${ptr} resolved to undefined (rule ${entry.ruleId})`);
      } else {
        assert(
          flat,
          `non-JSON-pointer '${ptr}' emitted without flat output (rule ${entry.ruleId})`,
        );
        assert(
          Object.prototype.hasOwnProperty.call(flat, ptr) && flat[ptr] !== undefined,
          `FLAT key '${ptr}' not found in flat output (rule ${entry.ruleId})`,
        );
      }
    }
  }
}

function findJob(direction: "tofhir" | "toopenehr", substr: string, corpus?: string): BenchJob {
  const j = jobs.find((x) =>
    x.direction === direction &&
    (x.id.includes(substr) || x.context.includes(substr)) &&
    (!corpus || x.corpus === corpus)
  );
  assert(j, `golden job missing: ${direction} / ${substr}`);
  return j;
}

Deno.test("trace subpath export, RFC 6901 escaping, and rulesForOutputPointer prefix semantics", () => {
  // Verify runtime parity between main entry export and @fhirconnect/engine/trace subpath.
  assertEquals(rulesForOutputPointer, subpathRulesForOutputPointer);

  assertEquals(escapeJsonPointer("a/b~c"), "a~1b~0c");
  assertEquals(joinJsonPointer("/entry/0", "a/b~c"), "/entry/0/a~1b~0c");

  const doc = {
    entry: [{ resource: { meta: { "tag/name~v1": "ok" } } }],
  };
  assert(pointerExists(doc, "/entry/0/resource/meta/tag~1name~0v1"));
  assert(!pointerExists(doc, "/entry/0/resource/meta/tag~1missing"));

  const entries: SubpathRuleTraceEntry[] = [
    {
      ruleId: "container",
      origin: { file: "m.yaml", yamlPath: "mappings[0]" },
      direction: "openehr->fhir",
      outcome: "applied",
      readPaths: ["/content[at0001]"],
      writtenPointers: ["/entry/0/resource"],
    },
    {
      ruleId: "leaf",
      origin: { file: "m.yaml", yamlPath: "mappings[1]" },
      direction: "openehr->fhir",
      outcome: "applied",
      readPaths: ["/content[at0001]/data[at0002]/items[at0004]"],
      writtenPointers: ["/entry/0/resource/component/0/valueQuantity"],
      codec: "DV_QUANTITY|Quantity",
    },
    {
      ruleId: "flat-bp",
      origin: { file: "m.yaml", yamlPath: "mappings[1]" },
      direction: "fhir->openehr",
      outcome: "applied",
      readPaths: ["Observation.component.valueQuantity"],
      writtenPointers: [
        "/content/0/data/events/0/data/items/0/value",
        "blood_pressure/blood_pressure/systolic|magnitude",
        "blood_pressure/blood_pressure/systolic|unit",
      ],
      codec: "DV_QUANTITY|Quantity",
    },
  ];

  // Longest prefix matches leaf over container when querying inside valueQuantity.
  assertEquals(
    subpathRulesForOutputPointer(entries, "/entry/0/resource/component/0/valueQuantity/value").map(
      (r) => r.ruleId,
    ),
    ["leaf"],
  );
  // Querying container-only property matches container rule.
  assertEquals(
    subpathRulesForOutputPointer(entries, "/entry/0/resource/status").map((r) => r.ruleId),
    ["container"],
  );
  // Querying canonical pointer and FLAT keys both resolve flat-bp.
  assertEquals(
    subpathRulesForOutputPointer(entries, "/content/0/data/events/0/data/items/0/value/magnitude")
      .map((r) => r.ruleId),
    ["flat-bp"],
  );
  assertEquals(
    subpathRulesForOutputPointer(entries, "blood_pressure/blood_pressure/systolic|magnitude").map(
      (r) => r.ruleId,
    ),
    ["flat-bp"],
  );
  assertEquals(
    subpathRulesForOutputPointer(entries, "blood_pressure/blood_pressure/systolic").map((r) =>
      r.ruleId
    ),
    ["flat-bp"],
  );

  // Outcome precedence in Tracer: applied > error > skipped-condition > skipped-direction > skipped-empty
  const tracer = new Tracer([
    { id: "r1", direction: "bidirectional", origin: { file: "a.yaml", yamlPath: "m[0]" } } as never,
    { id: "r2", direction: "openehr->fhir", origin: { file: "a.yaml", yamlPath: "m[1]" } } as never,
  ], "fhir->openehr");
  tracer.setOutcome("r1", "skipped-condition");
  tracer.setOutcome("r1", "error");
  tracer.setOutcome("r1", "applied");
  const out = tracer.finalizeOpenEhr({}, {});
  assertEquals(out[0].outcome, "applied");
  assertEquals(out[1].outcome, "skipped-direction");
});

Deno.test("toFhir & toOpenEhr (emitFlat) on simple-blood-pressure: zero overhead + exact provenance", async () => {
  // 1. toFhir on simple-blood-pressure
  const tfJob = findJob("tofhir", "simple-blood-pressure");
  const { program, template } = await compileJob(tfJob, "spec");
  const baseOpts: EngineOptions = {
    profile: "spec",
    template,
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const rOmit = toFhir(tfJob.input, program, baseOpts);
  const rFalse = toFhir(tfJob.input, program, { ...baseOpts, trace: false });
  const rTrue = toFhir(tfJob.input, program, { ...baseOpts, trace: true });

  assertEquals(rOmit.trace, undefined);
  assertEquals("trace" in rOmit, false);
  assertEquals(rFalse.trace, undefined);
  assertEquals("trace" in rFalse, false);
  assertEquals(rTrue.bundle, rOmit.bundle);
  assertEquals(rTrue.bundle, rFalse.bundle);
  assertEquals(rTrue.diagnostics, rOmit.diagnostics);
  assertEquals(rTrue.diagnostics, rFalse.diagnostics);

  assert(rTrue.trace && rTrue.trace.length > 0, "expected trace entries");
  assertAllPointersResolve(rTrue.trace, rTrue.bundle);

  const qtyRules = rTrue.trace.filter((e) =>
    e.outcome === "applied" && e.codec === "DV_QUANTITY|Quantity"
  );
  assert(qtyRules.length >= 2, `expected systolic & diastolic DV_QUANTITY|Quantity rules`);
  const firstQtyPtr = qtyRules[0].writtenPointers.find((p) => p.includes("valueQuantity"));
  assert(firstQtyPtr, `expected valueQuantity pointer in ${JSON.stringify(qtyRules[0])}`);
  const hitByLeaf = rulesForOutputPointer(rTrue.trace, `${firstQtyPtr}/value`);
  assert(
    hitByLeaf.some((h) => h.ruleId === qtyRules[0].ruleId),
    `rulesForOutputPointer('${firstQtyPtr}/value') should include ${qtyRules[0].ruleId}`,
  );
  assert(
    qtyRules[0].readPaths.length > 0,
    `expected readPaths populated on ${qtyRules[0].ruleId}`,
  );

  // Check feederAudit mappingCode if present in simple-blood-pressure
  const feederRule = rTrue.trace.find((e) => e.codec === "feederAudit");
  if (feederRule) {
    assertEquals(feederRule.codec, "feederAudit");
    if (feederRule.outcome === "applied") {
      assert(feederRule.writtenPointers.length > 0);
    } else {
      assertEquals(feederRule.outcome, "skipped-empty");
    }
  }

  // 2. Round-trip toOpenEhr with emitFlat on simple-blood-pressure
  const oeBaseOpts: EngineOptions = {
    profile: "spec",
    template,
    emitFlat: true,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const oeOmit = toOpenEhr(rTrue.bundle, program, template, oeBaseOpts);
  const oeFalse = toOpenEhr(rTrue.bundle, program, template, {
    ...oeBaseOpts,
    trace: false,
  });
  const oeTrue = toOpenEhr(rTrue.bundle, program, template, {
    ...oeBaseOpts,
    trace: true,
  });

  assertEquals(oeOmit.trace, undefined);
  assertEquals("trace" in oeOmit, false);
  assertEquals(oeFalse.trace, undefined);
  assertEquals("trace" in oeFalse, false);
  assertEquals(oeTrue.canonicalJson, oeOmit.canonicalJson);
  assertEquals(oeTrue.canonicalJson, oeFalse.canonicalJson);
  assertEquals(oeTrue.composition, oeOmit.composition);
  assertEquals(oeTrue.flat, oeOmit.flat);
  assertEquals(oeTrue.diagnostics, oeOmit.diagnostics);

  const oeTrace = oeTrue.trace!;
  assert(oeTrace && oeTrace.length > 0);
  const flatMap = oeTrue.flat as Record<string, unknown>;
  assertAllPointersResolve(oeTrace, oeTrue.canonicalJson, flatMap);

  const oeQtyRules = oeTrace.filter((e) =>
    e.outcome === "applied" && e.codec === "DV_QUANTITY|Quantity"
  );
  assert(oeQtyRules.length >= 2, "expected systolic & diastolic DV_QUANTITY|Quantity rules");
  const jsonPtr = oeQtyRules[0].writtenPointers.find((p) => p.startsWith("/"));
  const flatKey = oeQtyRules[0].writtenPointers.find((p) => !p.startsWith("/"));
  assert(jsonPtr, `expected canonical JSON pointer on ${oeQtyRules[0].ruleId}`);
  assert(flatKey, `expected FLAT key pointer on ${oeQtyRules[0].ruleId}`);
  assert(
    rulesForOutputPointer(oeTrace, `${jsonPtr}/magnitude`).some((e) =>
      e.ruleId === oeQtyRules[0].ruleId
    ),
  );
  assert(
    rulesForOutputPointer(oeTrace, flatKey).some((e) => e.ruleId === oeQtyRules[0].ruleId),
  );
});

Deno.test("stu3-blood-pressure nested hierarchy split produces multi-entry Observation trace", async () => {
  const tfJob = findJob("tofhir", "stu3_blood_pressure");
  const { program, template } = await compileJob(tfJob, "openfhir-compat");
  const opts: EngineOptions = {
    profile: "openfhir-compat",
    template,
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const rNo = toFhir(tfJob.input, program, opts);
  const rYes = toFhir(tfJob.input, program, { ...opts, trace: true });

  assertEquals(rYes.bundle, rNo.bundle);
  assertEquals(rYes.diagnostics, rNo.diagnostics);
  const trace = rYes.trace!;
  assertAllPointersResolve(trace, rYes.bundle);

  const qtyRules = trace.filter((e) =>
    e.outcome === "applied" && e.codec === "DV_QUANTITY|Quantity"
  );
  const allEntryIndices = new Set(
    qtyRules.flatMap((e) =>
      e.writtenPointers.map((p) => /^\/entry\/(\d+)\//.exec(p)?.[1]).filter(Boolean)
    ),
  );
  assert(
    allEntryIndices.size >= 2,
    `expected split Observations across >=2 bundle entries, got entries: ${
      [...allEntryIndices].join(", ")
    }`,
  );

  // Verify entry 0 and entry 1 pointers both resolve via rulesForOutputPointer.
  const entry0Ptr = qtyRules.flatMap((e) => e.writtenPointers).find((p) =>
    p.startsWith("/entry/0/")
  );
  const entry1Ptr = qtyRules.flatMap((e) => e.writtenPointers).find((p) =>
    p.startsWith("/entry/1/")
  );
  assert(entry0Ptr && entry1Ptr);
  assert(rulesForOutputPointer(trace, `${entry0Ptr}/value`).length > 0);
  assert(rulesForOutputPointer(trace, `${entry1Ptr}/value`).length > 0);
});

Deno.test("NEWS2 toOpenEhr & toFhir captures slotFhirCondition verdicts and skipped-condition rules", async () => {
  const oeJob = findJob("toopenehr", "NEWS2_Context");
  const oeCompiled = await compileJob(oeJob, "spec");
  const oeOpts: EngineOptions = {
    profile: "spec",
    template: oeCompiled.template,
    emitFlat: true,
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const oeInput = oeJob.input as Parameters<typeof toOpenEhr>[0];
  const oeNo = toOpenEhr(oeInput, oeCompiled.program, oeCompiled.template, oeOpts);
  const oeYes = toOpenEhr(oeInput, oeCompiled.program, oeCompiled.template, {
    ...oeOpts,
    trace: true,
  });
  assertEquals(oeYes.canonicalJson, oeNo.canonicalJson);
  assertEquals(oeYes.flat, oeNo.flat);
  assertEquals(oeYes.diagnostics, oeNo.diagnostics);
  assertAllPointersResolve(
    oeYes.trace!,
    oeYes.canonicalJson,
    oeYes.flat as Record<string, unknown>,
  );

  const verdicts = oeYes.trace!.flatMap((e) =>
    (e.conditionVerdicts ?? []).map((v) => ({ ruleId: e.ruleId, outcome: e.outcome, ...v }))
  );
  assert(verdicts.some((v) => v.side === "fhir" && v.passed), "expected passing fhir verdict");

  // Also test with a single-Observation subset bundle so unmatched slots emit passed: false / skipped-condition
  const srcBundle = oeJob.input as {
    resourceType: string;
    entry: Array<{ resource?: { resourceType?: string } }>;
  };
  const firstObsIdx = srcBundle.entry.findIndex((e) => e.resource?.resourceType === "Observation");
  if (firstObsIdx >= 0) {
    const trimmed = {
      ...srcBundle,
      entry: srcBundle.entry.filter((e, idx) =>
        e.resource?.resourceType !== "Observation" || idx === firstObsIdx
      ),
    };
    const sub = toOpenEhr(trimmed, oeCompiled.program, oeCompiled.template, {
      ...oeOpts,
      emitFlat: false,
      trace: true,
    });
    const skippedCond = sub.trace!.filter((e) =>
      e.outcome === "skipped-condition" &&
      (e.conditionVerdicts ?? []).some((v) => v.side === "fhir" && !v.passed)
    );
    assert(
      skippedCond.length > 0,
      "expected skipped-condition entries with passed: false fhir conditionVerdicts for unmatched slots",
    );
  }

  // NEWS2 toFhir multi-entry Bundle
  const tfJob = findJob("tofhir", "NEWS2_Context");
  const tfCompiled = await compileJob(tfJob, "spec");
  const tfYes = toFhir(tfJob.input, tfCompiled.program, {
    profile: "spec",
    template: tfCompiled.template,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
    trace: true,
  });
  assertAllPointersResolve(tfYes.trace!, tfYes.bundle);
  assert((tfYes.bundle.entry?.length ?? 0) >= 2);
});

Deno.test("KDS Diagnose & Medikationseintrag capture openehrCondition verdicts, skipped-direction, and mappingCode codecs", async () => {
  // KDS Diagnose toOpenEhr -> round-trip toFhir: exercises fhirCondition and openehrCondition verdicts
  const diagJob = findJob("toopenehr", "KDS_diagnose", "core");
  const diagCompiled = await compileJob(diagJob, "openfhir-compat");
  const diagOeOpts: EngineOptions = {
    profile: "openfhir-compat",
    template: diagCompiled.template,
    emitFlat: true,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const diagOeInput = diagJob.input as Parameters<typeof toOpenEhr>[0];
  const diagOeNo = toOpenEhr(diagOeInput, diagCompiled.program, diagCompiled.template, diagOeOpts);
  const diagOeYes = toOpenEhr(diagOeInput, diagCompiled.program, diagCompiled.template, {
    ...diagOeOpts,
    trace: true,
  });
  assertEquals(diagOeYes.canonicalJson, diagOeNo.canonicalJson);
  assertEquals(diagOeYes.flat, diagOeNo.flat);
  assertEquals(diagOeYes.diagnostics, diagOeNo.diagnostics);
  assertAllPointersResolve(
    diagOeYes.trace!,
    diagOeYes.canonicalJson,
    diagOeYes.flat as Record<string, unknown>,
  );

  const diagOpts: EngineOptions = {
    profile: "openfhir-compat",
    template: diagCompiled.template,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const diagNo = toFhir(diagOeYes.canonicalJson, diagCompiled.program, diagOpts);
  const diagYes = toFhir(diagOeYes.canonicalJson, diagCompiled.program, {
    ...diagOpts,
    trace: true,
  });
  assertEquals(diagYes.bundle, diagNo.bundle);
  assertEquals(diagYes.diagnostics, diagNo.diagnostics);
  assertAllPointersResolve(diagYes.trace!, diagYes.bundle);

  const oeVerdicts = diagYes.trace!.flatMap((e) =>
    (e.conditionVerdicts ?? []).filter((v) => v.side === "openehr")
  );
  assert(oeVerdicts.length > 0, "expected openehr conditionVerdicts on KDS_diagnose round-trip");
  assert(
    diagYes.trace!.some((e) =>
      e.outcome === "skipped-condition" ||
      (e.conditionVerdicts ?? []).some((v) => v.side === "openehr" && v.passed)
    ),
    "expected openehrCondition outcomes on KDS_diagnose",
  );

  // Also verify Vitalstatus invariance
  const vsJob = findJob("tofhir", "KDS_Vitalstatus", "core");
  const vsCompiled = await compileJob(vsJob, "openfhir-compat");
  const vsOpts: EngineOptions = {
    profile: "openfhir-compat",
    template: vsCompiled.template,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const vsNo = toFhir(vsJob.input, vsCompiled.program, vsOpts);
  const vsYes = toFhir(vsJob.input, vsCompiled.program, { ...vsOpts, trace: true });
  assertEquals(vsYes.bundle, vsNo.bundle);
  assertEquals(vsYes.diagnostics, vsNo.diagnostics);
  assertAllPointersResolve(vsYes.trace!, vsYes.bundle);

  // Inject a unidirectional fhir->openehr rule to confirm skipped-direction in toFhir
  const augProg: CompiledProgram = {
    ...diagCompiled.program,
    rules: [
      ...diagCompiled.program.rules,
      {
        ...diagCompiled.program.rules[0],
        id: "__dir_only_to_openehr__",
        direction: "fhir->openehr",
      },
    ],
  };
  const augRes = toFhir(diagOeYes.canonicalJson, augProg, { ...diagOpts, trace: true });
  const dirSkipped = augRes.trace!.find((e) => e.ruleId === "__dir_only_to_openehr__");
  assertEquals(dirSkipped?.outcome, "skipped-direction");

  // KDS Medikationseintrag: mappingCode codecs (timingToDaily / dosage) + emitFlat
  const medOeJob = findJob("toopenehr", "KDS_medikationseintrag", "core");
  const medCompiled = await compileJob(medOeJob, "openfhir-compat");
  const medOpts: EngineOptions = {
    profile: "openfhir-compat",
    template: medCompiled.template,
    emitFlat: true,
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const medInput = medOeJob.input as Parameters<typeof toOpenEhr>[0];
  const medNo = toOpenEhr(medInput, medCompiled.program, medCompiled.template, medOpts);
  const medYes = toOpenEhr(medInput, medCompiled.program, medCompiled.template, {
    ...medOpts,
    trace: true,
  });
  assertEquals(medYes.canonicalJson, medNo.canonicalJson);
  assertEquals(medYes.flat, medNo.flat);
  assertEquals(medYes.diagnostics, medNo.diagnostics);
  assertAllPointersResolve(
    medYes.trace!,
    medYes.canonicalJson,
    medYes.flat as Record<string, unknown>,
  );

  // Confirm mappingCode rule(s) record codec name and pointers
  const mcRules = medYes.trace!.filter((e) =>
    e.outcome === "applied" &&
    (e.codec === "timingToDaily" || e.codec === "dosage" || e.codec === "feederAudit")
  );
  assert(mcRules.length > 0, "expected applied mappingCode rule(s) in KDS_medikationseintrag");
  assert(
    mcRules.some((e) => e.writtenPointers.length > 0),
    `expected writtenPointers on mappingCode rule: ${JSON.stringify(mcRules)}`,
  );

  // Confirm openehr->fhir rule gets skipped-direction in toOpenEhr
  const medAugProg: CompiledProgram = {
    ...medCompiled.program,
    rules: [
      ...medCompiled.program.rules,
      {
        ...medCompiled.program.rules[0],
        id: "__dir_only_to_fhir__",
        direction: "openehr->fhir",
      },
    ],
  };
  const medAugRes = toOpenEhr(medInput, medAugProg, medCompiled.template, {
    ...medOpts,
    emitFlat: false,
    trace: true,
  });
  assertEquals(
    medAugRes.trace!.find((e) => e.ruleId === "__dir_only_to_fhir__")?.outcome,
    "skipped-direction",
  );
});

Deno.test("eps_patient_summary toFhir records generateNarrative codec and distinct section pointers", async () => {
  const epsJob = findJob("tofhir", "eps_patient_summary");
  const { program, template } = await compileJob(epsJob, "openfhir-compat");
  const opts: EngineOptions = {
    profile: "openfhir-compat",
    template,
    flatDialect: "ehrbase",
    idStrategy: "none",
    dateTimeNormalisation: "lexical",
  };
  const rNo = toFhir(epsJob.input, program, opts);
  const rYes = toFhir(epsJob.input, program, { ...opts, trace: true });

  // document Bundle stamps a random identifier.value and current timestamp; all mapped entries must match.
  assertEquals(rYes.bundle.type, rNo.bundle.type);
  assertEquals(rYes.bundle.entry, rNo.bundle.entry);
  assertEquals(rYes.diagnostics, rNo.diagnostics);
  assertAllPointersResolve(rYes.trace!, rYes.bundle);

  const narr = rYes.trace!.filter((e) =>
    e.codec === "generateNarrative" && e.outcome === "applied"
  );
  assert(narr.length >= 2, `expected multiple generateNarrative entries, got ${narr.length}`);

  const compEntryIdx = (rYes.bundle.entry ?? []).findIndex((e) =>
    (e.resource as { resourceType?: string } | undefined)?.resourceType === "Composition"
  );
  assert(compEntryIdx >= 0);
  const sec0Matches = rulesForOutputPointer(
    rYes.trace!,
    `/entry/${compEntryIdx}/resource/section/0/text/div`,
  );
  const sec3Matches = rulesForOutputPointer(
    rYes.trace!,
    `/entry/${compEntryIdx}/resource/section/3/text/div`,
  );
  assert(sec0Matches.some((r) => r.codec === "generateNarrative"));
  assert(sec3Matches.some((r) => r.codec === "generateNarrative"));
  assert(
    sec0Matches[0].ruleId !== sec3Matches[0].ruleId,
    "distinct Composition sections should trace to distinct narrative rules",
  );
});
