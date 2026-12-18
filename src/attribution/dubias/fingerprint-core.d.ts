// Types for fingerprint-core.js, copied verbatim from Dubias (see ../NOTICE.md).

export const VALUE_MIN: number;
export const VALUE_MAX: number;
export const DIMENSION: number;
export const ALPHA: number;

export function parseNumbers(text: string): number[];
export function requestedNumbers(numbers: number[], expectedCount: number): number[];
export function countNumbers(numbers: readonly number[]): number[];
export function hellingerFeature(counts: readonly number[]): number[];
export function orderedBlockFeature(numbers: readonly number[]): number[];
export function robustScoreNumbers(numbers: readonly number[], bank: unknown): number[];
