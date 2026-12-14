/**
 * Compact R4 element table: relative element path (`component.code`, `value[x]`) →
 * `[type codes, flags, contentReference?]`. `flags` bit 0 (1) = repeating (`max === "*"`), bit 1 (2) = required (`min >= 1`).
 * `id`, `extension` and `modifierExtension` below the root are implicit (handled by the builder, not stored).
 */
export type ElementRow = readonly [types: string[], flags: 0 | 1 | 2 | 3, contentRef?: string];
export type ElementTable = Record<string, ElementRow>;
