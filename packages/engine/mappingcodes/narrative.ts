/**
 * `generateNarrative` mappingCode (toFhir). Dependency-free XHTML Narrative generator.
 *
 * openFHIR uses HAPI's CustomThymeleafNarrativeGenerator (GenerateNarrativeCustomMapping.java,
 * Apache-2.0). We do not ship Thymeleaf: `narrativeStyle: 'minimal'` (spec default) writes a small
 * div; `hapi-table` approximates the IPS section tables from openFHIR's templates without a
 * template engine (D64). D100–D104 cover slot write stamps, entry resolution, device column,
 * empty narratives, and XML 1.0 escaping.
 */
import { extractMappingCode, type MappingCodeHandler } from "../mappingcodes.ts";

type Obj = Record<string, unknown>;
type BundleEntry = { fullUrl?: string; resource?: Obj };

/** XML 1.0 Char production (minus the discouraged but legal controls we still allow: tab/LF/CR). */
const XML10_ILLEGAL =
  // deno-lint-ignore no-control-regex
  /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD]/gu;

function esc(s: string, xml: "strip" | "keep" = "strip"): string {
  const cleaned = xml === "strip" ? s.replace(XML10_ILLEGAL, "") : s;
  return cleaned.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(
    /"/g,
    "&quot;",
  );
}

function codingText(cc: Obj | undefined): string {
  if (!cc) return "";
  if (typeof cc.text === "string" && cc.text) return cc.text;
  const coding = cc.coding as Obj[] | undefined;
  if (Array.isArray(coding)) {
    for (const c of coding) {
      if (typeof c?.display === "string" && c.display) return c.display;
      if (typeof c?.code === "string" && c.code) return c.code;
    }
  }
  return "";
}

function codingCodes(cc: Obj | undefined): string[] {
  if (!cc) return [];
  const coding = cc.coding as Obj[] | undefined;
  if (!Array.isArray(coding)) return typeof cc.text === "string" && cc.text ? [cc.text] : [];
  return coding.map((c) => (typeof c?.code === "string" ? c.code : "")).filter(Boolean);
}

function codingDisplays(cc: Obj | undefined): string[] {
  if (!cc) return [];
  const coding = cc.coding as Obj[] | undefined;
  if (!Array.isArray(coding)) return typeof cc.text === "string" && cc.text ? [cc.text] : [];
  const out: string[] = [];
  for (const c of coding) {
    if (typeof c?.display === "string" && c.display) out.push(c.display);
    else if (typeof c?.code === "string" && c.code) out.push(c.code);
  }
  return out;
}

function noteTexts(notes: unknown): string[] {
  if (!Array.isArray(notes)) return [];
  return notes.map((n) =>
    n && typeof n === "object" && typeof (n as Obj).text === "string" ? String((n as Obj).text) : ""
  ).filter(Boolean);
}

/** Profiles named in mapping-lib `generateNarrative(entry, <profile>)`. */
const PROFILE_TITLE: Record<string, string> = {
  allergies: "Allergies and Intolerances",
  conditions: "Problem List",
  deviceUseStatements: "Medical Devices",
  medicalDevices: "Medical Devices",
  procedures: "Procedures",
};

function entriesOf(
  ctx: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): BundleEntry[] {
  const fromCtx = ctx.bundleEntries?.();
  if (fromCtx) return fromCtx;
  return (ctx.bundleResources?.() ?? []).map((resource) => ({ resource }));
}

function resolveRef(entries: BundleEntry[], ref: string): Obj | undefined {
  for (const e of entries) {
    const r = e.resource;
    if (!r) continue;
    if (e.fullUrl && (ref === e.fullUrl || ref === e.fullUrl.replace(/^\/+/, ""))) return r;
    const id = typeof r.id === "string" ? r.id : undefined;
    if (id) {
      if (ref === id || ref === `urn:uuid:${id}` || ref.endsWith(`/${id}`)) return r;
      const rt = typeof r.resourceType === "string" ? r.resourceType : undefined;
      if (rt && ref === `${rt}/${id}`) return r;
    }
  }
  return undefined;
}

