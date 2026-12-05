import type { Diagnostic } from "@fhirconnect/model";
import type { CodecCtx, ProportionKind, Result } from "./types.ts";

/** Loose JSON object: codecs read canonical openEHR JSON and FHIR JSON, tolerating a missing `_type`. */
export type Rec = Record<string, unknown>;

export const UCUM = "http://unitsofmeasure.org";

export function diag(
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  ctx: CodecCtx,
  divergence?: string,
): Diagnostic {
  const d: Diagnostic = { severity, code, message };
  if (ctx.dataPath !== undefined) d.dataPath = ctx.dataPath;
  if (divergence) d.divergence = divergence;
  return d;
}

/** `fc-datatype-lossy`: information present on the source side that has no slot on the target side. */
export function lossy(
  ctx: CodecCtx,
  cls: string,
  what: string,
  severity: Diagnostic["severity"] = "warning",
  divergence?: string,
): Diagnostic {
  return diag(
    severity,
    "fc-datatype-lossy",
    `${cls}: ${what} is not carried over`,
    ctx,
    divergence,
  );
}

export const ok = <T>(value: T, diagnostics: Diagnostic[] = []): Result<T> => ({
  ok: true,
  value,
  diagnostics,
});
export const fail = (diagnostics: Diagnostic[]): Result<never> => ({ ok: false, diagnostics });
export const failWith = (
  code: string,
  message: string,
  ctx: CodecCtx,
  divergence?: string,
  prior: Diagnostic[] = [],
): Result<never> => fail([...prior, diag("error", code, message, ctx, divergence)]);

export const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => typeof v === "string" ? v : undefined;
export const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** Drop `undefined` members so outputs are plain JSON. */
export function clean<T extends Rec>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/** Report which of `keys` are present (non-null) on `o`. */
export function present(o: Rec, keys: string[]): string[] {
  return keys.filter((k) => o[k] !== undefined && o[k] !== null);
}

export function notObject(ctx: CodecCtx, what: string): Result<never> {
  return failWith("fc-datatype-invalid", `${what}: expected a JSON object`, ctx);
}

export function codePhrase(terminology: string, code: string, preferredTerm?: string): Rec {
  return clean({
    _type: "CODE_PHRASE",
    terminology_id: { _type: "TERMINOLOGY_ID", value: terminology },
    code_string: code,
    preferred_term: preferredTerm,
  });
}

/** Terminology id value, with `name(version)` form of openEHR split into name and version. */
export function terminologyOf(cp: Rec): { name?: string; version?: string } {
  const tid = isRec(cp.terminology_id) ? str(cp.terminology_id.value) : undefined;
  if (tid === undefined) return {};
  const m = /^(.*?)\((.*)\)$/.exec(tid);
  return m ? { name: m[1].trim(), version: m[2].trim() } : { name: tid };
}

/** Prefer a proper CodecCtx field; `hints` is only an escape hatch. */
export function ctxStr(
  ctx: CodecCtx,
  key: "intervalOf" | "contentType" | "formalism" | "terminology",
): string | undefined {
  const direct = ctx[key];
  if (typeof direct === "string" && direct !== "") return direct;
  const h = ctx.hints?.[key];
  return h !== undefined && h !== "" ? h : undefined;
}

export function ctxOrdinal(ctx: CodecCtx): number | undefined {
  if (typeof ctx.ordinalValue === "number" && Number.isFinite(ctx.ordinalValue)) {
    return ctx.ordinalValue;
  }
  const raw = ctx.hints?.ordinalValue;
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function ctxProportionType(ctx: CodecCtx): ProportionKind | undefined {
  if (ctx.proportionType !== undefined) return ctx.proportionType;
  return ctx.hints?.proportionType as ProportionKind | undefined;
}
