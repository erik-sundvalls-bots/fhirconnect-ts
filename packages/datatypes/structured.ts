/** DV_INTERVAL, DV_ORDINAL, DV_SCALE, DV_MULTIMEDIA, DV_PARSABLE (D28, R04, R05, R09). */
import type { Diagnostic } from "@fhirconnect/model";
import type { Codec } from "./types.ts";
import { codedTextCodeableConcept } from "./text.ts";
import { countQuantityCodec, quantityQuantity } from "./quantity.ts";
import { dateDate, dateTimeDateTime } from "./temporal.ts";
import {
  clean,
  codePhrase,
  ctxOrdinal,
  ctxStr,
  diag,
  failWith,
  isRec,
  lossy,
  notObject,
  num,
  ok,
  type Rec,
  str,
} from "./util.ts";

// ---- DV_INTERVAL -----------------------------------------------------------------------------

function boundsDiags(o: Rec, ctx: Parameters<Codec["toFhir"]>[1]): Diagnostic[] {
  const d: Diagnostic[] = [];
  if (o.lower_included === false) d.push(lossy(ctx, "R05", "`lower_included=false`"));
  if (o.upper_included === false) d.push(lossy(ctx, "R05", "`upper_included=false`"));
  return d;
}

/** DV_INTERVAL<DV_QUANTITY|DV_COUNT> <-> Range / Observation.referenceRange bounds (spec DV_INTERVAL.adoc). */
export const intervalRange: Codec<Rec, Rec> = {
  openehrType: "DV_INTERVAL",
  fhirType: "Range",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_INTERVAL");
    const diags = boundsDiags(o, ctx);
    const out: Rec = {};
    for (const [src, dst] of [["lower", "low"], ["upper", "high"]] as const) {
      if (o[src] == null) continue;
      const bound = o[src] as Rec;
      const isCount = isRec(bound) &&
        (bound._type === "DV_COUNT" ||
          (typeof bound.magnitude === "number" && bound.units === undefined));
      const r = isCount
        ? countQuantityCodec.toFhir(bound, ctx)
        : quantityQuantity.toFhir(bound, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      if (r.value.comparator !== undefined) {
        diags.push(lossy(ctx, "R05", "magnitude_status inside an interval bound"));
      }
      delete r.value.comparator;
      out[dst] = r.value;
    }
    if (Object.keys(out).length === 0) {
      return failWith("fc-datatype-invalid", "DV_INTERVAL without bounds", ctx, undefined, diags);
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Range");
    const out: Rec = {
      _type: "DV_INTERVAL",
      lower_unbounded: f.low == null,
      upper_unbounded: f.high == null,
      lower_included: true,
      upper_included: true,
    };
    const diags: Diagnostic[] = [];
    for (const k of ["type", "appliesTo", "age", "text"] as const) {
      if (f[k] !== undefined && f[k] !== null) {
        diags.push(lossy(ctx, "R05", `referenceRange.${k}`, "info"));
      }
    }
    const useCount = ctx.hints?.boundType === "DV_COUNT" || ctx.hints?.intervalOf === "DV_COUNT";
    for (const [src, dst] of [["low", "lower"], ["high", "upper"]] as const) {
      if (f[src] == null) {
        out[`${dst}_included`] = false; // RM invariant: an unbounded side is not included
        continue;
      }
      const b = f[src] as Rec;
      const boundCodec = useCount ||
          (isRec(b) && typeof b.value === "number" && Number.isInteger(b.value) &&
            b.unit === undefined && b.code === undefined && b.system === undefined &&
            ctx.hints?.intervalOf === "DV_COUNT")
        ? countQuantityCodec
        : quantityQuantity;
      const r = boundCodec.toOpenEhr(b, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out[dst] = r.value;
    }
    if (f.low == null && f.high == null) {
      return failWith("fc-datatype-invalid", "Range without low or high", ctx);
    }
    return ok(out, diags);
  },
};

const TEMPORAL = {
  DV_DATE_TIME: dateTimeDateTime,
  DV_DATE: dateDate,
} as const;

/**
 * DV_INTERVAL<DV_DATE_TIME|DV_DATE> <-> Period. D28: the spec does not define this pairing, so it is
 * refused unless the mapping names the interval's element type with `intervalOf`.
 */
export const intervalPeriod: Codec<Rec, Rec> = {
  openehrType: "DV_INTERVAL",
  fhirType: "Period",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_INTERVAL");
    const of = ctxStr(ctx, "intervalOf") as keyof typeof TEMPORAL | undefined;
    if (!of || !(of in TEMPORAL)) {
      return failWith(
        "fc-datatype-refused",
        "DV_INTERVAL -> Period is unspecified (D28): name the element type with intervalOf (DV_DATE_TIME or DV_DATE)",
        ctx,
        "D28",
      );
    }
    const diags = boundsDiags(o, ctx);
    const out: Rec = {};
    for (const [src, dst] of [["lower", "start"], ["upper", "end"]] as const) {
      if (o[src] == null) continue;
      const r = TEMPORAL[of].toFhir(o[src] as Rec, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out[dst] = r.value;
    }
    if (Object.keys(out).length === 0) {
      return failWith("fc-datatype-invalid", "DV_INTERVAL without bounds", ctx, undefined, diags);
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Period");
    const of = ctxStr(ctx, "intervalOf") as keyof typeof TEMPORAL | undefined;
    if (!of || !(of in TEMPORAL)) {
      return failWith(
        "fc-datatype-refused",
        "Period -> DV_INTERVAL is unspecified (D28): name the element type with intervalOf (DV_DATE_TIME or DV_DATE)",
        ctx,
        "D28",
      );
    }
    if (f.start == null && f.end == null) {
      return failWith("fc-datatype-invalid", "Period without start or end", ctx);
    }
    const out: Rec = {
      _type: "DV_INTERVAL",
      lower_unbounded: f.start == null,
      upper_unbounded: f.end == null,
      lower_included: f.start != null,
      upper_included: f.end != null,
    };
    const diags: Diagnostic[] = [];
    for (const [src, dst] of [["start", "lower"], ["end", "upper"]] as const) {
      if (f[src] == null) continue;
      const r = TEMPORAL[of].toOpenEhr(f[src] as string, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out[dst] = r.value;
    }
    return ok(out, diags);
  },
};

// ---- DV_ORDINAL / DV_SCALE <-> CodeableConcept ------------------------------------------------

function ordinalCodec(type: "DV_ORDINAL" | "DV_SCALE"): Codec<Rec, Rec> {
  return {
    openehrType: type,
    fhirType: "CodeableConcept",
    toFhir(o, ctx) {
      if (!isRec(o) || !isRec(o.symbol)) {
        return failWith("fc-datatype-invalid", `${type} without symbol`, ctx);
      }
      const r = codedTextCodeableConcept.toFhir(o.symbol, ctx);
      const diags = [...r.diagnostics];
      // R04: the numeric value is maintained by the archetype, FHIR holds only the coded symbol
      diags.push(
        lossy(
          ctx,
          "R04",
          "`value` (kept by the archetype, restore it with ordinalValue)",
          "info",
        ),
      );
      if (type === "DV_SCALE") {
        diags.push(
          diag(
            "info",
            "fc-datatype-unspecified",
            "the spec defines no DV_SCALE mapping; treated like DV_ORDINAL",
            ctx,
          ),
        );
      }
      return r.ok ? ok(r.value, diags) : { ok: false, diagnostics: diags };
    },
    toOpenEhr(f, ctx) {
      const r = codedTextCodeableConcept.toOpenEhr(f, ctx);
      if (!r.ok) return r;
      const value = ctxOrdinal(ctx);
      if (
        value === undefined || !Number.isFinite(value) ||
        (type === "DV_ORDINAL" && !Number.isInteger(value))
      ) {
        return failWith(
          "fc-datatype-missing-hint",
          `${type}.value is not in FHIR: give it with ordinalValue (spec: a manual mapping)`,
          ctx,
          undefined,
          r.diagnostics,
        );
      }
      const diags = [...r.diagnostics];
      if (type === "DV_SCALE") {
        diags.push(
          diag(
            "info",
            "fc-datatype-unspecified",
            "the spec defines no DV_SCALE mapping; treated like DV_ORDINAL",
            ctx,
          ),
        );
      }
      return ok({ _type: type, value, symbol: r.value }, diags);
    },
  };
}
export const ordinalCodeableConcept = ordinalCodec("DV_ORDINAL");
export const scaleCodeableConcept = ordinalCodec("DV_SCALE");

/**
 * D72: DV_ORDINAL ↔ Quantity (NEWS2 and similar). Spec only pairs ordinal with CodeableConcept;
 * openFHIR writes the numeric score as Quantity.value and drops the coded symbol.
 */
export const ordinalQuantity: Codec<Rec, Rec> = {
  openehrType: "DV_ORDINAL",
  fhirType: "Quantity",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_ORDINAL");
    const value = num(o.value);
    if (value === undefined || !Number.isInteger(value)) {
      return failWith("fc-datatype-invalid", "DV_ORDINAL without integer value", ctx);
    }
    const sym = isRec(o.symbol) ? o.symbol : undefined;
    const unit = sym ? str(sym.value) : undefined;
    const code = sym && isRec(sym.defining_code) ? str(sym.defining_code.code_string) : undefined;
    const diags: Diagnostic[] = [
      lossy(
        ctx,
        "R04",
        unit || code
          ? "`symbol` terminology/context (carried only unit/code)"
          : "`symbol` (Quantity carries only the numeric score)",
        "info",
        "D72",
      ),
    ];
    return ok(clean({ value, unit, code }), diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Quantity");
    const value = num(f.value);
    if (value === undefined || !Number.isInteger(value)) {
      return failWith(
        "fc-datatype-invalid",
        "Quantity → DV_ORDINAL needs an integer value",
        ctx,
        "D72",
      );
    }
    const diags: Diagnostic[] = [];
    for (const k of ["unit", "system", "code", "comparator"] as const) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R04", `Quantity.${k}`, "info", "D72"));
    }
    const symVal = str(f.unit) ?? str(f.code) ?? String(value);
    const symCode = str(f.code) ?? str(f.unit) ?? String(value);
    const out: Rec = {
      _type: "DV_ORDINAL",
      value,
      symbol: {
        _type: "DV_CODED_TEXT",
        value: symVal,
        defining_code: codePhrase("local", symCode),
      },
    };
    if (str(f.unit) === undefined && str(f.code) === undefined) {
      diags.push(
        diag(
          "info",
          "fc-datatype-defaulted",
          "DV_ORDINAL.symbol invented from Quantity.value (D72)",
          ctx,
          "D72",
        ),
      );
    }
    return ok(out, diags);
  },
};

// ---- DV_MULTIMEDIA / DV_PARSABLE <-> Attachment -------------------------------------------------

const b64Len = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
const IC_ALGO = "SHA-1";
const isSha1 = (v: unknown) => typeof v === "string" && /^sha-?1$/i.test(v);

function toB64(s: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}
function fromB64(s: string): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
    );
  } catch {
    return undefined;
  }
}
const codeOf = (v: unknown) => isRec(v) ? str(v.code_string) : undefined;

