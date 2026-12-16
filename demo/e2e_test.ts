/// <reference lib="dom" />
/**
 * Headless Chromium Playwright smoke & E2E verification for the static browser demo (#67, #68).
 */
import { assert, assertEquals } from "@std/assert";
import { exists } from "@std/fs";
import { fromFileUrl, join } from "@std/path";
// Keep Playwright isolated to the browser e2e test so unit-only CI never pulls npm browser tooling.
// deno-lint-ignore no-import-prefix
import { chromium } from "npm:playwright-core@1";

const root = fromFileUrl(new URL("..", import.meta.url));
const distDir = join(root, "demo", "dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8",
  ".yml": "text/plain; charset=utf-8",
  ".opt": "application/xml; charset=utf-8",
};

function mimeType(path: string): string {
  const m = /\.[^.]+$/.exec(path);
  return (m && MIME[m[0].toLowerCase()]) ?? "application/octet-stream";
}

async function resolveChrome(): Promise<string> {
  const candidates = [
    Deno.env.get("CHROME_BIN"),
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((x): x is string => Boolean(x));
  for (const p of candidates) {
    if (await exists(p)) return p;
  }
  const pw = chromium.executablePath();
  if (pw && await exists(pw)) return pw;
  throw new Error(
    "No Chromium/Chrome executable found for demo:e2e (set CHROME_BIN or install Playwright chromium)",
  );
}

async function ensureBuilt() {
  if (await exists(join(distDir, "index.html"))) return;
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "demo/build.ts"],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!r.success) {
    throw new Error(
      `demo/build.ts failed:\n${new TextDecoder().decode(r.stdout)}\n${
        new TextDecoder().decode(r.stderr)
      }`,
    );
  }
}

