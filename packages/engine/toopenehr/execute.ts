/**
 * FHIR -> openEHR executor (WP8 vertical slice).
 *
 * Reads the FHIR resource with fhirpath.js (`packages/fhir`), converts leaf values with the
 * `packages/datatypes` codecs and builds the composition with the WP4 `CompositionBuilder`. The
 * resulting canonical JSON is validated by the strict canonical deserializer (`finish()`); a
 * failure there is an error diagnostic, not an exception.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";
import { extractLexicalDecimals } from "@fhirconnect/datatypes";
import { createSource } from "@fhirconnect/fhir";
import {
  type CanonicalJson,
  CompositionBuilder,
  type OpenEhrTemplateIndex,
  templateLanguageOf,
} from "@fhirconnect/openehr";
import { type RuleTraceEntry, setBuilderWriteHook, Tracer } from "../trace.ts";
import { dateTimeNormalisationFor, defaultsFor, type EngineOptions } from "../types.ts";
import { fhirWithTail, groupByUnique, uniqueKey, withArraySlice } from "../unique_split.ts";
import { runTree } from "./tree.ts";

/**
 * Engine options (`profile`, `dateTimeNormalisation`, `legacyDefaults`, `compositionDefaults`,
 * `codedText`, `proportionExtensions`) plus one slice-only hint.
 */
export interface ToOpenEhrSliceOptions extends EngineOptions {
  /**
   * Terminology id per FHIR path for FHIR `code` -> DV_CODED_TEXT when neither the template nor the
   * mapping binds one (spec: the mapping must name it). openFHIR derives it from the element's
   * value set binding (`ValueSet/$expand?url=...`); only compat callers set it.
   * TODO(WP8): derive from the FHIR StructureDefinition binding instead.
   */
  terminologies?: Record<string, string>;
}

export interface ToOpenEhrSliceResult {
  canonicalJson?: CanonicalJson;
  composition?: unknown;
  diagnostics: Diagnostic[];
  trace?: ReadonlyArray<RuleTraceEntry>;
}

/** A compiled rule the slice can execute: `FHIR path` of the resource root and an ELEMENT target. */
interface SliceRule {
  id: string;
  origin: { file: string; yamlPath: string };
  /** FHIRPath relative to the resource root (`value`, `note.text`, `status`). */
  fhirPath: string;
  /** Absolute archetype path of the target ELEMENT. */
  openehrPath: string;
}

const UNSUPPORTED = [
  "manual",
  "mappingCode",
  "link",
  "slotArchetype",
  "slotContext",
  "referenceResourceType",
  "hierarchy",
  "fhirCondition",
  "openehrCondition",
  "participationsFunction",
  "value",
] as const;

/**
 * Select the compiled rules the slice executes and report every other `fhir->openehr` rule as an
 * `fc-slice-unsupported-rule` info diagnostic (never dropped silently).
 * TODO(WP8): followedBy children, manual, conditions, slots, references, links.
 */
