// Number fingerprint scoring. The scoring itself is ModelTrace's own JavaScript core, copied
// verbatim into fingerprint-core.js (see NOTICE.md); this module checks which answers count,
// calls it, and turns its result into camelCase fields with stable codes instead of text.
// The core is a separate chunk (it builds lookup tables when loaded), loaded with the bank.

import type { Bank } from "./bank";
import type { RejectReason } from "./fingerprint-core.js";

type Engine = typeof import("./fingerprint-core.js");

export const VALUE_MIN = 1;
export const VALUE_MAX = 355;
export const DIMENSION = VALUE_MAX - VALUE_MIN + 1;

/** Answers shorter than this never count, whatever the requested length. */
export const MIN_NUMBERS = 80;

export type AttributionErrorCode = "noValidOutputs" | "bankInvalid" | "bankMissing";

/** A failure the UI words itself; `detail` is technical (a path in the bank), not translated. */
export class AttributionError extends Error {
  constructor(readonly code: AttributionErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "AttributionError";
  }
}

let engine: Engine | null = null;
let loadingEngine: Promise<Engine> | null = null;

/** Loads the scoring core once; `analyzeOutputs` needs it. */
export function loadEngine(): Promise<Engine> {
  loadingEngine ??= import("./fingerprint-core.js")
    .then((m) => (engine = m))
    .catch(() => {
      loadingEngine = null;
      throw new AttributionError("bankMissing", "fingerprint-core.js");
    });
  return loadingEngine;
}

/**
 * The longest run of in-range integers, as the reference parses an answer. A letter (any
 * script) between two numbers splits runs; numbers outside 1..355 are skipped without
 * splitting. Only ASCII digits count.
 */
export function parseNumbers(text: string): number[] {
  const source = String(text);
  const runs: number[][] = [];
  let current: number[] = [];
  let previousEnd = 0;
  for (const match of source.matchAll(/\d+/g)) {
    const at = match.index ?? 0;
    const separator = source.slice(previousEnd, at);
    const value = Number(match[0]);
    if (current.length && /\p{L}/u.test(separator)) {
      runs.push(current);
      current = [];
    }
    if (value >= VALUE_MIN && value <= VALUE_MAX) current.push(value);
    previousEnd = at + match[0].length;
  }
  if (current.length) runs.push(current);
  return runs.reduce<number[]>((best, run) => (run.length > best.length ? run : best), []);
}

/** How many parsed numbers an answer needs to count: max(80, ceil(0.55 × requested)). */
export function minimumNumbers(expectedCount: number): number {
  return expectedCount ? Math.max(MIN_NUMBERS, Math.ceil(expectedCount * 0.55)) : MIN_NUMBERS;
}

/** One answer to score: its full text and the count the challenge asked for. */
export interface Output {
  text: string;
  expectedCount: number;
}

export interface Diagnostic {
  index: number;
  parsedNumbers: number;
  minimumNumbers: number;
  accepted: boolean;
}

export interface CandidateResult {
  model: string;
  displayName: string;
  /** Absolute probability: the candidates' probabilities and `unknownProbability` sum to 1. */
  probability: number;
  /** The share among the bank's candidates only, as if the answers had to come from one of them. */
  inLibraryProbability: number;
  /** Distribution similarity of the pooled answers to the candidate's enrolled numbers; not a probability. */
  profileSimilarity: number;
  /** The reference's raw score (before the softmax). */
  score: number;
  family: string;
  familyName: string;
  /** probability ÷ the family's total: the share within its family only, not a global probability. */
  conditionalProbability: number;
}

export interface FamilyResult {
  family: string;
  displayName: string;
  /** Sum of the absolute probabilities of the family's candidates. */
  probability: number;
}

/** Why the reference declined to name a model. */
export type RejectCode = "outsideLibrary" | "rivalTooClose" | "belowFloor";

const REJECT_CODES: Record<RejectReason, RejectCode> = {
  outside_library_or_incompatible: "outsideLibrary",
  insufficient_margin_over_rival: "rivalTooClose",
  below_absolute_probability_floor: "belowFloor",
};

export interface Decision {
  /** The top candidate leads clearly enough to be named. */
  accepted: boolean;
  /** The named candidate when accepted. */
  model: string | null;
  reason: RejectCode | null;
  runnerUp: string | null;
  runnerUpProbability: number;
  /** Top candidate ÷ runner-up, and top candidate ÷ the unknown source. */
  rivalRatio: number;
  unknownRatio: number;
  /** What `accepted` needs: probability ≥ tauAbs, rivalRatio ≥ domRival, unknownRatio ≥ domU. */
  thresholds: { tauAbs: number; domRival: number; domU: number };
}

export interface Analysis {
  /** Candidates, most probable first. */
  results: CandidateResult[];
  usedOutputs: number;
  diagnostics: Diagnostic[];
  /** Probability that the answers come from no candidate in the bank. */
  unknownProbability: number;
  decision: Decision;
  families: FamilyResult[];
}

/**
 * Scores the valid answers together with the reference core (the default operating point).
 * Throws `noValidOutputs` when no answer is long enough, `bankMissing` before `loadEngine`
 * has finished, and `bankInvalid` when the core fails on the bank.
 */
export function analyzeOutputs(outputs: readonly Output[], bank: Bank): Analysis {
  const diagnostics: Diagnostic[] = outputs.map((item, index) => {
    const parsed = parseNumbers(item.text || "").length;
    const minimum = minimumNumbers(Number(item.expectedCount || 0));
    return { index, parsedNumbers: parsed, minimumNumbers: minimum, accepted: parsed >= minimum };
  });
  if (!diagnostics.some((d) => d.accepted)) throw new AttributionError("noValidOutputs");
  if (!engine) throw new AttributionError("bankMissing", "fingerprint-core.js");

  let a;
  try {
    a = engine.analyzeGlobalOutputs(outputs.map((o) => ({ text: o.text || "", expected_count: Number(o.expectedCount || 0) })), bank);
  } catch (e) {
    throw new AttributionError("bankInvalid", e instanceof Error ? e.message : String(e));
  }
  return {
    results: a.results.map((r) => ({
      model: r.model,
      displayName: r.display_name,
      probability: r.probability,
      inLibraryProbability: r.in_library_probability,
      profileSimilarity: r.profile_similarity,
      score: r.score,
      family: r.family,
      familyName: r.family_name,
      conditionalProbability: r.conditional_probability,
    })),
    usedOutputs: a.used_outputs,
    diagnostics,
    unknownProbability: a.unknown_probability,
    decision: {
      accepted: a.decision === "accept",
      model: a.accepted_model,
      reason: a.reject_reason ? REJECT_CODES[a.reject_reason] : null,
      runnerUp: a.runner_up_candidate,
      runnerUpProbability: a.runner_up_probability,
      rivalRatio: a.rival_dominance_ratio,
      unknownRatio: a.unknown_dominance_ratio,
      thresholds: { tauAbs: a.thresholds.tau_abs, domRival: a.thresholds.dom_rival, domU: a.thresholds.dom_u },
    },
    families: a.family_probabilities.map((f) => ({ family: f.family, displayName: f.display_name, probability: f.probability })),
  };
}

/** A candidate's own absolute probability and 1-based rank (not the winner's), or null when absent. */
export function candidateStanding(a: Analysis, model: string): { result: CandidateResult; rank: number } | null {
  const index = a.results.findIndex((r) => r.model === model);
  return index < 0 ? null : { result: a.results[index], rank: index + 1 };
}
