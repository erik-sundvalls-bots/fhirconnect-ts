/**
 * Build the static browser demo into demo/dist/.
 *
 *   deno task demo:build
 *
 * Stages mapping-index.json next to each example, bundles demo/src/app.ts for the browser
 * (plain --minify; ehrtslib v0.23 #369 uses _typeName instead of constructor.name), and copies
 * HTML/CSS/examples into dist/, and renders profiles.html + divergences.html for Pages.
 */
import { copy, emptyDir, ensureDir } from "@std/fs";
import { fromFileUrl, join } from "@std/path";
import { parser, serialization } from "ehrtslib";
import { renderDivergencesPage, renderDocsIndexPage, renderProfilesPage } from "./doc_pages.ts";

const root = fromFileUrl(new URL("..", import.meta.url));
const demo = join(root, "demo");
const dist = join(demo, "dist");
const examples = join(demo, "examples");

async function writeMappingIndexes() {
  for await (const entry of Deno.readDir(examples)) {
    if (!entry.isDirectory) continue;
    const profDir = join(examples, entry.name, "profiles");
    const profileFiles: string[] = [];
    try {
      for await (const f of Deno.readDir(profDir)) {
        if (f.isFile && /\.json$/i.test(f.name)) profileFiles.push(f.name);
      }
      profileFiles.sort();
      await Deno.writeTextFile(
        join(examples, entry.name, "profile-index.json"),
        JSON.stringify({ files: profileFiles }, null, 2) + "\n",
      );
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }

    const mapDir = join(examples, entry.name, "mappings");
    try {
      const files: string[] = [];
      for await (const f of Deno.readDir(mapDir)) {
        if (f.isFile && /\.ya?ml$/i.test(f.name)) files.push(f.name);
      }
      files.sort();
      const idxPayload = profileFiles.length ? { files, profiles: profileFiles } : { files };
      await Deno.writeTextFile(
        join(examples, entry.name, "mapping-index.json"),
        JSON.stringify(idxPayload, null, 2) + "\n",
      );
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
}

async function bundleApp() {
  await ensureDir(dist);
  const entry = join(demo, "src", "app.ts");
  const out = join(dist, "app.js");
  const cmd = new Deno.Command(Deno.execPath(), {
    args: [
      "bundle",
      "--platform=browser",
      "--minify",
      "-o",
      out,
      entry,
    ],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  });
  const r = await cmd.output();
  const err = new TextDecoder().decode(r.stderr);
  const outText = new TextDecoder().decode(r.stdout);
  if (outText.trim()) console.log(outText.trim());
  if (!r.success) {
    console.error(err);
    throw new Error("demo bundle failed");
  }
  if (err.trim()) console.error(err.trim());
  const size = (await Deno.stat(out)).size;
  console.log(`demo bundle: ${out} (${size} bytes)`);
  return size;
}

async function copyStatic() {
  await Deno.copyFile(join(demo, "index.html"), join(dist, "index.html"));
  await Deno.copyFile(join(demo, "styles.css"), join(dist, "styles.css"));
  await Deno.writeTextFile(
    join(dist, "profiles.html"),
    renderProfilesPage(await Deno.readTextFile(join(root, "docs", "profiles.md"))),
  );
  await Deno.writeTextFile(join(dist, "divergences.html"), renderDivergencesPage());
  await Deno.writeTextFile(join(dist, "docs.html"), renderDocsIndexPage());
  const distExamples = join(dist, "examples");
  await emptyDir(distExamples).catch(() => ensureDir(distExamples));
  await copy(examples, distExamples, { overwrite: true });
  for await (const entry of Deno.readDir(distExamples)) {
    if (!entry.isDirectory) continue;
    try {
      const optXml = await Deno.readTextFile(join(distExamples, entry.name, "template.opt"));
      const { operationalTemplate } = parser.parseOptXml(optXml) as {
        operationalTemplate: unknown;
      };
      const wt = serialization.buildWebTemplate(operationalTemplate as never, {
        dialect: "ehrtslib",
      });
      await Deno.writeTextFile(
        join(distExamples, entry.name, "web-template.json"),
        JSON.stringify(wt, null, 2) + "\n",
      );
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) continue;
      throw e;
    }
  }
}

if (import.meta.main) {
  await writeMappingIndexes();
  const size = await bundleApp();
  await copyStatic();
  await Deno.writeTextFile(
    join(dist, "build-meta.json"),
    JSON.stringify({ bundledAt: new Date().toISOString(), appJsBytes: size }, null, 2) + "\n",
  );
  console.log(`demo dist ready: ${dist}`);
}

export { bundleApp, writeMappingIndexes };
