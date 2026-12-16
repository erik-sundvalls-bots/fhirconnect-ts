/**
 * Static browser demo for fhirconnect-ts. No framework.
 */
import {
  applyRuleDirectionEdit,
  computeDemoCoverage,
  defaultRegistry,
  type DemoDirection,
  type DemoExampleMeta,
  type DemoFlatOption,
  type DemoMappingFile,
  type DemoProfile,
  type DemoRunResult,
  type DemoTemplateMode,
  type DirectionFilter,
  ensureEngine,
  type FhirProfileIndex,
  indexStructureDefinition,
  listEditableRules,
  loadInput,
  loadManifest,
  type PreparedDemoExample,
  prepareExample,
  previewScaffoldYaml,
  recompileExample,
  type RoundTripReport,
  rulesForOutputPointer,
  type RuleTraceEntry,
  runDemoRoundTrip,
  runExample,
  validateDemoProfile,
} from "./engine.ts";
import { collectNarratives, sanitizeNarrativeDiv } from "./sanitize.ts";

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

let examples: DemoExampleMeta[] = [];
const basePreparedCache = new Map<string, PreparedDemoExample>();
const effectivePreparedCache = new Map<string, PreparedDemoExample>();
const mappingOverrides = new Map<string, Map<string, string>>();

let activePrepared: PreparedDemoExample | undefined;
let activeMappingFiles: DemoMappingFile[] = [];
let lastTrace: ReadonlyArray<RuleTraceEntry> = [];
let lastTraceEnabled = true;
let lastOutput: unknown;
let lastInput: unknown;
let lastDirection: DemoDirection = "tofhir";
let showingScaffold = false;
let runSeq = 0;
let lastCopyMsg = "";
let copyResetTimer: ReturnType<typeof setTimeout> | undefined;

const SAMPLE_CUSTOM_SD = {
  resourceType: "StructureDefinition",
  url: "https://example.org/fhir/StructureDefinition/custom-observation",
  name: "CustomObservation",
  kind: "resource",
  type: "Observation",
  derivation: "constraint",
  differential: {
    element: [
      { id: "Observation.status", path: "Observation.status", min: 1, max: "1", mustSupport: true },
      {
        id: "Observation.subject",
        path: "Observation.subject",
        min: 1,
        max: "1",
        mustSupport: true,
      },
      { id: "Observation.note", path: "Observation.note", min: 0, max: "0" },
    ],
  },
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(
    /"/g,
    "&quot;",
  );
}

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

function useTraceOption(): boolean {
  return $<HTMLInputElement>("trace-opt").checked;
}

function useLexicalPrecision(): boolean {
  return $<HTMLInputElement>("lexical-precision").checked;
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

/* ---------- Tabs (Modern Web Guidance) ---------- */

function activateTab(tabId: string, moveFocus: boolean) {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  for (const tab of tabs) {
    const selected = tab.id === tabId;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.tabIndex = selected ? 0 : -1;
    tab.toggleAttribute("focusgroupstart", selected);
    if (selected) {
      try {
        tab.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          container: "nearest",
        } as ScrollIntoViewOptions);
      } catch {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      if (moveFocus) tab.focus();
    }
  }
  for (const panel of panels) {
    const active = panel.getAttribute("aria-labelledby") === tabId;
    if (active) panel.removeAttribute("hidden");
    else panel.setAttribute("hidden", "until-found");
  }
}

function setupTabs() {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  const tablist = document.querySelector<HTMLElement>('[role="tablist"]');
  if (!tablist) return;

  for (const tab of tabs) {
    tab.addEventListener("click", () => activateTab(tab.id, false));
  }

  tablist.addEventListener("keydown", (e) => {
    const cur = document.activeElement;
    const idx = tabs.findIndex((t) => t === cur);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      activateTab(tabs[nextIdx]!.id, true);
    }
  });

  for (const panel of panels) {
    panel.addEventListener("beforematch", () => {
      const tid = panel.getAttribute("aria-labelledby");
      if (tid) activateTab(tid, false);
    });
  }
}

/* ---------- Responsive table helper ---------- */

