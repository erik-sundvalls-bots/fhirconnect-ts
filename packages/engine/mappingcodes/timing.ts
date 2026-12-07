/**
 * `timingToDaily` / `timingNonDaily` mapping codes. Logic ported from openFHIR DosageCustomMappings
 * and TimingFlatMapper (Apache-2.0), writing canonical paths for CLUSTER.timing_* .
 */
import type { MappingCodeHandler } from "../mappingcodes.ts";
import { writeElementValue } from "./write.ts";

type Obj = Record<string, unknown>;
type Repeat = {
  frequency?: number;
  frequencyMax?: number;
  period?: number;
  periodMax?: number;
  periodUnit?: string;
  timeOfDay?: string[];
  when?: string[];
};

const DAILY_UNITS = new Set(["s", "min", "h", "d"]);

function asRepeat(v: unknown): Repeat | undefined {
  if (!v || typeof v !== "object") return undefined;
  return v as Repeat;
}

function frequencyUnit(periodUnit: string | undefined): string {
  switch (periodUnit) {
    case "s":
      return "1/s";
    case "min":
      return "1/min";
    case "h":
      return "1/h";
    case "d":
      return "1/d";
    default:
      return "1";
  }
}

function isoDuration(value: number, unit: string): string {
  const u = unit === "min" ? "M" : unit === "h" ? "H" : unit === "d" ? "D" : "S";
  return `PT${value}${u}`;
}

function writeQuantity(
  handler: Parameters<NonNullable<MappingCodeHandler["toOpenEhr"]>>[0],
  elementSuffix: string,
  magnitude: number,
  unit: string,
): void {
  const node = `${handler.target.node}/${elementSuffix}`;
  writeElementValue(handler.builder, node, {
    _type: "DV_QUANTITY",
    magnitude,
    units: unit,
  }, handler.idx);
}

function writeDuration(
  handler: Parameters<NonNullable<MappingCodeHandler["toOpenEhr"]>>[0],
  elementSuffix: string,
  value: string,
  valueMax?: string,
): void {
  const node = `${handler.target.node}/${elementSuffix}`;
  if (valueMax && valueMax !== value) {
    writeElementValue(handler.builder, node, {
      _type: "DV_DURATION",
      value: value,
      lower: { _type: "DV_DURATION", value },
      upper: { _type: "DV_DURATION", value: valueMax },
      lower_included: true,
      upper_included: true,
    }, handler.idx);
    return;
  }
  writeElementValue(handler.builder, node, {
    _type: "DV_DURATION",
    value,
  }, handler.idx);
}

function applyTimingToOpenEhr(
  ctx: Parameters<NonNullable<MappingCodeHandler["toOpenEhr"]>>[0],
  daily: boolean,
): boolean {
  const repeat = asRepeat(ctx.fhirValue);
  if (!repeat?.periodUnit) return false;
  const unit = repeat.periodUnit;
  if (daily && !DAILY_UNITS.has(unit)) return false;
  if (!daily && DAILY_UNITS.has(unit)) return false;

  const t0 = repeat.timeOfDay?.[0];
  if (t0) {
    writeElementValue(ctx.builder, `${ctx.target.node}/items[at0004]`, {
      _type: "DV_TIME",
      value: t0,
    }, ctx.idx);
  }

  if (repeat.period != null && unit) {
    const dur = isoDuration(repeat.period, unit);
    const durMax = repeat.periodMax != null ? isoDuration(repeat.periodMax, unit) : undefined;
    writeDuration(ctx, "items[at0014]", dur, durMax);
  }

  if (daily && (repeat.frequency != null || repeat.frequencyMax != null)) {
    const mag = repeat.frequency ?? repeat.frequencyMax ?? 0;
    const magMax = repeat.frequencyMax;
    const u = frequencyUnit(unit);
    if (magMax != null && magMax !== mag) {
      writeElementValue(ctx.builder, `${ctx.target.node}/items[at0003]`, {
        _type: "DV_INTERVAL<DV_QUANTITY>",
        lower: { _type: "DV_QUANTITY", magnitude: mag, units: u },
        upper: { _type: "DV_QUANTITY", magnitude: magMax, units: u },
        lower_included: true,
        upper_included: true,
      }, ctx.idx);
    } else {
      writeQuantity(ctx, "items[at0003]", mag, u);
    }
  }
  return true;
}

