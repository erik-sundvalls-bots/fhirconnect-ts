/**
 * `feederAudit` mappingCode (toOpenEhr). Ported from openFHIR FeederAuditCustomMapping.java
 * (Apache-2.0): stores the originating FHIR JSON under `FEEDER_AUDIT.original_content`.
 */
import type { MappingCodeHandler } from "../mappingcodes.ts";
import { writeAt } from "./write.ts";

type Obj = Record<string, unknown>;

function feederAuditBase(openehrPath: string): string {
  const p = openehrPath.replace(/\/feeder_audit$/, "").replace(/feeder_audit$/, "");
  return p.endsWith("/_feeder_audit") ? p : `${p}/_feeder_audit`;
}

export const feederAudit: MappingCodeHandler = {
  // toFhir: feederAudit only stores FHIR JSON under FEEDER_AUDIT; nothing to emit reverse.
  toFhir: () => true,
  toOpenEhr(ctx) {
    const { code, args } = { code: "feederAudit", args: [] as string[] };
    void code;
    const systemId = (() => {
      const m = /feederAudit\(([^)]*)\)/.exec(ctx.rule.mappingCode);
      const arg = m?.[1]?.trim();
      return arg || "openFHIR";
    })();
    const base = feederAuditBase(ctx.target.node);
    const resource = ctx.resource;
    const json = JSON.stringify(resource);
    const parsable = {
      _type: "DV_PARSABLE",
      value: json,
      formalism: "application/fhir+json",
    };
    const audit = {
      _type: "FEEDER_AUDIT",
      originating_system_audit: {
        _type: "AUDIT_DETAILS",
        system_id: systemId,
      },
      original_content: parsable,
    };
    writeAt(
      ctx.builder,
      base.replace(/\/_feeder_audit$/, ""),
      ctx.target.rmType,
      "_feeder_audit",
      audit,
      ctx.idx,
    );
    void args;
    return true;
  },
};
