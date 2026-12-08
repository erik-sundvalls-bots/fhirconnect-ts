/**
 * FHIRconnect conditions (spec §mapping `fhirCondition` / `openehrCondition`), shared by both
 * executors. Operators: `one of`, `not of`, `empty`, `not empty`, `type` (openEHR RM type or FHIR
 * type name, e.g. `DV_CODED_TEXT`, `Extension`). Criteria come from `criteria`
 * (a string, optionally `[a, b]`) or `criterias`.
 */
import type { ConditionSpec } from "@fhirconnect/model";

export type ConditionOperator = "one of" | "not of" | "empty" | "not empty" | "type";

/** Normalised condition. */
export interface Cond {
  root: string;
  attributes: string[];
  operator: ConditionOperator;
  criteria: string[];
}

export class ConditionError extends Error {
  constructor(message: string) {
    super(`fc-engine-condition: ${message}`);
  }
}

export function conditionsOf(v: unknown): ConditionSpec[] {
  return v === undefined || v === null ? [] : Array.isArray(v) ? v : [v as ConditionSpec];
}

export function normalise(cs: ConditionSpec): Cond {
  const op = (cs.operator ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!["one of", "not of", "empty", "not empty", "type"].includes(op)) {
    throw new ConditionError(`unknown operator ${JSON.stringify(cs.operator)}`);
  }
  const attributes = cs.targetAttributes ?? (cs.targetAttribute ? [cs.targetAttribute] : []);
  let criteria = cs.criterias ?? [];
  if (cs.criteria !== undefined) {
    const c = String(cs.criteria).trim();
    criteria = /^\[.*\]$/s.test(c)
      ? c.slice(1, -1).split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
      : [c];
  }
  if ((op === "one of" || op === "not of" || op === "type") && criteria.length === 0) {
    throw new ConditionError(`operator ${op} without criteria`);
  }
  return {
    root: cs.targetRoot ?? "",
    attributes,
    operator: op as ConditionOperator,
    criteria: criteria.map(String),
  };
}

/** Does a set of observed values (undefined = absent) satisfy the condition? */
export function holds(c: Cond, values: (string | undefined)[]): boolean {
  const present = values.filter((v): v is string => v !== undefined && v !== "");
  switch (c.operator) {
    case "empty":
      return present.length === 0;
    case "not empty":
      return present.length > 0;
    case "one of":
    case "type": // callers pass the RM type names as the observed values
      return present.some((v) => c.criteria.includes(v));
    case "not of":
      return !present.some((v) => c.criteria.includes(v));
  }
}

/**
 * toFhir stamping of a `one of` fhirCondition: the FHIRPath `where()` that selects (and, in the
 * builder, creates) the element carrying the criteria. Other operators do not stamp.
 * Only a single criterion is stampable: a multi-value list (e.g. periodUnit one of s|min|h|d)
 * is a toOpenEhr gate, not a creation discriminator — stamping criteria[0] spawned empty
 * Dosage siblings once EventTiming `when` writes started succeeding.
 */
export function stampWhere(c: Cond): string | undefined {
  if (c.operator !== "one of" || c.attributes.length !== 1 || c.criteria.length !== 1) {
    return undefined;
  }
  return `where(${c.attributes[0]} = '${c.criteria[0].replace(/'/g, "\\'")}')`;
}
