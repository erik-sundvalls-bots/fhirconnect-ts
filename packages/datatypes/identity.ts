/** DV_IDENTIFIER, DV_URI, DV_EHR_URI, PARTY_IDENTIFIED, NULL_FLAVOUR (R10, R11). */
import type { Diagnostic } from "@fhirconnect/model";
import type { Codec } from "./types.ts";
import { clean, diag, failWith, isRec, lossy, notObject, ok, type Rec, str } from "./util.ts";

const typeToCoding = (t: string): Rec => {
  const i = t.indexOf("::");
  return i < 0
    ? { text: t }
    : { coding: [clean({ system: t.slice(0, i) || undefined, code: t.slice(i + 2) })] };
};

export const identifierIdentifier: Codec<Rec, Rec> = {
  openehrType: "DV_IDENTIFIER",
  fhirType: "Identifier",
  toFhir(o, ctx) {
    if (!isRec(o) || str(o.id) === undefined) {
      return failWith("fc-datatype-invalid", "DV_IDENTIFIER without id", ctx);
    }
    const diags: Diagnostic[] = [];
    if (str(o.issuer) !== undefined) {
      diags.push(
        lossy(
          ctx,
          "R10",
          "`issuer` (spec maps only `assigner`; `system` is not derivable from it)",
        ),
      );
    }
    const out: Rec = { value: o.id };
    const type = str(o.type);
    if (type !== undefined) out.type = typeToCoding(type);
    const assigner = str(o.assigner);
    if (assigner !== undefined) out.assigner = { display: assigner };
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Identifier");
    const id = str(f.value);
    if (id === undefined) return failWith("fc-datatype-invalid", "Identifier without value", ctx);
    const diags: Diagnostic[] = [];
    for (const k of ["use", "period", "system"] as const) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R10", `Identifier.${k}`));
    }
    const out: Rec = { _type: "DV_IDENTIFIER", id };
    if (isRec(f.type)) {
      const c = Array.isArray(f.type.coding) ? f.type.coding.find(isRec) : undefined; // first appearance
      if (isRec(c) && str(c.code) !== undefined) {
        out.type = str(c.system) ? `${c.system}::${c.code}` : c.code;
      } else if (str(f.type.text) !== undefined) out.type = f.type.text;
      if (Array.isArray(f.type.coding) && f.type.coding.length > 1) {
        diags.push(lossy(ctx, "R10", "type.coding beyond the first"));
      }
    }
    if (isRec(f.assigner)) {
      // spec String.adoc "References": reference string, else identifier as `system::value`, else display
      const a = f.assigner;
      const ai = isRec(a.identifier) ? str(a.identifier.value) : undefined;
      const asys = isRec(a.identifier) ? str(a.identifier.system) : undefined;
      const v = str(a.reference) ??
        (ai !== undefined ? (asys ? `${asys}::${ai}` : ai) : str(a.display));
      if (v !== undefined) out.assigner = v;
    }
    return ok(out, diags);
  },
};

function uriCodec(fhirType: "url" | "uri"): Codec<Rec, string> {
  return {
    openehrType: "DV_URI",
    fhirType,
    toFhir(o, ctx) {
      if (!isRec(o) || str(o.value) === undefined) {
        return failWith("fc-datatype-invalid", "DV_URI without value", ctx);
      }
      return ok(o.value as string);
    },
    toOpenEhr(f, ctx) {
      if (typeof f !== "string" || f === "") {
        return failWith("fc-datatype-invalid", `expected a FHIR ${fhirType}`, ctx);
      }
      return ok({ _type: "DV_URI", value: f });
    },
  };
}
export const uriUrl = uriCodec("url");
export const uriUri = uriCodec("uri");

/** String level only: resolving the target composition and emitting the resource is the engine's `link` handling. */
export const ehrUriReference: Codec<Rec, Rec> = {
  openehrType: "DV_EHR_URI",
  fhirType: "Reference",
  toFhir(o, ctx) {
    if (!isRec(o) || str(o.value) === undefined) {
      return failWith("fc-datatype-invalid", "DV_EHR_URI without value", ctx);
    }
    return ok({ reference: o.value });
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f) || str(f.reference) === undefined) {
      return failWith("fc-datatype-invalid", "Reference without `reference`", ctx);
    }
    if (!(f.reference as string).startsWith("ehr:")) {
      return failWith(
        "fc-datatype-invalid",
        "DV_EHR_URI needs an `ehr:` URI; resolve the reference to a composition first",
        ctx,
      );
    }
    return ok({ _type: "DV_EHR_URI", value: f.reference });
  },
};

