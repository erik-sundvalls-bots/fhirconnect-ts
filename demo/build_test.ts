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
  // Minify without --keep-names breaks OPT XML tag handling in the embedded parser.
  const text = await Deno.readTextFile(distApp);
  assert(text.includes("Unsupported OPT constraint"), "OPT parser strings missing from bundle");
});
