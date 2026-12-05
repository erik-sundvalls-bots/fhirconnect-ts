/** Typed, loud failures of the FHIR package. `code` is stable and starts with `fc-`. */
export class FhirError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "FhirError";
  }
}
