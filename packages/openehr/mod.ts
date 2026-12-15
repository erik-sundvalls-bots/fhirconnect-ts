export type * from "./types.ts";
export { indexOptXml, indexWebTemplate, templateLanguageOf } from "./template_index.ts";
export { deserializeCanonical } from "./canonical.ts";
export { CompositionSource } from "./source.ts";
export { CompositionBuilder } from "./builder.ts";
export { openEhrModel } from "./model.ts";
export { parsePredicate, pathMatches, segmentMatches, splitAxes } from "./template_index.ts";
export {
  compositionToFlat,
  flatToCanonical,
  isFlat,
  mapCanonicalPointersToFlatKeys,
} from "./flat.ts";
export type {
  FlatCdrProfile,
  FlatDialect,
  FlatFlavor,
  FlatOptions,
  FlatTreeRootId,
} from "./flat.ts";