export function selectSliceRules(
  program: CompiledProgram,
  resourceType: string,
): { rules: SliceRule[]; diagnostics: Diagnostic[] } {
  const rules: SliceRule[] = [];
  const diagnostics: Diagnostic[] = [];
  const byId = new Map<string, CompiledRule>(program.rules.map((r) => [r.id, r]));
  for (const r of program.rules) {
    if (r.direction === "openehr->fhir") continue;
    const skip = (why: string) =>
      diagnostics.push({
        severity: "info",
        code: "fc-slice-unsupported-rule",
        message: `rule '${String(r.name)}' skipped: ${why}`,
        file: r.origin.file,
        yamlPath: r.origin.yamlPath,
        mapping: String(r.name),
      });
    // A rule below a slot is plain when the slotting rule is a bare slot on the resource root
    // (its FHIR path is the resource itself); `followedBy` children are not supported yet.
    const parent = r.parent === undefined ? undefined : byId.get(String(r.parent));
    if (r.parent !== undefined) {
      const bareSlot = parent?.slotArchetype !== undefined && parent.fhirPath === resourceType &&
        !UNSUPPORTED.some((k) => k !== "slotArchetype" && parent[k] !== undefined);
      if (!bareSlot) {
        skip("nested below a rule that is not a bare slot on the resource root");
        continue;
      }
    }
    const feature = UNSUPPORTED.find((k) => r[k] !== undefined);
    if (feature) {
      skip(`uses ${feature}`);
      continue;
    }
    const res = r.openehrResolution as
      | { kind: string; nodes: { path: string; rmType: string }[] }
      | undefined;
    const hit = res?.kind === "node" && res.nodes.length === 1 ? res.nodes[0] : undefined;
    if (!hit || hit.rmType !== "ELEMENT") {
      skip(`target is ${hit?.rmType ?? "not a single template node"}, not ELEMENT`);
      continue;
    }
    const prefix = `${resourceType}.`;
    if (!r.fhirPath.startsWith(prefix)) {
      skip(`FHIR path ${r.fhirPath} is not under ${resourceType}`);
      continue;
    }
    rules.push({
      id: r.id,
      origin: r.origin,
      fhirPath: r.fhirPath.slice(prefix.length),
      openehrPath: hit.path,
    });
  }
  return { rules, diagnostics };
}

const diag = (
  code: string,
  message: string,
  rule?: SliceRule,
  severity: Diagnostic["severity"] = "error",
): Diagnostic => ({
  severity,
  code,
  message,
  ...(rule ? { file: rule.origin.file, yamlPath: rule.origin.yamlPath, mapping: rule.id } : {}),
});

