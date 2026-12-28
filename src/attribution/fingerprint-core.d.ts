// Types for fingerprint-core.js, the ModelTrace scoring core copied verbatim (see NOTICE.md).
// Only what AgentPlus calls is declared; field names are the reference's own.

export const VALUE_MIN: number;
export const VALUE_MAX: number;
export const DIMENSION: number;

export interface OperatingPoint {
  id: string;
  label: string;
  tau_abs: number;
  dom_rival: number;
  dom_u: number;
}

export const OPERATING_POINTS: Record<"relaxed" | "default" | "strict", OperatingPoint>;

export function parseNumbers(text: string): number[];
export function countNumbers(numbers: readonly number[]): number[];

export interface GlobalOutput {
  text: string;
  expected_count: number;
}

export interface GlobalResult {
  model: string;
  display_name: string;
  probability: number;
  in_library_probability: number;
  profile_similarity: number;
  score: number;
  family: string;
  family_name: string;
  conditional_probability: number;
}

export type RejectReason = "outside_library_or_incompatible" | "insufficient_margin_over_rival" | "below_absolute_probability_floor";

export interface GlobalAnalysis {
  prediction: string;
  probability: number;
  in_library_probability: number;
  decision: "accept" | "reject";
  accepted_model: string | null;
  reject_reason: RejectReason | null;
  unknown_probability: number;
  known_total_probability: number;
  runner_up_candidate: string | null;
  runner_up_probability: number;
  rival_dominance_ratio: number;
  unknown_dominance_ratio: number;
  decision_checks?: { tau_abs: boolean; dom_rival: boolean; dom_u: boolean };
  operating_point: string;
  thresholds: { tau_abs: number; dom_rival: number; dom_u: number };
  used_outputs: number;
  results: GlobalResult[];
  diagnostics: { index: number; parsed_numbers: number; minimum_numbers: number; accepted: boolean }[];
  family_probabilities: { family: string; display_name: string; probability: number }[];
}

export function analyzeGlobalOutputs(outputs: readonly GlobalOutput[], bank: unknown, options?: { operating_point?: string }): GlobalAnalysis;