function readDurationFromCanonical(obj: Obj | undefined): { value?: string; max?: string } {
  if (!obj || obj._type !== "DV_DURATION") return {};
  const v = String((obj as Obj).value ?? "");
  const lower = (obj as Obj).lower as Obj | undefined;
  const upper = (obj as Obj).upper as Obj | undefined;
  if (lower && upper) {
    return { value: String(lower.value ?? ""), max: String(upper.value ?? "") };
  }
  return { value: v };
}

function readQuantityMag(obj: Obj | undefined): number | undefined {
  if (!obj) return undefined;
  if (obj._type === "DV_QUANTITY") {
    return typeof obj.magnitude === "number" ? obj.magnitude : undefined;
  }
  if (String(obj._type).startsWith("DV_INTERVAL")) {
    const l = (obj as Obj).lower as Obj | undefined;
    if (l?._type === "DV_QUANTITY") return l.magnitude as number;
  }
  return undefined;
}

function canonicalAt(comp: Obj, rel: string): Obj | undefined {
  const segs = rel.split("/").filter(Boolean);
  let cur: unknown = comp;
  for (const s of segs) {
    if (!cur || typeof cur !== "object") return undefined;
    const m = /^(.+)\[([^\]]+)\]$/.exec(s);
    if (m) {
      const arr = (cur as Obj)[m[1]] as unknown;
      if (!Array.isArray(arr)) return undefined;
      const hit = arr.find((x) =>
        x && typeof x === "object" && (x as Obj).archetype_node_id === m[2]
      );
      cur = hit;
    } else {
      cur = (cur as Obj)[s];
    }
  }
  return cur as Obj | undefined;
}

function applyTimingToFhir(
  ctx: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
  nonDaily: boolean,
): boolean {
  const root = canonicalAt(ctx.composition, ctx.rule.openehrPath.replace(/^\//, "")) ??
    canonicalAt(ctx.composition, `content/${ctx.rule.openehrPath.split("/").pop() ?? ""}`);
  if (!root) return false;
  const repeat: Obj = {};
  const timeEl = canonicalAt(root, "items[at0004]");
  const time = timeEl?.value as Obj | undefined;
  if (time?._type === "DV_TIME" && time.value) repeat.timeOfDay = [String(time.value)];

  const freqEl = canonicalAt(root, "items[at0003]");
  const mag = readQuantityMag(freqEl?.value as Obj);
  if (mag != null) repeat.frequency = Math.round(mag);

  const perEl = canonicalAt(root, "items[at0014]");
  const { value, max } = readDurationFromCanonical(perEl?.value as Obj);
  if (value) {
    const m = /^PT(\d+)([SMHD])$/.exec(value);
    if (m) {
      const n = Number(m[1]);
      const u = m[2] === "D" ? "d" : m[2] === "H" ? "h" : m[2] === "M" ? "min" : "s";
      if (nonDaily ? !DAILY_UNITS.has(u) : DAILY_UNITS.has(u)) {
        repeat.period = n;
        repeat.periodUnit = u;
        if (max) {
          const m2 = /^PT(\d+)([SMHD])$/.exec(max);
          if (m2) repeat.periodMax = Number(m2[1]);
        }
      }
    }
  }
  if (Object.keys(repeat).length === 0) return false;
  ctx.write(ctx.rule.fhirPath, repeat);
  return true;
}

export const timingToDaily: MappingCodeHandler = {
  toOpenEhr: (ctx) => applyTimingToOpenEhr(ctx, true),
  toFhir: (ctx) => applyTimingToFhir(ctx, false),
};

export const timingNonDaily: MappingCodeHandler = {
  toOpenEhr: (ctx) => applyTimingToOpenEhr(ctx, false),
  toFhir: (ctx) => applyTimingToFhir(ctx, true),
};