function buildTable(
  caption: string,
  captionId: string,
  headers: string[],
  rows: { rowHeader?: string; attrs?: Record<string, string>; cells: string[] }[],
  className = "data-table",
): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "table-wrapper stack-mobile";
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-labelledby", captionId);

  const table = document.createElement("table");
  table.className = className;
  headers.forEach((h, idx) => {
    if (idx > 0) table.style.setProperty(`--label-${idx + 1}`, JSON.stringify(h));
  });

  const cap = document.createElement("caption");
  cap.id = captionId;
  cap.textContent = caption;
  table.appendChild(cap);

  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  for (const h of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = h;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const r of rows) {
    const tr = document.createElement("tr");
    if (r.attrs) {
      for (const [k, v] of Object.entries(r.attrs)) tr.setAttribute(k, v);
    }
    r.cells.forEach((html, idx) => {
      if (idx === 0 && r.rowHeader !== undefined) {
        const th = document.createElement("th");
        th.scope = "row";
        th.innerHTML = html;
        tr.appendChild(th);
      } else {
        const td = document.createElement("td");
        td.innerHTML = html;
        tr.appendChild(td);
      }
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

/* ---------- Diagnostics & Narratives ---------- */

function showDiagnostics(
  target: HTMLElement,
  diags: DemoRunResult["diagnostics"],
  compileDiags: DemoRunResult["compileDiagnostics"] = [],
) {
  target.innerHTML = "";
  const compWrap = $("compile-diagnostics");
  if (compileDiags.length) {
    compWrap.hidden = false;
    compWrap.innerHTML = `<strong>Compile notes (${compileDiags.length}):</strong> ` +
      compileDiags.slice(0, 4).map((d) =>
        `<code>${escapeHtml(d.code)}</code> ${escapeHtml(d.message)}`
      )
        .join(" · ");
  } else {
    compWrap.hidden = true;
    compWrap.textContent = "";
  }

  $("badge-diagnostics").textContent = String(diags.length);
  if (!diags.length) {
    target.textContent = "None.";
    return;
  }
  const tbl = buildTable(
    `${diags.length} runtime diagnostic(s)`,
    "diag-table-cap",
    ["Severity", "Code", "Message", "Mapping / Path"],
    diags.map((d) => ({
      rowHeader: d.severity,
      attrs: { "data-sev": d.severity },
      cells: [
        escapeHtml(d.severity),
        `<code>${escapeHtml(d.code)}</code>`,
        escapeHtml(d.message),
        escapeHtml([d.mapping, d.dataPath, d.divergence].filter(Boolean).join(" · ") || "—"),
      ],
    })),
    "data-table diags",
  );
  target.appendChild(tbl);
}

function showNarratives(container: HTMLElement, output: unknown) {
  container.innerHTML = "";
  const items = collectNarratives(output);
  $("badge-narratives").textContent = String(items.length);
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

/* ---------- Trace & Provenance (#74) ---------- */

const OUTCOME_PRIORITY: Record<RuleTraceEntry["outcome"], number> = {
  applied: 0,
  error: 1,
  "skipped-condition": 2,
  "skipped-empty": 3,
  "skipped-direction": 4,
};

function outcomeTone(outcome: RuleTraceEntry["outcome"]): string {
  switch (outcome) {
    case "applied":
      return "ok";
    case "error":
      return "err";
    case "skipped-condition":
      return "warn";
    default:
      return "muted";
  }
}

function renderTraceLookup(rawPtr: string) {
  const ptr = rawPtr.trim();
  const box = $("trace-lookup-result");
  if (!ptr) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  if (!lastTraceEnabled) {
    box.dataset.kind = "err";
    box.textContent = "Enable 'Rule trace (#74)' and re-run to inspect output pointer provenance.";
    return;
  }
  const matches = rulesForOutputPointer(lastTrace, ptr);
  if (!matches.length) {
    box.dataset.kind = "";
    box.innerHTML = `No traced rule recorded writing <code>${
      escapeHtml(ptr)
    }</code> (may be generated composition metadata or unmapped wrapper).`;
    return;
  }
  box.dataset.kind = "ok";
  const rowsHtml = matches.map((m) => {
    const fileName = m.origin.file.split("/").pop() ?? m.origin.file;
    return `<li>
      <code>${escapeHtml(m.ruleId)}</code>
      · origin <code>${escapeHtml(fileName)}</code> <code>${escapeHtml(m.origin.yamlPath)}</code>
      ${m.codec ? `· codec <span class="chip">${escapeHtml(m.codec)}</span>` : ""}
      ${
      m.readPaths.length
        ? `· read <code>${escapeHtml(m.readPaths.slice(0, 3).join(", "))}</code>`
        : ""
    }
      <button type="button" class="link-chip" data-open-yaml="${
      escapeHtml(fileName)
    }">Open YAML</button>
    </li>`;
  }).join("");
  box.innerHTML = `<div><strong>${matches.length} rule(s) matched</strong> for <code>${
    escapeHtml(ptr)
  }</code>:</div><ul>${rowsHtml}</ul>`;
  for (const btn of box.querySelectorAll<HTMLButtonElement>("[data-open-yaml]")) {
    btn.addEventListener("click", () => {
      const f = btn.dataset.openYaml;
      void openMappingViewer(f);
    });
  }
}

function renderTrace(trace: ReadonlyArray<RuleTraceEntry> | undefined, enabled: boolean) {
  lastTrace = trace ?? [];
  lastTraceEnabled = enabled;
  const wrap = $("trace-table-wrap");
  wrap.innerHTML = "";
  if (!enabled) {
    $("badge-trace").textContent = "off";
    wrap.textContent = "Rule trace is disabled. Check 'Rule trace (#74)' and click Run.";
    $("trace-lookup-result").hidden = true;
    return;
  }
  const appliedCount = lastTrace.filter((t) => t.outcome === "applied").length;
  $("badge-trace").textContent = `${appliedCount}/${lastTrace.length}`;
  if (!lastTrace.length) {
    wrap.textContent = "No trace entries captured for this run.";
    return;
  }

  const filterVal = $<HTMLSelectElement>("trace-filter").value;
  const filtered = lastTrace
    .filter((t) => filterVal === "all" || t.outcome === filterVal)
    .slice()
    .sort((a, b) => OUTCOME_PRIORITY[a.outcome] - OUTCOME_PRIORITY[b.outcome]);

  if (!filtered.length) {
    wrap.textContent = `No rules match outcome "${filterVal}".`;
    return;
  }

  const tbl = buildTable(
    `${appliedCount} applied of ${lastTrace.length} rules (showing ${filtered.length})`,
    "trace-table-cap",
    ["Rule", "Outcome", "Origin", "Codec / Conditions", "Written pointers"],
    filtered.slice(0, 150).map((t) => {
      const fileName = t.origin.file.split("/").pop() ?? t.origin.file;
      const verdicts = (t.conditionVerdicts ?? [])
        .map((v) =>
          `<span class="pill" data-tone="${v.passed ? "ok" : "warn"}">${escapeHtml(v.side)}:${
            escapeHtml(v.operator ?? "match")
          }=${v.passed ? "pass" : "fail"}</span>`
        )
        .join(" ");
      const codecHtml = [
        t.codec ? `<span class="chip">${escapeHtml(t.codec)}</span>` : "",
        verdicts,
      ].filter(Boolean).join(" ") || "—";
      const ptrBtns = t.writtenPointers.slice(0, 5).map((p) =>
        `<button type="button" class="link-chip" data-trace-ptr="${escapeHtml(p)}">${
          escapeHtml(p)
        }</button>`
      ).join(" ");
      const extraPtrs = t.writtenPointers.length > 5
        ? ` <span class="hint">+${t.writtenPointers.length - 5} more</span>`
        : "";
      return {
        rowHeader: t.ruleId,
        cells: [
          `<code>${escapeHtml(t.ruleId)}</code>`,
          `<span class="pill" data-tone="${outcomeTone(t.outcome)}">${
            escapeHtml(t.outcome)
          }</span>`,
          `<button type="button" class="link-chip" data-open-yaml="${escapeHtml(fileName)}">${
            escapeHtml(fileName)
          }</button> <code>${escapeHtml(t.origin.yamlPath)}</code>`,
          codecHtml,
          ptrBtns ? `<div class="chips">${ptrBtns}${extraPtrs}</div>` : "—",
        ],
      };
    }),
  );
  wrap.appendChild(tbl);
  for (const btn of wrap.querySelectorAll<HTMLButtonElement>("[data-trace-ptr]")) {
    btn.addEventListener("click", () => {
      const p = btn.dataset.tracePtr ?? "";
      $<HTMLInputElement>("trace-pointer").value = p;
      renderTraceLookup(p);
    });
  }
  for (const btn of wrap.querySelectorAll<HTMLButtonElement>("[data-open-yaml]")) {
    btn.addEventListener("click", () => {
      void openMappingViewer(btn.dataset.openYaml);
    });
  }
  const existingPtr = $<HTMLInputElement>("trace-pointer").value;
  if (existingPtr.trim()) renderTraceLookup(existingPtr);
}

/* ---------- Coverage & Labels + Codecs (#75) ---------- */

function collectTemplateLanguages(prepared: PreparedDemoExample): string[] {
  const langs = new Set<string>();
  for (const n of prepared.template.nodes.values()) {
    if (n.labels) {
      for (const k of Object.keys(n.labels)) langs.add(k);
    }
  }
  const sorted = [...langs].sort((a, b) => a.localeCompare(b));
  return sorted.length ? sorted : ["default"];
}

function updateCoverageLanguageOptions(prepared: PreparedDemoExample) {
  const sel = $<HTMLSelectElement>("coverage-lang");
  const prev = sel.value;
  const langs = collectTemplateLanguages(prepared);
  sel.innerHTML = "";
  for (const lang of langs) {
    const opt = document.createElement("option");
    opt.value = lang;
    opt.textContent = lang === "default" ? "(template default)" : lang;
    sel.appendChild(opt);
  }
  if (prev && langs.includes(prev)) sel.value = prev;
  else if (langs.includes("en")) sel.value = "en";
  else sel.value = langs[0]!;
}

function kpiCard(label: string, value: string, sub = ""): HTMLDivElement {
  const card = document.createElement("div");
  card.className = "kpi-card";
  card.innerHTML = `<span class="kpi-label">${escapeHtml(label)}</span>` +
    `<span class="kpi-value">${escapeHtml(value)}</span>` +
    (sub ? `<span class="kpi-sub">${escapeHtml(sub)}</span>` : "");
  return card;
}

function renderCoverage(prepared: PreparedDemoExample, activeProfile?: FhirProfileIndex) {
  const cov = computeDemoCoverage(prepared, activeProfile);
  const oe = cov.openehr;
  $("badge-coverage").textContent = `${oe.mappedCount}/${oe.totalNodes}`;
  $("coverage-profile-note").textContent = cov.fhir
    ? `FHIR profile: ${cov.fhir.resourceType} (${cov.fhir.mappedCount}/${cov.fhir.totalNodes} nodes)`
    : "No FHIR StructureDefinition selected for this example.";

  const kpis = $("coverage-kpis");
  kpis.innerHTML = "";
  kpis.appendChild(
    kpiCard(
      "openEHR mapped",
      `${oe.mappedCount} / ${oe.totalNodes}`,
      `both:${oe.byDirection.both} · →FHIR:${oe.byDirection["openehr->fhir"]} · →openEHR:${
        oe.byDirection["fhir->openehr"]
      }`,
    ),
  );
  kpis.appendChild(
    kpiCard(
      "openEHR unmapped mandatory",
      String(oe.unmappedMandatory.length),
      oe.unmappedMandatory.length ? "unbroken required leaves" : "all required branches covered",
    ),
  );
  kpis.appendChild(
    kpiCard(
      "openEHR 0..0 prohibited",
      String(oe.prohibited.length),
      `${oe.mappedProhibited.length} mapped`,
    ),
  );
  if (cov.fhir) {
    kpis.appendChild(
      kpiCard(
        `FHIR mapped (${cov.fhir.resourceType})`,
        `${cov.fhir.mappedCount} / ${cov.fhir.totalNodes}`,
        `mand:${cov.fhir.unmappedMandatory.length} · MS:${cov.fhir.unmappedMustSupport.length}`,
      ),
    );
  }

  // openEHR localized nodes & coverage table
  const lang = $<HTMLSelectElement>("coverage-lang").value || "default";
  const oeDiv = $("coverage-openehr");
  oeDiv.innerHTML = "";
  if (oe.unmappedMandatory.length) {
    const call = document.createElement("div");
    call.className = "callout";
    call.dataset.kind = "err";
    call.innerHTML =
      `<strong>${oe.unmappedMandatory.length} unmapped mandatory openEHR node(s):</strong> ` +
      oe.unmappedMandatory.slice(0, 8).map((u) => `<code>${escapeHtml(u.path)}</code>`).join(", ") +
      (oe.unmappedMandatory.length > 8 ? ` (+${oe.unmappedMandatory.length - 8} more)` : "");
    oeDiv.appendChild(call);
  }

  const ruleHitsByPath = new Map<string, { direction?: string; count: number }>();
  for (const m of oe.mapped) {
    ruleHitsByPath.set(m.path, { direction: m.direction, count: m.ruleIds.length });
  }
  const mandatorySet = new Set(oe.unmappedMandatory.map((u) => u.path));
  const prioritizedNodes = [...prepared.template.nodes.values()].filter((n) =>
    ruleHitsByPath.has(n.path) || mandatorySet.has(n.path) || Boolean(n.label)
  );
  prioritizedNodes.sort((a, b) => {
    const aM = ruleHitsByPath.has(a.path) ? 0 : mandatorySet.has(a.path) ? 1 : 2;
    const bM = ruleHitsByPath.has(b.path) ? 0 : mandatorySet.has(b.path) ? 1 : 2;
    return aM !== bM ? aM - bM : a.path.localeCompare(b.path);
  });

  oeDiv.appendChild(
    buildTable(
      `Template ${oe.templateId} nodes (${prioritizedNodes.length} shown of ${oe.totalNodes}, language: ${lang})`,
      "cov-oe-cap",
      ["Path", `Label (${lang})`, "RM type", "Cardinality", "Coverage"],
      prioritizedNodes.slice(0, 120).map((n) => {
        const hit = ruleHitsByPath.get(n.path);
        const locLabel = lang === "default"
          ? (n.label ?? n.name ?? "—")
          : (n.labels?.[lang] ?? n.label ?? n.name ?? "—");
        const desc = n.description ? `<div class="hint">${escapeHtml(n.description)}</div>` : "";
        const covHtml = hit
          ? `<span class="pill" data-tone="ok">${
            escapeHtml(hit.direction ?? "mapped")
          } (${hit.count})</span>`
          : mandatorySet.has(n.path)
          ? `<span class="pill" data-tone="err">unmapped mandatory</span>`
          : `<span class="pill" data-tone="muted">unmapped</span>`;
        const maxStr = n.occurrences.max === null ? "*" : String(n.occurrences.max);
        return {
          rowHeader: n.path,
          cells: [
            `<code>${escapeHtml(n.path)}</code>`,
            `${escapeHtml(locLabel)}${desc}`,
            `<code>${escapeHtml(n.rmType)}</code>`,
            `<code>${n.occurrences.min}..${maxStr}</code>`,
            covHtml,
          ],
        };
      }),
    ),
  );

  // FHIR profile coverage
  const fhirDiv = $("coverage-fhir");
  fhirDiv.innerHTML = "";
  if (!cov.fhir) {
    fhirDiv.textContent =
      "No StructureDefinition selected. Choose a profile in the FHIR Profile tab (or load an example with bundled profiles).";
  } else {
    const f = cov.fhir;
    if (f.unmappedMandatory.length || f.unmappedMustSupport.length || f.mappedProhibited.length) {
      const warnBox = document.createElement("div");
      warnBox.className = "callout";
      warnBox.dataset.kind = f.unmappedMandatory.length ? "err" : "";
      const parts: string[] = [];
      if (f.unmappedMandatory.length) {
        parts.push(
          `<strong>Unmapped mandatory (${f.unmappedMandatory.length}):</strong> ` +
            f.unmappedMandatory.map((x) => `<code>${escapeHtml(x.path)}</code>`).join(", "),
        );
      }
      if (f.unmappedMustSupport.length) {
        parts.push(
          `<strong>Unmapped mustSupport (${f.unmappedMustSupport.length}):</strong> ` +
            f.unmappedMustSupport.slice(0, 8).map((x) => `<code>${escapeHtml(x.path)}</code>`).join(
              ", ",
            ),
        );
      }
      if (f.mappedProhibited.length) {
        parts.push(
          `<strong>Mapped 0..0 prohibited (${f.mappedProhibited.length}):</strong> ` +
            f.mappedProhibited.map((x) => `<code>${escapeHtml(x.path)}</code>`).join(", "),
        );
      }
      warnBox.innerHTML = parts.join("<br />");
      fhirDiv.appendChild(warnBox);
    }
    const msUnmapped = new Set(f.unmappedMustSupport.map((u) => u.path));
    const mandUnmapped = new Set(f.unmappedMandatory.map((u) => u.path));
    const fhirRows = [...f.mapped, ...f.unmappedMandatory, ...f.unmappedMustSupport];
    const dedup = new Map(fhirRows.map((r) => [r.path, r]));
    fhirDiv.appendChild(
      buildTable(
        `${f.resourceType} profile coverage (${f.mappedCount}/${f.totalNodes} nodes mapped)`,
        "cov-fhir-cap",
        ["Element path", "Card", "mustSupport", "Status", "Rules"],
        [...dedup.values()].map((r) => {
          const st = r.direction
            ? `<span class="pill" data-tone="ok">${escapeHtml(r.direction)}</span>`
            : mandUnmapped.has(r.path)
            ? `<span class="pill" data-tone="err">unmapped mandatory</span>`
            : msUnmapped.has(r.path)
            ? `<span class="pill" data-tone="warn">unmapped mustSupport</span>`
            : `<span class="pill" data-tone="muted">unmapped</span>`;
          return {
            rowHeader: r.path,
            cells: [
              `<code>${escapeHtml(r.path)}</code>`,
              `<code>${r.min}..${escapeHtml(r.max)}</code>`,
              r.mustSupport ? `<span class="chip">MS</span>` : "—",
              st,
              r.ruleIds.length
                ? `<code>${escapeHtml(r.ruleIds.slice(0, 3).join(", "))}</code>`
                : "—",
            ],
          };
        }),
      ),
    );
  }

  // Compiled rules + extensionChain
  const rulesDiv = $("coverage-rules");
  rulesDiv.innerHTML = "";
  const kindCounts = new Map<string, number>();
  for (const r of prepared.program.rules) {
    const k = r.ruleKind ?? "other";
    kindCounts.set(k, (kindCounts.get(k) ?? 0) + 1);
  }
  const chips = document.createElement("div");
  chips.className = "chips";
  for (const [k, v] of [...kindCounts.entries()].sort((a, b) => b[1] - a[1])) {
    const span = document.createElement("span");
    span.className = "chip";
    span.textContent = `${k}: ${v}`;
    chips.appendChild(span);
  }
  rulesDiv.appendChild(chips);
  rulesDiv.appendChild(
    buildTable(
      `Compiled rules (${prepared.program.rules.length} total)`,
      "cov-rules-cap",
      ["Rule ID", "Kind", "Direction", "Extension chain", "Origin"],
      prepared.program.rules.slice(0, 120).map((r) => {
        const chain = (r.extensionChain ?? [])
          .map((s) => `${s.action}(${s.file.split("/").pop()})`)
          .join(" → ");
        return {
          rowHeader: r.id,
          cells: [
            `<code>${escapeHtml(r.id)}</code>`,
            `<span class="chip">${escapeHtml(r.ruleKind ?? "unknown")}</span>`,
            `<code>${escapeHtml(r.direction)}</code>`,
            chain ? `<code>${escapeHtml(chain)}</code>` : "—",
            `<code>${escapeHtml(r.origin.file.split("/").pop() ?? r.origin.file)}</code>`,
          ],
        };
      }),
    ),
  );
}

function updateCodecResult() {
  const o = $<HTMLSelectElement>("codec-openehr").value;
  const f = $<HTMLSelectElement>("codec-fhir").value;
  const compatible = defaultRegistry.isCompatiblePair(o, f);
  const fhirList = defaultRegistry.fhirTypesFor(o);
  const oeList = defaultRegistry.openehrTypesFor(f);
  const res = $("codec-result");
  res.dataset.kind = compatible ? "ok" : "err";
  res.innerHTML =
    `<div><span class="pill" data-tone="${compatible ? "ok" : "err"}">${
      compatible ? "Compatible pair" : "No direct codec"
    }</span> <code>${escapeHtml(o)}</code> ↔ <code>${escapeHtml(f)}</code></div>` +
    `<div><code>fhirTypesFor(${escapeHtml(o)})</code>: ${
      fhirList.map((x) => `<span class="chip">${escapeHtml(x)}</span>`).join(" ") || "none"
    }</div>` +
    `<div><code>openehrTypesFor(${escapeHtml(f)})</code>: ${
      oeList.map((x) => `<span class="chip">${escapeHtml(x)}</span>`).join(" ") || "none"
    }</div>`;
}

function setupCodecTester() {
  const codecs = defaultRegistry.list();
  const oeTypes = [...new Set(codecs.map((c) => c.openehrType))].sort();
  const fTypes = [...new Set(codecs.map((c) => c.fhirType))].sort();
  const oeSel = $<HTMLSelectElement>("codec-openehr");
  const fSel = $<HTMLSelectElement>("codec-fhir");
  oeSel.innerHTML = oeTypes.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
    .join("");
  fSel.innerHTML = fTypes.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
    .join("");
  if (oeTypes.includes("DV_QUANTITY")) oeSel.value = "DV_QUANTITY";
  if (fTypes.includes("Quantity")) fSel.value = "Quantity";
  oeSel.addEventListener("change", updateCodecResult);
  fSel.addEventListener("change", updateCodecResult);
  updateCodecResult();
}

/* ---------- Round-Trip Diff (#76) ---------- */

function lossTone(cls?: string): string {
  switch (cls) {
    case "exact":
      return "ok";
    case "expected-unidirectional":
    case "known-divergence":
      return "warn";
    case "unexpected-loss":
      return "err";
    default:
      return "muted";
  }
}

function clearRoundTrip() {
  $("badge-roundtrip").textContent = "";
  $("rt-meta").textContent = "Click Round-trip to run forward + reverse semantic comparison.";
  $("rt-summary").innerHTML = "";
  $("rt-deltas").innerHTML = "";
}

function renderRoundTripReport(report: RoundTripReport) {
  $("badge-roundtrip").textContent = `${(report.f1 * 100).toFixed(0)}%`;
  $("rt-meta").textContent =
    `Direction: ${report.direction} · Classification: ${report.summary.classification}`;
  const sumDiv = $("rt-summary");
  sumDiv.innerHTML = "";

  const kpis = document.createElement("div");
  kpis.className = "kpi-grid";
  kpis.appendChild(kpiCard("F1", report.f1.toFixed(3), `common ${report.common}`));
  kpis.appendChild(
    kpiCard(
      "Recall / Precision",
      `${report.recall.toFixed(3)} / ${report.precision.toFixed(3)}`,
      `exp ${report.expectedLeaves} · act ${report.actualLeaves}`,
    ),
  );
  kpis.appendChild(
    kpiCard(
      "Expected unidir. / Unmapped",
      `${report.summary.counts["expected-unidirectional"]} / ${
        report.summary.counts["unmapped-input"]
      }`,
      "input fields without bidirectional rule",
    ),
  );
  kpis.appendChild(
    kpiCard(
      "Known div. / Unexpected loss",
      `${report.summary.counts["known-divergence"]} / ${report.summary.counts["unexpected-loss"]}`,
      report.summary.divergenceIds.length
        ? report.summary.divergenceIds.join(", ")
        : "no D-ids triggered",
    ),
  );
  sumDiv.appendChild(kpis);

  if (report.summary.divergenceIds.length) {
    const call = document.createElement("div");
    call.className = "callout";
    call.innerHTML = `Triggered divergence options: ` +
      report.summary.divergenceIds.map((d) => `<a href="./divergences.html">${escapeHtml(d)}</a>`)
        .join(", ") +
      ` (see <a href="./divergences.html">Divergence table</a>).`;
    sumDiv.appendChild(call);
  }

  const deltasDiv = $("rt-deltas");
  deltasDiv.innerHTML = "";
  const allRows = [
    ...report.missing.map((d) => ({ side: "missing", ...d })),
    ...report.extra.map((d) => ({ side: "extra", ...d })),
  ];
  if (!allRows.length) {
    deltasDiv.innerHTML =
      `<div class="callout" data-kind="ok">Exact round-trip match (0 missing, 0 extra leaves).</div>`;
    return;
  }
  deltasDiv.appendChild(
    buildTable(
      `Classified round-trip deltas (${report.missing.length} missing, ${report.extra.length} extra)`,
      "rt-deltas-cap",
      ["Side", "Classification", "Pointer", "Value", "Attribution"],
      allRows.slice(0, 150).map((d) => ({
        rowHeader: d.side,
        cells: [
          `<span class="pill" data-tone="${
            d.side === "missing" ? "warn" : "muted"
          }">${d.side}</span>`,
          `<span class="pill" data-tone="${lossTone(d.classification)}">${
            escapeHtml(d.classification ?? "—")
          }</span>`,
          `<code>${escapeHtml(d.pointer)}</code>`,
          `<code>${escapeHtml(JSON.stringify(d.value))}</code>${d.count > 1 ? ` ×${d.count}` : ""}`,
          escapeHtml([d.divergenceId, d.ruleId].filter(Boolean).join(" · ") || "—"),
        ],
      })),
    ),
  );
}

async function onRunRoundTrip() {
  if (!activePrepared) return;
  try {
    setStatus("Running round-trip comparison…", "busy");
    const ex = selectedExample();
    const direction = selectedDirection();
    const profile = selectedProfile();
    const flatMode = selectedFlatMode();
    const lexicalPrecision = useLexicalPrecision();
    const rawText = $<HTMLTextAreaElement>("input-json").value;
    const input = JSON.parse(rawText.replace(/^\s*\/\/.*$/gm, ""));
    const t0 = performance.now();
    const report = await runDemoRoundTrip(ex, direction, profile, activePrepared, input, {
      flatMode,
      lexicalPrecision,
    });
    renderRoundTripReport(report);
    activateTab("tab-roundtrip", false);
    setStatus(
      `Round-trip F1=${report.f1.toFixed(3)} (${report.summary.classification}) in ${
        (performance.now() - t0).toFixed(1)
      } ms`,
      report.summary.counts["unexpected-loss"] > 0 ? "err" : "ok",
    );
  } catch (e) {
    const msg = `Round-trip error: ${e instanceof Error ? e.message : String(e)}`;
    setStatus(msg, "err");
    $("rt-deltas").textContent = msg;
  }
}

/* ---------- FHIR Profile Validation (#73) ---------- */

function updateProfileSelect(prepared: PreparedDemoExample) {
  const sel = $<HTMLSelectElement>("fhir-profile-select");
  const prev = sel.value;
  sel.innerHTML = "";
  for (const p of prepared.profiles) {
    const opt = document.createElement("option");
    opt.value = p.name;
    opt.textContent = `${p.title} (${p.resourceType})`;
    sel.appendChild(opt);
  }
  const customOpt = document.createElement("option");
  customOpt.value = "__custom__";
  customOpt.textContent = "Custom StructureDefinition JSON…";
  sel.appendChild(customOpt);

  if (prev && (prev === "__custom__" || prepared.profiles.some((p) => p.name === prev))) {
    sel.value = prev;
  } else if (prepared.profiles.length > 0) {
    sel.value = prepared.profiles[0]!.name;
  } else {
    sel.value = "__custom__";
  }

  const customBox = $<HTMLTextAreaElement>("custom-sd-json");
  if (!customBox.value.trim()) {
    customBox.value = JSON.stringify(SAMPLE_CUSTOM_SD, null, 2);
  }
  $("custom-sd-wrap").hidden = sel.value !== "__custom__";
}

function resolveSelectedFhirProfile(
  prepared: PreparedDemoExample,
  autoOnly = false,
): { title: string; index: FhirProfileIndex } | { error: string } | undefined {
  const selVal = $<HTMLSelectElement>("fhir-profile-select").value;
  const isCustom = selVal === "__custom__";
  $("custom-sd-wrap").hidden = !isCustom;
  if (!isCustom) {
    const hit = prepared.profiles.find((p) => p.name === selVal);
    return hit ? { title: hit.title, index: hit.index } : undefined;
  }
  if (autoOnly && !prepared.profiles.length) return undefined;
  try {
    const sd = JSON.parse($<HTMLTextAreaElement>("custom-sd-json").value);
    const index = indexStructureDefinition(sd);
    return { title: sd.title ?? sd.name ?? index.resourceType, index };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function runProfileCheck(autoOnly = false) {
  if (!activePrepared) return;
  const resolved = resolveSelectedFhirProfile(activePrepared, autoOnly);
  const sumDiv = $("profile-summary");
  const resDiv = $("profile-results");
  sumDiv.innerHTML = "";
  resDiv.innerHTML = "";

  if (!resolved) {
    $("badge-profile").textContent = "";
    sumDiv.innerHTML =
      `<div class="callout">No bundled StructureDefinition for this example. Paste a custom StructureDefinition above and click Validate, or try one of the SE Cancer Genomics examples.</div>`;
    renderCoverage(activePrepared, undefined);
    return;
  }
  if ("error" in resolved) {
    $("badge-profile").textContent = "err";
    sumDiv.innerHTML = `<div class="callout" data-kind="err">${escapeHtml(resolved.error)}</div>`;
    renderCoverage(activePrepared, undefined);
    return;
  }

  const prof = resolved.index;
  renderCoverage(activePrepared, prof);

  const target = lastDirection === "tofhir" ? lastOutput : lastInput;
  const nodes = [...prof.nodes.values()];
  const slices = nodes.filter((n) => Boolean(n.sliceName));
  const mustSupportCount = nodes.filter((n) => n.mustSupport).length;
  const prohibitedCount = nodes.filter((n) => n.max === "0").length;

  const kpis = document.createElement("div");
  kpis.className = "kpi-grid";
  kpis.appendChild(kpiCard("Profile resourceType", prof.resourceType, prof.url));
  kpis.appendChild(kpiCard("Indexed nodes", String(nodes.length), `${slices.length} slice(s)`));
  kpis.appendChild(
    kpiCard(
      "mustSupport / 0..0",
      `${mustSupportCount} / ${prohibitedCount}`,
      "profile constraints",
    ),
  );
  sumDiv.appendChild(kpis);

  const diags = validateDemoProfile(target, prof);
  $("badge-profile").textContent = diags.length ? String(diags.length) : "0 ok";

  const banner = document.createElement("div");
  banner.className = "callout";
  banner.dataset.kind = diags.length ? "err" : "ok";
  const targetLabel = lastDirection === "tofhir"
    ? "toFhir output Bundle"
    : "input FHIR resource/Bundle";
  banner.textContent = diags.length
    ? `${diags.length} profile validation diagnostic(s) against ${resolved.title} (${targetLabel}).`
    : `Valid against ${resolved.title}: 0 diagnostics (${targetLabel}).`;
  resDiv.appendChild(banner);

  if (diags.length) {
    resDiv.appendChild(
      buildTable(
        `Profile validation diagnostics (${diags.length})`,
        "prof-diag-cap",
        ["Severity", "Code", "Data pointer", "Message"],
        diags.map((d) => ({
          rowHeader: d.severity,
          attrs: { "data-sev": d.severity },
          cells: [
            escapeHtml(d.severity),
            `<code>${escapeHtml(d.code)}</code>`,
            d.dataPath
              ? `<button type="button" class="link-chip" data-profile-ptr="${
                escapeHtml(d.dataPath)
              }">${escapeHtml(d.dataPath)}</button>`
              : "—",
            escapeHtml(d.message),
          ],
        })),
        "data-table diags",
      ),
    );
    for (const btn of resDiv.querySelectorAll<HTMLButtonElement>("[data-profile-ptr]")) {
      btn.addEventListener("click", () => {
        const ptr = btn.dataset.profilePtr ?? "";
        $<HTMLInputElement>("trace-pointer").value = ptr;
        renderTraceLookup(ptr);
        activateTab("tab-trace", false);
      });
    }
  }

  const det = document.createElement("details");
  det.className = "inspector-details";
  const sum = document.createElement("summary");
  sum.textContent = `Indexed StructureDefinition elements (${nodes.length})`;
  det.appendChild(sum);
  const inner = document.createElement("div");
  inner.className = "details-body";
  inner.appendChild(
    buildTable(
      `Indexed nodes for ${resolved.title}`,
      "prof-nodes-cap",
      ["Path", "Card", "Types", "Constraints / Discriminators"],
      nodes.map((n) => {
        const tags: string[] = [];
        if (n.sliceName) tags.push(`slice:${n.sliceName}`);
        if (n.discriminators?.length) {
          tags.push(
            `disc:[${n.discriminators.map((d) => `${d.type}@${d.path}`).join(", ")}]`,
          );
        }
        if (n.mustSupport) tags.push("mustSupport");
        if (n.max === "0") tags.push("prohibited(0..0)");
        if (n.extensionUrl) tags.push(`ext:${n.extensionUrl}`);
        if (n.binding) tags.push(`bind:${n.binding.strength}`);
        return {
          rowHeader: n.path,
          cells: [
            `<code>${escapeHtml(n.path)}</code>`,
            `<code>${n.min}..${escapeHtml(n.max)}</code>`,
            `<code>${escapeHtml(n.types.map((t) => t.code).join("|") || "—")}</code>`,
            tags.map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join(" ") || "—",
          ],
        };
      }),
    ),
  );
  det.appendChild(inner);
  resDiv.appendChild(det);
}

/* ---------- Example lifecycle ---------- */

async function getPrepared(
  ex: DemoExampleMeta,
  templateMode: DemoTemplateMode,
): Promise<PreparedDemoExample> {
  const key = `${ex.id}:${templateMode}`;
  let base = basePreparedCache.get(key);
  if (!base) {
    base = await prepareExample(ex, { templateMode });
    basePreparedCache.set(key, base);
  }
  const overrides = mappingOverrides.get(ex.id);
  if (!overrides || overrides.size === 0) return base;
  let effective = effectivePreparedCache.get(key);
  if (!effective) {
    effective = recompileExample(ex, base, overrides);
    effectivePreparedCache.set(key, effective);
  }
  return effective;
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
    const trace = useTraceOption();
    const lexicalPrecision = useLexicalPrecision();

    const prepared = await getPrepared(ex, templateMode);
    if (seq !== runSeq) return;
    activePrepared = prepared;
    activeMappingFiles = prepared.mappingFiles;

    updateCoverageLanguageOptions(prepared);
    updateProfileSelect(prepared);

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
      trace,
      lexicalPrecision,
    });
    if (seq !== runSeq) return;
    lastInput = input;
    lastOutput = result.output;
    lastDirection = direction;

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
    showDiagnostics($("diagnostics"), result.diagnostics, prepared.compileDiagnostics);
    showNarratives($("narratives"), result.output);
    renderTrace(result.trace, trace);
    runProfileCheck(true);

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
  clearRoundTrip();
  $<HTMLSelectElement>("fhir-profile-select").innerHTML = "";
  $<HTMLInputElement>("trace-pointer").value = "";
  $("trace-lookup-result").hidden = true;
  const loaded = await loadFixtureIntoInput(seq);
  if (seq !== runSeq) return;
  if (loaded) await runWithSeq(seq);
}

async function onDirectionChange() {
  const seq = ++runSeq;
  clearRoundTrip();
  const loaded = await loadFixtureIntoInput(seq);
  if (seq !== runSeq) return;
  if (loaded) await runWithSeq(seq);
}

function onRun() {
  clearRoundTrip();
  const seq = ++runSeq;
  return runWithSeq(seq);
}

/* ---------- Mapping viewer + comment-preserving CST editor (#72) ---------- */

function refreshRuleEditControls(file: DemoMappingFile | undefined) {
  const ruleSel = $<HTMLSelectElement>("edit-rule-select");
  const dirSel = $<HTMLSelectElement>("edit-rule-direction");
  const applyBtn = $<HTMLButtonElement>("apply-rule-direction");
  ruleSel.innerHTML = "";
  const rules = file && !showingScaffold ? listEditableRules(file) : [];
  if (!rules.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = showingScaffold ? "(scaffold preview)" : "(context file — no rule edits)";
    ruleSel.appendChild(opt);
    ruleSel.disabled = true;
    dirSel.disabled = true;
    applyBtn.disabled = true;
    return;
  }
  ruleSel.disabled = false;
  dirSel.disabled = false;
  applyBtn.disabled = false;
  for (const r of rules) {
    const opt = document.createElement("option");
    opt.value = r.yamlPath;
    opt.textContent = `${r.name} [${r.direction}]`;
    ruleSel.appendChild(opt);
  }
  dirSel.value = rules[0]!.direction;
}

function syncResetButton() {
  const ex = selectedExample();
  const overrides = mappingOverrides.get(ex.id);
  const hasEdits = Boolean(overrides && overrides.size > 0);
  $("reset-mapping-edits").hidden = !hasEdits;
}

function showMappingFile(name: string) {
  showingScaffold = false;
  $("scaffold-mapping-btn").textContent = "Preview v1.0.0 scaffold";
  const file = activeMappingFiles.find((f) => f.name === name) ?? activeMappingFiles[0];
  $("mapping-content").textContent = file ? file.content : "";
  refreshRuleEditControls(file);
  syncResetButton();
}

async function openMappingViewer(preferredFile?: string) {
  const ex = selectedExample();
  const templateMode = selectedTemplateMode();
  const prepared = await getPrepared(ex, templateMode);
  activePrepared = prepared;
  activeMappingFiles = prepared.mappingFiles;

  const sel = $<HTMLSelectElement>("mapping-file");
  sel.innerHTML = "";
  for (const f of activeMappingFiles) {
    const opt = document.createElement("option");
    opt.value = f.name;
    opt.textContent = f.name;
    sel.appendChild(opt);
  }
  if (preferredFile && activeMappingFiles.some((f) => f.name === preferredFile)) {
    sel.value = preferredFile;
  }
  $("mapping-dialog-title").textContent = `Mapping files · ${ex.title}`;
  $("edit-status").textContent = "";
  showMappingFile(sel.value);
  $("copy-status").textContent = "";
  const dialog = $<HTMLDialogElement>("mapping-dialog");
  if (!dialog.open) dialog.showModal();
}

async function onApplyRuleDirection() {
  const ex = selectedExample();
  const fileName = $<HTMLSelectElement>("mapping-file").value;
  const rulePath = $<HTMLSelectElement>("edit-rule-select").value;
  const dir = $<HTMLSelectElement>("edit-rule-direction").value as DirectionFilter;
  const file = activeMappingFiles.find((f) => f.name === fileName);
  if (!file || !rulePath) return;

  try {
    const prevRulePath = rulePath;
    const res = applyRuleDirectionEdit(file, rulePath, dir);
    let overrides = mappingOverrides.get(ex.id);
    if (!overrides) {
      overrides = new Map<string, string>();
      mappingOverrides.set(ex.id, overrides);
    }
    overrides.set(fileName, res.text);
    for (const mode of ["opt", "webTemplate"] as const) {
      effectivePreparedCache.delete(`${ex.id}:${mode}`);
    }
    const prepared = await getPrepared(ex, selectedTemplateMode());
    activePrepared = prepared;
    activeMappingFiles = prepared.mappingFiles;
    showMappingFile(fileName);
    $<HTMLSelectElement>("edit-rule-select").value = prevRulePath;
    $<HTMLSelectElement>("edit-rule-direction").value = dir;
    $("edit-status").textContent = res.changed
      ? `Updated ${fileName} ${rulePath} → ${dir} (comments preserved) and recompiled.`
      : `${fileName} ${rulePath} already set to ${dir}.`;
    syncResetButton();
    await onRun();
  } catch (e) {
    $("edit-status").textContent = e instanceof Error ? e.message : String(e);
  }
}

async function onResetMappingEdits() {
  const ex = selectedExample();
  mappingOverrides.delete(ex.id);
  for (const mode of ["opt", "webTemplate"] as const) {
    effectivePreparedCache.delete(`${ex.id}:${mode}`);
  }
  const prepared = await getPrepared(ex, selectedTemplateMode());
  activePrepared = prepared;
  activeMappingFiles = prepared.mappingFiles;
  const fileName = $<HTMLSelectElement>("mapping-file").value;
  showMappingFile(fileName);
  $("edit-status").textContent = `Restored original YAML files for ${ex.title}.`;
  syncResetButton();
  await onRun();
}

function onToggleScaffoldPreview() {
  const ex = selectedExample();
  if (showingScaffold) {
    showMappingFile($<HTMLSelectElement>("mapping-file").value);
    $("edit-status").textContent = "";
    return;
  }
  showingScaffold = true;
  $("mapping-content").textContent = previewScaffoldYaml(ex);
  $("scaffold-mapping-btn").textContent = "Show selected file";
  $("edit-status").textContent =
    "Previewing scaffoldMappingFile('model', ...) output in canonical FHIRConnect/v1.0.0 key order.";
  refreshRuleEditControls(undefined);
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
    $("edit-status").textContent = "";
    showMappingFile((e.target as HTMLSelectElement).value);
  });
  $<HTMLSelectElement>("edit-rule-select").addEventListener("change", (e) => {
    const path = (e.target as HTMLSelectElement).value;
    const fileName = $<HTMLSelectElement>("mapping-file").value;
    const file = activeMappingFiles.find((f) => f.name === fileName);
    if (!file) return;
    const hit = listEditableRules(file).find((r) => r.yamlPath === path);
    if (hit) $<HTMLSelectElement>("edit-rule-direction").value = hit.direction;
  });
  $("apply-rule-direction").addEventListener("click", () => void onApplyRuleDirection());
  $("reset-mapping-edits").addEventListener("click", () => void onResetMappingEdits());
  $("scaffold-mapping-btn").addEventListener("click", onToggleScaffoldPreview);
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
  setupTabs();
  setupCodecTester();
  setupMappingDialog();

  $("trace-lookup-btn").addEventListener("click", () => {
    renderTraceLookup($<HTMLInputElement>("trace-pointer").value);
  });
  $<HTMLInputElement>("trace-pointer").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      renderTraceLookup($<HTMLInputElement>("trace-pointer").value);
    }
  });
  $<HTMLSelectElement>("trace-filter").addEventListener("change", () => {
    renderTrace(lastTrace, lastTraceEnabled);
  });
  $<HTMLSelectElement>("coverage-lang").addEventListener("change", () => {
    if (!activePrepared) return;
    const resolved = resolveSelectedFhirProfile(activePrepared, true);
    renderCoverage(
      activePrepared,
      resolved && !("error" in resolved) ? resolved.index : undefined,
    );
  });
  $("run-roundtrip").addEventListener("click", () => void onRunRoundTrip());
  $("rt-run-btn").addEventListener("click", () => void onRunRoundTrip());
  $<HTMLSelectElement>("fhir-profile-select").addEventListener("change", () => {
    runProfileCheck(false);
  });
  $("profile-validate-btn").addEventListener("click", () => {
    runProfileCheck(false);
  });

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
  $<HTMLInputElement>("trace-opt").addEventListener("change", () => void onRun());
  $<HTMLInputElement>("lexical-precision").addEventListener("change", () => void onRun());
  $("run").addEventListener("click", () => void onRun());
  await onExampleChange();
}

void main();
