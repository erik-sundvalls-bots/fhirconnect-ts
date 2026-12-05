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
import {
  dateTimeNormalisationFor,
  defaultsFor,
  type EngineOptions,
  type ToFhirResult,
} from "./types.ts";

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

/** Value at a `/`-separated path of a canonical record; objects with a `value` string yield it. */
function jsonAt(v: unknown, path: string): string | undefined {
  let cur: unknown = v;
  for (const seg of path.split("/").filter(Boolean)) {
    cur = cur && typeof cur === "object" ? (cur as Obj)[seg] : undefined;
  }
  if (cur && typeof cur === "object") cur = (cur as Obj).value;
  return cur === undefined || cur === null ? undefined : String(cur);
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
    dateTimeNormalisation: dateTimeNormalisationFor(
      options.dateTimeNormalisation ?? defaults.dateTimeNormalisation,
      "toFhir",
    ),
    proportionExtensions: options.proportionExtensions ?? defaults.proportionExtensions,
    userSelected: options.codedText?.userSelected ?? defaults.codedText.userSelected,
    termMappingMatch: options.codedText?.termMappingMatch ?? defaults.codedText.termMappingMatch,
    dataPath,
  });

  const template: OpenEhrTemplateIndex = options.template ?? {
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
  const manualCount = new Map<string, number>();
  const periods = new Map<string, Map<string, { r: Rule; target: string; all: OpenEhrValue[] }>>();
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
    if ((r.fhirCondition && !r.manual) || r.openehrCondition) {
      unsupported(r, "condition");
      continue;
    }
    if (r.hierarchy) {
      unsupported(r, "hierarchy");
      continue;
    }
    if (r.slotArchetype || r.withType === "NONE" || parents.has(r.id)) continue; // structural parents
    if (r.manual) {
      if (!r.manual.some((m) => m.fhir?.length)) continue; // openEHR-side manual values (to-openEHR only)
      const gateNodes = r.openehrPath ? select(r.openehrPath) : [];
      if (r.openehrPath && gateNodes.length === 0) continue;
      // manual items that carry openEHR values are selected by the actual openEHR value
      const gateValue = gateNodes[0] ? canonicalValue(gateNodes[0]) : undefined;
      const entries = r.manual.flatMap((m) => {
        const conds = (m as { openehr?: { path: string; value: unknown }[] }).openehr ?? [];
        if (
          conds.length &&
          !conds.every((c) => c.path === "value" || jsonAt(gateValue, c.path) === String(c.value))
        ) {
          return [];
        }
        return m.fhir ?? [];
      });
      if (entries.length === 0) continue;
      // several manual rules on one repeating target append (distinct elements), D20-style merge only within a rule
      const n = manualCount.get(target) ?? 0;
      manualCount.set(target, n + 1);
      for (const e of entries) {
        try {
          const h = b.ensure(res, `${target}.${e.path}`, [0, n]);
          b.set(h, "", e.value as never);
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
    const all = options.occurrences === "first" ? found.slice(0, 1) : found; // D14
    // D33 (observed): `x.as(Period)` parts are deferred; the Period is dropped when another type filled `x[x]`
    const pm = /^(.*\.(?:as|ofType)\(Period\))\.(start|end)$/.exec(target);
    if (pm) {
      const g = periods.get(pm[1]) ?? new Map();
      g.set(pm[2], { r, target, all });
      periods.set(pm[1], g);
      continue;
    }
    for (let occ = 0; occ < all.length; occ++) mapValue(r, target, all[occ], occ);
  }
  for (const [pbase, g] of periods) {
    // D33 (observed): openFHIR drops the Period when another type already filled the same choice element
    const choice = rel(pbase.replace(/\.(?:as|ofType)\(Period\)$/, ""));
    const built = b.resources()[0] as Obj;
    if (
      Object.keys(built).some((k) =>
        k.startsWith(choice) && k !== `${choice}Period` && k.length > choice.length
      )
    ) continue;
    for (const { r, target, all } of g.values()) {
      for (let occ = 0; occ < all.length; occ++) mapValue(r, target, all[occ], occ);
    }
  }
  return { bundle: b.bundle("collection"), diagnostics };

  function mapValue(r: Rule, target: string, node: OpenEhrValue, occ: number): void {
    const dv = canonicalValue(node);
    const rm = dv?._type as string | undefined;
    if (!dv || !rm) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-no-value",
        message: `${r.openehrPath}: node has no typed value`,
        mapping: r.name,
      });
      return;
    }
    let done = false;
    const pre = /^(.*)\.(?:as|ofType)\((\w+?)(?:Type)?\)$/.exec(target);
    const fixed = pre ? pre[2][0].toLowerCase() + pre[2].slice(1) : undefined; // DateTimeType -> dateTime
    const candidates = fixed
      ? defaultRegistry.fhirTypesFor(rm).filter((t) => t.toLowerCase() === fixed.toLowerCase())
      : defaultRegistry.fhirTypesFor(rm);
    for (const t of candidates) {
      let handle: ReturnType<typeof b.ensure> | undefined;
      const typed = pre ? `${pre[1]}.ofType(${t})` : `${target}.ofType(${t})`;
      try {
        handle = b.ensure(res, typed, [occ]);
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
        b.set(handle!, "", v as never);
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
}
