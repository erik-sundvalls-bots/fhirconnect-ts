/**
 * Generate or check docs/divergences.md from the engine options registry.
 *
 *   deno task divergences           # write docs/divergences.md
 *   deno task divergences -- --check  # exit 1 if stale
 */
import { fromFileUrl, resolve } from "@std/path";
import { renderDivergencesMarkdown } from "../packages/engine/divergences.ts";

const root = resolve(fromFileUrl(new URL("../", import.meta.url)));
const outPath = resolve(root, "docs/divergences.md");

const check = Deno.args.includes("--check");
const next = renderDivergencesMarkdown();

if (check) {
  let prev = "";
  try {
    prev = await Deno.readTextFile(outPath);
  } catch {
    console.error(`missing ${outPath} — run: deno task divergences`);
    Deno.exit(1);
  }
  if (prev !== next) {
    console.error(
      "docs/divergences.md is out of date. Run `deno task divergences` and commit the result.",
    );
    Deno.exit(1);
  }
  console.log("ok  docs/divergences.md is up to date");
  Deno.exit(0);
}

await Deno.writeTextFile(outPath, next);
console.log(`wrote ${outPath} (${next.split("\n").length} lines)`);
