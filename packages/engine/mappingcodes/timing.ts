/**
 * `timingToDaily` / `timingNonDaily` mapping codes. Logic ported from openFHIR DosageCustomMappings
 * and TimingFlatMapper (Apache-2.0), writing canonical paths for CLUSTER.timing_* .
 */
import type { MappingCodeHandler } from "../mappingcodes.ts";
import { dvOf } from "./canonical.ts";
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
const NON_DAILY_UNITS = new Set(["d", "wk", "mo", "a"]);

/** Element at-codes of `CLUSTER.timing_daily.v1` / `CLUSTER.timing_nondaily.v1`. */
const ELEMENTS = {
  daily: {
    frequency: "at0003",
    period: "at0014",
    time: "at0004",
    event: "at0026",
    eventCluster: "at0039",
  },
  nonDaily: { period: "at0002", event: "at0005", eventCluster: "at0006" },
} as const;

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

/** ISO 8601 duration as EHRbase FLAT writes it (`|week` normalises to days). */
export function isoDuration(value: number, unit: string): string {
  switch (unit) {
    case "a":
      return `P${value}Y`;
    case "mo":
      return `P${value}M`;
    case "wk":
      return `P${value * 7}D`;
    case "d":
      return `P${value}D`;
    case "h":
      return `PT${value}H`;
    case "min":
      return `PT${value}M`;
    default:
      return `PT${value}S`;
  }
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
      _type: "DV_INTERVAL<DV_DURATION>",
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
  if (!(daily ? DAILY_UNITS : NON_DAILY_UNITS).has(unit)) return false;
  const el = daily ? ELEMENTS.daily : ELEMENTS.nonDaily;

  const t0 = repeat.timeOfDay?.[0];
  // the non-daily "specific date" element is a DV_DATE: a time of day has no place there
  if (t0 && daily) {
    writeElementValue(ctx.builder, `${ctx.target.node}/items[${ELEMENTS.daily.time}]`, {
      _type: "DV_TIME",
      value: t0,
    }, ctx.idx);
  }

  if (repeat.period != null) {
    const dur = isoDuration(repeat.period, unit);
    const durMax = repeat.periodMax != null ? isoDuration(repeat.periodMax, unit) : undefined;
    writeDuration(ctx, `items[${el.period}]`, dur, durMax);
  }

  if (daily && (repeat.frequency != null || repeat.frequencyMax != null)) {
    const mag = repeat.frequency ?? repeat.frequencyMax ?? 0;
    const magMax = repeat.frequencyMax;
    const u = frequencyUnit(unit);
    const f = `items[${ELEMENTS.daily.frequency}]`;
    if (magMax != null && magMax !== mag) {
      writeElementValue(ctx.builder, `${ctx.target.node}/${f}`, {
        _type: "DV_INTERVAL<DV_QUANTITY>",
        lower: { _type: "DV_QUANTITY", magnitude: mag, units: u },
        upper: { _type: "DV_QUANTITY", magnitude: magMax, units: u },
        lower_included: true,
        upper_included: true,
      }, ctx.idx);
    } else {
      writeQuantity(ctx, f, mag, u);
    }
  }
  return true;
}

function readDurationFromCanonical(obj: Obj | undefined): { value?: string; max?: string } {
  if (!obj) return {};
  const lower = (obj as Obj).lower as Obj | undefined;
  const upper = (obj as Obj).upper as Obj | undefined;
  if (lower || upper) {
    return { value: lower?.value as string | undefined, max: upper?.value as string | undefined };
  }
  return obj._type === "DV_DURATION" && obj.value ? { value: String(obj.value) } : {};
}

