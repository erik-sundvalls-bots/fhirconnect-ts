/** DV_QUANTITY, DV_COUNT, DV_BOOLEAN, DV_PROPORTION <-> Quantity, Count, integer, decimal, boolean, Ratio (R01, R03, R08, D09). */
import type { Codec, CodecCtx } from "./types.ts";
import {
  clean,
  ctxProportionType,
  diag,
  failWith,
  isRec,
  lossy,
  notObject,
  num,
  ok,
  type Rec,
  str,
  UCUM,
} from "./util.ts";

/** openEHR `magnitude_status` <-> FHIR `Quantity.comparator`. `=` has no FHIR code (absent means equal). */
function comparatorFor(status: string | undefined, ctx: CodecCtx) {
  if (status === undefined || status === "=") return { diags: [] };
  if (["<", "<=", ">=", ">"].includes(status)) return { value: status, diags: [] };
  return { diags: [lossy(ctx, "R01", `magnitude_status \`${status}\` (no FHIR comparator)`)] };
}

const QUANTITY_DROPPED = [
  ["precision", "R01"],
  ["accuracy", "R01"],
  ["accuracy_is_percent", "R01"],
  ["normal_range", "R01"],
  ["other_reference_ranges", "R01"],
] as const;

function droppedQuantityAttrs(o: Rec, ctx: CodecCtx) {
  return QUANTITY_DROPPED.filter(([k]) => o[k] !== undefined && o[k] !== null).map(([k, c]) =>
    lossy(ctx, c, `\`${k}\``, k === "precision" ? "info" : "warning")
  );
}

/** Count decimal places in a numeric value or raw JSON decimal lexeme (e.g. `"12.30"` -> 2, `"1.5e-2"` -> 3). */
export function decimalPrecision(value: number | string): number {
  const raw = typeof value === "number" ? String(value) : value.trim();
  const m = /^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m) return 0;
  const frac = m[1] ?? m[2] ?? "";
  const exp = m[3] ? Number(m[3]) : 0;
  return Math.max(0, frac.length - exp);
}

/**
 * Scan raw JSON text and map RFC 6901 JSON pointers (e.g. `/valueQuantity/value`) to raw
 * JSON numeric lexemes so trailing zeros (`12.30`) survive `JSON.parse`.
 */
export function extractLexicalDecimals(jsonText: string): Map<string, string> {
  const out = new Map<string, string>();
  const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
  const len = jsonText.length;
  let i = 0;
  const skipWs = () => {
    while (i < len && /\s/.test(jsonText[i])) i++;
  };
  const readStr = (): string => {
    i++; // opening quote
    let raw = "";
    while (i < len) {
      const ch = jsonText[i++];
      if (ch === '"') return JSON.parse(`"${raw}"`);
      if (ch === "\\") {
        raw += ch + (jsonText[i++] ?? "");
      } else {
        raw += ch;
      }
    }
    return raw;
  };
  const readVal = (ptr: string): void => {
    skipWs();
    if (i >= len) return;
    const ch = jsonText[i];
    if (ch === "{") {
      i++;
      skipWs();
      if (jsonText[i] === "}") {
        i++;
        return;
      }
      while (i < len) {
        skipWs();
        if (jsonText[i] !== '"') break;
        const key = readStr();
        skipWs();
        if (jsonText[i] === ":") i++;
        readVal(`${ptr}/${esc(key)}`);
        skipWs();
        if (jsonText[i] === ",") {
          i++;
          continue;
        }
        if (jsonText[i] === "}") {
          i++;
          break;
        }
        break;
      }
    } else if (ch === "[") {
      i++;
      skipWs();
      if (jsonText[i] === "]") {
        i++;
        return;
      }
      let idx = 0;
      while (i < len) {
        readVal(`${ptr}/${idx++}`);
        skipWs();
        if (jsonText[i] === ",") {
          i++;
          continue;
        }
        if (jsonText[i] === "]") {
          i++;
          break;
        }
        break;
      }
    } else if (ch === '"') {
      readStr();
    } else if (ch === "t") {
      i += 4;
    } else if (ch === "f") {
      i += 5;
    } else if (ch === "n") {
      i += 4;
    } else {
      const start = i;
      while (i < len && /[-+0-9.eE]/.test(jsonText[i])) i++;
      if (i > start) out.set(ptr || "/", jsonText.slice(start, i));
    }
  };
  readVal("");
  return out;
}

