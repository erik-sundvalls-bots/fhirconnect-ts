export type * from "./types.ts";
import type { Compile } from "./types.ts";

/** WP2 replaces this stub. */
export const compile: Compile = (_set, _contextName, _template, _opts) => {
  throw new Error("fc-not-implemented: compile (WP2)");
};
