/**
 * FHIRconnect `mappingCode` registry (spec programmed mappings). Built-ins port openFHIR
 * `custommappings` (Apache-2.0). Callers may override via `EngineOptions.hooks.mappingCode`.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompositionBuilder, OpenEhrTemplateIndex, OpenEhrValue } from "@fhirconnect/openehr";
import type { HookCtx } from "./types.ts";
import { applyBuiltinToFhir, applyBuiltinToOpenEhr } from "./mappingcodes/builtin.ts";

export interface MappingCodeRule {
  id: string;
  name?: string;
  mappingCode: string;
  origin: { file: string; yamlPath: string };
  openehrPath: string;
  fhirPath: string;
  openehrResolution?: {
    kind: string;
    nodes: { path: string; rmType: string }[];
    remainder?: string;
  };
}

export interface MappingCodeOpenEhrCtx {
  rule: MappingCodeRule;
  /** FHIR value selected for this rule (Timing.repeat, Ratio, entire resource, …). */
  fhirValue: unknown;
  /** Absolute FHIR path of the value. */
  fhirPath: string;
  resource: Record<string, unknown>;
  target: { node: string; rmType: string; rest: string };
  builder: CompositionBuilder;
  idx: ReadonlyMap<string, number>;
  template: OpenEhrTemplateIndex;
  /** D66 */
  dosageRateUnits?: "any" | "kds";
  diagnostics: Diagnostic[];
}

export interface MappingCodeToFhirCtx {
  rule: MappingCodeRule;
  composition: Record<string, unknown>;
  template: OpenEhrTemplateIndex;
  /**
   * openEHR nodes selected for `rule.openehrPath` (occurrence-aware, same filter as leaf rules).
   * Empty when the path is absent or matches nothing.
   */
  nodes: OpenEhrValue[];
  /** Relative select under a previously selected node (CompositionSource). */
  select: (path: string, from?: OpenEhrValue) => OpenEhrValue[];
  /** FHIR builder handle + path relative to the resource being built. */
  write: (fhirPath: string, value: unknown, occ?: number) => void;
  /**
   * Current FHIR resource / BackboneElement being written (mutable). For section narratives this
   * is the owning `Composition.section` (D100), not the Composition root.
   */
  currentResource?: () => Record<string, unknown> | undefined;
  /** All FHIR resources in the builder so far (for generateNarrative). */
  bundleResources?: () => Record<string, unknown>[];
  /** Bundle entries with `fullUrl` (D101 urn:uuid resolution). */
  bundleEntries?: () => { fullUrl?: string; resource?: Record<string, unknown> }[];
  /** D64 */
  narrativeStyle?: "minimal" | "hapi-table";
  /** D65 */
  narrativeFailure?: "error" | "skip";
  /** D101 */
  narrativeEntryScope?: "section" | "bundle";
  /** D102 */
  narrativeDeviceColumn?: "reference" | "codeable";
  /** D103 */
  emptyNarrative?: "omit" | "placeholder";
  /** D104 */
  narrativeXml?: "strip" | "keep";
  /** D67 */
  timingEventWhen?: "leaf" | "both";
  /** D84 */
  ratioToFhir?: "emit" | "skip";
  /** D85 */
  dosageDurationToFhir?: "emit" | "omit";
  diagnostics: Diagnostic[];
}

export type MappingCodeHandler = {
  toOpenEhr?: (ctx: MappingCodeOpenEhrCtx) => boolean;
  toFhir?: (ctx: MappingCodeToFhirCtx) => boolean;
};

/** `timingToDaily(foo)` → `timingToDaily`, optional arg `foo`. */
export function extractMappingCode(raw: string): { code: string; args: string[] } {
  const paren = raw.indexOf("(");
  if (paren < 0) return { code: raw.trim(), args: [] };
  const code = raw.slice(0, paren).trim();
  const close = raw.lastIndexOf(")");
  const inner = close > paren ? raw.slice(paren + 1, close) : "";
  const args = inner.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  return { code, args };
}

export function resolveMappingCode(
  raw: string | undefined,
  hooks?: Record<string, (input: unknown, ctx: HookCtx) => unknown>,
): MappingCodeHandler | undefined {
  if (!raw) return undefined;
  const { code } = extractMappingCode(raw);
  const hook = hooks?.[code];
  if (hook) {
    return {
      toOpenEhr(ctx) {
        const v = hook(ctx.fhirValue, { direction: "toOpenEhr", dataPath: ctx.fhirPath });
        if (v === undefined || v === false) return false;
        return true;
      },
      toFhir(ctx) {
        const v = hook(ctx.composition, { direction: "toFhir", dataPath: ctx.rule.openehrPath });
        if (v === undefined || v === false) return false;
        return true;
      },
    };
  }
  return BUILTIN[code];
}

const BUILTIN: Record<string, MappingCodeHandler> = {};

export function registerBuiltin(code: string, handler: MappingCodeHandler): void {
  BUILTIN[code] = handler;
}

// Register built-ins (ported from openFHIR).
applyBuiltinToOpenEhr(registerBuiltin);
applyBuiltinToFhir(registerBuiltin);
