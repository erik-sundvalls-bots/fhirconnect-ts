import type { Codec, CodecRegistry } from "./types.ts";
import { textCodecs } from "./text.ts";
import { quantityCodecs } from "./quantity.ts";
import { temporalCodecs } from "./temporal.ts";
import { identityCodecs } from "./identity.ts";
import { structuredCodecs } from "./structured.ts";
import { eventCodecs } from "./event.ts";

export function createRegistry(extra: Codec[] = []): CodecRegistry {
  const codecs: Codec[] = [
    ...textCodecs,
    ...quantityCodecs,
    ...temporalCodecs,
    ...identityCodecs,
    ...structuredCodecs,
    ...eventCodecs,
    ...extra,
  ];
  const byKey = new Map<string, Codec>();
  for (const c of codecs) {
    const k = `${c.openehrType}|${c.fhirType}`;
    if (byKey.has(k)) throw new Error(`fc-datatype-duplicate-codec: ${k}`);
    byKey.set(k, c);
  }
  return {
    get: (o, f) => byKey.get(`${o}|${f}`),
    fhirTypesFor: (o) => codecs.filter((c) => c.openehrType === o).map((c) => c.fhirType),
    openehrTypesFor: (f) => codecs.filter((c) => c.fhirType === f).map((c) => c.openehrType),
    isCompatiblePair: (o, f) => byKey.has(`${o}|${f}`),
    list: () => [...codecs],
  };
}

/** Default registry with every codec of this package. */
export const defaultRegistry: CodecRegistry = createRegistry();