function resourcesOf(
  ctx: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
  pathArg: string | undefined,
  profile: string | undefined,
): Obj[] {
  const entries = entriesOf(ctx);
  const all = entries.map((e) => e.resource).filter((r): r is Obj => !!r);
  const current = ctx.currentResource?.();
  const scope = ctx.narrativeEntryScope ?? "section";
  if (!pathArg || pathArg === "$resource") {
    return current ? [current] : all.slice(0, 1);
  }
  if (pathArg === "$fhirRoot") {
    return current ? [current] : all;
  }
  // Plain path like `entry` → section.entry references / contained Bundle entries.
  const root = current ?? all[0];
  if (!root) return [];
  if (pathArg === "entry" || pathArg.endsWith(".entry")) {
    const list = (root.entry as Obj[] | undefined) ?? [];
    const resolved: Obj[] = [];
    for (const e of list) {
      if (e?.resource && typeof e.resource === "object") {
        resolved.push(e.resource as Obj);
        continue;
      }
      const ref = typeof e?.reference === "string" ? e.reference : undefined;
      if (!ref) continue;
      const hit = resolveRef(entries, ref);
      if (hit) resolved.push(hit);
    }
    if (resolved.length) return resolved;
    // D101 `bundle`: fall back to a whole-bundle profile scan (legacy). Spec default is section-only.
    if (scope === "bundle") return filterByProfile(all, profile);
    return [];
  }
  return filterByProfile(all, profile);
}

function filterByProfile(all: Obj[], profile: string | undefined): Obj[] {
  if (!profile) return all.filter((r) => r.resourceType && r.resourceType !== "Composition");
  const want = profile.toLowerCase();
  return all.filter((r) => {
    const t = String(r.resourceType ?? "").toLowerCase();
    if (want === "allergies") return t === "allergyintolerance";
    if (want === "conditions") return t === "condition";
    if (want === "deviceusestatements" || want === "medicaldevices") {
      return t === "deviceusestatement" || t === "device";
    }
    if (want === "procedures") return t === "procedure";
    return t.includes(want.replace(/s$/, ""));
  });
}

function xmlMode(
  ctx?: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): "strip" | "keep" {
  return ctx?.narrativeXml ?? "strip";
}

function minimalDiv(
  resources: Obj[],
  profile?: string,
  ctx?: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): string {
  const x = xmlMode(ctx);
  const title = (profile && PROFILE_TITLE[profile]) || "Narrative";
  const rows = resources.map((r) => {
    const label = codingText(r.code as Obj) || codingText(r.medicationCodeableConcept as Obj) ||
      String(r.resourceType ?? "Resource");
    return `<p>${esc(String(r.resourceType ?? ""), x)}: ${esc(label, x)}</p>`;
  });
  return `<div xmlns="http://www.w3.org/1999/xhtml"><h5>${esc(title, x)}</h5>${
    rows.join("") || "<p/>"
  }</div>`;
}

/** D64 hapi-table: one `<span>value</span>` (optional trailing `<br/>`) per value. */
function tdSpans(
  values: string[],
  trailingBr = false,
  ctx?: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): string {
  const x = xmlMode(ctx);
  const vs = values.map((v) => String(v)).filter((v) => v.length > 0);
  if (vs.length === 0) return "<td/>";
  if (vs.length === 1 && !trailingBr) return `<td><span>${esc(vs[0], x)}</span></td>`;
  return `<td>${vs.map((v) => `<span>${esc(v, x)}</span><br/>`).join("")}</td>`;
}