export const quantityQuantity: Codec<Rec, Rec> = {
  openehrType: "DV_QUANTITY",
  fhirType: "Quantity",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_QUANTITY");
    const magnitude = num(o.magnitude);
    const units = str(o.units);
    if (magnitude === undefined || units === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "DV_QUANTITY needs numeric `magnitude` and `units`",
        ctx,
      );
    }
    const cmp = comparatorFor(str(o.magnitude_status), ctx);
    return ok(
      clean({
        value: magnitude,
        comparator: cmp.value,
        // spec: both `code` and `unit` are populated from `units`
        unit: str(o.units_display_name) ?? units,
        system: str(o.units_system) ?? UCUM,
        code: units,
      }),
      [...droppedQuantityAttrs(o, ctx), ...cmp.diags],
    );
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Quantity");
    const value = num(f.value);
    if (value === undefined) {
      return failWith("fc-datatype-invalid", "Quantity without `value`", ctx);
    }
    const diags = [];
    let units = str(f.code) ?? str(f.unit);
    if (units === undefined) {
      units = "1";
      diags.push(
        diag(
          "info",
          "fc-datatype-defaulted",
          'Quantity without code/unit: units defaulted to "1"',
          ctx,
        ),
      );
    }
    const out: Rec = { _type: "DV_QUANTITY", magnitude: value, units };
    if (ctx.quantityPrecision === "lexical" || ctx.lexicalValue !== undefined) {
      out.precision = decimalPrecision(ctx.lexicalValue ?? value);
    }
    if (str(f.system)) {
      if (ctx.omitQuantityUnitsSystem) {
        diags.push(
          lossy(ctx, "R01", "Quantity.system (omitted per D74)", "info", "D74"),
        );
      } else out.units_system = f.system;
    }
    if (
      !ctx.omitQuantityUnitsDisplayName &&
      str(f.code) !== undefined && str(f.unit) !== undefined && f.unit !== f.code
    ) {
      out.units_display_name = f.unit;
    }
    if (str(f.comparator)) out.magnitude_status = f.comparator;
    return ok(out, diags);
  },
};

/** FHIR `integer`/`decimal` primitives: units hard-coded to "1" (spec). */
function primitiveQuantity(fhirType: "integer" | "decimal"): Codec<Rec, number> {
  return {
    openehrType: "DV_QUANTITY",
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o)) return notObject(ctx, "DV_QUANTITY");
      const m = num(o.magnitude);
      if (m === undefined) {
        return failWith("fc-datatype-invalid", "DV_QUANTITY without numeric magnitude", ctx);
      }
      if (fhirType === "integer" && !Number.isInteger(m)) {
        return failWith(
          "fc-datatype-invalid",
          "non-integer magnitude cannot become a FHIR integer",
          ctx,
        );
      }
      const diags = droppedQuantityAttrs(o, ctx);
      if (str(o.units) !== undefined && o.units !== "1") {
        diags.push(lossy(ctx, "R01", `units \`${o.units}\``));
      }
      return ok(m, diags);
    },
    toOpenEhr(f, ctx) {
      if (num(f) === undefined || (fhirType === "integer" && !Number.isInteger(f))) {
        return failWith("fc-datatype-invalid", `expected a FHIR ${fhirType}`, ctx);
      }
      const out: Rec = { _type: "DV_QUANTITY", magnitude: f as number, units: "1" };
      if (ctx.quantityPrecision === "lexical" || ctx.lexicalValue !== undefined) {
        out.precision = decimalPrecision(ctx.lexicalValue ?? (f as number));
      }
      return ok(out);
    },
  };
}
export const quantityInteger = primitiveQuantity("integer");
export const quantityDecimal = primitiveQuantity("decimal");

// ---- DV_COUNT --------------------------------------------------------------------------------

const COUNT_DROPPED = [
  "normal_range",
  "other_reference_ranges",
  "normal_status",
  "magnitude_status",
];

function countFromNumber(m: unknown, ctx: CodecCtx) {
  if (typeof m !== "number" || !Number.isInteger(m)) {
    return failWith("fc-datatype-invalid", "DV_COUNT needs an integer magnitude", ctx);
  }
  return ok({ _type: "DV_COUNT", magnitude: m });
}

export const countInteger: Codec<Rec, number> = {
  openehrType: "DV_COUNT",
  fhirType: "integer",
  toFhir(o, ctx) {
    if (!isRec(o) || !Number.isInteger(o.magnitude)) {
      return failWith("fc-datatype-invalid", "DV_COUNT needs an integer magnitude", ctx);
    }
    return ok(
      o.magnitude as number,
      COUNT_DROPPED.filter((k) => o[k] != null).map((k) => lossy(ctx, "R01", `\`${k}\``)),
    );
  },
  toOpenEhr: (f, ctx) => countFromNumber(f, ctx),
};

