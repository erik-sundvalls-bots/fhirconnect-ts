/**
 * WP10: thin FHIR Parameters / direct-payload handler for `$tofhir` and `$toopenehr`
 * (spec `engine/rest-api.adoc`). Parses the request, enforces D30, calls the engine, and
 * optionally attaches Provenance (D12) on `$tofhir`.
 *
 * This module does not open a network socket: a facade supplies the parsed body and query
 * string, and receives the response resource. Mapping selection (`program` / `template`) is
 * the caller's job — the handler only transforms.
 */
import type { Diagnostic } from "@fhirconnect/model";
import type { CompiledProgram } from "@fhirconnect/compile";
import type { FhirBundle, FhirResource } from "@fhirconnect/fhir";
import type { OpenEhrTemplateIndex } from "@fhirconnect/openehr";
import {
  defaultsFor,
  type EngineOptions,
  type ToFhirResult,
  type ToOpenEhrResult,
} from "./types.ts";
import { toFhir, toOpenEhr } from "./api.ts";

/** Fixed `$tofhir` context field names (rest-api.adoc). Anything else is D30. */
export const TOFHIR_CONTEXT_FIELDS = ["ehr_id", "patient", "who", "onBehalfOf"] as const;
export type ToFhirContextField = (typeof TOFHIR_CONTEXT_FIELDS)[number];

export type RestDirection = "tofhir" | "toopenehr";

export interface RestQuery {
  templateId?: string;
  /** `$toopenehr` only: `canonical` (default) or `flat`. */
  format?: "canonical" | "flat";
  /** Context fields may also arrive as query params (scalars only). Body wins on clash. */
  ehr_id?: string;
  patient?: string;
  who?: string;
  onBehalfOf?: string;
  /** Any other query key — treated as a context field for D30. */
  [k: string]: string | undefined;
}

export interface RestToFhirContext {
  ehr_id?: string;
  patient?: { reference?: string; display?: string; [k: string]: unknown };
  who?: { reference?: string; display?: string; [k: string]: unknown };
  onBehalfOf?: { reference?: string; display?: string; [k: string]: unknown };
}

export interface ParsedToFhirRequest {
  composition: unknown;
  templateId?: string;
  context: RestToFhirContext;
  /** True when the body was a bare Composition (direct payload), not Parameters. */
  direct: boolean;
}

export interface ParsedToOpenEhrRequest {
  bundle: FhirBundle | FhirResource;
  templateId?: string;
  format: "canonical" | "flat";
  direct: boolean;
}

export interface RestResult {
  /** FHIR response body (`Bundle` for `$tofhir`, `Parameters` for `$toopenehr`, or a direct Composition). */
  resource: FhirResource | Record<string, unknown>;
  diagnostics: Diagnostic[];
  /** HTTP-ish status hint: 200 ok, 400 bad request / D30, 422 mapping failed. */
  status: 200 | 400 | 422;
}

type Param = {
  name?: string;
  valueString?: string;
  valueCode?: string;
  valueReference?: Record<string, unknown>;
  resource?: FhirResource;
  part?: Param[];
};

function isRec(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function diag(
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  divergence?: string,
): Diagnostic {
  return { severity, code, message, ...(divergence ? { divergence } : {}) };
}

/** Parse a JSON string that may already be an object (defensive for tests). */
function parseJsonString(s: string, label: string): { value?: unknown; error?: Diagnostic } {
  try {
    return { value: JSON.parse(s) };
  } catch (e) {
    return {
      error: diag(
        "error",
        "fc-rest-invalid-json",
        `${label}: ${e instanceof Error ? e.message : String(e)}`,
      ),
    };
  }
}

/**
 * Merge query-string context into the body context. Body wins. Unknown keys are collected
 * for D30 rather than applied.
 */
export function mergeContext(
  body: RestToFhirContext,
  query: RestQuery,
): { context: RestToFhirContext; unknown: string[] } {
  const known = new Set<string>(TOFHIR_CONTEXT_FIELDS);
  const unknown: string[] = [];
  const context: RestToFhirContext = { ...body };
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || k === "templateId" || k === "format") continue;
    if (!known.has(k)) {
      unknown.push(k);
      continue;
    }
    if (k === "ehr_id") {
      context.ehr_id ??= v;
    } else if (k === "patient" || k === "who" || k === "onBehalfOf") {
      // query form is a short reference string
      if (context[k] === undefined) context[k] = { reference: v };
    }
  }
  return { context, unknown };
}

