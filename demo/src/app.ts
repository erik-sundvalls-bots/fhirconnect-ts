/**
 * Static browser demo for fhirconnect-ts. No framework.
 */
import {
  type DemoDirection,
  type DemoExampleMeta,
  type DemoProfile,
  type DemoRunResult,
  ensureEngine,
  loadInput,
  loadManifest,
  prepareExample,
  runExample,
} from "./engine.ts";
import { collectNarratives, sanitizeNarrativeDiv } from "./sanitize.ts";

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

let examples: DemoExampleMeta[] = [];
const preparedCache = new Map<string, Awaited<ReturnType<typeof prepareExample>>>();

function selectedExample(): DemoExampleMeta {
  const id = $<HTMLSelectElement>("example").value;
  const ex = examples.find((e) => e.id === id);
  if (!ex) throw new Error("no example selected");
  return ex;
}

function selectedDirection(): DemoDirection {
  return $<HTMLSelectElement>("direction").value as DemoDirection;
}

function selectedProfile(): DemoProfile {
  return $<HTMLSelectElement>("profile").value as DemoProfile;
}

function setStatus(msg: string, kind: "ok" | "err" | "busy" = "ok") {
  const el = $("status");
  el.textContent = msg;
  el.dataset.kind = kind;
}

function fillDirections(ex: DemoExampleMeta) {
  const sel = $<HTMLSelectElement>("direction");
  sel.innerHTML = "";
  for (const d of ex.directions) {
    const opt = document.createElement("option");
    opt.value = d;
    // Short, symmetric labels so the select never clips its text (function name in the tooltip).
    opt.textContent = d === "tofhir" ? "openEHR → FHIR" : "FHIR → openEHR";
    opt.title = d === "tofhir" ? "toFhir" : "toOpenEhr";
    sel.appendChild(opt);
  }
  sel.value = ex.directions.includes(ex.defaultDirection) ? ex.defaultDirection : ex.directions[0]!;
}

function showJson(target: HTMLElement, value: unknown) {
  target.textContent = value === undefined ? "" : JSON.stringify(value, null, 2);
}

function showDiagnostics(
  target: HTMLElement,
  diags: DemoRunResult["diagnostics"],
) {
  target.innerHTML = "";
  if (!diags.length) {
    target.textContent = "None.";
    return;
  }
  const table = document.createElement("table");
  table.className = "diags";
  table.innerHTML = "<thead><tr><th>sev</th><th>code</th><th>message</th></tr></thead>";
  const body = document.createElement("tbody");
  for (const d of diags) {
    const tr = document.createElement("tr");
    tr.dataset.sev = d.severity;
    tr.innerHTML = `<td>${escapeHtml(d.severity)}</td><td><code>${
      escapeHtml(d.code)
    }</code></td><td>${escapeHtml(d.message)}</td>`;
    body.appendChild(tr);
  }
  table.appendChild(body);
  target.appendChild(table);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function showNarratives(container: HTMLElement, output: unknown) {
  container.innerHTML = "";
  const items = collectNarratives(output);
  if (!items.length) {
    container.textContent = "No text.div in this output.";
    return;
  }
  for (const item of items) {
    const block = document.createElement("section");
    block.className = "narrative";
    const h = document.createElement("h3");
    h.textContent = item.path;
    const frame = document.createElement("div");
    frame.className = "narrative-body";
    frame.innerHTML = sanitizeNarrativeDiv(item.div);
    block.appendChild(h);
    block.appendChild(frame);
    container.appendChild(block);
  }
}

async function onExampleChange() {
  const ex = selectedExample();
  $("example-desc").textContent = ex.description;
  fillDirections(ex);
  await previewInput();
}

async function previewInput() {
  const ex = selectedExample();
  const direction = selectedDirection();
  try {
    const input = await loadInput(ex, direction);
    showJson($("input-json"), input);
    $("input-meta").textContent = `${
      ex.inputKind?.[direction] ?? "json"
    } · ${ex.id}/input-${direction}.json`;
  } catch (e) {
    showJson($("input-json"), null);
    $("input-meta").textContent = e instanceof Error ? e.message : String(e);
  }
}

async function onRun() {
  const btn = $<HTMLButtonElement>("run");
  btn.disabled = true;
  setStatus("Running…", "busy");
  try {
    const ex = selectedExample();
    const direction = selectedDirection();
    const profile = selectedProfile();
    let prepared = preparedCache.get(ex.id);
    if (!prepared) {
      setStatus("Compiling mappings…", "busy");
      prepared = await prepareExample(ex);
      preparedCache.set(ex.id, prepared);
    }
    const input = await loadInput(ex, direction);
    showJson($("input-json"), input);
    const result = await runExample(ex, direction, profile, prepared, input);
    showJson($("output-json"), result.output);
    const flatPane = $("output-flat");
    const flatWrap = $("flat-wrap");
    if (result.flat) {
      flatWrap.hidden = false;
      showJson(flatPane, result.flat);
    } else {
      flatWrap.hidden = true;
      flatPane.textContent = "";
    }
    showDiagnostics($("diagnostics"), result.diagnostics);
    showNarratives($("narratives"), result.output);
    const errors = result.diagnostics.filter((d) => d.severity === "error").length;
    const warnings = result.diagnostics.filter((d) => d.severity === "warning").length;
    setStatus(
      `Done in ${
        result.ms.toFixed(1)
      } ms · ${errors} error(s), ${warnings} warning(s) · profile ${profile}`,
      errors ? "err" : "ok",
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(msg, "err");
    showJson($("output-json"), { error: msg });
    $("diagnostics").textContent = msg;
    $("narratives").textContent = "";
  } finally {
    btn.disabled = false;
  }
}

async function main() {
  setStatus("Loading engine…", "busy");
  await ensureEngine();
  const manifest = await loadManifest();
  examples = manifest.examples;
  const sel = $<HTMLSelectElement>("example");
  sel.innerHTML = "";
  for (const ex of examples) {
    const opt = document.createElement("option");
    opt.value = ex.id;
    opt.textContent = ex.title;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => void onExampleChange());
  $<HTMLSelectElement>("direction").addEventListener("change", () => void previewInput());
  $("run").addEventListener("click", () => void onRun());
  await onExampleChange();
  setStatus("Ready. Pick an example and Run.", "ok");
}

void main();
