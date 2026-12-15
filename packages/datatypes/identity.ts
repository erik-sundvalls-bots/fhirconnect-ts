/** DV_IDENTIFIER, DV_URI, DV_EHR_URI, PARTY_IDENTIFIED, NULL_FLAVOUR (R10, R11). */
import type { Diagnostic } from "@fhirconnect/model";
import type { Codec } from "./types.ts";
import { intervalPeriod } from "./structured.ts";
import { codedTextCodeableConcept, textCodeableConcept } from "./text.ts";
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
    const out: Rec = { value: o.id };
    const issuer = str(o.issuer);
    if (issuer !== undefined) {
      if (ctx.identifierIssuerAsSystem) out.system = issuer;
      else {
        diags.push(
          lossy(
            ctx,
            "R10",
            "`issuer` (spec maps only `assigner`; `system` is not derivable from it)",
            "warning",
            "D73",
          ),
        );
      }
    }
    const type = str(o.type);
    if (type !== undefined) out.type = typeToCoding(type);
    const assigner = str(o.assigner);
    if (assigner !== undefined) {
      if (ctx.identifierAssignerOpenFhir) {
        const i = assigner.indexOf("::");
        out.assigner = i >= 0
          ? {
            identifier: { system: assigner.slice(0, i), value: assigner.slice(i + 2) },
            display: assigner.slice(i + 2),
          }
          : {
            identifier: { system: "http://openehr.org/identifier/assigner", value: assigner },
            display: assigner,
          };
      } else {
        out.assigner = { display: assigner };
      }
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Identifier");
    const id = str(f.value);
    if (id === undefined) return failWith("fc-datatype-invalid", "Identifier without value", ctx);
    const diags: Diagnostic[] = [];
    for (const k of ["use", "period"] as const) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R10", `Identifier.${k}`));
    }
    const out: Rec = { _type: "DV_IDENTIFIER", id };
    if (str(f.system) !== undefined) {
      if (ctx.identifierIssuerAsSystem) out.issuer = f.system;
      else diags.push(lossy(ctx, "R10", "Identifier.system", "warning", "D73"));
    }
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
      const a = f.assigner;
      const ai = isRec(a.identifier) ? str(a.identifier.value) : undefined;
      const asys = isRec(a.identifier) ? str(a.identifier.system) : undefined;
      if (ctx.identifierAssignerOpenFhir) {
        const v = ai !== undefined
          ? (asys && asys !== "http://openehr.org/identifier/assigner" ? `${asys}::${ai}` : ai)
          : (str(a.display) ?? str(a.reference));
        if (v !== undefined) out.assigner = v;
      } else {
        // spec String.adoc "References": reference string, else identifier as `system::value`, else display
        const v = str(a.reference) ??
          (ai !== undefined ? (asys ? `${asys}::${ai}` : ai) : str(a.display));
        if (v !== undefined) out.assigner = v;
      }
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

/**
 * D95: PARTY_IDENTIFIED ↔ Identifier (medication-order composer → MedicationRequest.identifier).
 * Spec only pairs Reference; gated by `CodecCtx.partyIdentifiedIdentifier`.
 */