function deviceLabel(
  dus: Obj,
  entries: BundleEntry[],
  mode: "reference" | "codeable",
): string {
  if (mode === "codeable") {
    return codingText(dus.device as Obj) || codingText(dus.type as Obj) ||
      String(dus.resourceType ?? "");
  }
  const device = dus.device;
  if (device && typeof device === "object") {
    const ref = typeof (device as Obj).reference === "string"
      ? String((device as Obj).reference)
      : undefined;
    if (ref) {
      const resolved = resolveRef(entries, ref);
      if (resolved) {
        const names = Array.isArray(resolved.deviceName)
          ? (resolved.deviceName as Obj[]).map((n) => typeof n?.name === "string" ? n.name : "")
            .filter(Boolean)
          : [];
        if (names.length) return names[0];
        const type = codingText(resolved.type as Obj);
        if (type) return type;
      }
    }
    // Reference without a resolvable target: do not treat the Reference as a CodeableConcept.
    return "";
  }
  return codingText(dus.type as Obj) || String(dus.resourceType ?? "");
}

function reactionCells(
  r: Obj,
  ctx?: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): string {
  if (!Array.isArray(r.reaction)) return "<td/>";
  const x = xmlMode(ctx);
  const parts: string[] = [];
  for (const rx of r.reaction as Obj[]) {
    const substance = codingText(rx.substance as Obj);
    const mans = Array.isArray(rx.manifestation)
      ? (rx.manifestation as Obj[]).map((m) => codingText(m)).filter(Boolean)
      : [];
    if (substance && mans.length) {
      for (const m of mans) {
        parts.push(`<span>${esc(substance, x)}</span>: <span>${esc(m, x)}</span><br/>`);
      }
    } else if (mans.length) {
      for (const m of mans) parts.push(`<span>${esc(m, x)}</span><br/>`);
    } else if (substance) {
      parts.push(`<span>${esc(substance, x)}</span><br/>`);
    }
  }
  return parts.length ? `<td>${parts.join("")}</td>` : "<td/>";
}

function hapiTable(
  resources: Obj[],
  profile: string | undefined,
  ctx: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): string {
  const title = (profile && PROFILE_TITLE[profile]) || "Narrative";
  const p = (profile ?? "").toLowerCase();
  const entries = entriesOf(ctx);
  const deviceMode = ctx.narrativeDeviceColumn ?? "reference";
  if (p === "allergies") {
    const head =
      "<th>Substance</th><th>Clinical Status</th><th>Verification Status</th><th>Type</th><th>Category</th><th>Criticality</th><th>Reactions</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "AllergyIntolerance").map((r) => {
      const cats = Array.isArray(r.category) ? (r.category as unknown[]).map(String) : [];
      return `<tr>${tdSpans([codingText(r.code as Obj)], false, ctx)}${
        tdSpans(codingCodes(r.clinicalStatus as Obj), true, ctx)
      }${tdSpans(codingCodes(r.verificationStatus as Obj), true, ctx)}${
        tdSpans(typeof r.type === "string" ? [r.type] : [], false, ctx)
      }${tdSpans(cats, true, ctx)}${
        tdSpans(typeof r.criticality === "string" ? [r.criticality] : [], false, ctx)
      }${reactionCells(r, ctx)}${tdSpans(noteTexts(r.note), true, ctx)}</tr>`;
    }).join("");
    return table(title, head, body, ctx);
  }
  if (p === "conditions") {
    const head =
      "<th>Condition</th><th>Clinical Status</th><th>Verification Status</th><th>Severity</th><th>Onset</th><th>Abatement</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "Condition").map((r) =>
      `<tr>${tdSpans([codingText(r.code as Obj)], false, ctx)}${
        tdSpans(codingCodes(r.clinicalStatus as Obj), true, ctx)
      }${tdSpans(codingCodes(r.verificationStatus as Obj), true, ctx)}${
        tdSpans(codingDisplays(r.severity as Obj), true, ctx)
      }${tdSpans(typeof r.onsetDateTime === "string" ? [r.onsetDateTime] : [], false, ctx)}${
        tdSpans(typeof r.abatementDateTime === "string" ? [r.abatementDateTime] : [], false, ctx)
      }${tdSpans(noteTexts(r.note), true, ctx)}</tr>`
    ).join("");
    return table(title, head, body, ctx);
  }
  if (p === "deviceusestatements" || p === "medicaldevices") {
    const head = "<th>Device</th><th>Status</th><th>Body Site</th><th>Timing</th><th>Notes</th>";
    // D102: only DeviceUseStatement rows; resolve device Reference → deviceName → type.
    const rows = resources.filter((r) => r.resourceType === "DeviceUseStatement");
    const body = rows.map((r) =>
      `<tr>${tdSpans([deviceLabel(r, entries, deviceMode)], false, ctx)}${
        tdSpans(typeof r.status === "string" ? [r.status] : [], false, ctx)
      }${tdSpans([codingText(r.bodySite as Obj)], false, ctx)}<td/>${
        tdSpans(noteTexts(r.note), true, ctx)
      }</tr>`
    ).join("");
    return table(title, head, body, ctx);
  }
  if (p === "procedures") {
    const head =
      "<th>Procedure</th><th>Status</th><th>Body Site</th><th>Performed</th><th>Outcome</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "Procedure").map((r) => {
      const sites = Array.isArray(r.bodySite)
        ? (r.bodySite as Obj[]).map((b) => codingText(b)).filter(Boolean)
        : [codingText(r.bodySite as Obj)].filter(Boolean);
      return `<tr>${tdSpans([codingText(r.code as Obj)], false, ctx)}${
        tdSpans(typeof r.status === "string" ? [r.status] : [], false, ctx)
      }${tdSpans(sites, false, ctx)}${
        tdSpans(typeof r.performedDateTime === "string" ? [r.performedDateTime] : [], false, ctx)
      }${tdSpans([codingText(r.outcome as Obj)], false, ctx)}${
        tdSpans(noteTexts(r.note), true, ctx)
      }</tr>`;
    }).join("");
    return table(title, head, body, ctx);
  }
  return minimalDiv(resources, profile, ctx);
}

