export { checkFixtures, stripLineComments } from "./check_fixtures.ts";
export type { FixtureReport, ManifestEntry } from "./check_fixtures.ts";

export {
  BASE_IGNORE,
  diff,
  emptyActualDiff,
  ignoreSet,
  leaves,
  normScalar,
  OPENFHIR_COMPAT_IGNORE,
  ROUNDTRIP_IGNORE,
} from "./semdiff.ts";
export type { IgnoreProfile, Leaf, Scalar, SemDiff } from "./semdiff.ts";

export { contextLabel, corpusOf, loadGoldenJobs, readJsonFile } from "./corpus.ts";
export { runGoldenReplay } from "./golden.ts";
export { runRoundTrip } from "./roundtrip.ts";
export { renderMarkdown, slim, writeReports } from "./report.ts";
export type { BenchReport } from "./report.ts";
export { OPENFHIR_ROUNDTRIP_BAR } from "./thresholds.ts";
export type { OpenfhirRoundtripBar } from "./thresholds.ts";
export { resolveUpstream, stageMappings, toRepoPath } from "./stage_mappings.ts";
export type { StageReport } from "./stage_mappings.ts";

export {
  createDotnetAdapter,
  createFhirconnectAdapter,
  createOpenfhirAdapter,
  createSliceAdapter,
} from "./adapters/mod.ts";
export type {
  AdapterDiagnostic,
  AdapterResult,
  BenchJob,
  CaseScore,
  ContextScore,
  Direction,
  EngineAdapter,
  MatrixReport,
} from "./types.ts";

export {
  buildMatrixDocument,
  pairwiseCell,
  renderMatrixMarkdown,
  runAdapterOnJobs,
  vsSpec,
  writeMatrixReports,
} from "./matrix.ts";
export type { AdapterRun, ImplVsSpec, MatrixDocument, PairCell } from "./matrix.ts";
export { classifyLeaf, normalizeGeneratedNow, tagDivergences } from "./dids.ts";
export type { DivergenceId, TaggedDivergence } from "./dids.ts";
export { probeAdapters } from "./probe.ts";
export type { AdapterAvailability } from "./probe.ts";