export const partyIdentifiedIdentifier: Codec<Rec, Rec> = {
  openehrType: "PARTY_IDENTIFIED",
  fhirType: "Identifier",
  toFhir(o, ctx) {
    if (!ctx.partyIdentifiedIdentifier) {
      return {
        ok: false as const,
        diagnostics: [
          diag(
            "warning",
            "fc-datatype-unpairable",
            "PARTY_IDENTIFIED ↔ Identifier needs partyIdentifiedIdentifier (D95); use Reference",
            ctx,
            "D95",
          ),
        ],
      };
    }
    if (!isRec(o)) return notObject(ctx, "PARTY_IDENTIFIED");
    const ids = Array.isArray(o.identifiers) ? o.identifiers.filter(isRec) : [];
    if (ids.length === 0) {
      return failWith(
        "fc-datatype-invalid",
        "PARTY_IDENTIFIED without identifiers cannot become Identifier",
        ctx,
        "D95",
      );
    }
    const diags = [];
    if (ids.length > 1) {
      diags.push(lossy(ctx, "R11", "identifiers beyond the first (D95)", "info", "D95"));
    }
    if (str(o.name) !== undefined) {
      diags.push(lossy(ctx, "R11", "`name` (Identifier has no display slot)", "info", "D95"));
    }
    const r = identifierIdentifier.toFhir(ids[0], ctx);
    diags.push(...r.diagnostics);
    return r.ok ? ok(r.value, diags) : { ok: false, diagnostics: diags };
  },
  toOpenEhr(f, ctx) {
    if (!ctx.partyIdentifiedIdentifier) {
      return {
        ok: false as const,
        diagnostics: [
          diag(
            "warning",
            "fc-datatype-unpairable",
            "Identifier → PARTY_IDENTIFIED needs partyIdentifiedIdentifier (D95); use Reference",
            ctx,
            "D95",
          ),
        ],
      };
    }
    if (!isRec(f)) return notObject(ctx, "Identifier");
    const r = identifierIdentifier.toOpenEhr(f, ctx);
    if (!r.ok) return r;
    return ok({
      _type: "PARTY_IDENTIFIED",
      identifiers: [r.value],
    }, r.diagnostics);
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
    let idOut = r && r.ok ? r.value : undefined;
    if (r && !r.ok) {
      const extVal = ctx.partyIdentifiedExternalRefFallback && isRec(o.external_ref) &&
          isRec(o.external_ref.id)
        ? str(o.external_ref.id.value)
        : undefined;
      if (extVal !== undefined) {
        idOut = clean({
          system: str(ids[0].issuer) ?? str(ids[0].assigner),
          value: extVal,
        });
        diags.push(
          lossy(ctx, "R11", "external_ref.id used as Reference.identifier (D148)", "info", "D148"),
        );
      } else if (str(o.name) !== undefined) {
        for (const d of r.diagnostics) {
          diags.push(d.severity === "error" ? { ...d, severity: "warning" } : d);
        }
      } else {
        diags.push(...r.diagnostics);
        return { ok: false, diagnostics: diags };
      }
    } else if (r) {
      diags.push(...r.diagnostics);
    }
    const out = clean({ identifier: idOut, display: str(o.name) });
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

/**
 * PARTY_SELF ↔ Reference. openEHR PARTY_SELF has no fields; FHIR has no dedicated self type.
 * Spec tables cover PARTY_IDENTIFIED only; this pairing is the demographic "subject is the
 * patient" case used for `composer` / `subject` defaults (R11). An empty Reference (or one
 * whose display is the conventional `"self"`) round-trips; any other payload is lossy.
 */
export const partySelfReference: Codec<Rec, Rec> = {
  openehrType: "PARTY_SELF",
  fhirType: "Reference",
  toFhir(_o, ctx) {
    return ok({}, [lossy(ctx, "R11", "PARTY_SELF has no FHIR fields", "info")]);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Reference");
    const diags: Diagnostic[] = [];
    for (const k of ["reference", "identifier", "type"] as const) {
      if (f[k] !== undefined) diags.push(lossy(ctx, "R11", `Reference.${k}`));
    }
    if (str(f.display) !== undefined && f.display !== "self") {
      diags.push(lossy(ctx, "R11", '`display` other than "self"'));
    }
    return ok({ _type: "PARTY_SELF" }, diags);
  },
};

/**
 * PARTY_RELATED ↔ Reference. Spec has no dedicated table; relatedness (`relationship`) has no
 * FHIR Reference counterpart and is reported as R11 loss. Inline `name` / `identifier` follow
 * PARTY_IDENTIFIED.
 */
export const partyRelatedReference: Codec<Rec, Rec> = {
  openehrType: "PARTY_RELATED",
  fhirType: "Reference",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "PARTY_RELATED");
    const base = partyIdentifiedReference.toFhir({ ...o, _type: "PARTY_IDENTIFIED" }, ctx);
    const diags = [...base.diagnostics];
    if (o.relationship !== undefined) {
      diags.push(lossy(ctx, "R11", "`relationship` (no Reference counterpart)"));
    }
    if (!base.ok) return { ok: false, diagnostics: diags };
    return ok(base.value, diags);
  },
  toOpenEhr(f, ctx) {
    const base = partyIdentifiedReference.toOpenEhr(f, ctx);
    if (!base.ok) return base;
    return ok({ ...base.value, _type: "PARTY_RELATED" }, base.diagnostics);
  },
};

/**
 * PARTICIPATION ↔ BackboneElement-shaped JSON (`function` / `mode` as CodeableConcept-like,
 * `performer` as Reference). The FHIRconnect tables do not define PARTICIPATION; mappings bind
 * its attributes (`performer`, `function`) individually. This codec covers the whole object when
 * a rule targets it, and reports unpaired fields as R11.
 */
