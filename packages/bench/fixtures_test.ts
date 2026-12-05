import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { checkFixtures } from "./check_fixtures.ts";

const root = fromFileUrl(new URL("../../", import.meta.url));

Deno.test("golden manifest matches files on disk", async () => {
  const r = await checkFixtures(root);
  assertEquals(r.problems, []);
  assertEquals(r.entries, 561);
  assert((r.byDirection.tofhir ?? 0) > 150);
  assert((r.byDirection.toopenehr ?? 0) > 300);
});

Deno.test("no BUSL-derived material is committed", async () => {
  for await (const e of Deno.readDir(root + "fixtures/golden")) {
    assert(!/ferro/i.test(e.name), `unexpected file ${e.name}`);
  }
});