export function toOpenEhrSlice(
  input: unknown,
  program: CompiledProgram,
  template: OpenEhrTemplateIndex,
  options: ToOpenEhrSliceOptions = {},
): ToOpenEhrSliceResult {
  const profile = defaultsFor(options.profile);
  const opt = { ...profile, ...stripUndefined(options) };
  const rawJson = typeof input === "string" ? input : undefined;
  let parsedInput = input;
  if (rawJson !== undefined) {
    try {
      parsedInput = JSON.parse(rawJson);
    } catch (e) {
      return {
        diagnostics: [diag("fc-invalid-json", (e as Error).message)],
      };
    }
  }
  const lexicalDecimals = rawJson !== undefined && opt.quantityPrecision === "lexical"
    ? extractLexicalDecimals(rawJson)
    : undefined;
  const src = createSource(options.fhirVersion ?? program.fhirVersion ?? opt.fhirVersion);
  const type = resourceTypeOf(program);
  let resource = pickResource(parsedInput, type);
  const diagnostics: Diagnostic[] = [];
  if (!resource) {
    // openFHIR: an empty Bundle (e.g. inactive Patient filtered in toFhir) still yields a
    // composition of template defaults only.
    const emptyBundle = (parsedInput as { resourceType?: string })?.resourceType === "Bundle" &&
      entriesOf(parsedInput).length === 0;
    if (!emptyBundle) {
      return {
        diagnostics: [diag("fc-no-resource", "input has no FHIR resource to convert")],
      };
    }
    resource = { resourceType: type ?? "Patient" };
    diagnostics.push({
      severity: "info",
      code: "fc-engine-empty-bundle",
      message: "input Bundle has no entries; emitting composition defaults only",
    });
  }
  // D10: `legacyDefaults: "openfhir"` writes language de / territory DE / composer PARTY_SELF.
  // D75: also setting 238 / other care when `legacySetting: other-care`.
  const legacy = opt.legacyDefaults === "openfhir";
  const builder = new CompositionBuilder(template, {
    composer: { name: "fhirconnect-ts" },
    // D10 (observed): the oracle writes the OPT's language (de for KDS, en for EHDS/NEWS2)
    ...(legacy ? { language: templateLanguageOf(template) ?? "de", territory: "DE" } : {}),
    ...(legacy && opt.legacySetting === "other-care"
      ? { setting: { code: "238", value: "other care" } }
      : {}),
    // D144 `now`: EVENT_CONTEXT.start_time (mandatory) is stamped with the clock when unmapped
    ...(opt.defaultStartTime === "now" ? { startTime: new Date().toISOString() } : {}),
    ...opt.compositionDefaults,
  });
  if (legacy) builder.set(builder.ensure("/"), "composer", { _type: "PARTY_SELF" });
  const ctx = {
    dateTimeNormalisation: dateTimeNormalisationFor(opt.dateTimeNormalisation, "toOpenEhr"),
    proportionExtensions: opt.proportionExtensions,
    userSelected: opt.codedText.userSelected,
    termMappingMatch: opt.codedText.termMappingMatch,
    referenceExternalRef: opt.referenceParty === "externalRef",
    terminologyIdSpaced: opt.terminologyIdFormat === "spaced",
    snomedVersionDate: opt.snomedVersionUri === "date",
    identifierIssuerAsSystem: opt.identifierIssuer === "as-system",
    omitQuantityUnitsSystem: opt.quantityUnitsSystem === "omit",
    eventDefaults: opt.eventDefaults === "actual",
    historyTimingMode: opt.historyTimingMode,
    historyTimingFields: opt.historyTimingFields,
    proportionFromQuantity: opt.proportionQuantity === "percent",
    partyIdentifiedIdentifier: opt.partyIdentifiedIdentifier === "pair",
    identifierAssignerOpenFhir: opt.identifierAssignerFormat === "openfhir",
    omitQuantityUnitsDisplayName: opt.quantityUnitsDisplayName === "omit",
    partyIdentifiedExternalRefFallback: opt.partyIdentifiedExternalRef === "fallback",
    dateOnlyMidnight: opt.dateOnlyDateTime === "midnight",
    quantityPrecision: opt.quantityPrecision,
  };
  const tracer = opt.trace === true ? new Tracer(program.rules, "fhir->openehr") : undefined;
  const common = {
    program,
    template,
    builder,
    src,
    bundle: entriesOf(parsedInput),
    codecCtx: ctx,
    lexicalDecimals,
    terminologies: options.terminologies,
    textWithoutDisplay: opt.textWithoutDisplay,
    codeTerminology: opt.codeTerminology,
    codeFromHl7ValueSet: opt.codeFromHl7ValueSet,
    codeTerminologyFallback: opt.codeTerminologyFallback,
    nonIntegerCount: opt.nonIntegerCount,
    conceptWithoutCoding: opt.conceptWithoutCoding,
    siblingCoding: opt.siblingCoding,
    unknownMappingCode: opt.unknownMappingCode,
    mappingCodeEmpty: opt.mappingCodeEmpty ?? "warn-optional",
    referenceFanOut: opt.referenceFanOut,
    textNodeCoding: opt.textNodeCoding,
    asOnCollection: opt.asOnCollection,
    unresolvedLink: opt.unresolvedLink,
    linkRules: opt.linkRules,
    dosageRateUnits: opt.dosageRateUnits,
    hooks: opt.hooks,
    diagnostics,
    ...(tracer ? { tracer } : {}),
  };
  // Reverse hierarchy split: the start model splits one openEHR event per resource
  // (spec HierarchyMappings), so every further resource of the start type becomes the next
  // occurrence of the split path; composition-level fields keep the first resource's values.
  // Unique form (D63): within one resource, dosages that differ on unique paths get their own event.
  const allSplits = (program.splits ?? []).filter((x) => x.openehrPath);
  const multiSplit = allSplits.find((x) => !x.id.includes(">")) ??
    allSplits.find((x) => !x.fhirWith);
  const same = multiSplit && type && type !== "Bundle"
    ? entriesOf(parsedInput).map((e) => e.resource).filter((r) => r.resourceType === type)
    : [];
  let runs: { resource: typeof resource; join?: { path: string; index: number } }[] =
    multiSplit && same.length > 1 && same.includes(resource)
      ? [resource, ...same.filter((r) => r !== resource)].map((r, k) => ({
        resource: r,
        ...(k === 0
          ? {}
          : { join: { path: multiSplit.openehrPath.replace(/\/+$/, ""), index: k } }),
      }))
      : [{ resource }];

  for (const s of allSplits) {
    const hasUnique = Boolean(s.openehrUnique && s.openehrUnique.length > 0);
    const wantsSplit = hasUnique ? opt.uniqueSplit === "group" : Boolean(s.openehrCreate);
    if (!wantsSplit || !s.fhirWith) continue;
    const eventPath = (s.openehrCreatePath ?? s.openehrPath).replace(/\/+$/, "");
    let nextSamePathIdx = 1;
    const nextRuns: typeof runs = [];
    for (const run of runs) {
      const tail = fhirWithTail(s.fhirWith, type ?? String(run.resource.resourceType));
      const arr = tail ? (run.resource[tail.split(".")[0]!] as unknown) : undefined;
      const items = Array.isArray(arr) ? arr as Record<string, unknown>[] : [];
      if (items.length <= 1 || !tail) {
        if (run.join?.path === eventPath) {
          nextRuns.push({
            resource: run.resource,
            join: { path: eventPath, index: nextSamePathIdx++ },
          });
        } else {
          nextRuns.push(run);
        }
        continue;
      }
      const groups = hasUnique
        ? groupByUnique(items, (d) => uniqueKey(d, s.openehrUnique!))
        : items.map((d) => [d]);
      groups.forEach((g, k) => {
        const sliced = withArraySlice(run.resource, tail, g);
        let join = run.join;
        if (k === 0) {
          if (join?.path === eventPath) {
            join = { path: eventPath, index: nextSamePathIdx++ };
          }
        } else {
          const idx = !run.join || run.join.path === eventPath ? nextSamePathIdx++ : k;
          join = { path: eventPath, index: idx };
        }
        nextRuns.push({ resource: sliced, ...(join ? { join } : {}) });
      });
    }
    runs = nextRuns;
  }

  if (tracer) {
    setBuilderWriteHook(builder, (obj, key) => tracer.recordActiveWrite(obj, key));
  }
  try {
    for (const run of runs) {
      runTree({ ...common, ...run });
    }
  } finally {
    if (tracer) setBuilderWriteHook(builder, undefined);
  }
  // Manual / condition stamps can attach defining_code after a DV_TEXT leaf write; the RM
  // only allows defining_code on DV_CODED_TEXT (Diagnose / Laborauftrag).
  upgradeTextWithCode(builder.root);
  if (opt.definingCodePreferredTerm === "omit") dropDefiningPreferredTerm(builder.root);
  if (opt.openehrRubric === "terminology") openehrRubrics(builder.root);
  if (opt.instructionDefaults === "openfhir") fillInstructionDefaults(builder.root);
  let canonicalJson: CanonicalJson | undefined;
  let composition: unknown;
  try {
    canonicalJson = builder.toCanonicalJson();
    composition = builder.finish();
  } catch (e) {
    diagnostics.push(diag("fc-openehr-invalid", (e as Error).message));
    return {
      canonicalJson,
      diagnostics,
      ...(tracer && canonicalJson
        ? { trace: tracer.finalizeOpenEhr(builder.root, canonicalJson) }
        : {}),
    };
  }
  return {
    canonicalJson,
    composition,
    diagnostics,
    ...(tracer ? { trace: tracer.finalizeOpenEhr(builder.root, canonicalJson) } : {}),
  };
}

