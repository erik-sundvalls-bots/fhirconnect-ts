export type * from "./types.ts";
import type { ParseMappingFile } from "./types.ts";

/** WP1 replaces this stub. */
export const parseMappingFile: ParseMappingFile = (_path, _text, _opts) => {
  throw new Error("fc-not-implemented: parseMappingFile (WP1)");
};
