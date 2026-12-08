/** DV_DATE, DV_TIME, DV_DATE_TIME, DV_DURATION <-> date, time, dateTime, instant, Duration (D08, R06, R07). */
import type { Diagnostic } from "@fhirconnect/model";
import type { Codec, CodecCtx } from "./types.ts";
import { diag, failWith, isRec, lossy, notObject, num, ok, type Rec, str, UCUM } from "./util.ts";

// ISO 8601 date-time, extended or basic, partial allowed (openEHR ISO8601_DATE_TIME).
const DT_RE =
  /^(\d{4})(?:-?(\d{2})(?:-?(\d{2})(?:T(\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?)?)?$/;
const TIME_RE = /^(\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

const normTz = (tz: string | undefined) => {
  if (tz === undefined || tz === "Z") return tz;
  const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(tz)!;
  return `${m[1]}${m[2]}:${m[3] ?? "00"}`;
};

interface Parts {
  y: string;
  mo?: string;
  d?: string;
  h?: string;
  mi?: string;
  s?: string;
  frac?: string;
  tz?: string;
}

function parseDateTime(v: string): Parts | undefined {
  const m = DT_RE.exec(v);
  if (!m) return undefined;
  // a day or a time may only follow a month / an hour respectively; the regex already enforces nesting
  return { y: m[1], mo: m[2], d: m[3], h: m[4], mi: m[5], s: m[6], frac: m[7], tz: normTz(m[8]) };
}

/** Render parts as FHIR (extended) form; pads missing minutes/seconds only when a time is present. */
function render(p: Parts, ctx: CodecCtx, diags: Diagnostic[], padTime: boolean): string {
  let out = p.y;
  if (p.mo) out += `-${p.mo}`;
  if (p.d) out += `-${p.d}`;
  if (p.h !== undefined) {
    let mi = p.mi, s = p.s;
    if (padTime && (mi === undefined || s === undefined)) {
      diags.push(
        lossy(
          ctx,
          "R07",
          "partial time precision (FHIR dateTime requires hh:mm:ss; zeros were added)",
          "info",
        ),
      );
      mi ??= "00";
      s ??= "00";
    }
    out += `T${p.h}${mi !== undefined ? `:${mi}` : ""}${s !== undefined ? `:${s}` : ""}`;
    if (p.frac !== undefined) out += `.${p.frac}`;
    if (p.tz !== undefined) out += p.tz;
    else if (padTime) {
      diags.push(
        diag(
          "warning",
          "fc-datatype-timezone-missing",
          "time without timezone: FHIR requires an offset when a time is present",
          ctx,
          "D08",
        ),
      );
    }
  }
  return out;
}

/** UTC rendering for the `normalised` option (D08). Only full values with an offset can be normalised. */
function toUtc(p: Parts): Parts {
  if (p.tz === undefined) return p;
  if (
    p.h === undefined || p.mi === undefined || p.s === undefined || p.mo === undefined ||
    p.d === undefined
  ) return p;
  let offMin = 0;
  if (p.tz !== "Z") {
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(p.tz)!;
    offMin = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  }
  const t = Date.UTC(+p.y, +p.mo - 1, +p.d, +p.h, +p.mi - offMin, +p.s);
  const u = new Date(t);
  const z = (n: number, w = 2) => String(n).padStart(w, "0");
  return {
    y: z(u.getUTCFullYear(), 4),
    mo: z(u.getUTCMonth() + 1),
    d: z(u.getUTCDate()),
    h: z(u.getUTCHours()),
    mi: z(u.getUTCMinutes()),
    s: z(u.getUTCSeconds()),
    frac: p.frac,
    tz: "Z",
  };
}

function dateTimeCodec(
  openehrType: "DV_DATE_TIME" | "DV_DATE",
  fhirType: "dateTime" | "instant" | "date",
): Codec<Rec, string> {
  return {
    openehrType,
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o) || typeof o.value !== "string") {
        return failWith("fc-datatype-invalid", `${openehrType} needs a string value`, ctx);
      }
      let p = parseDateTime(o.value);
      if (!p) return failWith("fc-datatype-invalid", `not an ISO 8601 date/time: ${o.value}`, ctx);
      const diags: Diagnostic[] = [];
      if (o.accuracy !== undefined && o.accuracy !== null) {
        diags.push(lossy(ctx, "R07", "`accuracy`"));
      }
      if (openehrType === "DV_DATE" && p.h !== undefined) {
        return failWith("fc-datatype-invalid", `DV_DATE value has a time part: ${o.value}`, ctx);
      }
      if (fhirType === "date") return ok(render(p, ctx, diags, false), diags);
      if (
        fhirType === "instant" && (p.s === undefined || p.tz === undefined || p.d === undefined)
      ) {
        return failWith(
          "fc-datatype-invalid",
          `FHIR instant needs a full date, time with seconds and an offset: ${o.value}`,
          ctx,
          "D08",
        );
      }
      if (ctx.dateTimeNormalisation === "normalised") p = toUtc(p);
      return ok(render(p, ctx, diags, true), diags);
    },
    toOpenEhr(f, ctx) {
      if (typeof f !== "string") {
        return failWith("fc-datatype-invalid", `expected a FHIR ${fhirType}`, ctx);
      }
      let p = parseDateTime(f);
      if (!p || f.includes(",") || /^\d{8}/.test(f)) {
        return failWith("fc-datatype-invalid", `not a FHIR ${fhirType}: ${f}`, ctx);
      }
      if (fhirType === "date" && p.h !== undefined) {
        return failWith("fc-datatype-invalid", `FHIR date with time part: ${f}`, ctx);
      }
      if (ctx.dateTimeNormalisation === "normalised") p = toUtc(p);
      if (openehrType === "DV_DATE_TIME" && ctx.dateOnlyMidnight && /^\d{4}-\d{2}-\d{2}$/.test(f)) {
        return ok({ _type: openehrType, value: `${f}T00:00:00` });
      }
      return ok({ _type: openehrType, value: render(p, ctx, [], false) });
    },
  };
}