/** D149 `openfhir`: openFHIR INSTRUCTION placeholder defaults (`<none>`, `R1`, wildcard id). */
function fillInstructionDefaults(o: unknown): void {
  if (!o || typeof o !== "object") return;
  if (Array.isArray(o)) return o.forEach(fillInstructionDefaults);
  const r = o as Record<string, unknown>;
  if (r._type === "INSTRUCTION") {
    r.narrative ??= { _type: "DV_TEXT", value: "<none>" };
    if (Array.isArray(r.activities)) {
      for (const a of r.activities) {
        if (!a || typeof a !== "object") continue;
        const act = a as Record<string, unknown>;
        act.action_archetype_id ??= "/.*/";
        act.timing ??= { _type: "DV_PARSABLE", value: "R1", formalism: "timing" };
      }
    }
  }
  for (const v of Object.values(r)) fillInstructionDefaults(v);
}

/** Promote DV_TEXT that gained a defining_code to DV_CODED_TEXT before deserialize. */
function upgradeTextWithCode(o: unknown): void {
  if (!o || typeof o !== "object") return;
  if (Array.isArray(o)) return o.forEach(upgradeTextWithCode);
  const r = o as Record<string, unknown>;
  if (r._type === "DV_TEXT" && r.defining_code !== undefined) r._type = "DV_CODED_TEXT";
  for (const v of Object.values(r)) upgradeTextWithCode(v);
}

