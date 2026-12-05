/**
 * WP7 toFhir executor (vertical slice). Interprets `CompiledProgram.rules` (WP2): openEHR values
 * are read with the WP4 `CompositionSource`, converted with the WP6 codecs and written with the
 * WP5 FHIR builder.
 *
 * Implemented: leaf value rules (choice type picked through the codec registry), `manual` rules
 * gated on their openEHR path. Reported as `fc-engine-unsupported-rule` (never silently dropped):
 * `link`, `reference`, `fhirCondition`/`openehrCondition`, `hierarchy`.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram, CompiledRule } from "@fhirconnect/compile";
import { type CodecCtx, defaultRegistry } from "@fhirconnect/datatypes";
import { FhirError, type FhirModelEx } from "@fhirconnect/fhir";
import { serialization } from "ehrtslib";
import {
  type CanonicalJson,
  CompositionSource,
  type OpenEhrTemplateIndex,
  type OpenEhrValue,
} from "@fhirconnect/openehr";
import { defaultsFor, type EngineOptions, type ToFhirResult } from "./types.ts";

type Obj = Record<string, unknown>;
type Rule = CompiledRule & {
  name?: string;
  parent?: string;
  manual?: { name?: string; fhir?: { path: string; value: unknown }[] }[];
  withType?: string;
  link?: unknown;
  slotArchetype?: string;
  referenceResourceType?: string;
  fhirCondition?: unknown;
  openehrCondition?: unknown;
  hierarchy?: unknown;
};

/** Target resource type of a program: first segment of the FHIR paths of its rules. */
export function resourceTypeOf(program: CompiledProgram): string | undefined {
  return program.rules[0]?.fhirPath.split(".")[0];
}

export function runToFhir(
  fhir: FhirModelEx,
  composition: CanonicalJson,
  program: CompiledProgram,
  options: EngineOptions = {},
): ToFhirResult {
  const diagnostics: Diagnostic[] = [];
  const defaults = defaultsFor(options.profile);
  const resourceType = resourceTypeOf(program);
  if (!resourceType) {
    throw new Error(
      "fc-engine-no-resource-type: program has no rules to derive the target resource",
    );
  }
  const b = fhir.builder({
    idStrategy: options.idStrategy ?? defaults.idStrategy,
    idSeed: String((composition.uid as Obj | undefined)?.value ?? program.templateId),
  });
  const res = b.create(resourceType);
  const cctx = (dataPath: string): CodecCtx => ({
    dateTimeNormalisation: options.dateTimeNormalisation ?? defaults.dateTimeNormalisation,
    proportionExtensions: options.proportionExtensions ?? defaults.proportionExtensions,
    userSelected: options.codedText?.userSelected ?? defaults.codedText.userSelected,
    termMappingMatch: options.codedText?.termMappingMatch ?? defaults.codedText.termMappingMatch,
    dataPath,
  });

  // TODO: the engine API does not carry the template index yet (CompositionSource ignores it).
  const template: OpenEhrTemplateIndex = {
    templateId: program.templateId,
    nodes: new Map(),
    resolve: () => [],
  };
  const source = new CompositionSource(composition, template);
  const ser = new serialization.JsonConfigurableSerializer({ alwaysIncludeType: true });
  const select = (
    path: string,
  ): OpenEhrValue[] => [...source.select(path.replace(/\/+$/, "") || "/")];
  /** RM instance -> canonical JSON record for the codecs; ELEMENT -> its value. */
  const canonicalValue = (n: OpenEhrValue): Obj | undefined => {
    const v = n.rmType === "ELEMENT" ? (n.value as { value?: unknown }).value : n.value;
    return v === undefined || v === null ? undefined : JSON.parse(ser.serialize(v as never));
  };
  const rel = (fhirPath: string) =>
    fhirPath === resourceType
      ? ""
      : fhirPath.startsWith(`${resourceType}.`)
      ? fhirPath.slice(resourceType.length + 1)
      : fhirPath;
  const parents = new Set((program.rules as Rule[]).map((r) => r.parent).filter(Boolean));
  const unsupported = (r: Rule, why: string) =>
    diagnostics.push({
      severity: "warning",
      code: "fc-engine-unsupported-rule",
      message: `${r.name ?? r.id}: ${why}`,
      file: r.origin.file,
      yamlPath: r.origin.yamlPath,
      mapping: r.name,
    });

  for (const r of program.rules as Rule[]) {
    if (r.direction === "fhir->openehr") continue;
    const target = rel(r.fhirPath);
    if (r.link) {
      unsupported(r, "link");
      continue;
    }
    if (r.referenceResourceType) {
      unsupported(r, "reference");
      continue;
    }
    if (r.fhirCondition || r.openehrCondition) {
      unsupported(r, "condition");
      continue;
    }
    if (r.hierarchy) {
      unsupported(r, "hierarchy");
      continue;
    }
    if (r.slotArchetype || r.withType === "NONE" || parents.has(r.id)) continue; // structural parents
    if (r.manual) {
      const entries = r.manual.flatMap((m) => m.fhir ?? []);
      if (entries.length === 0) continue; // openEHR-side manual values (to-openEHR only)
      if (r.openehrPath && select(r.openehrPath).length === 0) continue;
      for (const e of entries) {
        try {
          b.set(res, `${target}.${e.path}`, e.value as never);
        } catch (err) {
          if (!(err instanceof FhirError)) throw err;
          diagnostics.push({
            severity: "warning",
            code: "fc-engine-fhir-element",
            message: err.message,
            mapping: r.name,
          });
        }
      }
      continue;
    }
    if (!r.openehrPath || !target) continue;
    const found = select(r.openehrPath);
    if (found.length === 0) continue;
    if (found.length > 1) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-occurrence-first",
        message: `${r.openehrPath} matched ${found.length} nodes; slice maps the first only (D14)`,
        mapping: r.name,
        divergence: "D14",
      });
    }
    const dv = canonicalValue(found[0]);
    const rm = dv?._type as string | undefined;
    if (!dv || !rm) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-no-value",
        message: `${r.openehrPath}: node has no typed value`,
        mapping: r.name,
      });
      continue;
    }
    let done = false;
    for (const t of defaultRegistry.fhirTypesFor(rm)) {
      const typed = `${target}.ofType(${t})`;
      try {
        b.ensure(res, typed);
      } catch (e) {
        if (e instanceof FhirError && e.code === "fc-fhir-choice-type") continue;
        if (e instanceof FhirError && e.code === "fc-fhir-unknown-element") {
          diagnostics.push({
            severity: "warning",
            code: "fc-engine-fhir-element",
            message: e.message,
            mapping: r.name,
          });
          done = true;
          break;
        }
        throw e;
      }
      const out = defaultRegistry.get(rm, t)!.toFhir(dv, cctx(r.openehrPath));
      diagnostics.push(...out.diagnostics);
      if (out.ok) {
        let v = out.value as Obj;
        if (
          options.profile === "openfhir-compat" && rm === "DV_CODED_TEXT" && t === "CodeableConcept"
        ) {
          // D32 (new): openFHIR sets Coding.display = DV_CODED_TEXT.value when preferred_term is absent
          v = structuredClone(v);
          for (const c of (v.coding as Obj[] | undefined) ?? []) c.display ??= dv.value;
        }
        b.set(res, typed, v as never);
      }
      done = true;
      break;
    }
    if (!done) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-no-codec",
        message: `no codec pairs ${rm} with ${r.fhirPath}`,
        mapping: r.name,
      });
    }
  }
  return { bundle: b.bundle("collection"), diagnostics };
}