/** Apply D30: reject or warn on unknown context field names. */
export function checkUnknownContextParams(
  names: string[],
  options?: EngineOptions,
): Diagnostic[] {
  if (names.length === 0) return [];
  const mode = options?.unknownContextParams ??
    defaultsFor(options?.profile).unknownContextParams;
  const msg = `unknown context parameter(s): ${names.map((n) => JSON.stringify(n)).join(", ")}`;
  if (mode === "reject") {
    return [diag("error", "fc-rest-unknown-context", msg, "D30")];
  }
  return [diag("warning", "fc-rest-unknown-context", msg, "D30")];
}

function readContextParts(parts: Param[] | undefined): {
  context: RestToFhirContext;
  unknown: string[];
} {
  const context: RestToFhirContext = {};
  const unknown: string[] = [];
  const known = new Set<string>(TOFHIR_CONTEXT_FIELDS);
  for (const p of parts ?? []) {
    const name = p.name;
    if (!name) continue;
    if (!known.has(name)) {
      unknown.push(name);
      continue;
    }
    if (name === "ehr_id" && typeof p.valueString === "string") context.ehr_id = p.valueString;
    else if (
      (name === "patient" || name === "who" || name === "onBehalfOf") && isRec(p.valueReference)
    ) {
      context[name] = p.valueReference;
    }
  }
  return { context, unknown };
}

/**
 * Parse a `$tofhir` request body (Parameters or direct Composition) plus optional query.
 * Returns diagnostics when the shape is wrong; does not run the engine.
 */
export function parseToFhirRequest(
  body: unknown,
  query: RestQuery = {},
  options?: EngineOptions,
): { request?: ParsedToFhirRequest; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (!isRec(body)) {
    return {
      diagnostics: [diag("error", "fc-rest-invalid-body", "request body must be a JSON object")],
    };
  }

  let composition: unknown;
  let templateId = query.templateId;
  let context: RestToFhirContext = {};
  let unknown: string[] = [];
  let direct = false;

  if (body.resourceType === "Parameters") {
    const params = Array.isArray(body.parameter) ? body.parameter as Param[] : [];
    const byName = new Map(params.map((p) => [p.name ?? "", p]));
    const comp = byName.get("composition");
    if (!comp || typeof comp.valueString !== "string") {
      return {
        diagnostics: [
          diag("error", "fc-rest-missing-composition", "`composition` valueString is required"),
        ],
      };
    }
    const parsed = parseJsonString(comp.valueString, "composition");
    if (parsed.error) return { diagnostics: [parsed.error] };
    composition = parsed.value;
    const tid = byName.get("templateId");
    if (typeof tid?.valueString === "string") templateId = tid.valueString;
    const ctxParam = byName.get("context");
    const fromBody = readContextParts(ctxParam?.part);
    context = fromBody.context;
    unknown = fromBody.unknown;
    // top-level Parameters names other than composition/templateId/context
    for (const p of params) {
      if (!p.name) continue;
      if (p.name !== "composition" && p.name !== "templateId" && p.name !== "context") {
        unknown.push(p.name);
      }
    }
  } else {
    // Direct payload: Composition (canonical or FLAT)
    composition = body;
    direct = true;
  }

  const merged = mergeContext(context, query);
  unknown = [...unknown, ...merged.unknown];
  diagnostics.push(...checkUnknownContextParams(unknown, options));
  if (diagnostics.some((d) => d.severity === "error")) {
    return { diagnostics };
  }

  return {
    request: {
      composition,
      templateId,
      context: merged.context,
      direct,
    },
    diagnostics,
  };
}

/**
 * Parse a `$toopenehr` request. Body is a Bundle (or Parameters wrapping a Bundle), or a bare
 * resource; `format` / `templateId` come from query or Parameters.
 */