/** D34 `omit`: drop `preferred_term` from every `defining_code` (TERM_MAPPING targets stay). */
function dropDefiningPreferredTerm(o: unknown): void {
  if (!o || typeof o !== "object") return;
  if (Array.isArray(o)) return o.forEach(dropDefiningPreferredTerm);
  const r = o as Record<string, unknown>;
  const dc = r.defining_code as Record<string, unknown> | undefined;
  if (dc && typeof dc === "object") delete dc.preferred_term;
  for (const v of Object.values(r)) dropDefiningPreferredTerm(v);
}

/** openEHR terminology rubrics (en) for the codes engines commonly stamp (D143). */
const OPENEHR_RUBRIC: Record<string, string> = {
  "232": "secondary medical care",
  "238": "other care",
  "245": "active",
  "253": "unknown",
  "271": "no information",
  "272": "masked",
  "273": "not applicable",
  "431": "persistent",
  "433": "event",
  "524": "initial",
  "526": "planned",
  "527": "postponed",
  "528": "cancelled",
  "529": "scheduled",
  "530": "suspended",
  "531": "aborted",
  "532": "completed",
  "533": "expired",
  "640": "actual",
};

/** D143 `terminology`: DV_CODED_TEXT in the `openehr` terminology takes the rubric as value. */
function openehrRubrics(o: unknown): void {
  if (!o || typeof o !== "object") return;
  if (Array.isArray(o)) return o.forEach(openehrRubrics);
  const r = o as Record<string, unknown>;
  const dc = r.defining_code as Record<string, unknown> | undefined;
  const tid = (dc?.terminology_id as Record<string, unknown> | undefined)?.value;
  const rubric = tid === "openehr" ? OPENEHR_RUBRIC[String(dc?.code_string)] : undefined;
  if (rubric && typeof r.value === "string") r.value = rubric;
  for (const v of Object.values(r)) openehrRubrics(v);
}

const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Resource type the program's root rules write (`Condition.code` -> `Condition`). */
function resourceTypeOf(program: CompiledProgram): string | undefined {
  return program.rules.find((r) => !r.parent && r.direction !== "openehr->fhir")?.fhirPath
    .split(".")[0];
}

function entriesOf(input: unknown): { resource: Record<string, unknown>; fullUrl?: string }[] {
  const o = input as {
    resourceType?: string;
    entry?: Array<{ resource?: Record<string, unknown>; fullUrl?: string }>;
  };
  if (o?.resourceType === "Bundle") {
    return (o.entry ?? []).filter((e) => e.resource).map((e) => ({
      resource: e.resource!,
      ...(e.fullUrl ? { fullUrl: e.fullUrl } : {}),
    }));
  }
  return o?.resourceType ? [{ resource: o as Record<string, unknown> }] : [];
}

/**
 * The resource to convert: in a Bundle, the first entry of the type the program maps (TODO(WP8):
 * reverse hierarchy split, one composition per matching resource), else the first entry.
 */
function pickResource(input: unknown, type?: string): Record<string, unknown> | undefined {
  // a Bundle-profile context maps the Bundle itself (`Bundle.entry` rules)
  if (type === "Bundle" && (input as { resourceType?: string })?.resourceType === "Bundle") {
    return input as Record<string, unknown>;
  }
  const all = entriesOf(input).map((e) => e.resource);
  return all.find((r) => r.resourceType === type) ?? all[0];
}