/** Demographic resolution (`reference`) is the engine's job; this covers the inline `name`/`identifier` part. */
export const partyIdentifiedReference: Codec<Rec, Rec> = {
  openehrType: "PARTY_IDENTIFIED",
  fhirType: "Reference",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "PARTY_IDENTIFIED");
    const diags: Diagnostic[] = [];
    const ids = Array.isArray(o.identifiers) ? o.identifiers.filter(isRec) : [];
    if (ids.length > 1) {
      diags.push(
        lossy(ctx, "R11", "identifiers beyond the first (Reference.identifier holds one)"),
      );
    }
    const r = ids.length ? identifierIdentifier.toFhir(ids[0], ctx) : undefined;
    if (r) diags.push(...r.diagnostics);
    if (r && !r.ok) return { ok: false, diagnostics: diags };
    const out = clean({ identifier: r && r.ok ? r.value : undefined, display: str(o.name) });
    if (Object.keys(out).length === 0) {
      return failWith("fc-datatype-invalid", "PARTY_IDENTIFIED without name or identifiers", ctx);
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Reference");
    const diags: Diagnostic[] = [];
    const out: Rec = { _type: "PARTY_IDENTIFIED" };
    if (ctx.referenceExternalRef && str(f.reference) !== undefined) {
      out.external_ref = {
        _type: "PARTY_REF",
        namespace: "N/A",
        type: "PARTY",
        id: { _type: "GENERIC_ID", value: f.reference, scheme: "N/A" },
      };
      if (str(f.display) !== undefined) diags.push(lossy(ctx, "R11", "`display`", "info", "D40"));
      if (isRec(f.identifier)) diags.push(lossy(ctx, "R11", "`identifier`", "info", "D40"));
      return ok(out, diags);
    }
    if (str(f.display) !== undefined) out.name = f.display;
    if (isRec(f.identifier)) {
      const r = identifierIdentifier.toOpenEhr(f.identifier, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out.identifiers = [r.value];
    }
    if (out.name === undefined && out.identifiers === undefined) {
      return failWith(
        "fc-datatype-unpairable",
        "Reference carries neither display nor identifier; resolve `reference` via demographics",
        ctx,
        undefined,
        diags,
      );
    }
    if (str(f.reference) !== undefined) {
      diags.push(lossy(ctx, "R11", "`reference` (resolve it via demographics)", "info"));
    }
    return ok(out, diags);
  },
};

// ---- NULL_FLAVOUR <-> data-absent-reason code ---------------------------------------------------

// openEHR terminology (null_flavours): 253 no information, 271 unknown, 272 masked, 273 not applicable.
// The spec table labels the 253 rows "unknown"; the openEHR terminology names them "no information".
const NF = {
  "no information": { code: "253", value: "no information" },
  unknown: { code: "271", value: "unknown" },
  masked: { code: "272", value: "masked" },
  "not applicable": { code: "273", value: "not applicable" },
} as const;

/** FHIR data-absent-reason codes -> openEHR null_flavour (spec NULL_FLAVOUR table). */
const FHIR_TO_NF: Record<string, keyof typeof NF> = {
  unknown: "unknown",
  "asked-unknown": "no information",
  "temp-unknown": "no information",
  "not-asked": "no information",
  "asked-declined": "no information",
  masked: "masked",
  "not-applicable": "not applicable",
  unsupported: "no information",
  "as-text": "no information",
  error: "no information",
  "not-a-number": "no information",
  "negative-infinity": "no information",
  "positive-infinity": "no information",
  "not-performed": "no information",
  "not-permitted": "no information",
};
/** openEHR null_flavour code -> default FHIR code (spec: "Default for openEHR->FHIR"). */
const NF_TO_FHIR: Record<string, string> = {
  "253": "unknown",
  "271": "unknown",
  "272": "masked",
  "273": "not-applicable",
};
const NF_NAME_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(NF).map(([k, v]) => [k, v.code]),
);

/** `NULL_FLAVOUR` O side: `{ null_flavour: DV_CODED_TEXT, null_reason?: DV_TEXT }` (the ELEMENT attributes). */
export const nullFlavourCode: Codec<Rec, string> = {
  openehrType: "NULL_FLAVOUR",
  fhirType: "code",
  toFhir(o, ctx) {
    if (!isRec(o) || !isRec(o.null_flavour)) {
      return failWith("fc-datatype-invalid", "expected ELEMENT.null_flavour", ctx);
    }
    const dc = isRec(o.null_flavour.defining_code)
      ? str(o.null_flavour.defining_code.code_string)
      : undefined;
    const code = dc ?? NF_NAME_TO_CODE[str(o.null_flavour.value) ?? ""];
    const def = code === undefined ? undefined : NF_TO_FHIR[code];
    if (def === undefined) {
      return failWith("fc-datatype-invalid", `unknown null_flavour code: ${String(code)}`, ctx);
    }
    // spec: a null_reason matching a data-absent-reason code wins
    const reason = isRec(o.null_reason) ? str(o.null_reason.value) : undefined;
    if (reason !== undefined && reason in FHIR_TO_NF) {
      if (NF[FHIR_TO_NF[reason]].code === code) return ok(reason);
      return ok(def, [
        diag(
          "warning",
          "fc-datatype-inconsistent",
          `null_reason \`${reason}\` contradicts null_flavour ${code}; default used`,
          ctx,
        ),
      ]);
    }
    return ok(
      def,
      reason !== undefined ? [lossy(ctx, "R11", "`null_reason` free text", "info")] : [],
    );
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "string" || !(f in FHIR_TO_NF)) {
      return failWith("fc-datatype-invalid", `not a data-absent-reason code: ${String(f)}`, ctx);
    }
    const nf = NF[FHIR_TO_NF[f]];
    const out: Rec = {
      null_flavour: {
        _type: "DV_CODED_TEXT",
        value: nf.value,
        defining_code: {
          _type: "CODE_PHRASE",
          terminology_id: { _type: "TERMINOLOGY_ID", value: "openehr" },
          code_string: nf.code,
        },
      },
    };
    // the FHIR code is kept in null_reason unless it is the default for that flavour
    if (NF_TO_FHIR[nf.code] !== f) out.null_reason = { _type: "DV_TEXT", value: f };
    return ok(out);
  },
};

export const identityCodecs: Codec[] = [
  identifierIdentifier,
  uriUrl,
  uriUri,
  ehrUriReference,
  partyIdentifiedReference,
  nullFlavourCode,
] as Codec[];