/** `P28D` -> 28 d, `PT8H` -> 8 h; weeks come back as days (as EHRbase stores them). */
export function fromIsoDuration(iso: string): { n: number; unit: string } | undefined {
  const m = /^P(?:(\d+(?:\.\d+)?)([YMWD]))?(?:T(\d+(?:\.\d+)?)([HMS]))?$/.exec(iso);
  if (!m || (m[1] === undefined) === (m[3] === undefined)) return undefined;
  if (m[1] !== undefined) {
    const n = Number(m[1]);
    return m[2] === "Y"
      ? { n, unit: "a" }
      : m[2] === "M"
      ? { n, unit: "mo" }
      : m[2] === "W"
      ? { n, unit: "wk" }
      : { n, unit: "d" };
  }
  const n = Number(m[3]);
  return { n, unit: m[4] === "H" ? "h" : m[4] === "M" ? "min" : "s" };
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
  const cluster = ctx.nodes[0];
  // Fall back to the old composition walk when the executor has not selected nodes yet.
  const legacyRoot = !cluster
    ? (canonicalAt(ctx.composition, ctx.rule.openehrPath.replace(/^\//, "")) ??
      canonicalAt(ctx.composition, `content/${ctx.rule.openehrPath.split("/").pop() ?? ""}`))
    : undefined;
  if (!cluster && !legacyRoot) return false;

  const childValue = (atCode: string): Obj | undefined => {
    if (cluster) {
      const el = ctx.select(`items[${atCode}]`, cluster)[0];
      return dvOf(el);
    }
    return canonicalAt(legacyRoot!, `items[${atCode}]`)?.value as Obj | undefined;
  };

  const repeat: Obj = {};
  if (!nonDaily) {
    const time = childValue(ELEMENTS.daily.time);
    if (time?._type === "DV_TIME" && time.value) repeat.timeOfDay = [String(time.value)];
    const freq = childValue(ELEMENTS.daily.frequency);
    const mag = readQuantityMag(freq);
    if (mag != null) repeat.frequency = Math.round(mag);
  }
  const el = nonDaily ? ELEMENTS.nonDaily : ELEMENTS.daily;
  const { value, max } = readDurationFromCanonical(childValue(el.period));
  const p = value ? fromIsoDuration(value) : undefined;
  if (p && (nonDaily ? NON_DAILY_UNITS : DAILY_UNITS).has(p.unit)) {
    repeat.period = p.n;
    repeat.periodUnit = p.unit;
    const pm = max ? fromIsoDuration(max) : undefined;
    if (pm && pm.unit === p.unit) repeat.periodMax = pm.n;
  }
  // Non-daily: openFHIR implies frequency=1 when only a period is present.
  if (nonDaily && repeat.period != null && repeat.frequency == null) repeat.frequency = 1;
  // D67: openFHIR's timingToDaily also copies Bestimmtes Ereignis / ereignis into when[].
  if ((ctx.timingEventWhen ?? "leaf") === "both") {
    let eventDv = childValue(el.event);
    if (!eventDv && cluster) {
      const clusterHit = ctx.select(`items[${el.eventCluster}]`, cluster)[0];
      if (clusterHit) eventDv = dvOf(ctx.select(`items[${el.event}]`, clusterHit)[0]);
    }
    if (!eventDv && legacyRoot) {
      eventDv = canonicalAt(legacyRoot, `items[${el.eventCluster}]/items[${el.event}]`)
        ?.value as Obj | undefined;
    }
    const code = eventDv && typeof eventDv.value === "string"
      ? String(eventDv.value)
      : eventDv && eventDv._type === "DV_CODED_TEXT" &&
          typeof (eventDv.defining_code as Obj | undefined)?.code_string === "string"
      ? String((eventDv.defining_code as Obj).code_string)
      : undefined;
    if (code) repeat.when = [code];
  }
  if (Object.keys(repeat).length === 0) return false;
  // Field-wise writes so dosageDuration (same Timing.repeat) can compose.
  if (/\.repeat$/.test(ctx.rule.fhirPath) || ctx.rule.fhirPath.endsWith("repeat")) {
    for (const [k, v] of Object.entries(repeat)) {
      if (v !== undefined) ctx.write(`${ctx.rule.fhirPath}.${k}`, v);
    }
  } else {
    ctx.write(ctx.rule.fhirPath, repeat);
  }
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
