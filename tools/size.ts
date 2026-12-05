/**
 * Bundle-size budget. Bundles the engine entry point (minified), with ehrtslib, fhirpath.js and
 * other third-party modules treated as external, then reports gzip size against size-budget.json.
 */
import { gzipSync } from "node:zlib";

const budget = JSON.parse(await Deno.readTextFile("size-budget.json")) as Record<string, number>;
const tmp = await Deno.makeTempDir();
let failed = false;
const report: Record<string, number> = {};
for (const [pkg, maxBytes] of Object.entries(budget)) {
  const out = `${tmp}/${pkg}.js`;
  const cmd = new Deno.Command(Deno.execPath(), {
    args: [
      "bundle",
      "--minify",
      "--platform=browser",
      "--external=ehrtslib",
      "--external=fhirpath",
      "--external=fhirpath/*",
      "--external=yaml",
      "--external=fast-xml-parser",
      "--external=fflate",
      "--external=canonicalize",
      "--external=@std/*",
      "-o",
      out,
      `packages/${pkg}/mod.ts`,
    ],
    stdout: "piped",
    stderr: "piped",
  });
  const r = await cmd.output();
  if (!r.success) {
    console.error(new TextDecoder().decode(r.stderr));
    throw new Error(`bundle failed for ${pkg}`);
  }
  const gz = gzipSync(await Deno.readFile(out)).length;
  report[pkg] = gz;
  const ok = gz <= maxBytes;
  console.log(`${ok ? "ok  " : "FAIL"} ${pkg}: ${gz} B gzip (budget ${maxBytes} B)`);
  if (!ok) failed = true;
}
await Deno.writeTextFile(".size-report.json", JSON.stringify(report, null, 1));
if (failed) Deno.exit(1);
