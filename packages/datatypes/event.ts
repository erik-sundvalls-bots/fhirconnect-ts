/**
 * Whole-object EVENT / HISTORY codecs (WP6 remainder).
 *
 * Spec EVENT.adoc: the FHIR time type of the mapped field chooses POINT_EVENT
 * (time/date/dateTime/instant) vs INTERVAL_EVENT (Period). HISTORY.adoc Timing is WIP —
 * we map Timing.event[] into POINT_EVENTs and report other Timing fields as R11.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { Codec, CodecCtx } from "./types.ts";
import { dateDate, dateTimeDateTime, dateTimeInstant, timeTime } from "./temporal.ts";
import {
  clean,
  codePhrase,
  diag,
  failWith,
  isRec,
  lossy,
  notObject,
  ok,
  type Rec,
  str,
} from "./util.ts";

type TemporalCodec = Codec<Rec, string>;

const TEMPORAL: Record<string, TemporalCodec> = {
  dateTime: dateTimeDateTime,
  instant: dateTimeInstant,
  date: dateDate,
  time: timeTime,
};

function eventTime(o: Rec): Rec | undefined {
  return isRec(o.time) ? o.time : undefined;
}

function pointFromTemporal(
  fhirType: keyof typeof TEMPORAL,
): Codec<Rec, string> {
  const inner = TEMPORAL[fhirType];
  return {
    openehrType: "POINT_EVENT",
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o)) return notObject(ctx, "POINT_EVENT");
      const t = eventTime(o);
      if (!t) return failWith("fc-datatype-invalid", "POINT_EVENT without time", ctx);
      const diags: Diagnostic[] = [];
      if (o.width !== undefined) diags.push(lossy(ctx, "R11", "`width` on POINT_EVENT"));
      if (o.math_function !== undefined) {
        diags.push(lossy(ctx, "R11", "`math_function` on POINT_EVENT"));
      }
      if (o.data !== undefined) diags.push(lossy(ctx, "R11", "`data` (mapped by child rules)"));
      if (o.state !== undefined) diags.push(lossy(ctx, "R11", "`state` (mapped by child rules)"));
      const r = inner.toFhir(t, ctx);
      diags.push(...r.diagnostics);
      return r.ok ? ok(r.value, diags) : { ok: false, diagnostics: diags };
    },
    toOpenEhr(f, ctx) {
      const r = inner.toOpenEhr(f, ctx);
      if (!r.ok) return r;
      // RM: math_function is INTERVAL_EVENT-only; never invent it on POINT_EVENT.
      return ok({ _type: "POINT_EVENT", time: r.value }, r.diagnostics);
    },
  };
}

/** Parse an ISO duration `PnDTnHnMnS` (and weeks) into milliseconds; calendar months/years refuse. */
function durationMs(iso: string): number | undefined {
  const m =
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/
      .exec(iso);
  if (!m || m[1] || m[2]) return undefined;
  const w = Number(m[3] ?? 0), d = Number(m[4] ?? 0), h = Number(m[5] ?? 0);
  const mi = Number(m[6] ?? 0), s = Number(m[7] ?? 0);
  return (((w * 7 + d) * 24 + h) * 60 + mi) * 60_000 + s * 1000;
}

function addDuration(start: string, iso: string): string | undefined {
  const ms = durationMs(iso);
  if (ms === undefined) return undefined;
  const t = Date.parse(start);
  if (!Number.isFinite(t)) return undefined;
  return new Date(t + ms).toISOString().replace(/\.000Z$/, "Z");
}

function widthBetween(start: string, end: string): string | undefined {
  const a = Date.parse(start), b = Date.parse(end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined;
  const ms = b - a;
  if (ms % 86_400_000 === 0) return `P${ms / 86_400_000}D`;
  if (ms % 3_600_000 === 0) return `PT${ms / 3_600_000}H`;
  if (ms % 60_000 === 0) return `PT${ms / 60_000}M`;
  return `PT${ms / 1000}S`;
}

/**
 * INTERVAL_EVENT ↔ Period. openFHIR writes `time` as Period.start and derives `end` from
 * `width` when present (D72 eventEffective in the engine opts into this pairing).
 */
export const intervalEventPeriod: Codec<Rec, Rec> = {
  openehrType: "INTERVAL_EVENT",
  fhirType: "Period",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "INTERVAL_EVENT");
    const t = eventTime(o);
    if (!t || str(t.value) === undefined) {
      return failWith("fc-datatype-invalid", "INTERVAL_EVENT without time", ctx);
    }
    const diags: Diagnostic[] = [];
    const start = str(t.value)!;
    const out: Rec = { start };
    const width = isRec(o.width) ? str(o.width.value) : undefined;
    if (width) {
      const end = addDuration(start, width);
      if (end) out.end = end;
      else diags.push(lossy(ctx, "R11", `width ${width} could not become Period.end`));
    }
    if (o.math_function !== undefined) diags.push(lossy(ctx, "R11", "`math_function`"));
    if (o.data !== undefined) diags.push(lossy(ctx, "R11", "`data` (mapped by child rules)"));
    if (o.state !== undefined) diags.push(lossy(ctx, "R11", "`state` (mapped by child rules)"));
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Period");
    const start = str(f.start);
    if (start === undefined) {
      return failWith("fc-datatype-invalid", "Period without start (INTERVAL_EVENT.time)", ctx);
    }
    const diags: Diagnostic[] = [];
    const out: Rec = {
      _type: "INTERVAL_EVENT",
      time: { _type: "DV_DATE_TIME", value: start },
    };
    const end = str(f.end);
    if (end) {
      const w = widthBetween(start, end);
      if (w) out.width = { _type: "DV_DURATION", value: w };
      else diags.push(lossy(ctx, "R11", "Period.end could not become width"));
    }
    if (ctx.eventDefaults) {
      out.math_function = {
        _type: "DV_CODED_TEXT",
        value: "actual",
        defining_code: codePhrase("openehr", "145", "actual"),
      };
      diags.push(
        diag(
          "info",
          "fc-datatype-defaulted",
          "INTERVAL_EVENT.math_function defaulted to actual (openFHIR)",
          ctx,
          "D76",
        ),
      );
    }
    return ok(clean(out), diags);
  },
};

