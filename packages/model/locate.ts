import { type Document, isMap, type LineCounter, type Node } from "yaml";

/** Builds the `locate` function for a parsed YAML document (1-based line/column). */
export function makeLocator(doc: Document.Parsed, lc: LineCounter) {
  const segs = (p: string) =>
    p === "" ? [] : p.slice(1).split("/").map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
  const pos = (offset: number) => {
    const { line, col } = lc.linePos(offset);
    return { line, column: col };
  };
  return (yamlPath: string, key = false): { line: number; column: number } | undefined => {
    let s = segs(yamlPath).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
    for (;; s = s.slice(0, -1)) {
      if (key && s.length > 0) {
        const parent = s.length === 1 ? doc.contents : doc.getIn(s.slice(0, -1), true);
        const last = s[s.length - 1];
        if (isMap(parent)) {
          const pair = parent.items.find((i) =>
            (i.key as Node | undefined) &&
            String((i.key as { value?: unknown }).value) === String(last)
          );
          const r = (pair?.key as Node | undefined)?.range;
          if (r) return pos(r[0]);
        }
      }
      const node = s.length === 0 ? doc.contents : doc.getIn(s, true);
      const r = (node as Node | null | undefined)?.range;
      if (r) return pos(r[0]);
      if (s.length === 0) return undefined;
    }
  };
}
