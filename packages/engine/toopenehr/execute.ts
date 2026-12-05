/**
 * FHIR -> openEHR executor (WP8 vertical slice).
 *
 * Reads the FHIR resource with fhirpath.js (`packages/fhir`), converts leaf values with the
 * `packages/datatypes` codecs and builds the composition with the WP4 `CompositionBuilder`. The
 * resulting canonical JSON is validated by the strict canonical deserializer (`finish()`); a
 * failure there is an error diagnostic, not an exception.
 */
import type { Diagnostic } from "@fhirconnect/model";
import { createSource } from "@fhirconnect/fhir";
import { defaultRegistry } from "@fhirconnect/datatypes";
import {
  type CanonicalJson,
  CompositionBuilder,
  type CompositionDefaults,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import type { SliceRule } from "./rules.ts";

export interface ToOpenEhrSliceOptions {
  defaults?: CompositionDefaults;
  /** D10 compat: openFHIR writes `composer: PARTY_SELF` when the mapping sets none. */
  composerSelf?: boolean;
  dateTimeNormalisation?: "lexical" | "normalised";
  /**
   * Terminology id per FHIR path for FHIR `code` -> DV_CODED_TEXT when neither the template nor the
   * mapping binds one (spec: the mapping must name it). openFHIR derives it from the element's
   * value set binding (`ValueSet/$expand?url=...`); only the `openfhir-compat` profile sets it.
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
  rules: SliceRule[],
  template: OpenEhrTemplateIndex,
  options: ToOpenEhrSliceOptions = {},
): ToOpenEhrSliceResult {
  const diagnostics: Diagnostic[] = [];
  const src = createSource("R4");
  const resource = pickResource(input);
  if (!resource) {
    return { diagnostics: [diag("fc-no-resource", "input has no FHIR resource to convert")] };
  }
  const builder = new CompositionBuilder(
    template,
    options.defaults ?? { composer: { name: "fhirconnect-ts" } },
  );
  if (options.composerSelf) builder.set(builder.ensure("/"), "composer", { _type: "PARTY_SELF" });
  const ctx = {
    dateTimeNormalisation: options.dateTimeNormalisation ?? "lexical",
    proportionExtensions: false,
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

/** Slice: first resource of a Bundle (TODO(WP8): start-archetype selection and `fhirCondition`). */
function pickResource(input: unknown): Record<string, unknown> | undefined {
  const o = input as {
    resourceType?: string;
    entry?: Array<{ resource?: Record<string, unknown> }>;
  };
  if (o?.resourceType === "Bundle") return o.entry?.find((e) => e.resource)?.resource;
  return o?.resourceType ? (o as Record<string, unknown>) : undefined;
}
