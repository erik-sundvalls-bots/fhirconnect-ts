/** Write helpers for mappingCode handlers (canonical JSON below the builder). */
import { meta } from "ehrtslib";
import type { CompositionBuilder } from "@fhirconnect/openehr";

// deno-lint-ignore no-explicit-any
type Any = any;

const PRIMITIVE = new Set(["String", "Integer", "Boolean", "Real", "Double", "Integer64"]);

function attrChain(rmType: string, path: string): { name: string; type: string; list: boolean }[] {
  const out: { name: string; type: string; list: boolean }[] = [];
  let t = rmType;
  for (const name of path.split("/").filter(Boolean)) {
    const a = meta.attributesFor(t).find((x: Any) => x.name === name);
    if (!a) throw new Error(`${t} has no RM attribute '${name}'`);
    const raw = String(a.typeName).trim();
    const list = raw.startsWith("List<") || (a.multiplicity?.max ?? 2) !== 1;
    const inner = raw.replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
    out.push({ name, type: inner, list });
    t = inner;
  }
  return out;
}

export function writeAt(
  builder: CompositionBuilder,
  baseNode: string,
  baseRmType: string,
  relPath: string,
  value: Any,
  idx: ReadonlyMap<string, number>,
): void {
  if (!relPath) return;
  const segs = relPath.split("/").filter(Boolean);
  const last = segs.pop()!;
  let obj = builder.objectOf(
    builder.ensure(baseNode, [...builder.listPrefixes(baseNode)].map((p) => idx.get(p) ?? 0), {
      clampGaps: true,
    }),
  );
  let type = obj._type ?? baseRmType;
  let parent: Any, key: string | number | undefined;
  let prefix = baseNode;
  for (const a of segs.length ? attrChain(type, segs.join("/")) : []) {
    prefix += `/${a.name}`;
    const ct = a.type.replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
    if (a.list) {
      const arr: Any[] = (obj[a.name] ??= []);
      const i = idx.get(prefix) ?? 0;
      while (arr.length <= i) arr.push({ _type: ct });
      parent = arr;
      key = i;
      obj = arr[i];
    } else {
      parent = obj;
      key = a.name;
      obj = obj[a.name] ??= { _type: ct };
    }
    type = ct;
  }
  const a = meta.attributesFor(type).find((x: Any) => x.name === last);
  if (!a) throw new Error(`${type} has no RM attribute '${last}'`);
  const ct = String(a.typeName).trim().replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
  if (PRIMITIVE.has(ct)) {
    if (parent !== undefined && key !== undefined) parent[key] = value;
    else obj[last] = value;
    return;
  }
  if (parent !== undefined && key !== undefined) {
    parent[key] = value;
  } else if (type === "ELEMENT" && last === "value") {
    obj.value = value;
  } else {
    obj[last] = value;
  }
}

export function writeElementValue(
  builder: CompositionBuilder,
  elementPath: string,
  value: Any,
  idx: ReadonlyMap<string, number>,
): void {
  const el = builder.objectOf(
    builder.ensure(
      elementPath,
      [...builder.listPrefixes(elementPath)].map((p) => idx.get(p) ?? 0),
      {
        clampGaps: true,
      },
    ),
  );
  el.value = value;
}
