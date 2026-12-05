/**
 * Detect which benchmark adapters can actually run on this machine.
 * Missing JDKs or CLIs are skipped, never thrown as a harness crash.
 */
import { join } from "@std/path";

export interface AdapterAvailability {
  name: string;
  available: boolean;
  /** Why it is skipped, when `available` is false. */
  reason?: string;
  /** Resolved binary / script / project, when available. */
  detail?: string;
}

async function commandExists(cmd: string, args: string[] = ["--version"]): Promise<boolean> {
  try {
    const r = await new Deno.Command(cmd, {
      args,
      stdout: "null",
      stderr: "null",
    }).output();
    return r.success;
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    const st = await Deno.stat(path);
    return st.isFile;
  } catch {
    return false;
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    const st = await Deno.stat(path);
    return st.isDirectory;
  } catch {
    return false;
  }
}

/** Resolve a `dotnet` binary: PATH, DOTNET_ROOT, or $FC_WORK/tools/dotnet. */
export function resolveDotnetBinary(): string | undefined {
  const root = Deno.env.get("DOTNET_ROOT");
  if (root) return join(root, "dotnet");
  const work = Deno.env.get("FC_WORK");
  if (work) return join(work, "tools/dotnet/dotnet");
  return "dotnet";
}

export function resolveDotnetProject(root: string): string | undefined {
  if (Deno.env.get("DOTNET_FHIRCONNECT_PROJECT")) {
    return Deno.env.get("DOTNET_FHIRCONNECT_PROJECT");
  }
  const work = Deno.env.get("FC_WORK");
  if (work) {
    return join(work, "repos/dotnet-fhirconnect/src/DotnetFhirConnect.Cli");
  }
  // last resort: sibling of a conventional local work area, never assumed in CI
  const guess = join(root, "../repos/dotnet-fhirconnect/src/DotnetFhirConnect.Cli");
  return guess;
}

export function resolveFcWork(): string {
  return Deno.env.get("FC_WORK") ?? "/workspace/fhirconnect-work";
}

/** `oracle/run.sh`. Uses $FC_WORK/oracle when set (compiled classes live there). */
export function resolveOpenfhirScript(root: string): string {
  const work = Deno.env.get("FC_WORK");
  if (work) return join(work, "oracle/run.sh");
  return join(root, "oracle/run.sh");
}

export async function probeJava(): Promise<boolean> {
  // `java -version` writes to stderr and exits 0.
  return await commandExists("java", ["-version"]);
}

export function probeFhirconnect(): AdapterAvailability {
  return { name: "fhirconnect-ts", available: true, detail: "in-process" };
}

export async function probeOpenfhir(root: string): Promise<AdapterAvailability> {
  const name = "openfhir";
  if (!await probeJava()) {
    return { name, available: false, reason: "JDK not on PATH (java -version failed)" };
  }
  const script = resolveOpenfhirScript(root);
  if (!await isFile(script)) {
    return { name, available: false, reason: `oracle script not found: ${script}` };
  }
  const work = resolveFcWork();
  const classesNextToScript = join(script, "..", "classes");
  const classes = join(root, "oracle/classes");
  const cp = join(work, "tools/core-test.cp");
  const core = join(work, "repos/openfhir/core/target/classes");
  if (
    !await isDir(classesNextToScript) && !await isDir(classes) &&
    !await isFile(cp) && !await isDir(core)
  ) {
    return {
      name,
      available: false,
      reason:
        `openFHIR classes not found (looked at ${classesNextToScript}, ${classes}, ${cp}, ${core})`,
    };
  }
  return { name, available: true, detail: script };
}

export async function probeDotnet(root: string): Promise<AdapterAvailability> {
  const name = "dotnet";
  const bin = resolveDotnetBinary();
  const project = resolveDotnetProject(root);
  const binOk = bin === "dotnet"
    ? await commandExists("dotnet", ["--version"])
    : await isFile(bin!);
  if (!binOk) {
    return {
      name,
      available: false,
      reason: "dotnet CLI not found (PATH, DOTNET_ROOT, or $FC_WORK/tools/dotnet)",
    };
  }
  if (
    !project ||
    !await isFile(join(project, "DotnetFhirConnect.Cli.csproj")) && !await isDir(project)
  ) {
    return {
      name,
      available: false,
      reason: "dotnet-fhirconnect project not found (set DOTNET_FHIRCONNECT_PROJECT or FC_WORK)",
    };
  }
  // isDir(project) is true when the csproj parent exists
  const csproj = project.endsWith(".csproj")
    ? project
    : join(project, "DotnetFhirConnect.Cli.csproj");
  if (!await isFile(csproj) && !await isFile(project)) {
    return { name, available: false, reason: `project file not found: ${csproj}` };
  }
  return { name, available: true, detail: `${bin} --project ${project}` };
}

export async function probeAdapters(root: string): Promise<AdapterAvailability[]> {
  return [
    probeFhirconnect(),
    await probeOpenfhir(root),
    await probeDotnet(root),
  ];
}
