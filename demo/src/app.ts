/**
 * Static browser demo for fhirconnect-ts. No framework.
 */
import {
  type DemoDirection,
  type DemoExampleMeta,
  type DemoFlatOption,
  type DemoMappingFile,
  type DemoProfile,
  type DemoRunResult,
  type DemoTemplateMode,
  ensureEngine,
  loadInput,
  loadManifest,
  type PreparedDemoExample,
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
const preparedCache = new Map<string, PreparedDemoExample>();
let activeMappingFiles: DemoMappingFile[] = [];
let runSeq = 0;
let lastCopyMsg = "";
let copyResetTimer: ReturnType<typeof setTimeout> | undefined;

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

function selectedTemplateMode(): DemoTemplateMode {
  return $<HTMLSelectElement>("template-mode").value as DemoTemplateMode;
}

function selectedFlatMode(): DemoFlatOption {
  return $<HTMLSelectElement>("flat-mode").value as DemoFlatOption;
}

function useTerminologyHook(): boolean {
  return $<HTMLInputElement>("term-hook").checked;
}

function setStatus(msg: string, kind: "ok" | "err" | "busy" = "ok", seq?: number) {
  const el = $("status");
  el.textContent = msg;
  el.dataset.kind = kind;
  if (seq !== undefined) el.dataset.seq = String(seq);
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

async function getPrepared(
  ex: DemoExampleMeta,
  templateMode: DemoTemplateMode,
): Promise<PreparedDemoExample> {
  const key = `${ex.id}:${templateMode}`;
  let prepared = preparedCache.get(key);
  if (!prepared) {
    prepared = await prepareExample(ex, { templateMode });
    preparedCache.set(key, prepared);
  }
  return prepared;
}

async function loadFixtureIntoInput(seq: number): Promise<boolean> {
  const ex = selectedExample();
  const direction = selectedDirection();
  const inputBox = $<HTMLTextAreaElement>("input-json");
  try {
    const input = await loadInput(ex, direction);
    if (seq !== runSeq) return false;
    inputBox.value = JSON.stringify(input, null, 2);
    $("input-meta").textContent = `${
      ex.inputKind?.[direction] ?? "json"
    } · ${ex.id}/input-${direction}.json`;
    return true;
  } catch (e) {
    if (seq !== runSeq) return false;
    inputBox.value = "";
    $("input-meta").textContent = e instanceof Error ? e.message : String(e);
    return false;
  }
}

async function runWithSeq(seq: number) {
  setStatus("Running…", "busy");
  try {
    const ex = selectedExample();
    const direction = selectedDirection();
    const profile = selectedProfile();
    const templateMode = selectedTemplateMode();
    const flatMode = selectedFlatMode();
    const termHook = useTerminologyHook();

    let prepared = preparedCache.get(`${ex.id}:${templateMode}`);
    if (!prepared) {
      setStatus("Compiling mappings…", "busy");
      prepared = await getPrepared(ex, templateMode);
      if (seq !== runSeq) return;
    }
    activeMappingFiles = prepared.mappingFiles;

    const rawText = $<HTMLTextAreaElement>("input-json").value;
    let input: unknown;
    try {
      input = JSON.parse(rawText.replace(/^\s*\/\/.*$/gm, ""));
    } catch (e) {
      const msg = `Invalid input JSON: ${e instanceof Error ? e.message : String(e)}`;
      setStatus(msg, "err", seq);
      showJson($("output-json"), { error: msg });
      $("flat-wrap").hidden = true;
      $("output-flat").textContent = "";
      $("diagnostics").textContent = msg;
      $("narratives").textContent = "";
      return;
    }

    const result = await runExample(ex, direction, profile, prepared, input, {
      flatMode,
      useTerminologyHook: termHook,
    });
    if (seq !== runSeq) return;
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
      } ms · ${errors} error(s), ${warnings} warning(s) · profile ${profile} · template ${templateMode}`,
      errors ? "err" : "ok",
      seq,
    );
  } catch (e) {
    if (seq !== runSeq) return;
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(msg, "err", seq);
    showJson($("output-json"), { error: msg });
    $("flat-wrap").hidden = true;
    $("output-flat").textContent = "";
    $("diagnostics").textContent = msg;
    $("narratives").textContent = "";
  }
}

async function onExampleChange() {
  const seq = ++runSeq;
  const ex = selectedExample();
  $("example-desc").textContent = ex.description;
  fillDirections(ex);
  const loaded = await loadFixtureIntoInput(seq);
  if (seq !== runSeq) return;
  if (loaded) await runWithSeq(seq);
}

async function onDirectionChange() {
  const seq = ++runSeq;
  const loaded = await loadFixtureIntoInput(seq);
  if (seq !== runSeq) return;
  if (loaded) await runWithSeq(seq);
}

function onRun() {
  const seq = ++runSeq;
  return runWithSeq(seq);
}

function showMappingFile(name: string) {
  const file = activeMappingFiles.find((f) => f.name === name) ?? activeMappingFiles[0];
  $("mapping-content").textContent = file ? file.content : "";
}

async function openMappingViewer() {
  const ex = selectedExample();
  const templateMode = selectedTemplateMode();
  if (!activeMappingFiles.length) {
    const prepared = await getPrepared(ex, templateMode);
    activeMappingFiles = prepared.mappingFiles;
  } else {
    const prepared = preparedCache.get(`${ex.id}:${templateMode}`);
    if (prepared) activeMappingFiles = prepared.mappingFiles;
  }
  const sel = $<HTMLSelectElement>("mapping-file");
  sel.innerHTML = "";
  for (const f of activeMappingFiles) {
    const opt = document.createElement("option");
    opt.value = f.name;
    opt.textContent = f.name;
    sel.appendChild(opt);
  }
  $("mapping-dialog-title").textContent = `Mapping files · ${ex.title}`;
  showMappingFile(sel.value);
  $("copy-status").textContent = "";
  const dialog = $<HTMLDialogElement>("mapping-dialog");
  if (!dialog.open) dialog.showModal();
}

function legacyCopy(text: string): boolean {
  const prevFocus = document.activeElement as HTMLElement | null;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    prevFocus?.focus({ preventScroll: true });
  }
}

async function copyCurrentMapping() {
  const text = $("mapping-content").textContent ?? "";
  const copyBtn = $<HTMLButtonElement>("copy-mapping");
  const statusEl = $("copy-status");
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    } else {
      copied = legacyCopy(text);
    }
  } catch {
    copied = legacyCopy(text);
  }
  let msg = copied ? "Copied mapping YAML to clipboard" : "Copy failed";
  if (msg === lastCopyMsg) msg += "\u00A0";
  lastCopyMsg = msg;
  statusEl.textContent = msg;
  if (!copied) return;
  copyBtn.textContent = "Copied";
  if (copyResetTimer !== undefined) clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    copyBtn.textContent = "Copy";
    copyResetTimer = undefined;
  }, 1500);
}

function setupMappingDialog() {
  const dialog = $<HTMLDialogElement>("mapping-dialog");
  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
  });
  $("view-mapping").addEventListener("click", () => void openMappingViewer());
  $("close-mapping").addEventListener("click", () => dialog.close());
  $<HTMLSelectElement>("mapping-file").addEventListener("change", (e) => {
    showMappingFile((e.target as HTMLSelectElement).value);
  });
  $("copy-mapping").addEventListener("click", () => void copyCurrentMapping());
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = outside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }
}

async function main() {
  setStatus("Loading engine…", "busy");
  setupMappingDialog();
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
  $<HTMLSelectElement>("direction").addEventListener("change", () => void onDirectionChange());
  $<HTMLSelectElement>("profile").addEventListener("change", () => void onRun());
  $<HTMLSelectElement>("template-mode").addEventListener("change", () => void onRun());
  $<HTMLSelectElement>("flat-mode").addEventListener("change", () => void onRun());
  $<HTMLInputElement>("term-hook").addEventListener("change", () => void onRun());
  $("run").addEventListener("click", () => void onRun());
  await onExampleChange();
}

void main();