export function parseToOpenEhrRequest(
  body: unknown,
  query: RestQuery = {},
): { request?: ParsedToOpenEhrRequest; diagnostics: Diagnostic[] } {
  if (!isRec(body)) {
    return {
      diagnostics: [diag("error", "fc-rest-invalid-body", "request body must be a JSON object")],
    };
  }
  let bundle: FhirBundle | FhirResource;
  let templateId = query.templateId;
  let format: "canonical" | "flat" = query.format === "flat" ? "flat" : "canonical";
  let direct = true;

  if (body.resourceType === "Parameters") {
    direct = false;
    const params = Array.isArray(body.parameter) ? body.parameter as Param[] : [];
    const byName = new Map(params.map((p) => [p.name ?? "", p]));
    const b = byName.get("bundle");
    if (!b?.resource || !isRec(b.resource)) {
      return {
        diagnostics: [
          diag("error", "fc-rest-missing-bundle", "`bundle` resource parameter is required"),
        ],
      };
    }
    bundle = b.resource as FhirBundle | FhirResource;
    const tid = byName.get("templateId");
    if (typeof tid?.valueString === "string") templateId = tid.valueString;
    const fmt = byName.get("format");
    const code = fmt?.valueCode ?? fmt?.valueString;
    if (code === "flat" || code === "canonical") format = code;
  } else {
    bundle = body as FhirBundle | FhirResource;
  }

  return { request: { bundle, templateId, format, direct }, diagnostics: [] };
}

/** Build a Provenance entry describing a `$tofhir` transformation (D12). */
export function buildProvenance(
  bundle: FhirBundle,
  opts: {
    templateId?: string;
    who?: RestToFhirContext["who"];
    onBehalfOf?: RestToFhirContext["onBehalfOf"];
    recorded?: string;
  },
): FhirResource {
  const targets = (bundle.entry ?? [])
    .map((e) => {
      const r = e.resource as { id?: string; resourceType?: string } | undefined;
      const ref = e.fullUrl ??
        (r?.id ? (r.id.startsWith("#") ? r.id : `#${r.id}`) : undefined) ??
        (r?.resourceType ? r.resourceType : undefined);
      return ref ? { reference: ref } : undefined;
    })
    .filter((x): x is { reference: string } => x !== undefined);

  const who = opts.who ?? {
    reference: "Device/fhirconnect-ts",
    display: "fhirconnect-ts",
  };
  const agent: Record<string, unknown> = {
    type: {
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
        code: "assembler",
        display: "Assembler",
      }],
    },
    who,
  };
  if (opts.onBehalfOf) agent.onBehalfOf = opts.onBehalfOf;

  const entity = opts.templateId
    ? [{
      role: "source",
      what: {
        identifier: { system: "urn:fhirconnect:templateId", value: opts.templateId },
      },
    }]
    : [];

  return {
    resourceType: "Provenance",
    target: targets,
    recorded: opts.recorded ?? new Date().toISOString(),
    agent: [agent],
    ...(entity.length ? { entity } : {}),
  };
}

function outcomeFromDiagnostics(diagnostics: Diagnostic[]): FhirResource | undefined {
  const issues = diagnostics
    .filter((d) => d.severity === "error" || d.severity === "warning")
    .map((d) => ({
      severity: d.severity === "error" ? "error" : "warning",
      code: d.severity === "error" ? "processing" : "incomplete",
      details: { text: `${d.code}: ${d.message}` },
      ...(d.dataPath ? { expression: [d.dataPath] } : {}),
    }));
  if (issues.length === 0) return undefined;
  return { resourceType: "OperationOutcome", issue: issues };
}

function parametersOf(
  compositionJson: string,
  diagnostics: Diagnostic[],
): FhirResource {
  const parameter: Param[] = [{ name: "composition", valueString: compositionJson }];
  const outcome = outcomeFromDiagnostics(diagnostics);
  if (outcome) parameter.push({ name: "outcome", resource: outcome });
  return { resourceType: "Parameters", parameter };
}

export interface RestHandlerDeps {
  program: CompiledProgram;
  template: OpenEhrTemplateIndex;
  /** Engine options; REST defaults `emitProvenance` to true for `$tofhir` when unset. */
  options?: EngineOptions;
  /** Injected clock for Provenance.recorded (tests). */
  now?: () => string;
}

/**
 * Run `$tofhir`: parse → D30 → `toFhir` → optional Provenance → Bundle (or OperationOutcome on hard fail).
 */