export const dateDate = dateTimeCodec("DV_DATE", "date");
export const dateTimeDateTime = dateTimeCodec("DV_DATE_TIME", "dateTime");
export const dateTimeInstant = dateTimeCodec("DV_DATE_TIME", "instant");

export const timeTime: Codec<Rec, string> = {
  openehrType: "DV_TIME",
  fhirType: "time",
  toFhir(o, ctx) {
    if (!isRec(o) || typeof o.value !== "string") {
      return failWith("fc-datatype-invalid", "DV_TIME needs a string value", ctx);
    }
    const m = TIME_RE.exec(o.value);
    if (!m) return failWith("fc-datatype-invalid", `not an ISO 8601 time: ${o.value}`, ctx);
    const diags: Diagnostic[] = [];
    if (o.accuracy != null) diags.push(lossy(ctx, "R07", "`accuracy`"));
    if (m[5] !== undefined) diags.push(lossy(ctx, "R07", "timezone (FHIR time has none)"));
    if (m[2] === undefined || m[3] === undefined) {
      diags.push(
        lossy(
          ctx,
          "R07",
          "partial time precision (FHIR time requires hh:mm:ss; zeros were added)",
          "info",
        ),
      );
    }
    return ok(
      `${m[1]}:${m[2] ?? "00"}:${m[3] ?? "00"}${m[4] !== undefined ? `.${m[4]}` : ""}`,
      diags,
    );
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "string" || !/^\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(f)) {
      return failWith("fc-datatype-invalid", `not a FHIR time: ${String(f)}`, ctx);
    }
    return ok({ _type: "DV_TIME", value: f });
  },
};

// ---- DV_DURATION <-> Duration ------------------------------------------------------------------

