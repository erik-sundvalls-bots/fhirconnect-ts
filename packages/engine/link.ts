/**
 * FHIRconnect `link` mappings (spec Linked mappings): openEHR LINK ↔ FHIR Reference.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompositionBuilder } from "@fhirconnect/openehr";
import type { FhirBundle } from "@fhirconnect/fhir";
import { defaultRegistry } from "@fhirconnect/datatypes";
import type { CodecCtx } from "@fhirconnect/datatypes";
import type { OpenEhrValue } from "@fhirconnect/openehr";

type Obj = Record<string, unknown>;

export interface LinkSpec {
  meaning?: string;
  type?: string;
}

function matchRef(r: string, res: Obj, fullUrl?: string): boolean {
  const id = res.id as string | undefined;
  return !!r && (
    r === `${res.resourceType}/${id}` ||
    (fullUrl !== undefined && r === fullUrl) ||
    r === `#${id}` ||
    (id !== undefined && r.endsWith(`/${res.resourceType}/${id}`))
  );
}

function resolveReference(
  ref: Obj,
  bundle: FhirBundle,
): { uri?: string; reference?: Obj } | undefined {
  // a `reference` rule's child may see the resolved resource itself (`$fhirRoot`), not a Reference
  if (typeof ref.resourceType === "string" && ref.resourceType !== "Reference") {
    const id = (ref.id as string | undefined) ?? "unknown";
    return {
      uri: `ehr://fhir/${ref.resourceType}/${id}`,
      reference: { reference: `${ref.resourceType}/${id}` },
    };
  }
  const r = typeof ref.reference === "string" ? ref.reference : "";
  if (r.startsWith("ehr:")) return { uri: r };
  const hit = (res: Obj): { uri?: string; reference?: Obj } => ({
    uri: `ehr://fhir/${res.resourceType}/${(res.id as string | undefined) ?? "unknown"}`,
    reference: {
      reference: `${res.resourceType}/${res.id}`,
    },
  });
  for (const e of bundle.entry ?? []) {
    const res = e.resource as Obj | undefined;
    if (!res) continue;
    if (matchRef(r, res, e.fullUrl)) return hit(res);
    for (const c of (res.contained as Obj[] | undefined) ?? []) {
      if (c && matchRef(r, c)) return hit(c);
    }
  }
  return undefined;
}

export function writeLinkFromReference(
  builder: CompositionBuilder,
  linksPath: string,
  idx: ReadonlyMap<string, number>,
  spec: LinkSpec,
  ref: Obj,
  bundle: FhirBundle,
  unresolved: "error" | "warn",
  diagnostics: Diagnostic[],
  ruleName?: string,
): boolean {
  const resolved = resolveReference(ref, bundle);
  if (!resolved?.uri) {
    const msg = `link: could not resolve FHIR Reference`;
    diagnostics.push({
      severity: unresolved === "error" ? "error" : "warning",
      code: unresolved === "error" ? "fc-engine-link" : "fc-engine-link-skipped",
      message: `${ruleName ?? "link"}: ${msg}`,
      mapping: ruleName,
    });
    return false;
  }
  const parentPath = linksPath.replace(/\/links$/, "");
  const prefixes = builder.listPrefixes(parentPath || linksPath);
  const occ = prefixes.map((p) => idx.get(p) ?? 0);
  const link = {
    _type: "LINK",
    meaning: spec.meaning ? { _type: "DV_TEXT", value: spec.meaning } : undefined,
    type: spec.type ? { _type: "DV_TEXT", value: spec.type } : undefined,
    target: { _type: "DV_EHR_URI", value: resolved.uri },
  };
  const loc = builder.ensure(parentPath || linksPath, occ, { clampGaps: true });
  const obj = builder.objectOf(loc);
  const arr = (obj.links ??= []) as Obj[];
  arr.push(link);
  return true;
}

export function readLinkToReference(
  links: Obj[],
  spec: LinkSpec,
  bundle: FhirBundle,
  cctx: CodecCtx,
): Obj | undefined {
  const hit = links.find((l) => {
    const t = (l.type as Obj | undefined)?.value;
    return !spec.type || t === spec.type;
  });
  if (!hit?.target) return undefined;
  const uriCodec = defaultRegistry.get("DV_EHR_URI", "Reference");
  const t = hit.target as Obj;
  const out = uriCodec?.toFhir(t, cctx);
  if (out?.ok && out.value) {
    const ref = out.value as Obj;
    const val = (t.value as string | undefined) ?? "";
    if (val.startsWith("ehr://fhir/")) {
      const tail = val.slice("ehr://fhir/".length);
      for (const e of bundle.entry ?? []) {
        const res = e.resource as Obj | undefined;
        if (res && `${res.resourceType}/${res.id}` === tail) {
          return { reference: tail };
        }
      }
      return { reference: tail };
    }
    return ref;
  }
  return undefined;
}

/** Collect LINK RM objects below an openEHR path. */
/** LINK objects on a canonical LOCATABLE (or a lone LINK value). */
export function linksOnCanonical(v: Obj | undefined): Obj[] {
  if (!v) return [];
  if (v._type === "LINK") return [v];
  const links = v.links;
  return Array.isArray(links) ? links.filter((x) => x && typeof x === "object") as Obj[] : [];
}

export function selectLinks(
  select: (path: string) => OpenEhrValue[],
  linksPath: string,
): Obj[] {
  const nodes = select(linksPath.replace(/\/links$/, ""));
  const out: Obj[] = [];
  for (const n of nodes) {
    const v = n.value as Obj;
    out.push(...linksOnCanonical(v));
  }
  return out;
}