function table(
  title: string,
  head: string,
  body: string,
  ctx?: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
): string {
  const x = xmlMode(ctx);
  return `<div xmlns="http://www.w3.org/1999/xhtml"><h5>${esc(title, x)}</h5>` +
    `<table class="hapiPropertyTable"><thead><tr>${head}</tr></thead>` +
    `<tbody>${body || "<tr></tr>"}</tbody></table></div>`;
}

export const generateNarrative: MappingCodeHandler = {
  toFhir(ctx) {
    const { args } = extractMappingCode(ctx.rule.mappingCode);
    const pathArg = args[0];
    const profile = args[1];
    const style = ctx.narrativeStyle ?? "minimal";
    const onFail = ctx.narrativeFailure ?? "error";
    const emptyMode = ctx.emptyNarrative ?? "omit";
    try {
      const resources = resourcesOf(ctx, pathArg, profile);
      if (resources.length === 0) {
        if (onFail === "skip") {
          // openFHIR: nothing to narrate → continue without writing (not an error).
          return true;
        }
        // D103 / D65 error: write nothing and push a warning (do not invent an empty placeholder).
        if (emptyMode === "placeholder") {
          ctx.write(ctx.rule.fhirPath, {
            status: "generated",
            div: minimalDiv([], profile, ctx),
          });
          return true;
        }
        ctx.diagnostics.push({
          severity: "warning",
          code: "fc-engine-narrative",
          message: `generateNarrative: no resources for ${profile ?? pathArg ?? "narrative"}`,
          mapping: ctx.rule.name,
        });
        return true;
      }
      const div = style === "hapi-table"
        ? hapiTable(resources, profile, ctx)
        : minimalDiv(resources, profile, ctx);
      ctx.write(ctx.rule.fhirPath, { status: "generated", div });
      return true;
    } catch (e) {
      if (onFail === "skip") {
        ctx.diagnostics.push({
          severity: "warning",
          code: "fc-engine-narrative",
          message: `generateNarrative failed: ${e instanceof Error ? e.message : String(e)}`,
          mapping: ctx.rule.name,
        });
        return true;
      }
      throw e;
    }
  },
};

/** Test seam: strip XML 1.0 illegal characters then entity-escape (D104 `strip`). */
export function escapeNarrativeText(s: string, xml: "strip" | "keep" = "strip"): string {
  return esc(s, xml);
}
