/** DV_TEXT, DV_CODED_TEXT, CODE_PHRASE, TERM_MAPPING <-> string, Coding, CodeableConcept, code (D27, R02). */
import type { Codec, CodecCtx } from "./types.ts";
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
  terminologyOf,
} from "./util.ts";

const TEXT_ONLY_ATTRS = ["hyperlink", "formatting", "language", "encoding"];

function dropped(o: Rec, keys: string[], ctx: CodecCtx, cls: string) {
  return keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) =>
    lossy(ctx, cls, `\`${k}\``)
  );
}

// ---- CODE_PHRASE <-> Coding -------------------------------------------------------------------

export function codePhraseToCoding(cp: Rec, display?: string): Rec {
  const { name, version } = terminologyOf(cp);
  return clean({
    system: name || undefined, // empty terminology name = Coding had no system
    version: version || undefined,
    code: str(cp.code_string),
    display: display ?? str(cp.preferred_term),
  });
}

export function codingToCodePhrase(c: Rec, preferredTerm?: string): Rec {
  // spec: version_id is populated with an empty string when FHIR has no version, so the
  // terminology id is `system` or `system(version)`
  const sys = str(c.system) ?? "";
  const ver = str(c.version);
  return codePhrase(ver ? `${sys}(${ver})` : sys, str(c.code) ?? "", preferredTerm);
}

export const codePhraseCoding: Codec<Rec, Rec> = {
  openehrType: "CODE_PHRASE",
  fhirType: "Coding",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "CODE_PHRASE");
    return ok(codePhraseToCoding(o), dropped(o, TEXT_ONLY_ATTRS, ctx, "R02"));
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Coding");
    if (str(f.code) === undefined) {
      return failWith("fc-datatype-invalid", "Coding without `code`", ctx);
    }
    const diags = f.userSelected !== undefined
      ? [lossy(ctx, "D27", "`userSelected`", "info", "D27")]
      : [];
    return ok(codingToCodePhrase(f, str(f.display)), diags);
  },
};

// ---- CODE_PHRASE <-> string (`system::code`) and Coding <-> string -------------------------------

export const codePhraseString: Codec<Rec, string> = {
  openehrType: "CODE_PHRASE",
  fhirType: "string",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "CODE_PHRASE");
    const { name } = terminologyOf(o);
    const code = str(o.code_string);
    if (code === undefined) return failWith("fc-datatype-invalid", "CODE_PHRASE without code", ctx);
    return ok(
      name ? `${name}::${code}` : code,
      dropped(o, ["preferred_term", ...TEXT_ONLY_ATTRS], ctx, "R02"),
    );
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "string") return failWith("fc-datatype-invalid", "expected a string", ctx);
    const i = f.indexOf("::");
    if (i < 0) {
      // spec: a string without `::` cannot become a CODE_PHRASE, the terminology id is mandatory
      return failWith(
        "fc-datatype-unpairable",
        "string without `::` cannot be turned into a CODE_PHRASE (terminology_id is mandatory)",
        ctx,
      );
    }
    return ok(codePhrase(f.slice(0, i), f.slice(i + 2)));
  },
};

/** Spec `String.adoc`: Coding <-> `system::code` held in an openEHR string. */
export const stringCoding: Codec<string, Rec> = {
  openehrType: "STRING",
  fhirType: "Coding",
  toFhir(o, ctx) {
    if (typeof o !== "string") return failWith("fc-datatype-invalid", "expected a string", ctx);
    const i = o.indexOf("::");
    return ok(
      i < 0 ? { code: o } : clean({ system: o.slice(0, i) || undefined, code: o.slice(i + 2) }),
    );
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Coding");
    const code = str(f.code);
    if (code === undefined) return failWith("fc-datatype-invalid", "Coding without `code`", ctx);
    const diags = ["version", "display", "userSelected"].filter((k) => f[k] !== undefined).map((
      k,
    ) => lossy(ctx, "R02", `Coding.${k}`));
    const sys = str(f.system);
    return ok(sys ? `${sys}::${code}` : code, diags);
  },
};

// ---- TERM_MAPPING <-> Coding -------------------------------------------------------------------

