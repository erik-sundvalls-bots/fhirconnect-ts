/**
 * Library entry points for `toFhir` / `toOpenEhr` / `initEngine`. Kept separate from `mod.ts`
 * so the REST handler can call them without a circular import through package re-exports.
 */
import {
  type FhirModelEx,
  type FhirVersion,
  loadFhirModel,
  type LoadFhirModelOptions,
} from "@fhirconnect/fhir";
import {
  type CanonicalJson,
  compositionToFlat,
  flatToCanonical,
  isFlat,
  mapCanonicalPointersToFlatKeys,
  type OpenEhrTemplateIndex,
} from "@fhirconnect/openehr";
import {
  defaultsFor,
  type EngineOptions,
  type ToFhir,
  type ToFhirAsync,
  type ToOpenEhr,
  type ToOpenEhrAsync,
} from "./types.ts";
import { createPrefetchTerminology } from "./terminology.ts";
import { toOpenEhrSlice } from "./toopenehr/mod.ts";
import { runToFhir } from "./tofhir.ts";

const fhirModels = new Map<FhirVersion, FhirModelEx>();

/**
 * FHIR element tables load asynchronously, but `toFhir` is synchronous (frozen interface): call
 * this once with the resource types (and optional `fhirVersion`) before using `toFhir`.
 */
export async function initEngine(opts: LoadFhirModelOptions = {}): Promise<void> {
  const version = opts.fhirVersion ?? "R4";
  fhirModels.set(version, await loadFhirModel(opts));
}

/** WP7: openEHR → FHIR Bundle. */
export const toFhir: ToFhir = (composition, program, options) => {
  if (!Array.isArray(program?.rules)) {
    throw new Error("fc-not-implemented: toFhir needs a compiled program (CompiledProgram.rules)");
  }
  const wantVersion = options?.fhirVersion ?? program.fhirVersion ?? "R4";
  const fhirModel = fhirModels.get(wantVersion) ?? fhirModels.get("R4");
  if (!fhirModel) {
    throw new Error("fc-engine-not-initialised: await initEngine({ resourceTypes }) first");
  }
  const dialect = options?.flatOptions?.dialect ?? options?.flatDialect ??
    defaultsFor(options?.profile).flatDialect;
  const input = isFlat(composition)
    ? flatToCanonical(
      composition as string | Record<string, unknown>,
      options?.template as OpenEhrTemplateIndex,
      { ...options?.flatOptions, dialect },
    )
    : composition as CanonicalJson;
  return runToFhir(fhirModel, input, program, options);
};

/** WP8: FHIR → openEHR Composition. */
export const toOpenEhr: ToOpenEhr = (input, program, template, options) => {
  if (!Array.isArray(program?.rules)) {
    throw new Error(
      "fc-not-implemented: toOpenEhr needs a compiled program (CompiledProgram.rules)",
    );
  }
  const r = toOpenEhrSlice(input, program, template, options);
  if (!r.canonicalJson || r.composition === undefined) {
    const e = r.diagnostics.find((d) => d.severity === "error");
    throw new Error(`${e?.code ?? "fc-error"}: ${e?.message ?? "no composition"}`);
  }
  const defaults = defaultsFor(options?.profile);
  const out: ReturnType<ToOpenEhr> = {
    composition: r.composition,
    canonicalJson: r.canonicalJson,
    diagnostics: r.diagnostics,
    ...(r.trace ? { trace: r.trace } : {}),
  };
  if (options?.emitFlat) {
    const dialect = options.flatOptions?.dialect ?? options.flatDialect ?? defaults.flatDialect;
    const flat = compositionToFlat(r.composition, template, {
      ...options.flatOptions,
      dialect,
    });
    out.flat = flat;
    if (out.trace && typeof flat === "object" && flat !== null) {
      const flatKeysForPtr = mapCanonicalPointersToFlatKeys(
        r.canonicalJson,
        flat as Record<string, unknown>,
        template,
        { ...options.flatOptions, dialect },
      );
      out.trace = out.trace.map((entry) => {
        if (entry.writtenPointers.length === 0) return entry;
        const seen = new Set(entry.writtenPointers);
        const next = [...entry.writtenPointers];
        for (const ptr of entry.writtenPointers) {
          for (const fk of flatKeysForPtr(ptr)) {
            if (!seen.has(fk)) {
              seen.add(fk);
              next.push(fk);
            }
          }
        }
        return next.length === entry.writtenPointers.length
          ? entry
          : { ...entry, writtenPointers: next };
      });
    }
  }
  return out;
};

/** Async `toFhir` allowing pluggable `hooks.terminology` methods to return Promises. */
export const toFhirAsync: ToFhirAsync = async (composition, program, options) => {
  if (!options?.hooks?.terminology) return toFhir(composition, program, options);
  const prefetch = createPrefetchTerminology(options.hooks.terminology);
  const hookOpts: EngineOptions = {
    ...options,
    hooks: { ...options.hooks, terminology: prefetch.hook },
  };
  for (let pass = 0; pass < 4; pass++) {
    let result: ReturnType<ToFhir> | undefined;
    let err: unknown;
    try {
      result = toFhir(
        composition,
        program,
        pass === 0 ? { ...hookOpts, strictness: "warn" } : hookOpts,
      );
    } catch (e) {
      err = e;
    }
    const more = await prefetch.flush();
    if (!more) {
      if (err !== undefined) throw err;
      if (pass === 0 && options.strictness !== "warn") {
        return toFhir(composition, program, hookOpts);
      }
      return result!;
    }
  }
  return toFhir(composition, program, hookOpts);
};

/** Async `toOpenEhr` allowing pluggable `hooks.terminology` methods to return Promises. */
export const toOpenEhrAsync: ToOpenEhrAsync = async (input, program, template, options) => {
  if (!options?.hooks?.terminology) return toOpenEhr(input, program, template, options);
  const prefetch = createPrefetchTerminology(options.hooks.terminology);
  const hookOpts: EngineOptions = {
    ...options,
    hooks: { ...options.hooks, terminology: prefetch.hook },
  };
  for (let pass = 0; pass < 4; pass++) {
    let result: ReturnType<ToOpenEhr> | undefined;
    let err: unknown;
    try {
      result = toOpenEhr(
        input,
        program,
        template,
        pass === 0 ? { ...hookOpts, strictness: "warn" } : hookOpts,
      );
    } catch (e) {
      err = e;
    }
    const more = await prefetch.flush();
    if (!more) {
      if (err !== undefined) throw err;
      if (pass === 0 && options.strictness !== "warn") {
        return toOpenEhr(input, program, template, hookOpts);
      }
      return result!;
    }
  }
  return toOpenEhr(input, program, template, hookOpts);
};
