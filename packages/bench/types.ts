import type { IgnoreProfile, SemDiff } from "./semdiff.ts";

export type Direction = "tofhir" | "toopenehr";

export interface BenchJob {
  id: string;
  direction: Direction;
  context: string;
  contextLabel: string;
  corpus: string;
  modelsDir?: string;
  opt?: string;
  inputPath: string;
  input: unknown;
  fixtureDir: string;
  expected?: unknown;
  /** Original composition (round-trip openEHR→FHIR→openEHR). */
  original?: unknown;
}

export interface AdapterDiagnostic {
  code?: string;
  message: string;
  severity?: string;
  mapping?: string;
  dataPath?: string;
}

export interface AdapterResult {
  output?: unknown;
  error?: string;
  diagnostics: AdapterDiagnostic[];
  ms: number;
}

export interface EngineAdapter {
  readonly name: string;
  run(job: BenchJob): Promise<AdapterResult>;
}

export interface CaseScore extends SemDiff {
  id: string;
  direction: Direction;
  context: string;
  contextLabel: string;
  corpus: string;
  error?: string;
  ms: number;
}

export interface ContextScore {
  contextLabel: string;
  corpus: string;
  n: number;
  failed: number;
  meanRecall: number;
  meanPrecision: number;
  meanF1: number;
}

export interface MatrixReport {
  kind: "golden" | "roundtrip" | "impl-vs-impl";
  adapter: string;
  profile: IgnoreProfile;
  generatedAt: string;
  cases: CaseScore[];
  byContext: ContextScore[];
  n: number;
  failed: number;
  crashed: number;
  meanRecall: number;
  meanPrecision: number;
  meanF1: number;
}
