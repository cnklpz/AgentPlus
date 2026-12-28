import { describe, expect, it } from "vitest";
import type { AttributionSample, AttributionTarget } from "../api";
import type { Engine, EngineAnalysis } from "./engines";
import { CancelToken } from "./run";
import { type BatchTask, runBatchAttribution } from "./batch";

const makeTarget = (agent: string, provider: string, model: string): AttributionTarget => ({
  agent,
  provider,
  entry: null,
  model,
  api: "chat",
  url: `https://${provider}.example.com/v1/chat/completions`,
  hasKey: true,
  gateway: null,
  blocked: null,
  fp: `${agent}:${provider}:${model}`,
});

const makeTask = (provider: string, model = "gpt-6.3-astra"): BatchTask => ({
  key: `codex:${provider}`,
  agent: "codex",
  provider,
  providerName: provider.toUpperCase(),
  model,
  target: makeTarget("codex", provider, model),
});

const fakeEngine = (id: "modeltrace" | "dubias"): Engine => ({
  id,
  generate: (count) => Array.from({ length: count }, (_, i) => ({ id: `${id}-${i}`, expectedCount: 100, prompt: `p-${i}` })),
  analyze: (outputs): EngineAnalysis => ({
    results: [{ model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", family: "gpt", familyName: "GPT", probability: 0.95 }],
    usedOutputs: outputs.length,
    verdict: "scored",
    families: [{ family: "gpt", displayName: "GPT", probability: 0.95 }],
  }),
});

const validText = Array.from({ length: 100 }, (_, i) => (i % 355) + 1).join(", ");
const okSample: AttributionSample = { ok: true, text: validText, kind: null, error: null, status: 200, requests: 1, ms: 10, usage: null };

describe("runBatchAttribution", () => {
  it("runs multiple providers with bounded concurrency and records each finished engine", async () => {
    const tasks = [makeTask("p1"), makeTask("p2"), makeTask("p3"), makeTask("p4")];
    const plan = [
      { id: "modeltrace" as const, engine: fakeEngine("modeltrace"), candidate: "gpt-6.3-astra", bank: "aaa" },
      { id: "dubias" as const, engine: fakeEngine("dubias"), candidate: "gpt-6.3-astra", bank: "bbb" },
    ];
    let inFlight = 0;
    let maxInFlight = 0;
    const finished: string[] = [];
    const results = await runBatchAttribution({
      tasks,
      plan,
      runs: 1,
      concurrency: 2,
      token: new CancelToken(),
      sample: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return okSample;
      },
      onFinishedEngine: (task, p, r) => finished.push(`${task.provider}:${p.id}:${r.valid}`),
    });

    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(results).toHaveLength(4);
    expect(results.every((r) => r.status === "done")).toBe(true);
    expect(results.every((r) => r.reports.modeltrace?.valid === 1 && r.reports.dubias?.valid === 1)).toBe(true);
    expect(finished).toHaveLength(8);
  });

  it("cancels in-flight and queued tasks cleanly when the token fires", async () => {
    const tasks = [makeTask("p1"), makeTask("p2"), makeTask("p3")];
    const plan = [{ id: "modeltrace" as const, engine: fakeEngine("modeltrace"), candidate: "gpt-6.3-astra", bank: "aaa" }];
    const token = new CancelToken();
    const results = await runBatchAttribution({
      tasks,
      plan,
      runs: 1,
      concurrency: 1,
      token,
      sample: async () => {
        token.cancel();
        return new Promise<AttributionSample>(() => {});
      },
    });
    expect(results.map((r) => r.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(results[0].reports.modeltrace?.cancelled).toBe(true);
    expect(results[1].reports.modeltrace).toBeUndefined();
  });
});
