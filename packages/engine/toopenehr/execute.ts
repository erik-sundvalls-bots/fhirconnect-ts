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
import { createSource } from "@fhirconnect/fhir";
import { defaultRegistry } from "@fhirconnect/datatypes";
import {
  type CanonicalJson,
  CompositionBuilder,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import { dateTimeNormalisationFor, defaultsFor, type EngineOptions } from "../types.ts";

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
}

const PRIMITIVES = new Set([
  "String",
  "Boolean",
  "Integer",
  "DateTime",
  "Time",
  "Date",
  "Instant",
  "Decimal",
  "Uri",
  "Code",
]);
const CHOICE = /^(value|effective|onset|abatement|occurrence|performed|deceased|multipleBirth)$/;

/** FHIR type of the value found at `fhirPath` (choice elements: from the `xxxType` key). */
function fhirTypeOf(resource: Record<string, unknown>, fhirPath: string, v: unknown): string {
  const head = fhirPath.split(".")[0];
  if (fhirPath === head && CHOICE.test(head)) {
    const key = Object.keys(resource).find((k) =>
      k.startsWith(head) && k.length > head.length && /[A-Z]/.test(k[head.length])
    );
    if (key) {
      const s = key.slice(head.length);
      return PRIMITIVES.has(s) ? s[0].toLowerCase() + s.slice(1) : s;
    }
  }
  return typeof v === "string" ? "string" : typeof v === "object" ? "Coding" : typeof v;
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
  const src = createSource(opt.fhirVersion);
  const resource = pickResource(input);
  if (!resource) {
    return { diagnostics: [diag("fc-no-resource", "input has no FHIR resource to convert")] };
  }
  const { rules, diagnostics } = selectSliceRules(program, String(resource.resourceType));
  // D10: `legacyDefaults: "openfhir"` writes language de / territory DE / composer PARTY_SELF.
  const legacy = opt.legacyDefaults === "openfhir";
  const builder = new CompositionBuilder(template, {
    composer: { name: "fhirconnect-ts" },
    ...(legacy ? { language: "de", territory: "DE" } : {}),
    ...opt.compositionDefaults,
  });
  if (legacy) builder.set(builder.ensure("/"), "composer", { _type: "PARTY_SELF" });
  const ctx = {
    dateTimeNormalisation: dateTimeNormalisationFor(opt.dateTimeNormalisation, "toOpenEhr"),
    proportionExtensions: opt.proportionExtensions,
    userSelected: opt.codedText.userSelected,
    termMappingMatch: opt.codedText.termMappingMatch,
  };
  for (const rule of rules) {
    const found = src.select(resource, rule.fhirPath);
    if (found.length === 0) continue;
    // TODO(WP8): occurrences (repeating targets) and `occurrences: "first"` (D14); first value only here.
    const f = found[0];
    const valueNode = template.nodes.get(`${rule.openehrPath}/value`);
    if (!valueNode) {
      diagnostics.push(
        diag("fc-datatype-no-target", `no value node under ${rule.openehrPath}`, rule),
      );
      continue;
    }
    const fhirType = fhirTypeOf(resource as Record<string, unknown>, rule.fhirPath, f);
    const rmType = valueNode.rmType;
    const codec = defaultRegistry.get(rmType, fhirType) ??
      (fhirType === "string" && rmType === "DV_CODED_TEXT"
        ? defaultRegistry.get(rmType, "code")
        : undefined);
    if (!codec) {
      diagnostics.push(diag("fc-datatype-unpaired", `no codec ${rmType} <- ${fhirType}`, rule));
      continue;
    }
    const hints: Record<string, string> = {};
    const terminology = valueNode.valueSet?.terminology ??
      template.nodes.get(`${rule.openehrPath}/value/defining_code`)?.valueSet?.terminology ??
      options.terminologies?.[rule.fhirPath];
    if (terminology) hints.terminology = terminology;
    const r = codec.toOpenEhr(f, { ...ctx, hints, dataPath: rule.fhirPath });
    diagnostics.push(...r.diagnostics);
    if (!r.ok) continue;
    builder.set(builder.ensure(rule.openehrPath, []), "value", r.value);
  }
  let canonicalJson: CanonicalJson | undefined;
  let composition: unknown;
  try {
    canonicalJson = builder.toCanonicalJson();
    composition = builder.finish();
  } catch (e) {
    diagnostics.push(diag("fc-openehr-invalid", (e as Error).message));
    return { canonicalJson, diagnostics };
  }
  return { canonicalJson, composition, diagnostics };
}

const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Slice: first resource of a Bundle (TODO(WP8): start-archetype selection and `fhirCondition`). */
function pickResource(input: unknown): Record<string, unknown> | undefined {
  const o = input as {
    resourceType?: string;
    entry?: Array<{ resource?: Record<string, unknown> }>;
  };
  if (o?.resourceType === "Bundle") return o.entry?.find((e) => e.resource)?.resource;
  return o?.resourceType ? (o as Record<string, unknown>) : undefined;
}
