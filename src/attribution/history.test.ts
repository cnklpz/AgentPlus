import { describe, expect, it } from "vitest";
import raw from "./unified_bank.json?raw";
import reference from "./fixtures/reference.json";
import type { AttributionSample, AttributionTarget } from "../api";
import { BANK_SOURCE, parseBank } from "./bank";
import { loadEngine } from "./core";
import type { Challenge } from "./challenge";
import { modelTraceEngine } from "./engines";
import { type HistoryEntry, engineOf, historyEntry, outcome, parseHistory, summarize } from "./history";
import { CancelToken, runAttribution } from "./run";

const bank = parseBank(raw);
const engine = modelTraceEngine(bank);
await loadEngine();
const c = reference.cases.find((x) => x.name === "answers from different candidates")!;
const challenges: Challenge[] = c.outputs.map((o, i) => ({ id: `c${i}`, expectedCount: o.expected_count, prompt: `p${i}` }));
const ok = (text: string): AttributionSample => ({ ok: true, text, kind: null, error: null, status: 200, requests: 1, ms: 5, usage: null });
const target: AttributionTarget = {
  agent: "codex", provider: "relay", entry: "agentplus", model: "openai/gpt-5.4", api: "responses", url: "https://relay.example.com/v1/responses",
  hasKey: true, gateway: null, blocked: null, fp: "f",
};

async function report(replies: AttributionSample[]) {
  return runAttribution({ runs: 3, engine, sample: async (x) => replies[Number(x.id.slice(1))], token: new CancelToken(), challenges });
}

/** As the backend returns it: stamped, and through JSON. */
const stored = (e: object, at = 1_700_000_000_000): unknown => JSON.parse(JSON.stringify({ ...e, id: String(at), at }));

