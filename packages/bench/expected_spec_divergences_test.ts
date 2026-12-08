import { assert, assertEquals } from "@std/assert";
import {
  EXPECTED_SPEC_DIVERGENCES,
  matchExpectedSpecDivergence,
} from "./expected_spec_divergences.ts";

const job = (
  partial: Partial<
    { id: string; contextLabel: string; context: string; direction: string; corpus: string }
  >,
) => ({
  id: partial.id ?? "x",
  contextLabel: partial.contextLabel ?? "core/x",
  context: partial.context ?? "x",
  direction: (partial.direction ?? "toopenehr") as "tofhir" | "toopenehr",
  corpus: partial.corpus ?? "core",
});

Deno.test("expected spec divergences: every entry has id, dids, reason", () => {
  assert(EXPECTED_SPEC_DIVERGENCES.length >= 6);
  for (const e of EXPECTED_SPEC_DIVERGENCES) {
    assert(e.id.startsWith("ESD-"), e.id);
    assert(e.dids.length > 0, e.id);
    assert(e.reason.length > 20, e.id);
  }
});

Deno.test("expected spec divergences: D39 / D40 / D38 / mappingCode / link (D37 cleared)", () => {
  // D111–D114 cleared ESD-D37; a reintroduced unresolved-name must not be swallowed.
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/person.context" }),
      'fc-compile-unresolved-name: extension mapping "KDS_person_data.v0" is not in the set',
    ),
    undefined,
  );
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/KDS_Vitalstatus.context" }),
      "fc-datatype-missing-hint: FHIR `code` -> DV_CODED_TEXT needs `terminology`",
    )?.id,
    "ESD-D39-code-terminology",
  );
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/procedure.context" }),
      "fc-datatype-unpairable: Reference carries neither display nor identifier; resolve `reference` via demographics",
    )?.id,
    "ESD-D40-reference-party",
  );
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/KDS_medikationsverabreichung.context" }),
      "fc-datatype-invalid: Coding without `display` (DV_TEXT.value is mandatory)",
    )?.id,
    "ESD-D38-coding-without-display",
  );
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/KDS_medikationseintrag.context" }),
      "fc-engine-mapping-code: duration: mappingCode dosageDurationToAdministrationDuration wrote nothing",
    )?.id,
    "ESD-D60-D68-mapping-code",
  );
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/KDS_medikationseintrag.context" }),
      "fc-engine-link: partOf: link: could not resolve FHIR Reference",
    )?.id,
    "ESD-D61-unresolved-link",
  );
});

Deno.test("expected spec divergences: do not swallow unknown errors", () => {
  assertEquals(
    matchExpectedSpecDivergence(
      job({ contextLabel: "core/KDS_diagnose.context" }),
      "fc-adapter-error: boom",
    ),
    undefined,
  );
  assertEquals(
    matchExpectedSpecDivergence(job({ contextLabel: "core/KDS_diagnose.context" }), undefined),
    undefined,
  );
});
