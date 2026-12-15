/**
 * Compact additive element-table overlays for FHIR R4B (4.3.0) and R5 (5.0.0) on top of the
 * generated R4 element tables. Keeps core R4 bundle small while supporting D19 (`fhirVersion`).
 */
import type { ElementTable } from "./r4/schema.ts";
import type { FhirVersion } from "./types.ts";

/** Additional primitive types introduced after R4. */
export const VERSION_PRIMITIVES: Record<Exclude<FhirVersion, "R4">, readonly string[]> = {
  R4B: [],
  R5: ["integer64"],
};

/** New datatypes shared by R4B and R5. */
const SHARED_TYPES: Record<string, ElementTable> = {
  CodeableReference: {
    concept: [["CodeableConcept"], 0],
    reference: [["Reference"], 0],
  },
  RatioRange: {
    lowNumerator: [["Quantity"], 0],
    highNumerator: [["Quantity"], 0],
    denominator: [["Quantity"], 0],
  },
};

/** New datatypes specific to R5. */
const R5_TYPES: Record<string, ElementTable> = {
  ...SHARED_TYPES,
  Availability: {
    availableTime: [["BackboneElement"], 1],
    "availableTime.daysOfWeek": [["code"], 1],
    "availableTime.allDay": [["boolean"], 0],
    "availableTime.availableStartTime": [["time"], 0],
    "availableTime.availableEndTime": [["time"], 0],
    notAvailableTime: [["BackboneElement"], 1],
    "notAvailableTime.description": [["string"], 0],
    "notAvailableTime.during": [["Period"], 0],
  },
  ExtendedContactDetail: {
    purpose: [["CodeableConcept"], 0],
    name: [["HumanName"], 1],
    telecom: [["ContactPoint"], 1],
    address: [["Address"], 0],
    organization: [["Reference"], 0],
    period: [["Period"], 0],
  },
  MonetaryComponent: {
    type: [["code"], 2],
    code: [["CodeableConcept"], 0],
    factor: [["decimal"], 0],
    amount: [["Money"], 0],
  },
  VirtualServiceDetail: {
    channelType: [["Coding"], 0],
    "address[x]": [["url", "string", "ContactPoint", "ExtendedContactDetail"], 0],
    additionalInfo: [["url"], 1],
    maxParticipants: [["positiveInt"], 0],
    sessionKey: [["string"], 0],
  },
};

/** Minimal R4B resource tables (resources added in R4B beyond R4). */
const R4B_NEW_RESOURCES: Record<string, ElementTable> = {
  AdministrableProductDefinition: {
    id: [["string"], 0],
    status: [["code"], 2],
    formOf: [["Reference"], 1],
    administrableDoseForm: [["CodeableConcept"], 0],
    unitOfPresentation: [["CodeableConcept"], 0],
  },
  Citation: {
    id: [["string"], 0],
    url: [["uri"], 0],
    version: [["string"], 0],
    name: [["string"], 0],
    title: [["string"], 0],
    status: [["code"], 2],
  },
  ClinicalUseDefinition: {
    id: [["string"], 0],
    type: [["code"], 2],
    subject: [["Reference"], 1],
    status: [["CodeableConcept"], 0],
  },
  EvidenceReport: {
    id: [["string"], 0],
    url: [["uri"], 0],
    status: [["code"], 2],
    subject: [["BackboneElement"], 2],
  },
  Ingredient: {
    id: [["string"], 0],
    status: [["code"], 2],
    for: [["Reference"], 1],
    role: [["CodeableConcept"], 2],
    substance: [["BackboneElement"], 2],
    "substance.code": [["CodeableReference"], 2],
  },
  ManufacturedItemDefinition: {
    id: [["string"], 0],
    status: [["code"], 2],
    manufacturedDoseForm: [["CodeableConcept"], 2],
  },
  MedicinalProductDefinition: {
    id: [["string"], 0],
    identifier: [["Identifier"], 1],
    name: [["BackboneElement"], 3],
    "name.productName": [["string"], 2],
  },
  NutritionProduct: {
    id: [["string"], 0],
    status: [["code"], 2],
    category: [["CodeableConcept"], 1],
    code: [["CodeableConcept"], 0],
  },
  PackagedProductDefinition: {
    id: [["string"], 0],
    name: [["string"], 0],
    status: [["CodeableConcept"], 0],
  },
  RegulatedAuthorization: {
    id: [["string"], 0],
    subject: [["Reference"], 1],
    type: [["CodeableConcept"], 0],
    status: [["CodeableConcept"], 0],
  },
  SubscriptionStatus: {
    id: [["string"], 0],
    status: [["code"], 0],
    type: [["code"], 2],
    subscription: [["Reference"], 2],
  },
  SubscriptionTopic: {
    id: [["string"], 0],
    url: [["uri"], 2],
    status: [["code"], 2],
  },
  SubstanceDefinition: {
    id: [["string"], 0],
    identifier: [["Identifier"], 1],
    status: [["CodeableConcept"], 0],
    code: [["BackboneElement"], 1],
    "code.code": [["CodeableConcept"], 0],
  },
};