Deno.test("demo e2e: autorun, edit+run, #68 controls, mapping viewer modal, doc pages, responsive layout", async () => {
  await ensureBuilt();
  const executablePath = await resolveChrome();

  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    async (req) => {
      const url = new URL(req.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) rel += "index.html";
      if (rel.includes("..")) return new Response("Forbidden", { status: 403 });
      const filePath = join(distDir, rel);
      try {
        const bytes = await Deno.readFile(filePath);
        return new Response(bytes, { headers: { "content-type": mimeType(filePath) } });
      } catch {
        return new Response("Not Found", { status: 404 });
      }
    },
  );

  const addr = server.addr as Deno.NetAddr;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];

    // Avoid offline network noise for external Google Fonts while enforcing clean local requests.
    await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, async (route) => {
      await route.fulfill({ status: 200, contentType: "text/css", body: "" });
    });

    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("response", (res) => {
      if (!res.url().includes("fonts.g") && res.status() >= 400) {
        errors.push(`http ${res.status()} on ${res.url()}`);
      }
    });

    const currentSeq = async (): Promise<number> =>
      await page.evaluate(() => Number(document.getElementById("status")?.dataset.seq ?? "0"));

    const waitNextRun = async (afterSeq: number) => {
      await page.waitForFunction(
        (prev) => {
          const el = document.getElementById("status");
          const seq = Number(el?.dataset.seq ?? "0");
          return seq > prev && el?.dataset.kind !== "busy";
        },
        afterSeq,
        { timeout: 25_000 },
      );
    };

    // 1. Initial load: kds-vitalstatus autoruns first (spec flags D39); verify blood-pressure is last and marked unidirectional
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    await waitNextRun(0);
    assertEquals(await page.locator("#example").inputValue(), "kds-vitalstatus");
    const st0 = (await page.locator("#status").textContent()) ?? "";
    assert(st0.startsWith("Done in ") && st0.includes("profile spec"), st0);
    const specDiag = (await page.locator("#diagnostics").textContent()) ?? "";
    assert(
      specDiag.includes("fc-datatype-missing-hint"),
      `expected spec D39 error on kds-vitalstatus, got: ${specDiag}`,
    );

    const lastOpt = page.locator("#example option").last();
    assertEquals(await lastOpt.getAttribute("value"), "blood-pressure");
    const lastOptLabel = (await lastOpt.textContent()) ?? "";
    assert(
      lastOptLabel.includes("unidirectional") && lastOptLabel.includes("openEHR → FHIR"),
      `expected unidirectional label on blood-pressure option, got: ${lastOptLabel}`,
    );

    // 2. Run blood-pressure (unidirectional tofhir Bundle), then switch back to kds-vitalstatus openfhir-compat
    let seq = await currentSeq();
    await page.selectOption("#example", "blood-pressure");
    await waitNextRun(seq);
    assertEquals(await page.locator("#direction option").count(), 1);
    const bpOut = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(bpOut.resourceType, "Bundle");
    assert((bpOut.entry ?? []).length > 0, "blood-pressure produced empty Bundle");

    seq = await currentSeq();
    await page.selectOption("#example", "kds-vitalstatus");
    await waitNextRun(seq);

    seq = await currentSeq();
    await page.selectOption("#profile", "openfhir-compat");
    await waitNextRun(seq);
    const compatOut = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(compatOut._type, "COMPOSITION");
    assertEquals(await page.locator("#flat-wrap").isVisible(), true);
    const flatText = (await page.locator("#output-flat").textContent()) ?? "";
    assert(flatText.includes("|"), "FLAT pane should contain flat keys");

    // Toggle direction to tofhir and back to toopenehr
    seq = await currentSeq();
    await page.selectOption("#direction", "tofhir");
    await waitNextRun(seq);
    const tofhirOut = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(tofhirOut.resourceType, "Bundle");
    assertEquals(await page.locator("#flat-wrap").isHidden(), true);

    seq = await currentSeq();
    await page.selectOption("#direction", "toopenehr");
    await waitNextRun(seq);
    assertEquals(await page.locator("#flat-wrap").isVisible(), true);

    // 3. Edit input JSON and click Run
    const origInput = await page.locator("#input-json").inputValue();
    assert(origInput.includes('"code": "T"'));
    seq = await currentSeq();
    await page.locator("#input-json").fill(origInput.replace('"code": "T"', '"code": "L"'));
    await page.click("#run");
    await waitNextRun(seq);
    const editedOutText = (await page.locator("#output-json").textContent()) ?? "";
    assert(editedOutText.includes('"code_string": "L"'), `edited code missing: ${editedOutText}`);

    // Restore original input
    seq = await currentSeq();
    await page.locator("#input-json").fill(origInput);
    await page.click("#run");
    await waitNextRun(seq);

    // 4. #68 demo controls: WebTemplate JSON, FLAT root options, Async terminology hook
    seq = await currentSeq();
    await page.selectOption("#template-mode", "webTemplate");
    await waitNextRun(seq);
    const stWt = (await page.locator("#status").textContent()) ?? "";
    assert(stWt.includes("template webTemplate"), stWt);
    const wtOut = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(wtOut._type, "COMPOSITION");

    seq = await currentSeq();
    await page.selectOption("#flat-mode", "template-root");
    await waitNextRun(seq);
    const flatTpl = (await page.locator("#output-flat").textContent()) ?? "";
    assert(flatTpl.includes("kds_vitalstatus/"), `expected template root key, got: ${flatTpl}`);

    seq = await currentSeq();
    await page.selectOption("#flat-mode", "archetype-root");
    await waitNextRun(seq);
    const flatArch = (await page.locator("#output-flat").textContent()) ?? "";
    assert(
      flatArch.includes("report/") && !flatArch.includes("kds_vitalstatus/"),
      `expected archetype root key, got: ${flatArch}`,
    );

    // Under spec mode, enabling Async terminology hook resolves D39 bare status code cleanly
    seq = await currentSeq();
    await page.selectOption("#profile", "spec");
    await waitNextRun(seq);
    assert(
      ((await page.locator("#diagnostics").textContent()) ?? "").includes(
        "fc-datatype-missing-hint",
      ),
    );

    seq = await currentSeq();
    await page.check("#term-hook");
    await waitNextRun(seq);
    const hookOutText = (await page.locator("#output-json").textContent()) ?? "";
    const hookDiagText = (await page.locator("#diagnostics").textContent()) ?? "";
    assert(
      hookOutText.includes("http://hl7.org/fhir/observation-status"),
      `expected async resolved terminology system, got: ${hookOutText}`,
    );
    assert(
      !hookDiagText.includes("fc-datatype-missing-hint"),
      `expected D39 resolved with hook: ${hookDiagText}`,
    );
    seq = await currentSeq();
    await page.uncheck("#term-hook");
    await waitNextRun(seq);

    // 5. View mapping native modal dialog: open, inspect YAML, switch file, copy, close, Escape
    await page.click("#view-mapping");
    await page.waitForSelector("#mapping-dialog[open]");
    const firstYaml = (await page.locator("#mapping-content").textContent()) ?? "";
    assert(firstYaml.includes("grammar:"), `expected YAML grammar header, got: ${firstYaml}`);
    const optionCount = await page.locator("#mapping-file option").count();
    assert(optionCount > 1, `expected multiple mapping files, got ${optionCount}`);
    const secondFile = await page.locator("#mapping-file option").nth(1).getAttribute("value");
    assert(secondFile);
    await page.selectOption("#mapping-file", secondFile);
    const secondYaml = (await page.locator("#mapping-content").textContent()) ?? "";
    assert(secondYaml !== firstYaml && secondYaml.includes("grammar:"));

    await page.click("#copy-mapping");
    assertEquals(await page.locator("#copy-mapping").isEnabled(), true);
    await page.waitForFunction(() => {
      const st = document.getElementById("copy-status")?.textContent ?? "";
      return st.includes("Copied");
    });

    await page.click("#close-mapping");
    await page.waitForFunction(() =>
      !document.getElementById("mapping-dialog")?.hasAttribute("open")
    );

    await page.click("#view-mapping");
    await page.waitForSelector("#mapping-dialog[open]");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() =>
      !document.getElementById("mapping-dialog")?.hasAttribute("open")
    );

    // 5b. Genomics example & new feature tabs (#72, #73, #74, #75, #76)
    seq = await currentSeq();
    await page.selectOption("#example", "se-genomics-report");
    await waitNextRun(seq);
    seq = await currentSeq();
    await page.selectOption("#profile", "openfhir-compat");
    await waitNextRun(seq);
    const genOut = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(genOut.resourceType, "Bundle");
    const genTypes = (genOut.entry ?? []).map((e: { resource?: { resourceType?: string } }) =>
      e.resource?.resourceType
    );
    assert(genTypes.includes("DiagnosticReport") && genTypes.includes("Observation"));

    // #74 Trace & Provenance + keyboard navigation
    await page.click("#tab-trace");
    await page.waitForSelector('#tab-trace[aria-selected="true"]');
    assertEquals(
      await page.locator("#panel-trace").evaluate((el) => el.hasAttribute("hidden")),
      false,
    );
    const traceRows = await page.locator("#trace-table-wrap tbody tr").count();
    assert(traceRows > 10, `expected trace rows > 10, got ${traceRows}`);
    await page.locator("#trace-table-wrap [data-trace-ptr]").first().click();
    const lookupText = (await page.locator("#trace-lookup-result").textContent()) ?? "";
    assert(
      lookupText.includes("rule(s) matched"),
      `expected provenance lookup hit, got: ${lookupText}`,
    );

    await page.locator("#tab-trace").focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector('#tab-coverage[aria-selected="true"]');

    // #75 Coverage, localized ontology labels, CodecRegistry
    const covKpis = (await page.locator("#coverage-kpis").textContent()) ?? "";
    assert(covKpis.includes("openEHR mapped") && covKpis.includes("FHIR mapped"), covKpis);
    await page.selectOption("#coverage-lang", "sv");
    const svText = (await page.locator("#coverage-openehr").textContent()) ?? "";
    assert(svText.includes("language: sv"), `expected Swedish language readout: ${svText}`);
    await page.click("#cov-codecs-details summary");
    const codecText = (await page.locator("#codec-result").textContent()) ?? "";
    assert(codecText.includes("Compatible pair"), `expected Compatible pair: ${codecText}`);
    await page.selectOption("#codec-fhir", "Identifier");
    assert(((await page.locator("#codec-result").textContent()) ?? "").includes("No direct codec"));

    // #73 FHIR Profile index & validation
    await page.click("#tab-profile");
    await page.waitForSelector('#tab-profile[aria-selected="true"]');
    const profSum = (await page.locator("#profile-summary").textContent()) ?? "";
    assert(profSum.includes("DiagnosticReport"), profSum);
    const profRes = (await page.locator("#profile-results").textContent()) ?? "";
    assert(profRes.includes("fc-profile-missing-required"), profRes);

    // #76 Round-trip diff
    await page.click("#run-roundtrip");
    await page.waitForFunction(
      () =>
        document.getElementById("tab-roundtrip")?.getAttribute("aria-selected") === "true" &&
        document.querySelectorAll("#rt-summary .kpi-card").length >= 4,
      undefined,
      { timeout: 25_000 },
    );
    const rtSum = (await page.locator("#rt-summary").textContent()) ?? "";
    assert(rtSum.includes("F1"), rtSum);
    const rtDeltas = (await page.locator("#rt-deltas").textContent()) ?? "";
    assert(
      rtDeltas.includes("expected-unidirectional") || rtDeltas.includes("unexpected-loss"),
      rtDeltas,
    );

    // #72 Comment-preserving CST edit + scaffold preview + live recompile & reset
    await page.click("#view-mapping");
    await page.waitForSelector("#mapping-dialog[open]");
    await page.selectOption("#mapping-file", "se_genomic_report.yml");
    const origGenYaml = (await page.locator("#mapping-content").textContent()) ?? "";
    const firstComment = origGenYaml.split("\n").find((l) => l.trimStart().startsWith("#")) ?? "";
    assert(firstComment.length > 1, "expected YAML comments in se_genomic_report.yml");

    seq = await currentSeq();
    await page.selectOption("#edit-rule-direction", "openehr->fhir");
    await page.click("#apply-rule-direction");
    await page.waitForFunction(
      () =>
        (document.getElementById("edit-status")?.textContent ?? "").includes("comments preserved"),
      undefined,
      { timeout: 15_000 },
    );
    await waitNextRun(seq);
    const editedGenYaml = (await page.locator("#mapping-content").textContent()) ?? "";
    assert(editedGenYaml.includes("unidirectional: openehr->fhir"), editedGenYaml);
    assert(editedGenYaml.includes(firstComment), `lost comment line: ${firstComment}`);

    await page.click("#scaffold-mapping-btn");
    assert(
      ((await page.locator("#mapping-content").textContent()) ?? "").includes(
        "grammar: FHIRConnect/v1.0.0",
      ),
    );

    seq = await currentSeq();
    await page.click("#reset-mapping-edits");
    await waitNextRun(seq);
    await page.waitForFunction(() =>
      document.getElementById("reset-mapping-edits")?.hasAttribute("hidden")
    );
    await page.click("#close-mapping");
    await page.waitForFunction(() =>
      !document.getElementById("mapping-dialog")?.hasAttribute("open")
    );

    // 5c. Switch to se-genomics-request (T2, defaults to toopenehr) and toggle #lexical-precision (D150)
    seq = await currentSeq();
    await page.selectOption("#example", "se-genomics-request");
    await waitNextRun(seq);
    const t2Out = JSON.parse((await page.locator("#output-json").textContent()) ?? "{}");
    assertEquals(t2Out._type, "COMPOSITION");
    seq = await currentSeq();
    await page.check("#lexical-precision");
    await waitNextRun(seq);
    seq = await currentSeq();
    await page.uncheck("#lexical-precision");
    await waitNextRun(seq);

    // Switch back to se-genomics-report & open Trace tab for responsive width verification
    seq = await currentSeq();
    await page.selectOption("#example", "se-genomics-report");
    await waitNextRun(seq);
    await page.click("#tab-trace");

    // 6. Responsive layout checks at 320x700 and 1280x800 (no overlap or horizontal overflow)
    for (const vp of [{ width: 320, height: 700 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(vp);
      const layoutReport = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - globalThis.innerWidth;
        const els = [
          ...document.querySelectorAll(
            ".controls select, .controls button, .controls input, .controls a.info-btn, .controls label.check-field",
          ),
        ].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const overlaps: string[] = [];
        for (let i = 0; i < els.length; i++) {
          for (let j = i + 1; j < els.length; j++) {
            const aEl = els[i]!;
            const bEl = els[j]!;
            if (aEl.contains(bEl) || bEl.contains(aEl)) continue;
            const a = aEl.getBoundingClientRect();
            const b = bEl.getBoundingClientRect();
            const sep = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 ||
              a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
            if (!sep) {
              overlaps.push(
                `${aEl.id || aEl.className} overlaps ${bEl.id || bEl.className}`,
              );
            }
          }
        }
        return { overflow, overlaps };
      });
      assert(
        layoutReport.overflow <= 1,
        `horizontal overflow at ${vp.width}px: ${layoutReport.overflow}px`,
      );
      assertEquals(
        layoutReport.overlaps,
        [],
        `control overlaps at ${vp.width}px: ${JSON.stringify(layoutReport.overlaps)}`,
      );
    }

    // 7. (i) button -> profiles.html -> divergences.html, plus docs.html
    await page.click(".info-btn");
    await page.waitForURL("**/profiles.html");
    assert(((await page.locator("h1").textContent()) ?? "").includes("Engine profiles"));
    await page.click('a[href="./divergences.html"]');
    await page.waitForURL("**/divergences.html");
    const divRows = await page.locator("table.doc-table tbody tr").count();
    assert(divRows > 50, `expected >50 divergence rows, got ${divRows}`);

    await page.goto(`${baseUrl}/docs.html`, { waitUntil: "domcontentloaded" });
    assert(((await page.locator("h1").textContent()) ?? "").includes("Documentation"));
    assertEquals(await page.locator('a[href="./profiles.html"]').count() > 0, true);
    assertEquals(await page.locator('a[href="./divergences.html"]').count() > 0, true);

    assertEquals(errors, [], `unexpected browser errors: ${errors.join(" | ")}`);
  } finally {
    await browser.close();
    await server.shutdown();
  }
});
