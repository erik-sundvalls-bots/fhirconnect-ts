/** FhirSource over fhirpath.js (read-only). */
import fhirpath from "fhirpath";
import r4 from "fhirpath/fhir-context/r4";
import r5 from "fhirpath/fhir-context/r5";
import type { FhirSource, FhirVersion } from "./types.ts";
import { FhirError } from "./errors.ts";
import { normalizeFhirpathExpr } from "./path.ts";

type Compiled = (ctx: unknown, env?: Record<string, unknown>) => unknown[];

export interface FhirSourceEx extends FhirSource {
  /**
   * `base` types a non-resource root so choice elements resolve (`Observation.component`).
   * Required when `root` is not a resource (no `resourceType`).
   */
  select(root: unknown, fhirPath: string, base?: string): unknown[];
}

const cache = new Map<string, Compiled>();

/**
 * fhirpath.js resolves `Extension.value[x]` for type bases like `Extension` or
 * `Coding.extension`, but not for deep absolute paths (`Condition.code.coding.extension`).
 * Any FHIR `extension` / `modifierExtension` element is an Extension, so those bases collapse.
 */
export function fhirpathTypeBase(base: string): string {
  const cleaned = base
    .replace(/\.(where|ofType|as)\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[\d+\]/g, "");
  if (/(?:^|\.)(?:modifier)?[Ee]xtension$/.test(cleaned)) return "Extension";
  // Dosage.doseAndRate (and MedicationStatement/Administration.dosage.doseAndRate) is typed
  // on Dosage; fhirpath.js only resolves dose[x]/rate[x] choice filters with that base.
  if (/(?:^|\.)doseAndRate$/.test(cleaned)) return "Dosage.doseAndRate";
  // Dosage.timing is a Timing; fhirpath.js loses the type below `dosage.timing`, so typed
  // filters on `repeat.when` (code) found nothing.
  const timing = /(?:^|\.)dosage\.timing((?:\.repeat)?)$/.exec(cleaned);
  if (timing) return `Timing${timing[1]}`;
  return cleaned;
}

function compiled(expr: string, base: string | undefined, version: FhirVersion): Compiled {
  const key = `${version}\u0000${base ?? ""}\u0000${expr}`;
  let c = cache.get(key);
  if (!c) {
    const model = version === "R5" ? r5 : r4;
    try {
      c = fhirpath.compile(base ? { base, expression: expr } : expr, model) as Compiled;
    } catch (e) {
      throw new FhirError("fc-fhir-path", `cannot compile '${expr}': ${(e as Error).message}`);
    }
    cache.set(key, c);
  }
  return c;
}

export function createSource(version: FhirVersion = "R4"): FhirSourceEx {
  if (version !== "R4" && version !== "R4B" && version !== "R5") {
    throw new FhirError("fc-fhir-version", `unsupported FHIR version ${String(version)}`);
  }
  const run = (root: unknown, expr0: string, base?: string): unknown[] => {
    // Spec/openFHIR write `as(DateTime)`; fhirpath.js wants `as(dateTime)`
    const expr = normalizeFhirpathExpr(expr0);
    const isResource = !!root && typeof root === "object" &&
      typeof (root as { resourceType?: unknown }).resourceType === "string";
    if (!isResource && !base) {
      throw new FhirError(
        "fc-fhir-base-required",
        `root is not a resource; pass the base path (e.g. 'Observation.component') for '${expr0}'`,
      );
    }
    const typed = base === undefined ? undefined : fhirpathTypeBase(base);
    const out = compiled(expr, isResource ? undefined : typed, version)(root, {});
    if (out instanceof Promise) {
      throw new FhirError(
        "fc-fhir-async",
        `'${expr0}' needs async evaluation (terminology/resolve)`,
      );
    }
    return out;
  };
  return {
    select: (root, fhirPath, base) => run(root, fhirPath, base),
    test(root, fhirPath, base?: string): boolean {
      const r = run(root, fhirPath, base);
      if (r.length === 0) return false;
      if (r.length === 1) return typeof r[0] === "boolean" ? r[0] : true;
      throw new FhirError(
        "fc-fhir-condition",
        `'${fhirPath}' returned ${r.length} items, expected at most one`,
      );
    },
  } as FhirSourceEx;
}
