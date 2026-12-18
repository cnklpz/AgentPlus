// Scoring against the downloaded Dubias bank, with Dubias's own code (./dubias, verbatim).
// Loaded on demand by dubias.ts: the copied code carries a WebAssembly kernel.
import type { Challenge } from "./challenge";
import { AttributionError, type Output, minimumNumbers } from "./core";
import { type Engine, type EngineAnalysis, type Verdict, familyTotals } from "./engines";
import { generateChallenges } from "./dubias/challenge-browser.js";
import { decodeDetector } from "./dubias/detector-codec";
import { parseNumbers } from "./dubias/fingerprint-core.js";
import { type SharedDetector, analyzeSharedOutputs, supportsSharedDetector } from "./dubias/shared-detector";
import type { Analysis, Bank } from "./dubias/types";

/** Decodes the detector file and checks it belongs to `bank`; throws `bankInvalid` otherwise. */
export function decode(bank: Bank, bytes: Uint8Array): SharedDetector {
  let detector: SharedDetector;
  try {
    detector = decodeDetector(bytes);
  } catch {
    throw new AttributionError("bankInvalid", "shared_detector.bin");
  }
  if (!supportsSharedDetector(bank, detector)) throw new AttributionError("bankInvalid", "shared_detector.bin ≠ unified_bank.json");
  return detector;
}

/**
 * Scores like Dubias's SDK in its default (relaxed) mode: numbers past the requested count are
 * cut, an answer too short counts as missing, and fewer than three valid answers give a
 * ranking without probabilities.
 */
export function analyzeDubias(outputs: readonly Output[], bank: Bank, detector: SharedDetector): EngineAnalysis {
  const prepared = outputs.map(({ text, expectedCount }) => {
    const numbers = parseNumbers(text);
    if (numbers.length < minimumNumbers(expectedCount)) return { text: "", expected_count: expectedCount };
    return { text: numbers.length > expectedCount ? numbers.slice(0, expectedCount).join(", ") : text, expected_count: expectedCount };
  });
  if (!prepared.some((o) => o.text)) throw new AttributionError("noValidOutputs");
  let a: Analysis;
  try {
    a = analyzeSharedOutputs(prepared, bank, detector, { allowPartial: true });
  } catch (e) {
    throw new AttributionError("bankInvalid", e instanceof Error ? e.message : String(e));
  }
  if (a.decision === "unscorable") throw new AttributionError("noValidOutputs");
  const verdict: Verdict = a.decision === "not_model" ? "notModel"
    : a.decision === "partial" ? "partial"
    : a.probability_status === "reference_calibrated" ? "scored" : "uncalibrated";
  const results = a.results.map((r) => ({
    model: r.model, displayName: r.display_name, family: r.family, familyName: r.family_name,
    probability: verdict === "scored" ? r.probability : null,
  }));
  return { results, usedOutputs: a.used_outputs, verdict, families: familyTotals(results) };
}

export function dubiasEngine(bank: Bank, bytes: Uint8Array): Engine {
  const detector = decode(bank, bytes);
  return {
    id: "dubias",
    generate: (count): Challenge[] => generateChallenges(count).map((c) => ({ id: c.id, expectedCount: c.expected_count, prompt: c.prompt })),
    analyze: (outputs) => analyzeDubias(outputs, bank, detector),
  };
}
