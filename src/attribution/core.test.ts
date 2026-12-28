// The wrapper around the copied ModelTrace core against the ORIGINAL core's results:
// fixtures/reference.json holds fixed answers and what the reference computed for them
// (scripts/attribution-fixtures.mjs), so these tests don't compare the code with itself.
import { describe, expect, it } from "vitest";
import raw from "./unified_bank.json?raw";
import coreSource from "./fingerprint-core.js?raw";
import backend from "../../src-tauri/src/attribution_bank.rs?raw";
import reference from "./fixtures/reference.json";
import { BANK_SOURCE, parseBank } from "./bank";
import { AttributionError, analyzeOutputs, candidateStanding, loadEngine, minimumNumbers, parseNumbers } from "./core";

/** Upstream `static/fingerprint-core.js` at the pinned commit (LF line ends). */
const CORE_SHA256 = "9157015eff889a6dbd8c3a926947610a007609918cc34bbd3d6aa2dc5baa59bf";

const bank = parseBank(raw);
await loadEngine();
type RefResult = {
  model: string; display_name: string; probability: number; in_library_probability: number; profile_similarity: number;
  score: number; family: string; family_name: string; conditional_probability: number;
};
type RefScored = {
  results: RefResult[]; used_outputs: number; prediction: string; probability: number;
  decision: "accept" | "reject"; accepted_model: string | null; reject_reason: string | null;
  unknown_probability: number; runner_up_candidate: string | null; runner_up_probability: number;
  rival_dominance_ratio: number; unknown_dominance_ratio: number;
  thresholds: { tau_abs: number; dom_rival: number; dom_u: number };
  diagnostics: { index: number; parsed_numbers: number; minimum_numbers: number; accepted: boolean }[];
  family_probabilities: { family: string; display_name: string; probability: number }[];
};
type RefCase = { name: string; outputs: { text: string; expected_count: number }[]; result: { error: string } | RefScored };
const cases = reference.cases as RefCase[];
const outputsOf = (c: RefCase) => c.outputs.map((o) => ({ text: o.text, expectedCount: o.expected_count }));
const scored = cases.filter((c): c is RefCase & { result: RefScored } => !("error" in c.result));
const byName = (n: string) => scored.find((c) => c.name === n)!;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text.replace(/\r\n/g, "\n")));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function gitBlob(text: string): Promise<string> {
  const body = new TextEncoder().encode(text.replace(/\r\n/g, "\n"));
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("copied core", () => {
  it("is the pinned upstream file, byte for byte (ignoring CRLF from checkout)", async () => {
    expect(await sha256(coreSource)).toBe(CORE_SHA256);
    const coreBlob = await gitBlob(coreSource);
    const bankBlob = await gitBlob(raw);
    expect(backend).toContain(`("fingerprint-core.js", "${coreBlob}")`);
    expect(backend).toContain(`MT_BUILTIN_BLOB: &str = "${bankBlob}"`);
    expect(bankBlob).toBe(BANK_SOURCE.blob);
  });
});

describe("reference fixture", () => {
  it("comes from the pinned commit and covers accepted and rejected results", () => {
    expect(reference.source.commit).toBe(BANK_SOURCE.commit);
    expect(new Set(scored.map((c) => c.result.reject_reason))).toEqual(new Set([null, "outside_library_or_incompatible", "insufficient_margin_over_rival"]));
  });
});

describe("parseNumbers", () => {
  it.each(reference.parse.map((p) => [p.text, p.numbers] as const))("parses %j like the reference", (text, numbers) => {
    expect(parseNumbers(text)).toEqual(numbers);
  });
});

describe("minimumNumbers", () => {
  it("is max(80, ceil(0.55 × expected)), 80 without a count", () => {
    expect([0, 100, 145, 146, 292, 300, 342].map(minimumNumbers)).toEqual([80, 80, 80, 81, 161, 165, 189]);
  });

  it("agrees with the reference's diagnostics", () => {
    for (const c of scored) c.result.diagnostics.forEach((d, i) => expect(minimumNumbers(c.outputs[i].expected_count)).toBe(d.minimum_numbers));
  });
});

describe("analyzeOutputs", () => {
  it.each(scored.map((c) => [c.name, c] as const))("matches the reference: %s", (_name, c) => {
    const want = c.result;
    const got = analyzeOutputs(outputsOf(c), bank);
    expect(got.usedOutputs).toBe(want.used_outputs);
    expect(got.diagnostics).toEqual(want.diagnostics.map((d) => ({ index: d.index, parsedNumbers: d.parsed_numbers, minimumNumbers: d.minimum_numbers, accepted: d.accepted })));
    expect(got.results.map((r) => r.model)).toEqual(want.results.map((r) => r.model));
    got.results.forEach((r, i) => {
      const w = want.results[i];
      expect(r.displayName).toBe(w.display_name);
      expect(r.family).toBe(w.family);
      expect(r.familyName).toBe(w.family_name);
      expect(r.probability).toBeCloseTo(w.probability, 12);
      expect(r.inLibraryProbability).toBeCloseTo(w.in_library_probability, 12);
      expect(r.score).toBeCloseTo(w.score, 10);
      expect(r.profileSimilarity).toBeCloseTo(w.profile_similarity, 12);
      expect(r.conditionalProbability).toBeCloseTo(w.conditional_probability, 12);
    });
    expect(got.results[0].model).toBe(want.prediction);
    expect(got.unknownProbability).toBeCloseTo(want.unknown_probability, 12);
    expect(got.decision.accepted).toBe(want.decision === "accept");
    expect(got.decision.model).toBe(want.accepted_model);
    expect(got.decision.runnerUp).toBe(want.runner_up_candidate);
    expect(got.decision.runnerUpProbability).toBeCloseTo(want.runner_up_probability, 12);
    expect(got.decision.rivalRatio).toBeCloseTo(want.rival_dominance_ratio, 6);
    expect(got.decision.unknownRatio).toBeCloseTo(want.unknown_dominance_ratio, 6);
    expect(got.decision.thresholds).toEqual({ tauAbs: want.thresholds.tau_abs, domRival: want.thresholds.dom_rival, domU: want.thresholds.dom_u });
    expect(got.families.map((f) => f.family)).toEqual(want.family_probabilities.map((f) => f.family));
    got.families.forEach((f, i) => expect(f.probability).toBeCloseTo(want.family_probabilities[i].probability, 12));
  });

  it("names a candidate only when accepted, with a reason code otherwise", () => {
    const sol = analyzeOutputs(outputsOf(byName("gpt-6.2-sol, three answers")), bank).decision;
    expect(sol).toMatchObject({ accepted: true, model: "gpt-6.2-sol", reason: null });
    expect(analyzeOutputs(outputsOf(byName("too close to a sibling")), bank).decision).toMatchObject({ accepted: false, model: null, reason: "rivalTooClose" });
    expect(analyzeOutputs(outputsOf(byName("answers from different candidates")), bank).decision).toMatchObject({ accepted: false, model: null, reason: "outsideLibrary" });
  });

  it("leaves part of the probability to an unknown source, and the rest sums to 1 with it", () => {
    for (const c of scored) {
      const a = analyzeOutputs(outputsOf(c), bank);
      expect(a.unknownProbability).toBeGreaterThanOrEqual(0);
      expect(a.results.reduce((s, r) => s + r.probability, 0) + a.unknownProbability).toBeCloseTo(1, 12);
      expect(a.results.reduce((s, r) => s + r.inLibraryProbability, 0)).toBeCloseTo(1, 12);
    }
  });

  it("sums a family's probabilities, and conditional shares stay within the family", () => {
    const a = analyzeOutputs(outputsOf(byName("gpt-6.2-sol, three answers")), bank);
    for (const f of a.families) {
      const members = a.results.filter((r) => r.family === f.family);
      expect(f.probability).toBeCloseTo(members.reduce((s, r) => s + r.probability, 0), 14);
      expect(members.reduce((s, r) => s + r.conditionalProbability, 0)).toBeCloseTo(1, 12);
    }
  });

  it("scores only the answers that count: a too-short one changes nothing", () => {
    const c = byName("one of three too short");
    const counted = c.outputs.filter((_, i) => c.result.diagnostics[i].accepted);
    const without = analyzeOutputs(counted.map((o) => ({ text: o.text, expectedCount: o.expected_count })), bank);
    const all = analyzeOutputs(outputsOf(c), bank);
    expect(all.usedOutputs).toBe(2);
    expect(without.results[0].probability).toBeCloseTo(all.results[0].probability, 14);
  });

  it("fails without a valid answer, and never makes up a score", () => {
    const none = cases.find((c) => c.name === "nothing usable")!;
    expect("error" in none.result).toBe(true);
    expect(() => analyzeOutputs(outputsOf(none), bank)).toThrowError(expect.objectContaining({ code: "noValidOutputs" }));
    expect(() => analyzeOutputs([], bank)).toThrowError(expect.objectContaining({ code: "noValidOutputs" }));
  });

  it("reports a bank the core can't decode as damaged", () => {
    const broken = JSON.parse(raw);
    broken.v6_portable.pvs = "nope";
    const c = byName("one answer");
    expect(() => analyzeOutputs(outputsOf(c), broken)).toThrow(AttributionError);
    expect(() => analyzeOutputs(outputsOf(c), broken)).toThrowError(expect.objectContaining({ code: "bankInvalid" }));
  });
});

describe("candidateStanding", () => {
  it("reports the tested model's own probability when it isn't the best match", () => {
    const c = byName("too close to a sibling");
    const a = analyzeOutputs(outputsOf(c), bank);
    const want = c.result.results.findIndex((r) => r.model === "gpt-6.1-sol");
    expect(want).toBeGreaterThan(0);
    const s = candidateStanding(a, "gpt-6.1-sol")!;
    expect(s.rank).toBe(want + 1);
    expect(s.result.probability).toBeCloseTo(c.result.results[want].probability, 12);
    expect(s.result.probability).toBeLessThan(a.results[0].probability);
    expect(candidateStanding(a, "no-such-model")).toBeNull();
  });
});
