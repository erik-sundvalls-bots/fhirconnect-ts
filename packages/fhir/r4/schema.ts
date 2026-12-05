/**
 * Compact R4 element table: relative element path (`component.code`, `value[x]`) →
 * `[type codes, repeating (0|1), contentReference?]`. `id`, `extension` and `modifierExtension`
 * below the root are implicit (handled by the builder, not stored).
 */
export type ElementRow = readonly [types: string[], repeating: 0 | 1, contentRef?: string];
export type ElementTable = Record<string, ElementRow>;
