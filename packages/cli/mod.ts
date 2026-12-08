/**
 * WP11: Deno CLI for fhirconnect-ts (`check`, `run`).
 *
 *   deno run -A packages/cli/main.ts check --models DIR --context FILE --opt FILE
 *   deno run -A packages/cli/main.ts run --direction tofhir|toopenehr \
 *     --models DIR --context FILE --opt FILE --input FILE [--out FILE] [--profile spec|openfhir-compat]
 *
 * No npm/JSR publish. Public fixtures only.
 */
export const CLI_NAME = "fhirconnect-ts";

export type CliProfile = "spec" | "openfhir-compat";
export type CliDirection = "tofhir" | "toopenehr";

export interface CliArgs {
  command: "check" | "run" | "help";
  models?: string;
  context?: string;
  opt?: string;
  input?: string;
  out?: string;
  direction?: CliDirection;
  profile: CliProfile;
  format?: "canonical" | "flat" | "json";
  emitProvenance?: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const args = [...argv];
  const command = (args[0] ?? "help") as CliArgs["command"];
  if (command !== "check" && command !== "run" && command !== "help") {
    throw new Error(`unknown command ${JSON.stringify(command)} (expected check|run|help)`);
  }
  const rest = args.slice(1);
  const get = (flag: string): string | undefined => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const has = (flag: string) => rest.includes(flag);
  const profile = (get("--profile") ?? "spec") as CliProfile;
  if (profile !== "spec" && profile !== "openfhir-compat") {
    throw new Error(`--profile must be spec|openfhir-compat, got ${JSON.stringify(profile)}`);
  }
  const direction = get("--direction") as CliDirection | undefined;
  if (direction && direction !== "tofhir" && direction !== "toopenehr") {
    throw new Error(`--direction must be tofhir|toopenehr, got ${JSON.stringify(direction)}`);
  }
  return {
    command,
    models: get("--models"),
    context: get("--context"),
    opt: get("--opt"),
    input: get("--input"),
    out: get("--out"),
    direction,
    profile,
    format: (get("--format") as CliArgs["format"] | undefined) ?? "json",
    emitProvenance: has("--emit-provenance"),
  };
}

export function helpText(): string {
  return `${CLI_NAME} — FHIRconnect mapping engine (Deno)

Usage:
  ${CLI_NAME} check --models DIR --context FILE --opt FILE [--profile spec|openfhir-compat]
  ${CLI_NAME} run   --direction tofhir|toopenehr --models DIR --context FILE --opt FILE \\
                    --input FILE [--out FILE] [--profile spec|openfhir-compat] [--emit-provenance]

check  Compile the context against the OPT; exit 1 on error diagnostics.
run    Convert one input file (openEHR Composition JSON or FHIR Bundle/resource).

Profiles: spec (default) or openfhir-compat. No npm/JSR publish.
`;
}