function countQuantity(fhirType: "Quantity" | "Count"): Codec<Rec, Rec> {
  return {
    openehrType: "DV_COUNT",
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o) || !Number.isInteger(o.magnitude)) {
        return failWith("fc-datatype-invalid", "DV_COUNT needs an integer magnitude", ctx);
      }
      const diags = COUNT_DROPPED.filter((k) => o[k] != null).map((k) =>
        lossy(ctx, "R01", `\`${k}\``)
      );
      // FHIR Count profile: UCUM code "1"; plain Quantity carries the value only
      return ok(
        fhirType === "Count"
          ? { value: o.magnitude, unit: "1", system: UCUM, code: "1" }
          : { value: o.magnitude },
        diags,
      );
    },
    toOpenEhr(f, ctx) {
      if (!isRec(f)) return notObject(ctx, fhirType);
      const diags = [];
      if (str(f.code) !== undefined && f.code !== "1") {
        diags.push(lossy(ctx, "R01", `unit \`${f.code}\``));
      }
      const r = countFromNumber(f.value, ctx);
      return r.ok ? ok(r.value, diags) : r;
    },
  };
}
export const countQuantityCodec = countQuantity("Quantity");
export const countCountCodec = countQuantity("Count");

// ---- DV_BOOLEAN ------------------------------------------------------------------------------

export const booleanBoolean: Codec<Rec, boolean> = {
  openehrType: "DV_BOOLEAN",
  fhirType: "boolean",
  toFhir(o, ctx) {
    if (!isRec(o) || typeof o.value !== "boolean") {
      return failWith("fc-datatype-invalid", "DV_BOOLEAN needs a boolean value", ctx);
    }
    return ok(o.value);
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "boolean") {
      return failWith("fc-datatype-invalid", "expected a FHIR boolean", ctx);
    }
    // R08: archetypes that constrain DV_BOOLEAN to `true` cannot hold an explicit FHIR `false`;
    // that check needs the template, so the engine owns it. Not detectable here.
    return ok({ _type: "DV_BOOLEAN", value: f });
  },
};

// ---- DV_PROPORTION <-> Ratio -----------------------------------------------------------------

const PROPORTION_KINDS = ["ratio", "unitary", "percent", "fraction", "integer_fraction"] as const;
export const PROPORTION_KIND_EXTENSION =
  "https://github.com/erik-sundvalls-bots/fhirconnect-ts/StructureDefinition/proportion-kind";

function kindOf(v: unknown): number | undefined {
  if (typeof v === "number" && v >= 0 && v <= 4 && Number.isInteger(v)) return v;
  if (typeof v === "string") {
    const i = PROPORTION_KINDS.indexOf(v as typeof PROPORTION_KINDS[number]);
    if (i >= 0) return i;
    if (/^[0-4]$/.test(v)) return Number(v);
  }
  return undefined;
}

export const proportionRatio: Codec<Rec, Rec> = {
  openehrType: "DV_PROPORTION",
  fhirType: "Ratio",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_PROPORTION");
    const n = num(o.numerator);
    const d = num(o.denominator);
    const kind = kindOf(o.type);
    if (n === undefined || d === undefined || kind === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "DV_PROPORTION needs numeric numerator, denominator and a valid type",
        ctx,
      );
    }
    const diags = (["precision", "normal_range", "other_reference_ranges"] as const)
      .filter((k) => o[k] != null).map((k) => lossy(ctx, "R03", `\`${k}\``));
    const out: Rec = { numerator: { value: n }, denominator: { value: d } };
    if (kind !== 2) {
      // D09: the kind of a non-percent proportion has no FHIR slot; refuse unless the carrier is opted in
      if (!ctx.proportionExtensions) {
        return failWith(
          "fc-datatype-refused",
          `DV_PROPORTION of kind '${
            PROPORTION_KINDS[kind]
          }' is not mapped to Ratio (D09); enable proportionExtensions to carry the kind`,
          ctx,
          "D09",
          diags,
        );
      }
      out.extension = [{ url: PROPORTION_KIND_EXTENSION, valueCode: PROPORTION_KINDS[kind] }];
    }
    if (kind === 2 && d !== 100) {
      diags.push(
        diag(
          "warning",
          "fc-datatype-inconsistent",
          "percent proportion with denominator other than 100",
          ctx,
        ),
      );
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f) || !isRec(f.numerator) || !isRec(f.denominator)) {
      return failWith("fc-datatype-invalid", "Ratio needs numerator and denominator", ctx);
    }
    const n = num(f.numerator.value);
    const d = num(f.denominator.value);
    if (n === undefined || d === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "Ratio needs numerator.value and denominator.value",
        ctx,
      );
    }
    const diags = [];
    for (const side of ["numerator", "denominator"] as const) {
      const q = f[side] as Rec;
      if (str(q.code) !== undefined || str(q.unit) !== undefined) {
        diags.push(lossy(ctx, "R03", `${side} units`));
      }
    }
    let kind = kindOf(ctxProportionType(ctx));
    if (kind === undefined && ctx.proportionExtensions && Array.isArray(f.extension)) {
      const e = f.extension.find((x) => isRec(x) && x.url === PROPORTION_KIND_EXTENSION);
      if (isRec(e)) kind = kindOf(e.valueCode);
    }
    if (kind === undefined) {
      return failWith(
        "fc-datatype-refused",
        "Ratio -> DV_PROPORTION needs the proportion kind: set `proportionType` (spec: manual mapping covers `type`)",
        ctx,
        "D09",
      );
    }
    if (kind === 2 && d !== 100) {
      diags.push(
        diag(
          "warning",
          "fc-datatype-inconsistent",
          "percent proportion with denominator other than 100",
          ctx,
        ),
      );
    }
    if (kind === 1 && d !== 1) {
      diags.push(
        diag(
          "warning",
          "fc-datatype-inconsistent",
          "unitary proportion with denominator other than 1",
          ctx,
        ),
      );
    }
    return ok({ _type: "DV_PROPORTION", numerator: n, denominator: d, type: kind }, diags);
  },
};