export const participationBackbone: Codec<Rec, Rec> = {
  openehrType: "PARTICIPATION",
  fhirType: "BackboneElement",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "PARTICIPATION");
    const diags: Diagnostic[] = [];
    const out: Rec = {};
    for (const k of ["function", "mode"] as const) {
      const val = o[k];
      if (!isRec(val)) continue;
      if (isRec(val.defining_code)) {
        const r = codedTextCodeableConcept.toFhir(val, ctx);
        diags.push(...r.diagnostics);
        if (!r.ok) return { ok: false, diagnostics: diags };
        out[k] = r.value;
      } else if (str(val.value) !== undefined) {
        const r = textCodeableConcept.toFhir(val, ctx);
        diags.push(...r.diagnostics);
        if (!r.ok) return { ok: false, diagnostics: diags };
        out[k] = r.value;
      }
    }
    if (isRec(o.performer)) {
      const t = str(o.performer._type) ?? "PARTY_IDENTIFIED";
      const codec = t === "PARTY_SELF"
        ? partySelfReference
        : t === "PARTY_RELATED"
        ? partyRelatedReference
        : partyIdentifiedReference;
      const r = codec.toFhir(o.performer, ctx);
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out.performer = r.value;
    }
    if (o.time !== undefined && o.time !== null) {
      if (isRec(o.time)) {
        const r = intervalPeriod.toFhir(o.time, { ...ctx, intervalOf: "DV_DATE_TIME" });
        if (r.ok) {
          diags.push(...r.diagnostics);
          out.period = r.value;
        } else {
          diags.push(lossy(ctx, "R11", "`time`"));
        }
      } else {
        diags.push(lossy(ctx, "R11", "`time`"));
      }
    }
    if (Object.keys(out).length === 0) {
      return failWith(
        "fc-datatype-invalid",
        "PARTICIPATION without function/mode/performer/time",
        ctx,
      );
    }
    return ok(out, diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "BackboneElement");
    const diags: Diagnostic[] = [];
    const out: Rec = { _type: "PARTICIPATION" };
    for (const k of ["function", "mode"] as const) {
      const val = f[k];
      if (!isRec(val)) continue;
      if (Array.isArray(val.coding) && val.coding.length > 0) {
        const r = codedTextCodeableConcept.toOpenEhr(val, ctx);
        diags.push(...r.diagnostics);
        if (!r.ok) return { ok: false, diagnostics: diags };
        out[k] = r.value;
      } else if (str(val.text) !== undefined) {
        out[k] = { _type: "DV_TEXT", value: val.text };
      }
    }
    const perf = isRec(f.performer)
      ? f.performer
      : isRec(f.actor)
      ? f.actor
      : isRec(f.individual)
      ? f.individual
      : undefined;
    if (perf) {
      const codec = ctx.hints?.partyType === "PARTY_RELATED"
        ? partyRelatedReference
        : partyIdentifiedReference;
      const r = codec.toOpenEhr(perf, ctx);
      if (r.ok) {
        diags.push(...r.diagnostics);
        out.performer = r.value;
      } else if (Object.keys(perf).length === 0) {
        out.performer = { _type: "PARTY_SELF" };
      } else {
        diags.push(...r.diagnostics);
        return { ok: false, diagnostics: diags };
      }
    }
    if (isRec(f.period)) {
      const r = intervalPeriod.toOpenEhr(f.period, { ...ctx, intervalOf: "DV_DATE_TIME" });
      diags.push(...r.diagnostics);
      if (!r.ok) return { ok: false, diagnostics: diags };
      out.time = r.value;
    }
    if (
      out.function === undefined && out.mode === undefined &&
      out.performer === undefined && out.time === undefined
    ) {
      return failWith(
        "fc-datatype-invalid",
        "participation BackboneElement without function/mode/performer/period",
        ctx,
      );
    }
    return ok(out, diags);
  },
};

export const identityCodecs: Codec[] = [
  identifierIdentifier,
  uriUrl,
  uriUri,
  ehrUriReference,
  partyIdentifiedReference,
  // D95 after Reference so ungated Reference stays preferred when both look plausible
  partyIdentifiedIdentifier,
  partySelfReference,
  partyRelatedReference,
  participationBackbone,
  nullFlavourCode,
] as Codec[];
