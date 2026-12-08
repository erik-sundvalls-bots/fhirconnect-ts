/**
 * Dosage-related mapping codes from openFHIR DosageCustomMappings.java (Apache-2.0).
 */
import type { MappingCodeHandler, MappingCodeToFhirCtx } from "../mappingcodes.ts";
import { childDv, dvOf, fhirQuantity, type Obj, quantityFromDv } from "./canonical.ts";
import { fromIsoDuration } from "./timing.ts";
import { writeElementValue } from "./write.ts";

/** CLUSTER root for dosage mappingCodes: rules often target the ELEMENT (`items[at0144]`). */
function dosageCluster(target: { node: string }): string {
  const m = /^(.*)\/items\[at\d+[^\]]*\]$/.exec(target.node);
  return m ? m[1]! : target.node;
}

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

/** Write Timing.repeat fields without wiping siblings (duration vs period mappingCodes). */
function writeRepeatFields(ctx: MappingCodeToFhirCtx, fields: Obj): void {
  const path = ctx.rule.fhirPath;
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    ctx.write(path.includes(".repeat") || path.endsWith("repeat") ? `${path}.${k}` : path, v);
  }
}

function writeRepeatObject(ctx: MappingCodeToFhirCtx, repeat: Obj): boolean {
  if (Object.keys(repeat).length === 0) return false;
  // Prefer field-wise writes when the rule targets Timing.repeat so duration+timing compose.
  if (/\.repeat$/.test(ctx.rule.fhirPath) || ctx.rule.fhirPath.endsWith("repeat")) {
    writeRepeatFields(ctx, repeat);
    return true;
  }
  ctx.write(ctx.rule.fhirPath, repeat);
  return true;
}

export const dosageQuantityToRange: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const cluster = dosageCluster(ctx.target);
    const range = asRange(ctx.fhirValue);
    if (range?.low || range?.high) {
      const low = quantityFromFhir(range.low);
      const high = quantityFromFhir(range.high);
      if (!low && !high) return false;
      writeElementValue(ctx.builder, `${cluster}/items[at0144]`, {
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
    writeElementValue(ctx.builder, `${cluster}/items[at0144]`, {
      _type: "DV_QUANTITY",
      magnitude: q.mag,
      units: q.unit ?? "1",
    }, ctx.idx);
    return true;
  },
  toFhir(ctx) {
    const node = ctx.nodes[0];
    if (!node) return false;
    const dv = dvOf(node);
    if (!dv) return false;
    const wantsRange = ctx.rule.fhirPath.includes("as(Range)");
    if (String(dv._type ?? "").startsWith("DV_INTERVAL") || wantsRange) {
      const low = quantityFromDv(dv.lower as Obj | undefined);
      const high = quantityFromDv(dv.upper as Obj | undefined);
      if (!low && !high) {
        // Single quantity under an as(Range) rule → lower bound only (openFHIR parseRangeText).
        const q = quantityFromDv(dv);
        if (!q) return false;
        ctx.write(ctx.rule.fhirPath, { low: fhirQuantity(q) });
        return true;
      }
      const range: Obj = {};
      if (low) range.low = fhirQuantity(low);
      if (high) range.high = fhirQuantity(high);
      ctx.write(ctx.rule.fhirPath, range);
      return true;
    }
    const q = quantityFromDv(dv);
    if (!q) return false;
    ctx.write(ctx.rule.fhirPath, fhirQuantity(q));
    return true;
  },
};

function parseRangeText(text: string): Obj | undefined {
  const value = text.trim();
  if (!value) return undefined;
  const qty = (s: string): Obj | undefined => {
    const normalized = s.trim().replace(",", ".");
    const parts = normalized.split(/\s+/, 2);
    const magnitude = Number(parts[0]);
    if (!Number.isFinite(magnitude)) return undefined;
    const unit = parts[1]?.trim();
    return fhirQuantity({ value: magnitude, unit, code: unit });
  };
  if (value.startsWith(">=")) {
    const low = qty(value.slice(2));
    return low ? { low } : undefined;
  }
  if (value.startsWith("<=")) {
    const high = qty(value.slice(2));
    return high ? { high } : undefined;
  }
  const dash = value.split(/\s*-\s*/, 2);
  if (dash.length === 2) {
    const left = qty(dash[0]);
    const right = qty(dash[1]);
    if (left && right) {
      if (!left.unit && right.unit) {
        left.unit = right.unit;
        left.code = right.code;
      } else if (!right.unit && left.unit) {
        right.unit = left.unit;
        right.code = left.code;
      }
      return { low: left, high: right };
    }
    const lowVal = Number(dash[0].trim().replace(",", "."));
    const rightWithUnit = qty(dash[1]);
    if (Number.isFinite(lowVal) && rightWithUnit) {
      const low = fhirQuantity({
        value: lowVal,
        unit: rightWithUnit.unit as string | undefined,
        code: rightWithUnit.code as string | undefined,
      });
      return { low, high: rightWithUnit };
    }
    return undefined;
  }
  const single = qty(value);
  return single ? { low: single } : undefined;
}

export const rangeToText: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const range = asRange(ctx.fhirValue);
    if (!range) return false;
    const low = range.low ? JSON.stringify(range.low) : "";
    const high = range.high ? JSON.stringify(range.high) : "";
    const text = low && high ? `${low} - ${high}` : low || high;
    if (!text) return false;
    writeElementValue(ctx.builder, `${dosageCluster(ctx.target)}/items[at0134]`, {
      _type: "DV_TEXT",
      value: text,
    }, ctx.idx);
    return true;
  },
  toFhir(ctx) {
    const node = ctx.nodes[0];
    if (!node) return false;
    const dv = dvOf(node);
    if (!dv) return false;
    let text: string | undefined;
    if (dv._type === "DV_TEXT" && typeof dv.value === "string") text = dv.value;
    else if (typeof dv.value === "string") text = dv.value;
    if (!text) return false;
    const range = parseRangeText(text);
    if (!range) return false;
    ctx.write(ctx.rule.fhirPath, range);
    return true;
  },
};