/**
 * D94: percent Quantity → DV_PROPORTION (openFHIR / NEWS2 SpO₂). Spec only pairs Ratio.
 * Gated by `CodecCtx.proportionFromQuantity`; without it the pair is refused.
 */
export const proportionQuantity: Codec<Rec, Rec> = {
  openehrType: "DV_PROPORTION",
  fhirType: "Quantity",
  toFhir(o, ctx) {
    // Prefer Ratio (DV_PROPORTION.adoc); Quantity form is opt-in for completeness under D94.
    if (!ctx.proportionFromQuantity) {
      // Warning (not error): leave the leaf unpaired so the rest of the resource still maps.
      return {
        ok: false as const,
        diagnostics: [
          diag(
            "warning",
            "fc-datatype-unpairable",
            "DV_PROPORTION ↔ Quantity needs proportionFromQuantity (D94); use Ratio",
            ctx,
            "D94",
          ),
        ],
      };
    }
    if (!isRec(o)) return notObject(ctx, "DV_PROPORTION");
    const n = num(o.numerator);
    const d = num(o.denominator) ?? 100;
    const kind = kindOf(o.type);
    if (n === undefined || kind === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "DV_PROPORTION needs numeric numerator and a valid type",
        ctx,
        "D94",
      );
    }
    return ok(
      {
        value: d === 100 ? n : (n / d) * 100,
        unit: "percent",
        system: UCUM,
        code: "%",
        extension: [{
          url: "http://openfhir.org/StructureDefinition/proportion-kind",
          valueString: String(kind),
        }],
      },
      [lossy(ctx, "R03", "Quantity percent form (D94)", "info", "D94")],
    );
  },
  toOpenEhr(f, ctx) {
    if (!ctx.proportionFromQuantity) {
      return {
        ok: false as const,
        diagnostics: [
          diag(
            "warning",
            "fc-datatype-unpairable",
            "Quantity → DV_PROPORTION needs proportionFromQuantity (D94); use Ratio",
            ctx,
            "D94",
          ),
        ],
      };
    }
    if (!isRec(f)) return notObject(ctx, "Quantity");
    const v = num(f.value);
    if (v === undefined) {
      return failWith("fc-datatype-invalid", "Quantity without `value`", ctx, "D94");
    }
    const unit = (str(f.code) ?? str(f.unit) ?? "").toLowerCase();
    const percent = unit === "%" || unit === "percent" || unit === "{percent}";
    if (!percent) {
      return failWith(
        "fc-datatype-unpairable",
        `Quantity unit ${JSON.stringify(unit || "(none)")} is not percent (D94)`,
        ctx,
        "D94",
      );
    }
    const extKind = Array.isArray(f.extension)
      ? f.extension.find((e) =>
        isRec(e) && e.url === "http://openfhir.org/StructureDefinition/proportion-kind"
      )
      : undefined;
    const kind = (isRec(extKind) ? kindOf(extKind.valueString) : undefined) ?? 2;
    const diags = [];
    if (str(f.system) !== undefined && f.system !== UCUM) {
      diags.push(lossy(ctx, "R03", "Quantity.system", "info", "D94"));
    }
    return ok(
      { _type: "DV_PROPORTION", numerator: v, denominator: 100, type: kind },
      diags,
    );
  },
};

export const quantityCodecs: Codec[] = [
  quantityQuantity,
  quantityInteger,
  quantityDecimal,
  countInteger,
  countQuantityCodec,
  countCountCodec,
  booleanBoolean,
  proportionRatio,
  proportionQuantity,
] as Codec[];
