/** Write helpers for mappingCode handlers (canonical JSON below the builder). */
import { meta } from "ehrtslib";
import type { CompositionBuilder } from "@fhirconnect/openehr";
import { notifyBuilderWrite } from "../trace.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const PRIMITIVE = new Set(["String", "Integer", "Boolean", "Real", "Double", "Integer64"]);

function rmAttr(t: string, name: string): Any {
  const attrs = meta.attributesFor(t);
  const a = attrs.find((x: Any) => x.name === name) ??
    (name.startsWith("_") ? attrs.find((x: Any) => x.name === name.slice(1)) : undefined);
  if (!a) throw new Error(`${t} has no RM attribute '${name}'`);
  return a;
}

function attrChain(rmType: string, path: string): { name: string; type: string; list: boolean }[] {
  const out: { name: string; type: string; list: boolean }[] = [];
  let t = rmType;
  for (const rawName of path.split("/").filter(Boolean)) {
    const a = rmAttr(t, rawName);
    const raw = String(a.typeName).trim();
    const list = raw.startsWith("List<") || (a.multiplicity?.max ?? 2) !== 1;
    const inner = raw.replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
    out.push({ name: a.name, type: inner, list });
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
  const rawLast = segs.pop()!;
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
  const a = rmAttr(type, rawLast);
  const last = a.name;
  const ct = String(a.typeName).trim().replace(/^List<(.*)>$/, "$1").replace(/<.*>$/, "");
  if (PRIMITIVE.has(ct)) {
    if (parent !== undefined && key !== undefined) {
      parent[key] = value;
      notifyBuilderWrite(builder, parent, key);
    } else {
      obj[last] = value;
      notifyBuilderWrite(builder, obj, last);
    }
    return;
  }
  if (parent !== undefined && key !== undefined) {
    parent[key] = value;
    notifyBuilderWrite(builder, parent, key);
  } else if (type === "ELEMENT" && last === "value") {
    obj.value = value;
    notifyBuilderWrite(builder, obj, "value");
  } else {
    obj[last] = value;
    notifyBuilderWrite(builder, obj, last);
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
  notifyBuilderWrite(builder, el, "value");
}