const KDS_RATE_UNITS = new Set(["l/h", "ml/h", "ml/s", "ml/min"]);

function ratioToDosage(
  ctx: Parameters<NonNullable<MappingCodeHandler["toOpenEhr"]>>[0],
  actionVariant: boolean,
): boolean {
  const ratio = asRatio(ctx.fhirValue);
  const num = quantityFromFhir(ratio?.numerator);
  const den = quantityFromFhir(ratio?.denominator);
  if (!num || !den || den.mag === 0) return false;
  const rate = num.mag / den.mag;
  const combined = (den.unit ? `${num.unit ?? "1"}/${den.unit}` : num.unit ?? "1")
    .toLowerCase();
  // D66: openFHIR only writes the rate Quantity for a small UCUM allow-list.
  const filter = ctx.dosageRateUnits ?? "any";
  const cluster = dosageCluster(ctx.target);
  if (filter === "any" || KDS_RATE_UNITS.has(combined)) {
    writeElementValue(ctx.builder, `${cluster}/items[at0134]`, {
      _type: "DV_QUANTITY",
      magnitude: rate,
      units: combined,
    }, ctx.idx);
  }
  const dur = durationFromQuantity(ratio!.denominator!);
  if (dur) {
    writeElementValue(ctx.builder, `${cluster}/items[at0102]`, {
      _type: "DV_DURATION",
      value: dur,
    }, ctx.idx);
  }
  void actionVariant;
  return true;
}