export const termMappingCoding: Codec<Rec, Rec> = {
  openehrType: "TERM_MAPPING",
  fhirType: "Coding",
  toFhir(o, ctx) {
    if (!isRec(o) || !isRec(o.target)) {
      return failWith("fc-datatype-invalid", "TERM_MAPPING without target", ctx);
    }
    const diags = [];
    const match = str(o.match);
    if (match !== undefined && match !== "=") {
      diags.push(
        lossy(
          ctx,
          "D27",
          `match \`${match}\` (FHIR Coding only expresses \`=\`)`,
          "warning",
          "D27",
        ),
      );
    }
    if (o.purpose !== undefined) diags.push(lossy(ctx, "R02", "`purpose`"));
    return ok(codePhraseToCoding(o.target), diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Coding");
    if (str(f.code) === undefined) {
      return failWith("fc-datatype-invalid", "Coding without `code`", ctx);
    }
    // `match` is hard coded to `=` by the spec
    return ok({ _type: "TERM_MAPPING", match: "=", target: codingToCodePhrase(f, str(f.display)) });
  },
};

// ---- DV_TEXT <-> string / Coding / CodeableConcept -----------------------------------------------

function mappingsFromCodings(codings: unknown, ctx: CodecCtx, from = 0): Rec[] {
  const list = Array.isArray(codings) ? codings.slice(from) : [];
  return list.filter(isRec).filter((c) => str(c.code) !== undefined)
    .map((c) => termMappingCoding.toOpenEhr(c, ctx)).flatMap((r) => r.ok ? [r.value] : []);
}

export const textString: Codec<Rec, string> = {
  openehrType: "DV_TEXT",
  fhirType: "string",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_TEXT");
    const v = str(o.value);
    if (v === undefined) return failWith("fc-datatype-invalid", "DV_TEXT without value", ctx);
    const extra = Array.isArray(o.mappings) && o.mappings.length ? ["mappings"] : [];
    return ok(v, dropped(o, [...TEXT_ONLY_ATTRS, ...extra], ctx, "R02"));
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "string") return failWith("fc-datatype-invalid", "expected a string", ctx);
    return ok({ _type: "DV_TEXT", value: f });
  },
};

export const textCoding: Codec<Rec, Rec> = {
  openehrType: "DV_TEXT",
  fhirType: "Coding",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_TEXT");
    const first = Array.isArray(o.mappings) ? o.mappings.find(isRec) : undefined;
    const extra = Array.isArray(o.mappings) && o.mappings.length > 1
      ? [lossy(ctx, "R02", "term mappings beyond the first (Coding holds one)")]
      : [];
    const c = isRec(first) && isRec(first.target) ? codePhraseToCoding(first.target) : {};
    if (str(o.value) !== undefined) c.display = o.value;
    return ok(clean(c), [...dropped(o, TEXT_ONLY_ATTRS, ctx, "R02"), ...extra]);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Coding");
    const display = str(f.display);
    if (display === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "Coding without `display` (DV_TEXT.value is mandatory)",
        ctx,
      );
    }
    const out: Rec = { _type: "DV_TEXT", value: display };
    const m = mappingsFromCodings([f], ctx);
    if (m.length) out.mappings = m;
    return ok(
      out,
      f.userSelected !== undefined ? [lossy(ctx, "D27", "`userSelected`", "info", "D27")] : [],
    );
  },
};

export const textCodeableConcept: Codec<Rec, Rec> = {
  openehrType: "DV_TEXT",
  fhirType: "CodeableConcept",
  toFhir(o, ctx) {
    if (!isRec(o)) return notObject(ctx, "DV_TEXT");
    const out: Rec = { text: str(o.value) };
    const ms = Array.isArray(o.mappings) ? o.mappings.filter(isRec) : [];
    const diags = dropped(o, TEXT_ONLY_ATTRS, ctx, "R02");
    const codings: Rec[] = [];
    for (const m of ms) {
      const r = termMappingCoding.toFhir(m, ctx);
      diags.push(...r.diagnostics);
      if (r.ok) codings.push(r.value);
    }
    if (codings.length) out.coding = codings;
    return ok(clean(out), diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "CodeableConcept");
    const codings = Array.isArray(f.coding) ? f.coding.filter(isRec) : [];
    // DV_TEXT.value is mandatory: `text`, else first display, else first code (spec DV_CODED_TEXT table)
    const value = str(f.text) ?? codings.map((c) => str(c.display)).find((x) => x !== undefined) ??
      codings.map((c) => str(c.code)).find((x) => x !== undefined);
    if (value === undefined) {
      return failWith("fc-datatype-invalid", "CodeableConcept without text or coding", ctx);
    }
    const out: Rec = { _type: "DV_TEXT", value };
    const m = mappingsFromCodings(codings, ctx);
    if (m.length) out.mappings = m;
    return ok(
      out,
      codings.some((c) => c.userSelected !== undefined)
        ? [lossy(ctx, "D27", "`userSelected`", "info", "D27")]
        : [],
    );
  },
};

// ---- DV_CODED_TEXT <-> CodeableConcept / Coding / code ---------------------------------------------

/**
 * Pick the coding that becomes `defining_code`: the first one whose system equals
 * `hints.terminology` if given (spec: same terminology on both sides), otherwise the first coding.
 */
function pickDefining(codings: Rec[], ctx: CodecCtx): number {
  const want = ctx.hints?.terminology;
  if (want) {
    const i = codings.findIndex((c) => str(c.system) === want);
    if (i >= 0) return i;
  }
  return 0;
}

