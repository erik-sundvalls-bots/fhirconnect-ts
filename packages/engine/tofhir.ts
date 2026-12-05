/**
 * WP7 toFhir executor (vertical slice). Interprets `CompiledProgram.rules`: reads openEHR values
 * (canonical JSON, internal reader until WP4), converts with the datatype codecs (WP6) and builds
 * FHIR with the WP5 builder.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram } from "@fhirconnect/compile";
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
import type { MiniRule } from "./internal/mini_compile.ts";

type Obj = Record<string, unknown>;

export function runToFhir(
  fhir: FhirModelEx,
  composition: CanonicalJson,
  program: CompiledProgram,
  options: EngineOptions = {},
): ToFhirResult {
  const diagnostics: Diagnostic[] = [];
  const defaults = defaultsFor(options.profile);
  const resourceType = (program as unknown as { resourceType?: string }).resourceType;
  if (!resourceType) {
    throw new Error("fc-engine-no-resource-type: program has no target resource type");
  }
  const b = fhir.builder({
    idStrategy: options.idStrategy ?? defaults.idStrategy,
    idSeed: String((composition.uid as Obj | undefined)?.value ?? program.templateId),
  });
  const res = b.create(resourceType);
  const cctx = (dataPath: string): CodecCtx => ({
    dateTimeNormalisation: options.dateTimeNormalisation ?? defaults.dateTimeNormalisation,
    proportionExtensions: options.proportionExtensions ?? defaults.proportionExtensions,
    dataPath,
  });

  // TODO: pass the real template index once the engine API carries it (CompositionSource ignores it today).
  const template: OpenEhrTemplateIndex = {
    templateId: program.templateId,
    nodes: new Map(),
    resolve: () => [],
  };
  const source = new CompositionSource(composition, template);
  const ser = new serialization.JsonConfigurableSerializer({ alwaysIncludeType: true });
  const nodes = (rule: MiniRule, path: string): OpenEhrValue[] => {
    if (path.startsWith("$archetype")) {
      const id = rule.archetype!;
      // TODO: archetype instances nested below sections; the slice only looks at top-level content
      const roots = id.includes("-COMPOSITION.")
        ? [source.rootValue()]
        : [...source.select(`$composition/content[${id}]`)];
      return roots.flatMap((root) => [...source.select(path, root)]);
    }
    return [...source.select(path)];
  };
  /** RM instance -> canonical JSON record for the codecs; ELEMENT -> its value. */
  const canonicalValue = (n: OpenEhrValue): Obj | undefined => {
    const v = n.rmType === "ELEMENT" ? (n.value as { value?: unknown }).value : n.value;
    return v === undefined || v === null ? undefined : JSON.parse(ser.serialize(v as never));
  };

  for (const r of program.rules as MiniRule[]) {
    if (r.kind === "manual") {
      if (r.gate && nodes(r, r.gate).length === 0) continue;
      for (const e of r.entries ?? []) b.set(res, `${r.fhirPath}.${e.path}`, e.value);
      continue;
    }
    const found = nodes(r, r.openehrPath);
    if (found.length === 0) continue;
    if (found.length > 1) {
      diagnostics.push({
        severity: "warning",
        code: "fc-engine-occurrence-first",
        message: `${r.openehrPath} matched ${found.length} nodes; slice maps the first only (D14)`,
        mapping: r.id,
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
        mapping: r.id,
      });
      continue;
    }
    const candidates = defaultRegistry.fhirTypesFor(rm);
    let done = false;
    for (const t of candidates) {
      const typed = `${r.fhirPath}.ofType(${t})`;
      try {
        b.ensure(res, typed);
      } catch (e) {
        if (e instanceof FhirError && e.code === "fc-fhir-choice-type") continue;
        throw e;
      }
      const codec = defaultRegistry.get(rm, t)!;
      const out = codec.toFhir(dv, cctx(r.openehrPath));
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
        mapping: r.id,
      });
    }
  }
  return { bundle: b.bundle("collection"), diagnostics };
}