function ratioToFhir(ctx: MappingCodeToFhirCtx): boolean {
  // D84: openFHIR KDS Medikationseintrag tofhir goldens never emit rateRatio.
  if (ctx.ratioToFhir === "skip") return false;
  const root = ctx.nodes[0];
  if (!root) return false;
  // Prefer rate (at0134) × duration (at0102); fall back to splitting a unit "a/b".
  const rateDv = childDv(ctx, root, "items[at0134]") ??
    (dvOf(root)?._type === "DV_QUANTITY" ? dvOf(root) : undefined);
  const durDv = childDv(ctx, root, "items[at0102]");
  const rate = quantityFromDv(rateDv);
  const durIso = durDv?._type === "DV_DURATION" && typeof durDv.value === "string"
    ? String(durDv.value)
    : undefined;
  const parts = durIso ? fromIsoDuration(durIso) : undefined;
  if (rate && parts) {
    ctx.write(ctx.rule.fhirPath, {
      numerator: fhirQuantity({
        value: rate.value * parts.n,
        unit: rate.unit,
        code: rate.code,
      }),
      denominator: fhirQuantity({ value: parts.n, unit: parts.unit, code: parts.unit }),
    });
    return true;
  }
  if (rate?.unit?.includes("/")) {
    const [nu, du] = rate.unit.split("/", 2);
    ctx.write(ctx.rule.fhirPath, {
      numerator: fhirQuantity({ value: rate.value, unit: nu, code: nu }),
      denominator: fhirQuantity({ value: 1, unit: du, code: du }),
    });
    return true;
  }
  return false;
}

export const ratio_to_dosage: MappingCodeHandler = {
  toOpenEhr: (ctx) => ratioToDosage(ctx, false),
  toFhir: ratioToFhir,
};

export const ratio_to_dosage_action: MappingCodeHandler = {
  toOpenEhr: (ctx) => ratioToDosage(ctx, true),
  toFhir: ratioToFhir,
};

export const dosageDurationToAdministrationDuration: MappingCodeHandler = {
  toOpenEhr(ctx) {
    const repeat = ctx.fhirValue as Obj;
    if (!repeat || typeof repeat !== "object") return false;
    const cluster = dosageCluster(ctx.target);
    const bounds = repeat.boundsDuration as Obj | undefined;
    if (bounds?.value) {
      writeElementValue(ctx.builder, `${cluster}/items[at0102]`, {
        _type: "DV_DURATION",
        value: String(bounds.value),
      }, ctx.idx);
      return true;
    }
    if (typeof repeat.duration === "number" && repeat.durationUnit) {
      const u = String(repeat.durationUnit);
      writeElementValue(ctx.builder, `${cluster}/items[at0102]`, {
        _type: "DV_DURATION",
        value: `PT${repeat.duration}${u === "min" ? "M" : u === "h" ? "H" : u === "d" ? "D" : "S"}`,
      }, ctx.idx);
      return true;
    }
    return false;
  },
  toFhir(ctx) {
    // D85: openFHIR KDS Medikationseintrag tofhir goldens never emit Timing.repeat.duration.
    if (ctx.dosageDurationToFhir === "omit") return false;
    const node = ctx.nodes[0];
    if (!node) return false;
    const dv = dvOf(node);
    if (!dv) return false;
    let iso: string | undefined;
    let isoMax: string | undefined;
    if (dv._type === "DV_DURATION" && typeof dv.value === "string") {
      iso = dv.value;
    } else if (String(dv._type ?? "").startsWith("DV_INTERVAL")) {
      const lower = dv.lower as Obj | undefined;
      const upper = dv.upper as Obj | undefined;
      if (lower?._type === "DV_DURATION" && typeof lower.value === "string") iso = lower.value;
      if (upper?._type === "DV_DURATION" && typeof upper.value === "string") isoMax = upper.value;
    }
    if (!iso) return false;
    const start = fromIsoDuration(iso.includes("-") ? iso.split("-", 2)[0]! : iso);
    if (!start) return false;
    const repeat: Obj = { duration: start.n, durationUnit: start.unit };
    if (isoMax) {
      const end = fromIsoDuration(isoMax);
      if (end && end.unit === start.unit && end.n !== start.n) repeat.durationMax = end.n;
    } else if (iso.includes("-")) {
      const end = fromIsoDuration(iso.split("-", 2)[1]!);
      if (end && end.unit === start.unit && end.n !== start.n) repeat.durationMax = end.n;
    }
    return writeRepeatObject(ctx, repeat);
  },
};
