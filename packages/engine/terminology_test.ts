/**
 * Pluggable sync/async terminology hooks (#68): resolve, validate, translate via
 * `toOpenEhrAsync` / `toFhirAsync` and sync `toOpenEhr` / `toFhir`.
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { compile } from "@fhirconnect/compile";
import { combos, load } from "../compile/corpus.ts";
import { loadGoldenJobs } from "../bench/corpus.ts";
import {
  initEngine,
  type TerminologyHook,
  toFhir,
  toFhirAsync,
  toOpenEhr,
  toOpenEhrAsync,
} from "./mod.ts";

await initEngine({ resourceTypes: "*" });

const root = fromFileUrl(new URL("../../", import.meta.url));
const { jobs } = await loadGoldenJobs(root);
const allCombos = await combos();

async function compileFixture(corpus: "core" | "lib", ctxSubstr: string) {
  const c = allCombos.find((x) =>
    x.corpus === corpus && x.contextPath.toLowerCase().includes(ctxSubstr.toLowerCase())
  )!;
  assert(c, `combo ${corpus} ${ctxSubstr}`);
  const l = await load(c);
  const res = compile({ files: l.files }, l.contextName, l.index, {
    resolution: "first-wins",
    unresolvedName: "skip",
    missingTemplateNode: "skip",
    contextResolution: "templateId",
  });
  assert(res.program, JSON.stringify(res.diagnostics));
  return { program: res.program, index: l.index };
}

function findJob(direction: "tofhir" | "toopenehr", corpus: "core" | "lib", ctxSubstr: string) {
  const j = jobs.find((x) =>
    x.direction === direction && x.corpus === corpus &&
    x.context.toLowerCase().includes(ctxSubstr.toLowerCase())
  );
  assert(j, `golden job ${direction} ${corpus} ${ctxSubstr}`);
  return j;
}

Deno.test("#68: toOpenEhrAsync resolves D39 bare code under spec and deduplicates lookups", async () => {
  const { program, index } = await compileFixture("core", "KDS_laborbericht");
  const j = findJob("toopenehr", "core", "KDS_laborbericht");

  // Baseline spec mode has D39 fc-datatype-missing-hint on bare DiagnosticReport.status ("registered").
  const withoutHook = toOpenEhr(j.input as never, program, index, { profile: "spec" });
  assert(
    withoutHook.diagnostics.some((d) => d.code === "fc-datatype-missing-hint"),
    "expected D39 missing-hint without hook under spec",
  );

  const calls = new Map<string, number>();
  const hook: TerminologyHook = {
    async resolve(req) {
      await Promise.resolve();
      const k = `${req.direction}|${req.dataPath}|${req.system ?? ""}|${req.code}`;
      calls.set(k, (calls.get(k) ?? 0) + 1);
      if (req.code === "registered" && !req.system) {
        return { system: "http://hl7.org/fhir/diagnostic-report-status", display: "Registered" };
      }
      if (req.code === "final" && !req.system) {
        return { system: "http://hl7.org/fhir/observation-status", display: "Final" };
      }
      return undefined;
    },
  };

  const withHook = await toOpenEhrAsync(j.input as never, program, index, {
    profile: "spec",
    hooks: { terminology: hook },
  });
  assert(
    !withHook.diagnostics.some((d) => d.code === "fc-datatype-missing-hint"),
    `unexpected missing-hint: ${JSON.stringify(withHook.diagnostics)}`,
  );
  const json = JSON.stringify(withHook.canonicalJson);
  assert(
    json.includes("http://hl7.org/fhir/diagnostic-report-status"),
    "resolved diagnostic report status system",
  );
  assert(json.includes('"Registered"'), "resolved diagnostic report status display");
  for (const [k, n] of calls) {
    assertEquals(n, 1, `duplicate resolve call for ${k}: ${n}`);
  }
});

Deno.test("#68: async hooks.terminology.validate warns fc-terminology-invalid in toOpenEhrAsync and toFhirAsync", async () => {
  const lab = await compileFixture("core", "KDS_laborbericht");
  const jOe = findJob("toopenehr", "core", "KDS_laborbericht");

  const resOe = await toOpenEhrAsync(jOe.input as never, lab.program, lab.index, {
    profile: "openfhir-compat",
    hooks: {
      terminology: {
        async validate(code) {
          await Promise.resolve();
          return code.code !== "registered";
        },
      },
    },
  });
  assert(
    resOe.diagnostics.some((d) =>
      d.code === "fc-terminology-invalid" && d.message.includes("registered")
    ),
    `expected fc-terminology-invalid in toOpenEhrAsync: ${JSON.stringify(resOe.diagnostics)}`,
  );

  // Use KDS_laborbericht toFhir direction where template nodes carry ValueSet/$expand referenceSets.
  const jFhir = findJob("tofhir", "core", "KDS_laborbericht");
  const validatedCodes: string[] = [];
  const resFhir = await toFhirAsync(jFhir.input, lab.program, {
    profile: "openfhir-compat",
    template: lab.index,
    idStrategy: "none",
    hooks: {
      terminology: {
        async validate(code) {
          await Promise.resolve();
          validatedCodes.push(code.code);
          return false;
        },
      },
    },
  });
  assert(validatedCodes.length > 0, "expected template valueSet codes to be validated");
  assert(
    resFhir.diagnostics.some((d) => d.code === "fc-terminology-invalid"),
    `expected fc-terminology-invalid in toFhirAsync: ${JSON.stringify(resFhir.diagnostics)}`,
  );
});

Deno.test("#68: async hooks.terminology.translate rewrites systems in toOpenEhrAsync and toFhirAsync", async () => {
  const vital = await compileFixture("core", "KDS_Vitalstatus");
  const jOe = findJob("toopenehr", "core", "KDS_Vitalstatus");
  const jFhir = findJob("tofhir", "core", "KDS_Vitalstatus");

  const oeOut = await toOpenEhrAsync(jOe.input as never, vital.program, vital.index, {
    profile: "spec",
    strictness: "warn",
    terminologies: { "Observation.value": "http://snomed.info/sct" },
    hooks: {
      terminology: {
        async translate(code, targetSystem) {
          await Promise.resolve();
          if (targetSystem === "http://snomed.info/sct") {
            return {
              system: "http://snomed.info/sct",
              code: `SNOMED-${code.code}`,
              display: `Translated ${code.code}`,
            };
          }
          return undefined;
        },
      },
    },
  });
  const oeStr = JSON.stringify(oeOut.canonicalJson);
  assert(
    oeStr.includes("SNOMED-"),
    `translated SNOMED code missing in openEHR output: ${oeStr}`,
  );
  assert(
    oeStr.includes("Translated "),
    `translated display missing in openEHR output: ${oeStr}`,
  );

  const fhirOut = await toFhirAsync(jFhir.input, vital.program, {
    profile: "openfhir-compat",
    template: vital.index,
    idStrategy: "none",
    terminologies: { "Observation.value": "http://snomed.info/sct" },
    hooks: {
      terminology: {
        async translate(code, targetSystem) {
          await Promise.resolve();
          if (targetSystem === "http://snomed.info/sct" && code.code) {
            return {
              system: "http://snomed.info/sct",
              code: `SNOMED-${code.code}`,
              display: `Translated ${code.display ?? code.code}`,
            };
          }
          return undefined;
        },
      },
    },
  });
  const fhirStr = JSON.stringify(fhirOut.bundle);
  assert(fhirStr.includes("SNOMED-"), `translated code missing in FHIR output: ${fhirStr}`);
});

Deno.test("#68: sync TerminologyHook works in toOpenEhr/toFhir and no hook stays spec-neutral", async () => {
  const { program, index } = await compileFixture("core", "KDS_Vitalstatus");
  const jOe = findJob("toopenehr", "core", "KDS_Vitalstatus");
  const jFhir = findJob("tofhir", "core", "KDS_Vitalstatus");

  // Spec output with no hook matches toFhirAsync / toOpenEhrAsync with no hook
  assertEquals(
    await toOpenEhrAsync(jOe.input as never, program, index, { profile: "spec" }),
    toOpenEhr(jOe.input as never, program, index, { profile: "spec" }),
  );
  assertEquals(
    await toFhirAsync(jFhir.input, program, {
      profile: "spec",
      template: index,
      idStrategy: "none",
    }),
    toFhir(jFhir.input, program, { profile: "spec", template: index, idStrategy: "none" }),
  );

  // Sync hook works directly in sync toFhir without Async wrapper
  let syncCalls = 0;
  const syncFhir = toFhir(jFhir.input, program, {
    profile: "spec",
    template: index,
    idStrategy: "none",
    hooks: {
      terminology: {
        resolve(req) {
          syncCalls++;
          return { display: `Resolved:${req.code}` };
        },
      },
    },
  });
  assert(syncCalls > 0);
  assert(JSON.stringify(syncFhir.bundle).includes("Resolved:"));
});
