/**
 * FHIRconnect `link` mappings (spec Linked mappings): openEHR LINK ↔ FHIR Reference.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompositionBuilder } from "@fhirconnect/openehr";
import type { FhirBundle } from "@fhirconnect/fhir";
import { defaultRegistry } from "@fhirconnect/datatypes";
import type { CodecCtx } from "@fhirconnect/datatypes";
import type { OpenEhrValue } from "@fhirconnect/openehr";
import { notifyBuilderWrite } from "./trace.ts";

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
  const parentPath = linksPath.replace(/\/links$/, "") || "/";
  const prefixes = parentPath === "/" ? [] : builder.listPrefixes(parentPath);
  const occ = prefixes.map((p) => idx.get(p) ?? 0);
  const link = {
    _type: "LINK",
    meaning: { _type: "DV_TEXT", value: spec.meaning ?? spec.type ?? "related" },
    type: { _type: "DV_TEXT", value: spec.type ?? spec.meaning ?? "link" },
    target: { _type: "DV_EHR_URI", value: resolved.uri },
  };
  const loc = builder.ensure(parentPath, occ, { clampGaps: true });
  const obj = builder.objectOf(loc);
  const arr = (obj.links ??= []) as Obj[];
  const li = arr.length;
  arr.push(link);
  notifyBuilderWrite(builder, arr, li);
  return true;
}

export function readLinksToReferences(
  links: Obj[],
  spec: LinkSpec,
  bundle: FhirBundle,
  cctx: CodecCtx,
): Obj[] {
  const matching = links.filter((l) => {
    const t = (l.type as Obj | undefined)?.value;
    const m = (l.meaning as Obj | undefined)?.value;
    return (!spec.type || t === spec.type) && (!spec.meaning || m === spec.meaning);
  });
  const uriCodec = defaultRegistry.get("DV_EHR_URI", "Reference");
  const outRefs: Obj[] = [];
  const seen = new Set<string>();
  for (const hit of matching) {
    if (!hit?.target) continue;
    const t = hit.target as Obj;
    const out = uriCodec?.toFhir(t, cctx);
    if (!out?.ok || !out.value) continue;
    const ref = out.value as Obj;
    const val = (t.value as string | undefined) ?? "";
    let mapped: Obj = ref;
    if (val.startsWith("ehr://fhir/")) {
      const tail = val.slice("ehr://fhir/".length);
      for (const e of bundle.entry ?? []) {
        const res = e.resource as Obj | undefined;
        if (res && `${res.resourceType}/${res.id}` === tail) {
          mapped = { reference: tail };
          break;
        }
      }
      if (mapped === ref) mapped = { reference: tail };
    }
    const key = typeof mapped.reference === "string" ? mapped.reference : JSON.stringify(mapped);
    if (!seen.has(key)) {
      seen.add(key);
      outRefs.push(mapped);
    }
  }
  return outRefs;
}

export function readLinkToReference(
  links: Obj[],
  spec: LinkSpec,
  bundle: FhirBundle,
  cctx: CodecCtx,
): Obj | undefined {
  return readLinksToReferences(links, spec, bundle, cctx)[0];
}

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
  const target = linksPath.replace(/\/links$/, "") || "/";
  const nodes = select(target);
  const out: Obj[] = [];
  for (const n of nodes) {
    const v = n.value as Obj;
    out.push(...linksOnCanonical(v));
  }
  return out;
}
