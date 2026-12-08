/**
 * Dosage-related mapping codes from openFHIR DosageCustomMappings.java (Apache-2.0).
 */
import type { MappingCodeHandler } from "../mappingcodes.ts";
import { writeElementValue } from "./write.ts";

type Obj = Record<string, unknown>;

function asRatio(v: unknown): { numerator?: Obj; denominator?: Obj } | undefined {
  if (!v || typeof v !== "object") return undefined;
  return v as { numerator?: Obj; denominator?: Obj };
}

function asRange(v: unknown): { low?: Obj; high?: Obj } | undefined {
  if (!v || typeof v !== "object") return undefined;
  return v as { low?: Obj; high?: Obj };
}

function quantityFromFhir(q: Obj | undefined): { mag: number; unit?: string } | undefined {
  if (!q || typeof q.value !== "number") return undefined;
  const unit = typeof q.code === "string"
    ? q.code
    : typeof q.unit === "string"
    ? q.unit
    : undefined;
  return { mag: q.value, unit };
}

function durationFromQuantity(q: Obj): string | undefined {
  const v = quantityFromFhir(q);
  if (!v) return undefined;
  const unit = v.unit ?? "s";
  return `PT${v.mag}${unit === "min" ? "M" : unit === "h" ? "H" : unit === "d" ? "D" : "S"}`;
}

export const dosageQuantityToRange: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const range = asRange(ctx.fhirValue);
    if (range?.low || range?.high) {
      const low = quantityFromFhir(range.low);
      const high = quantityFromFhir(range.high);
      if (!low && !high) return false;
      writeElementValue(ctx.builder, `${ctx.target.node}/items[at0144]`, {
        _type: "DV_INTERVAL<DV_QUANTITY>",
        lower: low
          ? { _type: "DV_QUANTITY", magnitude: low.mag, units: low.unit ?? "1" }
          : undefined,
        upper: high
          ? { _type: "DV_QUANTITY", magnitude: high.mag, units: high.unit ?? "1" }
          : undefined,
        lower_included: true,
        upper_included: true,
      }, ctx.idx);
      return true;
    }
    const q = quantityFromFhir(ctx.fhirValue as Obj);
    if (!q) return false;
    writeElementValue(ctx.builder, `${ctx.target.node}/items[at0144]`, {
      _type: "DV_QUANTITY",
      magnitude: q.mag,
      units: q.unit ?? "1",
    }, ctx.idx);
    return true;
  },
};

export const rangeToText: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const range = asRange(ctx.fhirValue);
    if (!range) return false;
    const low = range.low ? JSON.stringify(range.low) : "";
    const high = range.high ? JSON.stringify(range.high) : "";
    const text = low && high ? `${low} - ${high}` : low || high;
    if (!text) return false;
    writeElementValue(ctx.builder, `${ctx.target.node}/items[at0134]`, {
      _type: "DV_TEXT",
      value: text,
    }, ctx.idx);
    return true;
  },
};

function ratioToDosage(
  ctx: Parameters<NonNullable<MappingCodeHandler["toOpenEhr"]>>[0],
  actionVariant: boolean,
): boolean {
  const ratio = asRatio(ctx.fhirValue);
  const num = quantityFromFhir(ratio?.numerator);
  const den = quantityFromFhir(ratio?.denominator);
  if (!num || !den || den.mag === 0) return false;
  const rate = num.mag / den.mag;
  const combined = den.unit ? `${num.unit ?? "1"}/${den.unit}` : num.unit ?? "1";
  writeElementValue(ctx.builder, `${ctx.target.node}/items[at0134]`, {
    _type: "DV_QUANTITY",
    magnitude: rate,
    units: combined,
  }, ctx.idx);
  const dur = durationFromQuantity(ratio!.denominator!);
  if (dur) {
    writeElementValue(ctx.builder, `${ctx.target.node}/items[at0102]`, {
      _type: "DV_DURATION",
      value: dur,
    }, ctx.idx);
  }
  void actionVariant;
  return true;
}

export const ratio_to_dosage: MappingCodeHandler = {
  toOpenEhr: (ctx) => ratioToDosage(ctx, false),
};

export const ratio_to_dosage_action: MappingCodeHandler = {
  toOpenEhr: (ctx) => ratioToDosage(ctx, true),
};

export const dosageDurationToAdministrationDuration: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const repeat = ctx.fhirValue as Obj;
    if (!repeat || typeof repeat !== "object") return false;
    const bounds = repeat.boundsDuration as Obj | undefined;
    if (bounds?.value) {
      writeElementValue(ctx.builder, `${ctx.target.node}/items[at0102]`, {
        _type: "DV_DURATION",
        value: String(bounds.value),
      }, ctx.idx);
      return true;
    }
    if (typeof repeat.duration === "number" && repeat.durationUnit) {
      const u = String(repeat.durationUnit);
      writeElementValue(ctx.builder, `${ctx.target.node}/items[at0102]`, {
        _type: "DV_DURATION",
        value: `PT${repeat.duration}${u === "min" ? "M" : u === "h" ? "H" : u === "d" ? "D" : "S"}`,
      }, ctx.idx);
      return true;
    }
    return false;
  },
};