export const codedTextCodeableConcept: Codec<Rec, Rec> = {
  openehrType: "DV_CODED_TEXT",
  fhirType: "CodeableConcept",
  toFhir(o, ctx) {
    if (!isRec(o) || !isRec(o.defining_code)) {
      return failWith("fc-datatype-invalid", "DV_CODED_TEXT without defining_code", ctx);
    }
    const diags = dropped(o, TEXT_ONLY_ATTRS, ctx, "R02");
    const coding = [codePhraseToCoding(o.defining_code)];
    for (const m of Array.isArray(o.mappings) ? o.mappings.filter(isRec) : []) {
      const r = termMappingCoding.toFhir(m, ctx);
      diags.push(...r.diagnostics);
      if (r.ok) coding.push(r.value);
    }
    return ok(clean({ coding, text: str(o.value) }), diags);
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "CodeableConcept");
    const codings = Array.isArray(f.coding) ? f.coding.filter(isRec) : [];
    if (!codings.length) {
      return failWith(
        "fc-datatype-invalid",
        "CodeableConcept without coding cannot become a DV_CODED_TEXT (use DV_TEXT)",
        ctx,
      );
    }
    const di = pickDefining(codings, ctx);
    const def = codings[di];
    if (str(def.code) === undefined) {
      return failWith("fc-datatype-invalid", "Coding without `code`", ctx);
    }
    const display = str(def.display);
    const value = str(f.text) ?? display ?? str(def.code)!;
    const diags = [];
    if (str(f.text) === undefined && display === undefined) {
      diags.push(
        diag(
          "info",
          "fc-datatype-defaulted",
          "value taken from coding.code (no text or display; a terminology lookup is recommended)",
          ctx,
        ),
      );
    }
    if (codings.some((c) => c.userSelected !== undefined)) {
      diags.push(lossy(ctx, "D27", "`userSelected`", "info", "D27"));
    }
    const out: Rec = {
      _type: "DV_CODED_TEXT",
      value,
      defining_code: codingToCodePhrase(def, display),
    };
    const maps = mappingsFromCodings(codings.filter((_, i) => i !== di), ctx);
    if (maps.length) out.mappings = maps;
    return ok(out, diags);
  },
};

export const codedTextCoding: Codec<Rec, Rec> = {
  openehrType: "DV_CODED_TEXT",
  fhirType: "Coding",
  toFhir(o, ctx) {
    if (!isRec(o) || !isRec(o.defining_code)) {
      return failWith("fc-datatype-invalid", "DV_CODED_TEXT without defining_code", ctx);
    }
    const diags = dropped(o, TEXT_ONLY_ATTRS, ctx, "R02");
    if (Array.isArray(o.mappings) && o.mappings.length) {
      diags.push(lossy(ctx, "R02", "term mappings (Coding holds one coding)"));
    }
    return ok(
      codePhraseToCoding(o.defining_code, str(o.value) ?? str(o.defining_code.preferred_term)),
      diags,
    );
  },
  toOpenEhr(f, ctx) {
    if (!isRec(f)) return notObject(ctx, "Coding");
    const code = str(f.code);
    if (code === undefined) return failWith("fc-datatype-invalid", "Coding without `code`", ctx);
    const display = str(f.display);
    const diags = display === undefined
      ? [
        diag(
          "info",
          "fc-datatype-defaulted",
          "value taken from coding.code (no display; a terminology lookup is recommended)",
          ctx,
        ),
      ]
      : [];
    if (f.userSelected !== undefined) {
      diags.push(lossy(ctx, "D27", "`userSelected`", "info", "D27"));
    }
    return ok({
      _type: "DV_CODED_TEXT",
      value: display ?? code,
      defining_code: codingToCodePhrase(f),
    }, diags);
  },
};

/** FHIR `code`: bound to one terminology, which the mapping names with `hints.terminology`. */
export const codedTextCode: Codec<Rec, string> = {
  openehrType: "DV_CODED_TEXT",
  fhirType: "code",
  toFhir(o, ctx) {
    if (!isRec(o) || !isRec(o.defining_code) || str(o.defining_code.code_string) === undefined) {
      return failWith(
        "fc-datatype-invalid",
        "DV_CODED_TEXT without defining_code.code_string",
        ctx,
      );
    }
    return ok(o.defining_code.code_string as string, [
      ...dropped(o, TEXT_ONLY_ATTRS, ctx, "R02"),
      ...(Array.isArray(o.mappings) && o.mappings.length
        ? [lossy(ctx, "R02", "term mappings")]
        : []),
    ]);
  },
  toOpenEhr(f, ctx) {
    if (typeof f !== "string") {
      return failWith("fc-datatype-invalid", "expected a code string", ctx);
    }
    const t = ctx.hints?.terminology;
    if (!t) {
      return failWith(
        "fc-datatype-missing-hint",
        "FHIR `code` -> DV_CODED_TEXT needs `hints.terminology` (terminology id)",
        ctx,
      );
    }
    return ok({
      _type: "DV_CODED_TEXT",
      value: ctx.hints?.value ?? f,
      defining_code: codePhrase(t, f),
    });
  },
};

export const textCodecs: Codec[] = [
  codePhraseCoding,
  codePhraseString,
  stringCoding,
  termMappingCoding,
  textString,
  textCoding,
  textCodeableConcept,
  codedTextCodeableConcept,
  codedTextCoding,
  codedTextCode,
] as Codec[];
