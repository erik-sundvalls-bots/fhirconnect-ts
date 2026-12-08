/**
 * Shared helpers for mappingCode handlers that read canonical / RM values selected by
 * CompositionSource.
 */
import type { OpenEhrValue } from "@fhirconnect/openehr";
import { serialization } from "ehrtslib";
import type { MappingCodeToFhirCtx } from "../mappingcodes.ts";

export type Obj = Record<string, unknown>;

const ser = new serialization.JsonConfigurableSerializer({ alwaysIncludeType: true });

/** RM instance → plain canonical JSON (ehrtslib class instances have no reliable `_type`). */
export function toCanonical(v: unknown): Obj | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object") return undefined;
  // Already a plain record with `_type` (or a JSON tree from a prior round-trip).
  const o = v as Obj;
  if (typeof o._type === "string" && !("_parent" in o)) return o;
  try {
    return JSON.parse(ser.serialize(v as never)) as Obj;
  } catch {
    return o;
  }
}

/** ELEMENT → its DATA_VALUE as a plain object; CLUSTER / other → the node itself. */
export function dvOf(node: OpenEhrValue | undefined): Obj | undefined {
  if (!node) return undefined;
  const raw = node.value as Obj | undefined;
  if (!raw || typeof raw !== "object") return undefined;
  if (node.rmType === "ELEMENT" || raw._type === "ELEMENT") {
    return toCanonical((raw as { value?: unknown }).value);
  }
  return toCanonical(raw);
}

/** First relative select under `from`, then its DATA_VALUE. */
export function childDv(
  ctx: MappingCodeToFhirCtx,
  from: OpenEhrValue,
  rel: string,
): Obj | undefined {
  const hit = ctx.select(rel, from)[0];
  return dvOf(hit);
}

export function quantityFromDv(
  dv: Obj | undefined,
): { value: number; unit?: string; code?: string } | undefined {
  if (!dv) return undefined;
  if (dv._type === "DV_QUANTITY" && typeof dv.magnitude === "number") {
    const unit = typeof dv.units === "string" ? dv.units : undefined;
    return { value: dv.magnitude, unit, code: unit };
  }
  if (String(dv._type ?? "").startsWith("DV_INTERVAL")) {
    return quantityFromDv(dv.lower as Obj | undefined);
  }
  return undefined;
}

export function fhirQuantity(
  q: { value: number; unit?: string; code?: string },
): Obj {
  const out: Obj = {
    value: q.value,
    system: "http://unitsofmeasure.org",
  };
  if (q.unit) out.unit = q.unit;
  if (q.code ?? q.unit) out.code = q.code ?? q.unit;
  return out;
}