export const multimediaAttachment: Codec<Rec, Rec> = {
  openehrType: "DV_MULTIMEDIA",
  fhirType: "Attachment",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_MULTIMEDIA");
    const diags: Diagnostic[] = [];
    for (const k of ["alternate_text", "compression_algorithm", "thumbnail", "charset"]) {
      if (o[k] != null) diags.push(lossy(ctx, "R09", `\`${k}\``));
    }
    const uri = isRec(o.uri) ? str(o.uri.value) : undefined;
    const out: Rec = clean({
      contentType: codeOf(o.media_type),
      language: codeOf(o.language),
      data: str(o.data),
      url: uri,
      size: num(o.size),
    });
    if (o.integrity_check != null) {
      if (isSha1(codeOf(o.integrity_check_algorithm))) out.hash = o.integrity_check;
      else diags.push(lossy(ctx, "R09", "`integrity_check` (FHIR hash is SHA-1 only)"));
    }
    if (out.data === undefined && out.url === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "DV_MULTIMEDIA needs data or uri",
        ctx,
        undefined,
        diags,
      );
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Attachment");
    const ct = str(f.contentType);
    if (ct === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "Attachment without contentType (DV_MULTIMEDIA.media_type is mandatory)",
        ctx,
      );
    }
    const diags: Diagnostic[] = [];
    const out: Rec = { _type: "DV_MULTIMEDIA", media_type: codePhrase("IANA_media-types", ct) };
    if (str(f.language)) out.language = codePhrase("ISO_639-1", f.language as string);
    if (str(f.data) !== undefined) out.data = f.data;
    if (str(f.url) !== undefined) out.uri = { _type: "DV_URI", value: f.url };
    const size = num(f.size) ?? (str(f.data) !== undefined ? b64Len(f.data as string) : undefined);
    if (size === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "Attachment without size or data (DV_MULTIMEDIA.size is mandatory)",
        ctx,
      );
    }
    out.size = size;
    if (str(f.hash) !== undefined) {
      out.integrity_check = f.hash;
      out.integrity_check_algorithm = codePhrase("openehr_integrity_check_algorithms", IC_ALGO);
    }
    for (const k of ["title", "creation", "height", "width", "frames", "duration", "pages"]) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R09", `Attachment.${k}`));
    }
    return ok(out, diags);
  },
};

