/**
 * `generateNarrative` mappingCode (toFhir). Dependency-free XHTML Narrative generator.
 *
 * openFHIR uses HAPI's CustomThymeleafNarrativeGenerator (GenerateNarrativeCustomMapping.java,
 * Apache-2.0). We do not ship Thymeleaf: `narrativeStyle: 'minimal'` (spec default) writes a small
 * div; `hapi-table` approximates the IPS section tables from openFHIR's templates without a
 * template engine (D64).
 */
import { extractMappingCode, type MappingCodeHandler } from "../mappingcodes.ts";

type Obj = Record<string, unknown>;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(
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

function codeList(cc: Obj | undefined): string {
  if (!cc) return "";
  const coding = cc.coding as Obj[] | undefined;
  if (!Array.isArray(coding)) return typeof cc.text === "string" ? cc.text : "";
  return coding.map((c) => (typeof c?.code === "string" ? c.code : "")).filter(Boolean).join(" ");
}

function noteText(notes: unknown): string {
  if (!Array.isArray(notes)) return "";
  return notes.map((
    n,
  ) => (n && typeof n === "object" && typeof (n as Obj).text === "string"
    ? String((n as Obj).text)
    : "")
  ).filter(Boolean).join(" ");
}

/** Profiles named in mapping-lib `generateNarrative(entry, <profile>)`. */
const PROFILE_TITLE: Record<string, string> = {
  allergies: "Allergies and Intolerances",
  conditions: "Problem List",
  deviceUseStatements: "Medical Devices",
  medicalDevices: "Medical Devices",
  procedures: "Procedures",
};

function resourcesOf(
  ctx: Parameters<NonNullable<MappingCodeHandler["toFhir"]>>[0],
  pathArg: string | undefined,
  profile: string | undefined,
): Obj[] {
  const all = ctx.bundleResources?.() ?? [];
  const current = ctx.currentResource?.();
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
    const entries = (root.entry as Obj[] | undefined) ?? [];
    const resolved: Obj[] = [];
    for (const e of entries) {
      if (e?.resource && typeof e.resource === "object") {
        resolved.push(e.resource as Obj);
        continue;
      }
      const ref = typeof e?.reference === "string"
        ? e.reference
        : typeof (e as Obj)?.reference === "string"
        ? String((e as Obj).reference)
        : undefined;
      // Composition.section.entry is Reference[]; resolve against bundle resources by fullUrl/id.
      const r = typeof (e as { reference?: string }).reference === "string"
        ? (e as { reference: string }).reference
        : ref;
      if (!r) continue;
      const hit = all.find((x) =>
        x.id && (r === x.id || r.endsWith(`/${x.id}`) || r === `urn:uuid:${x.id}`)
      );
      if (hit) resolved.push(hit);
    }
    if (resolved.length) return resolved;
    // Fall back: all bundle resources matching the profile hint.
    return filterByProfile(all, profile);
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

function minimalDiv(resources: Obj[], profile?: string): string {
  const title = (profile && PROFILE_TITLE[profile]) || "Narrative";
  const rows = resources.map((r) => {
    const label = codingText(r.code as Obj) || codingText(r.medicationCodeableConcept as Obj) ||
      String(r.resourceType ?? "Resource");
    return `<p>${esc(String(r.resourceType ?? ""))}: ${esc(label)}</p>`;
  });
  return `<div xmlns="http://www.w3.org/1999/xhtml"><h5>${esc(title)}</h5>${
    rows.join("") || "<p/>"
  }</div>`;
}

function td(s: string): string {
  return `<td>${esc(s)}</td>`;
}

function hapiTable(resources: Obj[], profile: string | undefined): string {
  const title = (profile && PROFILE_TITLE[profile]) || "Narrative";
  const p = (profile ?? "").toLowerCase();
  if (p === "allergies") {
    const head =
      "<th>Substance</th><th>Clinical Status</th><th>Verification Status</th><th>Type</th><th>Category</th><th>Criticality</th><th>Reactions</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "AllergyIntolerance").map((r) => {
      const cats = Array.isArray(r.category) ? (r.category as unknown[]).map(String).join(" ") : "";
      const reactions = Array.isArray(r.reaction)
        ? (r.reaction as Obj[]).map((rx) => {
          const man = Array.isArray(rx.manifestation)
            ? (rx.manifestation as Obj[]).map((m) => codingText(m)).filter(Boolean).join(" ")
            : "";
          return man;
        }).filter(Boolean).join(" ")
        : "";
      return `<tr>${td(codingText(r.code as Obj))}${td(codeList(r.clinicalStatus as Obj))}${
        td(codeList(r.verificationStatus as Obj))
      }${td(typeof r.type === "string" ? r.type : "")}${td(cats)}${
        td(typeof r.criticality === "string" ? r.criticality : "")
      }${td(reactions)}${td(noteText(r.note))}</tr>`;
    }).join("");
    return table(title, head, body);
  }
  if (p === "conditions") {
    const head =
      "<th>Condition</th><th>Clinical Status</th><th>Verification Status</th><th>Severity</th><th>Onset</th><th>Abatement</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "Condition").map((r) =>
      `<tr>${td(codingText(r.code as Obj))}${td(codeList(r.clinicalStatus as Obj))}${
        td(codeList(r.verificationStatus as Obj))
      }${td(codingText(r.severity as Obj))}${
        td(typeof r.onsetDateTime === "string" ? r.onsetDateTime : "")
      }${td(typeof r.abatementDateTime === "string" ? r.abatementDateTime : "")}${
        td(noteText(r.note))
      }</tr>`
    ).join("");
    return table(title, head, body);
  }
  if (p === "deviceusestatements" || p === "medicaldevices") {
    const head = "<th>Device</th><th>Status</th><th>Body Site</th><th>Timing</th><th>Notes</th>";
    const body = resources.map((r) =>
      `<tr>${
        td(
          codingText(r.device as Obj) || codingText(r.type as Obj) ||
            String(r.resourceType ?? ""),
        )
      }${td(typeof r.status === "string" ? r.status : "")}${td(codingText(r.bodySite as Obj))}${
        td("")
      }${td(noteText(r.note))}</tr>`
    ).join("");
    return table(title, head, body);
  }
  if (p === "procedures") {
    const head =
      "<th>Procedure</th><th>Status</th><th>Body Site</th><th>Performed</th><th>Outcome</th><th>Notes</th>";
    const body = resources.filter((r) => r.resourceType === "Procedure").map((r) =>
      `<tr>${td(codingText(r.code as Obj))}${td(typeof r.status === "string" ? r.status : "")}${
        td(
          Array.isArray(r.bodySite)
            ? (r.bodySite as Obj[]).map((b) => codingText(b)).join(" ")
            : codingText(r.bodySite as Obj),
        )
      }${td(typeof r.performedDateTime === "string" ? r.performedDateTime : "")}${
        td(codingText(r.outcome as Obj))
      }${td(noteText(r.note))}</tr>`
    ).join("");
    return table(title, head, body);
  }
  return minimalDiv(resources, profile);
}

function table(title: string, head: string, body: string): string {
  return `<div xmlns="http://www.w3.org/1999/xhtml"><h5>${esc(title)}</h5>` +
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
    try {
      const resources = resourcesOf(ctx, pathArg, profile);
      if (resources.length === 0) {
        if (onFail === "skip") {
          // openFHIR: nothing to narrate → continue without writing (not an error).
          return true;
        }
        // Spec: still emit a minimal empty narrative so the mapping succeeds loudly.
        ctx.write(ctx.rule.fhirPath, {
          status: "generated",
          div: minimalDiv([], profile),
        });
        return true;
      }
      const div = style === "hapi-table"
        ? hapiTable(resources, profile)
        : minimalDiv(resources, profile);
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
