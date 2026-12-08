import { assertEquals } from "@std/assert";
import {
  DIVERGENCE_REGISTRY,
  divergenceCatalog,
  renderDivergencesMarkdown,
} from "./divergences.ts";
import { SPEC_DEFAULTS } from "./types.ts";

/** Isolate the docs/NOTES.md §6 divergence table (stops before the next `##` heading). */
function section6(notes: string): string {
  const parts = notes.split(/^## /m);
  const sec = parts.find((s) => s.startsWith("6. Known divergences"));
  if (!sec) throw new Error("docs/NOTES.md §6 (Known divergences) not found");
  return sec;
}

/** D-ids in the §6 markdown table, in table order. */
function tableIds(notes: string): string[] {
  const ids: string[] = [];
  for (const line of section6(notes).split("\n")) {
    const m = line.match(/^\|\s*(D\d+)\s*\|/);
    if (m) ids.push(m[1]);
  }
  if (ids.length === 0) throw new Error("no D-ids in docs/NOTES.md §6 table");
  return ids;
}

/** Source of one `export const NAME = { ... }` object, including nested braces. */
function constBlock(src: string, name: string): string {
  const re = new RegExp(`export const ${name}\\b[^=]*=\\s*\\{`);
  const m = src.match(re);
  if (!m || m.index === undefined) throw new Error(`export const ${name} not found`);
  let depth = 1;
  let i = m.index + m[0].length;
  while (i < src.length && depth > 0) {
    const ch = src[i++];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
  }
  return src.slice(m.index, i);
}

function dIds(text: string): string[] {
  return [...new Set(text.match(/\bD\d{2,}\b/g) ?? [])].sort();
}

Deno.test("docs/NOTES.md §6 D-ids are unique, and SPEC_DEFAULTS/OPENFHIR_COMPAT only cite table ids", async () => {
  const notes = await Deno.readTextFile(
    new URL("../../docs/NOTES.md", import.meta.url),
  );
  const types = await Deno.readTextFile(new URL("./types.ts", import.meta.url));

  const ids = tableIds(notes);
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  const dups = [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([id, n]) => `${id} ×${n}`);
  assertEquals(dups, [], `duplicate D-ids in docs/NOTES.md §6: ${dups.join(", ")}`);

  const table = new Set(ids);
  for (const name of ["SPEC_DEFAULTS", "OPENFHIR_COMPAT"] as const) {
    const missing = dIds(constBlock(types, name)).filter((id) => !table.has(id));
    assertEquals(
      missing,
      [],
      `${name} references D-ids not in the docs/NOTES.md §6 table: ${missing.join(", ")}`,
    );
  }
});

Deno.test("divergence registry covers every SPEC_DEFAULTS key except profile", () => {
  const keys = Object.keys(SPEC_DEFAULTS).filter((k) => k !== "profile").sort();
  const reg = [...DIVERGENCE_REGISTRY.map((r) => r.option)].sort();
  assertEquals(reg, keys);
  assertEquals(new Set(DIVERGENCE_REGISTRY.map((r) => r.id)).size, DIVERGENCE_REGISTRY.length);
});

Deno.test("divergence catalogue fills live profile defaults", () => {
  const rows = divergenceCatalog();
  assertEquals(rows.length, DIVERGENCE_REGISTRY.length);
  assertEquals(rows.find((r) => r.option === "unresolvedName")?.specDefault, "error");
  assertEquals(rows.find((r) => r.option === "unresolvedName")?.compatValue, "skip");
});

Deno.test("renderDivergencesMarkdown includes header and D39", () => {
  const md = renderDivergencesMarkdown();
  assertEquals(md.startsWith("# Divergence reference\n"), true);
  assertEquals(md.includes("| D39 |"), true);
  assertEquals(md.includes("`codeTerminology`"), true);
});
