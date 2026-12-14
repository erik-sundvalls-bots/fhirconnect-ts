/**
 * Runtime helpers for optional pluggable terminology hooks (`resolve`, `validate`, `translate`).
 * Keeps core engine paths synchronous via a 2-pass Promise prefetch cache in `toFhirAsync` /
 * `toOpenEhrAsync`, zero bundle bloat, and no bundled terminology data.
 */
import type { TerminologyCode, TerminologyHook, TerminologyResolved } from "./types.ts";

export function isPromiseLike<T>(v: unknown): v is Promise<T> {
  return v !== null && (typeof v === "object" || typeof v === "function") &&
    typeof (v as Promise<T>).then === "function";
}

export function syncResult<T>(v: T | Promise<T> | undefined): T | undefined {
  return isPromiseLike(v) ? undefined : v;
}

/**
 * Wrap a sync-or-async `TerminologyHook` in a synchronous caching facade that records any
 * unresolved `Promise` lookups during pass 1 so `flush()` can await them all in parallel before
 * pass 2 reads cached results synchronously.
 */
export function createPrefetchTerminology(hook?: TerminologyHook): {
  hook: TerminologyHook | undefined;
  flush(): Promise<boolean>;
} {
  if (!hook) return { hook: undefined, flush: () => Promise.resolve(false) };
  const resolved = new Map<string, TerminologyResolved | undefined>();
  const validated = new Map<string, boolean>();
  const translated = new Map<string, TerminologyCode | undefined>();
  const inflight = new Set<string>();
  const pending: Promise<void>[] = [];

  const wrapped: TerminologyHook = {
    ...(hook.resolve
      ? {
        resolve(req) {
          const key = JSON.stringify(req);
          if (resolved.has(key)) return resolved.get(key);
          const ikey = `r:${key}`;
          if (inflight.has(ikey)) return undefined;
          const r = hook.resolve!(req);
          if (isPromiseLike(r)) {
            inflight.add(ikey);
            pending.push(
              r.then((val) => {
                resolved.set(key, val);
              }).finally(() => inflight.delete(ikey)),
            );
            return undefined;
          }
          resolved.set(key, r);
          return r;
        },
      }
      : {}),
    ...(hook.validate
      ? {
        validate(code, valueSet) {
          const key = JSON.stringify([code, valueSet]);
          if (validated.has(key)) return validated.get(key)!;
          const ikey = `v:${key}`;
          if (inflight.has(ikey)) return true;
          const r = hook.validate!(code, valueSet);
          if (isPromiseLike(r)) {
            inflight.add(ikey);
            pending.push(
              r.then((val) => {
                validated.set(key, Boolean(val));
              }).finally(() => inflight.delete(ikey)),
            );
            return true;
          }
          const ok = Boolean(r);
          validated.set(key, ok);
          return ok;
        },
      }
      : {}),
    ...(hook.translate
      ? {
        translate(code, targetSystem) {
          const key = JSON.stringify([code, targetSystem]);
          if (translated.has(key)) return translated.get(key);
          const ikey = `t:${key}`;
          if (inflight.has(ikey)) return undefined;
          const r = hook.translate!(code, targetSystem);
          if (isPromiseLike(r)) {
            inflight.add(ikey);
            pending.push(
              r.then((val) => {
                translated.set(key, val);
              }).finally(() => inflight.delete(ikey)),
            );
            return undefined;
          }
          translated.set(key, r);
          return r;
        },
      }
      : {}),
  };

  return {
    hook: wrapped,
    async flush(): Promise<boolean> {
      if (pending.length === 0) return false;
      const batch = pending.splice(0, pending.length);
      await Promise.all(batch);
      return true;
    },
  };
}
