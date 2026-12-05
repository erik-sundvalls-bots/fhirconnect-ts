/** Wall-clock and RSS high-water for in-process work and child processes. */

export interface ProcessSample {
  ms: number;
  /** Peak RSS in bytes, 0 if it could not be read. */
  rssHighWaterBytes: number;
}

export function rssNow(): number {
  try {
    return Deno.memoryUsage().rss;
  } catch {
    return 0;
  }
}

async function rssOfPid(pid: number): Promise<number> {
  try {
    const text = await Deno.readTextFile(`/proc/${pid}/status`);
    const m = /VmHWM:\s+(\d+)\s+kB/.exec(text) ?? /VmRSS:\s+(\d+)\s+kB/.exec(text);
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

export async function runChildMeasured(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<
  ProcessSample & { success: boolean; code: number; stdout: string; stderr: string }
> {
  const t0 = performance.now();
  let rssHighWaterBytes = 0;
  try {
    const env = options.env ? { ...Deno.env.toObject(), ...options.env } : undefined;
    const child = new Deno.Command(command, {
      args,
      cwd: options.cwd,
      env,
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const poll = setInterval(() => {
      void rssOfPid(child.pid).then((n) => {
        if (n > rssHighWaterBytes) rssHighWaterBytes = n;
      });
    }, 25);
    try {
      const r = await child.output();
      clearInterval(poll);
      const last = await rssOfPid(child.pid);
      if (last > rssHighWaterBytes) rssHighWaterBytes = last;
      return {
        ms: performance.now() - t0,
        rssHighWaterBytes,
        success: r.success,
        code: r.code,
        stdout: new TextDecoder().decode(r.stdout),
        stderr: new TextDecoder().decode(r.stderr),
      };
    } catch (err) {
      clearInterval(poll);
      throw err;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ms: performance.now() - t0,
      rssHighWaterBytes,
      success: false,
      code: -1,
      stdout: "",
      stderr: message,
    };
  }
}

export class RssTracker {
  #peak = rssNow();
  sample(): number {
    const n = rssNow();
    if (n > this.#peak) this.#peak = n;
    return this.#peak;
  }
  get peak(): number {
    return this.#peak;
  }
}