/**
 * Abstract EVENT: FHIR Period → INTERVAL_EVENT, temporal primitives → POINT_EVENT
 * (EVENT.adoc table).
 */
function eventTemporal(fhirType: keyof typeof TEMPORAL): Codec<Rec, string> {
  const point = pointFromTemporal(fhirType);
  return {
    openehrType: "EVENT",
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o)) return notObject(ctx, "EVENT");
      if (o._type === "INTERVAL_EVENT" || o.width !== undefined) {
        return failWith(
          "fc-datatype-unpairable",
          "INTERVAL_EVENT / EVENT with width pairs with Period, not a point-in-time type",
          ctx,
        );
      }
      return point.toFhir({ ...o, _type: "POINT_EVENT" }, ctx);
    },
    toOpenEhr(f, ctx) {
      const r = point.toOpenEhr(f, ctx);
      if (!r.ok) return r;
      return ok({ ...r.value, _type: "POINT_EVENT" }, r.diagnostics);
    },
  };
}

export const eventPeriod: Codec<Rec, Rec> = {
  openehrType: "EVENT",
  fhirType: "Period",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "EVENT");
    return intervalEventPeriod.toFhir({ ...o, _type: "INTERVAL_EVENT" }, ctx);
  },
  toOpenEhr(f, ctx) {
    return intervalEventPeriod.toOpenEhr(f, ctx);
  },
};

/**
 * HISTORY ↔ Timing (HISTORY.adoc: WIP). Maps Timing.event[] to POINT_EVENTs; Timing.repeat and
 * Timing.code are reported as R11. Origin is the first event time when present.
 */
export const historyTiming: Codec<Rec, Rec> = {
  openehrType: "HISTORY",
  fhirType: "Timing",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "HISTORY");
    const diags: Diagnostic[] = [
      diag(
        "info",
        "fc-datatype-unspecified",
        "HISTORY ↔ Timing is WIP in the FHIRconnect spec; only Timing.event is paired",
        ctx,
      ),
    ];
    const events = Array.isArray(o.events) ? o.events.filter(isRec) : [];
    const out: Rec = {};
    const fhirEvents: string[] = [];
    for (const ev of events) {
      const t = eventTime(ev);
      if (!t || str(t.value) === undefined) continue;
      const r = dateTimeDateTime.toFhir(t, ctx);
      diags.push(...r.diagnostics);
      if (r.ok) fhirEvents.push(r.value);
    }
    if (fhirEvents.length) out.event = fhirEvents;
    if (o.origin !== undefined) diags.push(lossy(ctx, "R11", "`origin` (no Timing field)"));
    if (o.period !== undefined) diags.push(lossy(ctx, "R11", "`period`"));
    if (o.duration !== undefined) diags.push(lossy(ctx, "R11", "`duration`"));
    if (o.summary !== undefined) diags.push(lossy(ctx, "R11", "`summary`"));
    if (Object.keys(out).length === 0) {
      return failWith(
        "fc-datatype-invalid",
        "HISTORY without mappable events for Timing.event",
        ctx,
        undefined,
        diags,
      );
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Timing");
    const diags: Diagnostic[] = [
      diag(
        "info",
        "fc-datatype-unspecified",
        "HISTORY ↔ Timing is WIP in the FHIRconnect spec; only Timing.event is paired",
        ctx,
      ),
    ];
    for (const k of ["repeat", "code"] as const) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R11", `Timing.${k}`));
    }
    const raw = f.event;
    const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
    const events: Rec[] = [];
    for (const e of list) {
      if (typeof e !== "string") continue;
      const r = dateTimeDateTime.toOpenEhr(e, ctx);
      diags.push(...r.diagnostics);
      if (r.ok) events.push({ _type: "POINT_EVENT", time: r.value });
    }
    if (events.length === 0) {
      return failWith(
        "fc-datatype-invalid",
        "Timing without event[] for HISTORY",
        ctx,
        undefined,
        diags,
      );
    }
    const out: Rec = {
      _type: "HISTORY",
      origin: events[0].time,
      events,
    };
    return ok(out, diags);
  },
};

export const pointEventDateTime = pointFromTemporal("dateTime");
export const pointEventInstant = pointFromTemporal("instant");
export const pointEventDate = pointFromTemporal("date");
export const pointEventTime = pointFromTemporal("time");

export const eventCodecs: Codec[] = [
  pointEventDateTime,
  pointEventInstant,
  pointEventDate,
  pointEventTime,
  intervalEventPeriod,
  eventTemporal("dateTime"),
  eventTemporal("instant"),
  eventTemporal("date"),
  eventTemporal("time"),
  eventPeriod,
  historyTiming,
] as Codec[];

/** Re-export for CodecCtx typing consumers. */
export type EventCodecCtx = Pick<CodecCtx, "eventDefaults">;