describe("history entries", () => {
  it("keep the tested model's own probability, not the winner's", async () => {
    const r = await report(c.outputs.map((o) => ok(o.text)));
    const e = historyEntry("modeltrace", target, "Relay", "gpt-5.4", r, BANK_SOURCE.commit);
    const want = (c.result as { results: { model: string; probability: number }[] }).results;
    const rank = want.findIndex((x) => x.model === "gpt-5.4") + 1;
    expect(rank).toBeGreaterThan(1);
    expect(e.scores!.own).toEqual({ probability: want[rank - 1].probability, rank });
    expect(e.scores!.top.map((x) => x.model)).toEqual(want.slice(0, 3).map((x) => x.model));
    expect(e.scores!.candidates).toBe(22);
    const ref = c.result as { unknown_probability: number; reject_reason: string | null };
    expect(e.scores!.unknown).toBeCloseTo(ref.unknown_probability, 12);
    expect(e.scores!.decision).toEqual({ accepted: false, model: null, reason: "outsideLibrary" });
    expect(e.scores!.calibration).toBeUndefined();
    expect(e.scores!.verdict).toBe("scored");
    expect([e.v, e.engine, engineOf(e)]).toEqual([2, "modeltrace", "modeltrace"]);
    expect([e.model, e.candidate, e.provider, e.forward, e.bank]).toEqual(["openai/gpt-5.4", "gpt-5.4", "relay", null, BANK_SOURCE.commit]);
    expect(outcome(e)).toBe("complete");
    // No answer text is kept.
    expect(JSON.stringify(e)).not.toContain(c.outputs[0].text.slice(0, 40));
  });

  it("record partial, failed and cancelled runs as such", async () => {
    const fail: AttributionSample = { ok: false, text: null, kind: "timeout", error: "timed out", status: null, requests: 1, ms: 300_000, usage: null };
    const partial = summarize(await report([ok(c.outputs[0].text), fail, ok(c.outputs[2].text)]), "gpt-5.4");
    expect([outcome(partial), partial.valid]).toEqual(["incomplete", 2]);
    const failed = summarize(await report([fail, fail, fail]), "gpt-5.4");
    expect([outcome(failed), failed.scores]).toEqual(["failed", null]);
    const token = new CancelToken();
    token.cancel();
    const cancelled = summarize(await runAttribution({ runs: 1, engine, sample: async () => fail, token, challenges: challenges.slice(0, 1) }), "gpt-5.4");
    expect(outcome(cancelled)).toBe("cancelled");
  });

  it("read back only whole entries of this version, newest first", async () => {
    const e = historyEntry("modeltrace", target, null, "gpt-5.4", await report(c.outputs.map((o) => ok(o.text))), BANK_SOURCE.commit);
    const older = stored(e, 1000), newer = stored({ ...e, model: "gpt-5.4" }, 2000);
    const got = parseHistory([older, "junk", null, stored({ ...e, v: 3 }), stored({ ...e, rows: [{ index: 1 }] }),
      stored({ ...e, scores: { ...e.scores, own: { probability: 2, rank: 1 } } }), newer]);
    expect(got.map((x: HistoryEntry) => x.at)).toEqual([2000, 1000]);
    expect(got[1]).toEqual(older);
    // A damaged verdict is left out too.
    expect(parseHistory([stored({ ...e, scores: { ...e.scores, unknown: 1.5 } }), stored({ ...e, scores: { ...e.scores, decision: { accepted: "yes" } } })])).toEqual([]);
  });

  it("still reads entries kept with the older bank (calibration, no verdict)", () => {
    const old = {
      v: 1, id: "1", at: 1000, agent: "codex", provider: "relay", providerName: null, model: "gpt-5.5", candidate: "gpt-5.5", api: "responses",
      url: "https://relay.example.com/v1/responses", forward: null, bank: "6cd4a8ff0f3f4e49d6d6969dd2fbadfa1569fde2",
      requested: 1, requests: 1, requestsExact: true, valid: 1, cancelled: false,
      rows: [{ index: 1, expectedCount: 300, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 5, parsedNumbers: 300, minimumNumbers: 165 }],
      scores: {
        own: { probability: 0.9, rank: 1 }, candidates: 18, top: [{ model: "gpt-5.5", displayName: "gpt-5.5", probability: 0.9 }],
        families: [{ family: "gpt", displayName: "GPT", probability: 0.95 }], calibration: { queries: "1", beta: 1.2 },
      },
    };
    const [got] = parseHistory([old]);
    expect(got.scores!.calibration).toEqual({ queries: "1", beta: 1.2 });
    expect(got.scores!.decision).toBeUndefined();
    expect(parseHistory([{ ...old, scores: { ...old.scores, calibration: { queries: 1 } } }])).toEqual([]);
  });
  it("read Dubias's ranking-only results, and only as Dubias's", async () => {
    const e = stored(historyEntry("modeltrace", target, null, "gpt-5.4", await report(c.outputs.map((o) => ok(o.text))), BANK_SOURCE.commit)) as HistoryEntry;
    const ranked = { ...e.scores!, own: { probability: null, rank: 2 }, top: e.scores!.top.map((x) => ({ ...x, probability: null })), families: [], verdict: "partial" };
    const dubias = { ...e, engine: "dubias", bank: "99c77bca4a9e07c9d17b9f3e44fd0c274e3356b7", scores: ranked };
    const [got] = parseHistory([dubias]);
    expect([engineOf(got), got.scores!.own, got.scores!.verdict]).toEqual(["dubias", { probability: null, rank: 2 }, "partial"]);
    // A null probability is only Dubias's; an unknown engine, a v1 entry naming one, or a bad verdict is left out.
    expect(parseHistory([{ ...dubias, engine: "modeltrace" }, { ...dubias, engine: "other" }, { ...e, engine: undefined },
      { ...e, v: 1, engine: "modeltrace" }, { ...dubias, scores: { ...ranked, verdict: "maybe" } }])).toEqual([]);
    expect(engineOf({ ...e, v: 1, engine: undefined } as HistoryEntry)).toBe("modeltrace");
  });
});