// UCUM unit -> ISO 8601 designator. UCUM: wk = 7 d, a = 365.25 d, mo = a/12.
const UCUM_TO_ISO: Record<string, { iso: (v: string) => string }> = {
  a: { iso: (v) => `P${v}Y` },
  mo: { iso: (v) => `P${v}M` },
  wk: { iso: (v) => `P${v}W` },
  d: { iso: (v) => `P${v}D` },
  h: { iso: (v) => `PT${v}H` },
  min: { iso: (v) => `PT${v}M` },
  s: { iso: (v) => `PT${v}S` },
};
// seconds per unit for exact (time-based) composites; calendar units are approximate (R06)
const SECONDS: Record<string, number> = { s: 1, min: 60, h: 3600, d: 86400, wk: 604800 };
const CAL_DAYS: Record<string, number> = { a: 365.25, mo: 365.25 / 12 };
const ORDER = ["a", "mo", "wk", "d", "h", "min", "s"] as const;

const DUR_RE =
  /^P(?:(\d+(?:[.,]\d+)?)Y)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/;

const dec = (n: number) => String(Math.round(n * 1e9) / 1e9);

export const durationDuration: Codec<Rec, Rec> = {
  openehrType: "DV_DURATION",
  fhirType: "Duration",
  toFhir(o, ctx) {
    if (!isRec(o) || typeof o.value !== "string") {
      return failWith("fc-datatype-invalid", "DV_DURATION needs a string value", ctx);
    }
    const m = DUR_RE.exec(o.value);
    if (!m || o.value === "P" || o.value.endsWith("T")) {
      return failWith("fc-datatype-invalid", `not an ISO 8601 duration: ${o.value}`, ctx);
    }
    const parts = ORDER.map((u, i) => [u, m[i + 1]] as const).filter(([, v]) => v !== undefined)
      .map(([u, v]) => [u, Number(v!.replace(",", "."))] as const);
    const diags: Diagnostic[] = [];
    const mk = (value: number, code: string) => ({ value, unit: code, system: UCUM, code });
    if (parts.length === 1) return ok(mk(parts[0][1], parts[0][0]), diags);
    // composite: normalise to the smallest unit present (R06)
    const smallest = parts[parts.length - 1][0];
    const hasCalendar = parts.some(([u]) => u in CAL_DAYS);
    if (hasCalendar) {
      // express everything in days, then in the smallest unit (calendar drift: a and mo are averages)
      const days = parts.reduce(
        (t, [u, v]) => t + (u in CAL_DAYS ? v * CAL_DAYS[u] : v * SECONDS[u] / 86400),
        0,
      );
      const target = smallest;
      const value = target in CAL_DAYS ? days / CAL_DAYS[target] : days * 86400 / SECONDS[target];
      diags.push(
        lossy(
          ctx,
          "R06",
          `composite duration ${o.value} normalised to ${
            dec(value)
          } ${target} (calendar units are averages)`,
          "warning",
        ),
      );
      return ok(mk(Number(dec(value)), target), diags);
    }
    const secs = parts.reduce((t, [u, v]) => t + v * SECONDS[u], 0);
    diags.push(
      lossy(ctx, "R06", `composite duration ${o.value} normalised to a single unit`, "info"),
    );
    return ok(mk(Number(dec(secs / SECONDS[smallest])), smallest), diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Duration");
    const v = num(f.value);
    if (v === undefined || v < 0) {
      return failWith("fc-datatype-invalid", "Duration needs a non-negative numeric value", ctx);
    }
    const diags: Diagnostic[] = [];
    if (f.comparator !== undefined) diags.push(lossy(ctx, "R06", "`comparator`"));
    if (str(f.system) !== undefined && f.system !== UCUM) {
      return failWith("fc-datatype-invalid", `Duration system \`${f.system}\` is not UCUM`, ctx);
    }
    const code = str(f.code) ?? str(f.unit);
    if (code === "ms") {
      return ok({ _type: "DV_DURATION", value: UCUM_TO_ISO.s.iso(dec(v / 1000)) }, diags);
    }
    const u = code === undefined ? undefined : UCUM_TO_ISO[code];
    if (!u) {
      return failWith(
        "fc-datatype-invalid",
        `Duration unit \`${code}\` is not a UCUM duration unit supported by the mapping`,
        ctx,
      );
    }
    return ok({ _type: "DV_DURATION", value: u.iso(dec(v)) }, diags);
  },
};

export const temporalCodecs: Codec[] = [
  dateDate,
  dateTimeDateTime,
  dateTimeInstant,
  timeTime,
  durationDuration,
] as Codec[];
