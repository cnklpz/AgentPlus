// The fingerprint banks an attribution test can score against, behind one interface: each
// writes its own challenges (its bank was enrolled with them, so answers to one bank's
// prompts are never scored against the other) and scores the valid answers.
//
// - ModelTrace: ships with the app (bank.ts, core.ts).
// - Dubias: downloaded from GitHub on request (dubias.ts), updated more often.
import type { Bank } from "./bank";
import { type Challenge, generateChallenges } from "./challenge";
import { type Output, type RejectCode, analyzeOutputs } from "./core";

export type EngineId = "modeltrace" | "dubias";
export const ENGINE_IDS: readonly EngineId[] = ["modeltrace", "dubias"];
export const ENGINE_NAMES: Readonly<Record<EngineId, string>> = { modeltrace: "ModelTrace", dubias: "Dubias" };

/** A candidate as scored; `probability` is null when the bank gave a ranking only. */
export interface Ranked {
  model: string;
  displayName: string;
  family: string;
  familyName: string;
  probability: number | null;
}

/**
 * How a bank scored the answers:
 * - `scored`: probabilities for every candidate.
 * - `partial`: Dubias ranked fewer than three valid answers; no probabilities.
 * - `uncalibrated`: Dubias's calibration doesn't match its detector; no probabilities.
 * - `notModel`: Dubias found the numbers unlike any model's (a program, a sort, a shuffle); no ranking.
 */
export type Verdict = "scored" | "partial" | "uncalibrated" | "notModel";

export interface EngineAnalysis {
  /** Best first. Empty for `notModel`. */
  results: Ranked[];
  usedOutputs: number;
  verdict: Verdict;
  /** Probability by family, when there are probabilities. */
  families: { family: string; displayName: string; probability: number }[];
  /** ModelTrace: the share of a source outside the bank. Dubias's probabilities are closed-set. */
  unknown?: number;
  /** ModelTrace: whether the top candidate leads clearly enough to be named. */
  decision?: { accepted: boolean; model: string | null; reason: RejectCode | null };
}

export interface Engine {
  id: EngineId;
  /** `count` fresh challenges in this bank's own wording. */
  generate(count: number): Challenge[];
  /** Scores the valid answers together. Throws `AttributionError("noValidOutputs")` for none. */
  analyze(outputs: readonly Output[]): EngineAnalysis;
}

export function modelTraceEngine(bank: Bank): Engine {
  return {
    id: "modeltrace",
    generate: (count) => generateChallenges(count),
    analyze: (outputs) => {
      const a = analyzeOutputs(outputs, bank);
      return {
        results: a.results.map((r) => ({ model: r.model, displayName: r.displayName, family: r.family, familyName: r.familyName, probability: r.probability })),
        usedOutputs: a.usedOutputs,
        verdict: "scored",
        families: a.families.map((f) => ({ ...f })),
        unknown: a.unknownProbability,
        decision: { accepted: a.decision.accepted, model: a.decision.model, reason: a.decision.reason },
      };
    },
  };
}

/** Sums the candidates' probabilities by family, most probable first; none without probabilities. */
export function familyTotals(results: readonly Ranked[]): EngineAnalysis["families"] {
  const by = new Map<string, { family: string; displayName: string; probability: number }>();
  for (const r of results) {
    if (r.probability === null) return [];
    const f = by.get(r.family) ?? { family: r.family, displayName: r.familyName, probability: 0 };
    f.probability += r.probability;
    by.set(r.family, f);
  }
  return [...by.values()].sort((a, b) => b.probability - a.probability);
}
