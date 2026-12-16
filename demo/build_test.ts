/**
 * Smoke: the demo browser bundle builds (WP11).
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { exists } from "@std/fs";

const root = fromFileUrl(new URL("..", import.meta.url));
const distApp = join(root, "demo", "dist", "app.js");

Deno.test("demo bundle builds", async () => {
  const cmd = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "demo/build.ts"],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  });
  const r = await cmd.output();
  const stderr = new TextDecoder().decode(r.stderr);
  const stdout = new TextDecoder().decode(r.stdout);
  assertEquals(r.success, true, `demo:build failed\n${stdout}\n${stderr}`);
  assert(await exists(distApp), "demo/dist/app.js missing");
  const size = (await Deno.stat(distApp)).size;
  assert(size > 100_000, `demo bundle unexpectedly small: ${size}`);
  // Plain --minify is safe with ehrtslib v0.23 (#369 uses static _typeName dispatch).
  const text = await Deno.readTextFile(distApp);
  assert(text.includes("Unsupported OPT constraint"), "OPT parser strings missing from bundle");
});

Deno.test("demo build emits profiles and divergences pages linked from the demo", async () => {
  const dist = join(root, "demo", "dist");
  const index = await Deno.readTextFile(join(dist, "index.html"));
  assert(index.includes('href="./profiles.html"'), "demo links to profiles.html");
  assert(index.includes('href="./divergences.html"'), "demo links to divergences.html");
  assert(index.includes('class="info-btn"'), "profile info button present");
  assert(
    index.includes("https://github.com/erik-sundvalls-bots/fhirconnect-ts#readme"),
    "demo links to README",
  );
  assert(index.includes('href="./docs.html"'), "demo links to docs.html");
  const docsIdx = await Deno.readTextFile(join(dist, "docs.html"));
  for (const h of ["./profiles.html", "./divergences.html", "docs/BENCH.md", "docs/DATATYPES.md"]) {
    assert(docsIdx.includes(h), "docs.html links " + h);
  }
  const profiles = await Deno.readTextFile(join(dist, "profiles.html"));
  assert(profiles.includes('href="./divergences.html"'), "profiles page links to divergences");
  const divs = await Deno.readTextFile(join(dist, "divergences.html"));
  const md = await Deno.readTextFile(join(root, "docs", "divergences.md"));
  const htmlIds = [...divs.matchAll(/<td class="nowrap">(D\d+)<\/td>/g)].map((m) => m[1]);
  const mdIds = [...md.matchAll(/^\| (D\d+) \|/gm)].map((m) => m[1]);
  assert(mdIds.length > 0, "docs/divergences.md has rows");
  assertEquals(htmlIds, mdIds, "divergences.html rows match docs/divergences.md");

  const wtPath = join(dist, "examples", "kds-vitalstatus", "web-template.json");
  assert(await exists(wtPath), "demo/dist/examples/kds-vitalstatus/web-template.json missing");
  const wt = JSON.parse(await Deno.readTextFile(wtPath)) as { templateId?: string };
  assertEquals(wt.templateId, "KDS_Vitalstatus");

  for (
    const [id, expectedTpl, expectedProf] of [
      [
        "se-genomics-report",
        "Genomics cancer report",
        "StructureDefinition-se-genomic-report.json",
      ],
      [
        "se-genomics-request",
        "Genomics request",
        "StructureDefinition-se-genomics-servicerequest.json",
      ],
    ] as const
  ) {
    const genWtPath = join(dist, "examples", id, "web-template.json");
    assert(await exists(genWtPath), `${genWtPath} missing`);
    const genWt = JSON.parse(await Deno.readTextFile(genWtPath)) as { templateId?: string };
    assertEquals(genWt.templateId, expectedTpl);

    const profIdxPath = join(dist, "examples", id, "profile-index.json");
    assert(await exists(profIdxPath), `${profIdxPath} missing`);
    const profIdx = JSON.parse(await Deno.readTextFile(profIdxPath)) as { files: string[] };
    assert(profIdx.files.includes(expectedProf), `${id} profile-index missing ${expectedProf}`);
  }
});