/** R4B resource overlays on existing R4 tables. */
const R4B_OVERLAYS: Record<string, ElementTable> = {
  Bundle: {
    issues: [["OperationOutcome"], 0],
  },
};

/** R5 resource overlays on existing R4 tables (clinical & mapping-relevant deltas). */
const R5_OVERLAYS: Record<string, ElementTable> = {
  AllergyIntolerance: {
    participant: [["BackboneElement"], 1],
    "participant.function": [["CodeableConcept"], 0],
    "participant.actor": [["Reference"], 2],
  },
  Bundle: {
    issues: [["Resource"], 0],
  },
  Composition: {
    url: [["uri"], 0],
    version: [["string"], 0],
    name: [["string"], 0],
    note: [["Annotation"], 1],
    useContext: [["UsageContext"], 1],
  },
  Condition: {
    participant: [["BackboneElement"], 1],
    "participant.function": [["CodeableConcept"], 0],
    "participant.actor": [["Reference"], 2],
    evidence: [["CodeableReference"], 1],
  },
  DiagnosticReport: {
    note: [["Annotation"], 1],
    composition: [["Reference"], 0],
    study: [["Reference"], 1],
  },
  Encounter: {
    class: [["CodeableConcept"], 1],
    actualPeriod: [["Period"], 0],
    plannedStartDate: [["dateTime"], 0],
    plannedEndDate: [["dateTime"], 0],
    reason: [["BackboneElement"], 1],
    "reason.use": [["CodeableConcept"], 1],
    "reason.value": [["CodeableReference"], 1],
    careTeam: [["Reference"], 1],
    subjectStatus: [["CodeableConcept"], 0],
  },
  Medication: {
    doseForm: [["CodeableConcept"], 0],
    totalVolume: [["Quantity"], 0],
    "ingredient.item": [["CodeableReference"], 2],
    definition: [["Reference"], 0],
  },
  MedicationRequest: {
    medication: [["CodeableReference"], 2],
    reason: [["CodeableReference"], 1],
    informationSource: [["Reference"], 1],
    effectiveDosePeriod: [["Period"], 0],
    renderedDosageInstruction: [["markdown"], 0],
  },
  MedicationStatement: {
    medication: [["CodeableReference"], 2],
    reason: [["CodeableReference"], 1],
    relatedClinicalInformation: [["Reference"], 1],
    adherence: [["BackboneElement"], 0],
    "adherence.code": [["CodeableConcept"], 2],
    "adherence.reason": [["CodeableConcept"], 0],
  },
  Observation: {
    triggeredBy: [["BackboneElement"], 1],
    "triggeredBy.observation": [["Reference"], 2],
    "triggeredBy.type": [["code"], 2],
    "triggeredBy.reason": [["string"], 0],
    "instantiates[x]": [["canonical", "Reference"], 0],
    "value[x]": [
      [
        "Quantity",
        "CodeableConcept",
        "string",
        "boolean",
        "integer",
        "Range",
        "Ratio",
        "SampledData",
        "time",
        "dateTime",
        "Period",
        "Attachment",
        "Reference",
      ],
      0,
    ],
  },
  Procedure: {
    "occurrence[x]": [["dateTime", "Period", "string", "Age", "Range", "Timing"], 0],
    reason: [["CodeableReference"], 1],
    "reported[x]": [["boolean", "Reference"], 0],
    recorded: [["dateTime"], 0],
    supportingInfo: [["Reference"], 1],
  },
  ServiceRequest: {
    code: [["CodeableReference"], 0],
    reason: [["CodeableReference"], 1],
    focus: [["Reference"], 1],
  },
};

export const R4B_RESOURCE_TYPES: readonly string[] = Object.keys(R4B_NEW_RESOURCES);

export function versionTableOverlay(
  version: FhirVersion,
  type: string,
): { table?: ElementTable; standalone?: ElementTable } {
  if (version === "R4") return {};
  if (version === "R4B") {
    return {
      standalone: SHARED_TYPES[type] ?? R4B_NEW_RESOURCES[type],
      table: R4B_OVERLAYS[type],
    };
  }
  return {
    standalone: R5_TYPES[type] ?? R4B_NEW_RESOURCES[type],
    table: R5_OVERLAYS[type],
  };
}