export function handleToFhir(
  body: unknown,
  query: RestQuery,
  deps: RestHandlerDeps,
): RestResult {
  const options: EngineOptions = {
    ...deps.options,
    // REST chapter: every `$tofhir` run produces Provenance; library callers opt out via false.
    emitProvenance: deps.options?.emitProvenance ?? true,
  };
  const parsed = parseToFhirRequest(body, query, options);
  if (!parsed.request) {
    const outcome = outcomeFromDiagnostics(parsed.diagnostics) ?? {
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code: "invalid", details: { text: "bad request" } }],
    };
    return { resource: outcome, diagnostics: parsed.diagnostics, status: 400 };
  }

  let result: ToFhirResult;
  try {
    result = toFhir(parsed.request.composition, deps.program, {
      ...options,
      template: deps.template,
    });
  } catch (e) {
    const d = diag(
      "error",
      "fc-rest-engine",
      e instanceof Error ? e.message : String(e),
    );
    return {
      resource: outcomeFromDiagnostics([d])!,
      diagnostics: [...parsed.diagnostics, d],
      status: 422,
    };
  }

  const diagnostics = [...parsed.diagnostics, ...result.diagnostics];
  let bundle = result.bundle;
  if (options.emitProvenance) {
    const prov = buildProvenance(bundle, {
      templateId: parsed.request.templateId ?? deps.program.templateId,
      who: parsed.request.context.who,
      onBehalfOf: parsed.request.context.onBehalfOf,
      recorded: deps.now?.(),
    });
    const fullUrl = `urn:uuid:${crypto.randomUUID()}`;
    bundle = {
      ...bundle,
      entry: [...(bundle.entry ?? []), { fullUrl, resource: prov }],
    };
  }

  const hardFail = diagnostics.some((d) => d.severity === "error") &&
    (options.strictness ?? defaultsFor(options.profile).strictness) === "fail";
  return {
    resource: bundle,
    diagnostics,
    status: hardFail ? 422 : 200,
  };
}

/**
 * Run `$toopenehr`: parse → `toOpenEhr` → Parameters with composition (+ outcome when issues).
 * Direct invocation returns the Composition object when `direct` and no Parameters wrapper was used.
 */
export function handleToOpenEhr(
  body: unknown,
  query: RestQuery,
  deps: RestHandlerDeps,
): RestResult {
  const options: EngineOptions = { ...deps.options };
  const parsed = parseToOpenEhrRequest(body, query);
  if (!parsed.request) {
    const outcome = outcomeFromDiagnostics(parsed.diagnostics) ?? {
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code: "invalid", details: { text: "bad request" } }],
    };
    return { resource: outcome, diagnostics: parsed.diagnostics, status: 400 };
  }

  const emitFlat = parsed.request.format === "flat";
  let result: ToOpenEhrResult;
  try {
    result = toOpenEhr(parsed.request.bundle, deps.program, deps.template, {
      ...options,
      emitFlat: emitFlat || options.emitFlat,
    });
  } catch (e) {
    const d = diag(
      "error",
      "fc-rest-engine",
      e instanceof Error ? e.message : String(e),
    );
    return {
      resource: outcomeFromDiagnostics([d])!,
      diagnostics: [...parsed.diagnostics, d],
      status: 422,
    };
  }

  const diagnostics = [...parsed.diagnostics, ...result.diagnostics];
  const payload = emitFlat ? (result.flat ?? result.canonicalJson) : result.canonicalJson;
  const compositionJson = JSON.stringify(payload);

  if (parsed.request.direct && query.format !== undefined) {
    // Direct form with an explicit format: return the Composition itself (spec direct payload).
    return { resource: payload as Record<string, unknown>, diagnostics, status: 200 };
  }
  if (parsed.request.direct && body && isRec(body) && body.resourceType !== "Parameters") {
    return { resource: payload as Record<string, unknown>, diagnostics, status: 200 };
  }

  return {
    resource: parametersOf(compositionJson, diagnostics),
    diagnostics,
    status: diagnostics.some((d) => d.severity === "error") &&
        (options.strictness ?? defaultsFor(options.profile).strictness) === "fail"
      ? 422
      : 200,
  };
}
