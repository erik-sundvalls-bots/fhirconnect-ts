import type { MappingCodeHandler } from "../mappingcodes.ts";
import {
  dosageDurationToAdministrationDuration,
  dosageQuantityToRange,
  rangeToText,
  ratio_to_dosage,
  ratio_to_dosage_action,
} from "./dosage.ts";
import { feederAudit } from "./feeder_audit.ts";
import { generateNarrative } from "./narrative.ts";
import { timingNonDaily, timingToDaily } from "./timing.ts";

type Register = (code: string, handler: MappingCodeHandler) => void;

/** Placeholder for person admin EHR status refs (no-op until demographics WP). */
const ehrStatusAddExternalREF: MappingCodeHandler = {
  toOpenEhr: () => true,
};

export function applyBuiltinToOpenEhr(register: Register): void {
  register("feederAudit", feederAudit);
  register("timingToDaily", timingToDaily);
  register("timingNonDaily", timingNonDaily);
  register("dosageQuantityToRange", dosageQuantityToRange);
  register("rangeToText", rangeToText);
  register("ratio_to_dosage", ratio_to_dosage);
  register("ratio_to_dosage_action", ratio_to_dosage_action);
  register("dosageDurationToAdministrationDuration", dosageDurationToAdministrationDuration);
  register("ehrStatusAddExternalREF", ehrStatusAddExternalREF);
}

export function applyBuiltinToFhir(register: Register): void {
  register("timingToDaily", timingToDaily);
  register("timingNonDaily", timingNonDaily);
  register("dosageQuantityToRange", dosageQuantityToRange);
  register("rangeToText", rangeToText);
  register("ratio_to_dosage", ratio_to_dosage);
  register("ratio_to_dosage_action", ratio_to_dosage_action);
  register("dosageDurationToAdministrationDuration", dosageDurationToAdministrationDuration);
  register("generateNarrative", generateNarrative);
}