export const parsableAttachment: Codec<Rec, Rec> = {
  openehrType: "DV_PARSABLE",
  fhirType: "Attachment",
  toFhir(o, ctx) {
    if (!isRec(o) || typeof o.value !== "string" || typeof o.formalism !== "string") {
      return failWith("fc-datatype-invalid", "DV_PARSABLE needs value and formalism", ctx);
    }
    const diags: Diagnostic[] = [];
    // spec: contentType is derived from the formalism; the mapping may name it explicitly
    const ct = ctxStr(ctx, "contentType") ?? (o.formalism.includes("/") ? o.formalism : undefined);
    if (ct === undefined) {
      return failWith(
        "fc-datatype-missing-hint",
        `formalism \`${o.formalism}\` is not a media type: give it with contentType`,
        ctx,
      );
    }
    if (o.charset != null) diags.push(lossy(ctx, "R09", "`charset`"));
    if (o.language != null && codeOf(o.language) === undefined) {
      diags.push(lossy(ctx, "R09", "`language`"));
    }
    return ok(
      clean({ contentType: ct, language: codeOf(o.language), data: toB64(o.value) }),
      diags,
    );
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Attachment");
    const ct = str(f.contentType);
    if (ct === undefined || str(f.data) === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "Attachment needs contentType and data for DV_PARSABLE",
        ctx,
      );
    }
    const value = fromB64(f.data as string);
    if (value === undefined) {
      return failWith("fc-datatype-invalid", "Attachment.data is not valid base64 UTF-8 text", ctx);
    }
    const diags: Diagnostic[] = [];
    for (const k of ["url", "hash", "size", "creation", "title"]) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R09", `Attachment.${k}`));
    }
    const out: Rec = { _type: "DV_PARSABLE", value, formalism: ctxStr(ctx, "formalism") ?? ct };
    if (str(f.language)) out.language = codePhrase("ISO_639-1", f.language as string);
    return ok(out, diags);
  },
};

export const structuredCodecs: Codec[] = [
  intervalRange,
  intervalPeriod,
  ordinalCodeableConcept,
  ordinalQuantity,
  scaleCodeableConcept,
  multimediaAttachment,
  parsableAttachment,
] as Codec[];
