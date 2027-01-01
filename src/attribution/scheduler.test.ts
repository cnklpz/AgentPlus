// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AttributionTarget, api } from "../api";
import type { BatchRunOptions } from "./batch";
import type { RunReport } from "./run";
import { type AttributionSchedule, type ScheduleTarget, SCHEDULE_VERSION } from "./schedule";

const mock = vi.hoisted(() => ({ answers: {} as Record<string, string>, during: undefined as (() => Promise<unknown>) | undefined }));
vi.mock("./bank", () => ({
  loadModelTrace: async () => ({ bank: { models: [] }, commit: "c" }),
  matchCandidate: (model: string) => ({ candidate: model, via: "exact" }),
}));
vi.mock("./batch", () => ({
  runBatchAttribution: async (o: BatchRunOptions) => {
    await mock.during?.();
    return o.tasks.map((task) => {
    const model = mock.answers[task.provider];
    const report = {
      requested: 3, requests: 3, requestsExact: true, valid: 3, cancelled: false, rows: [],
      analysis: {
        results: [{ model, displayName: model, family: "x", familyName: "X", probability: 0.95 }], usedOutputs: 3,
        verdict: "scored", families: [], decision: { accepted: true, model, reason: null },
      },
    } as unknown as RunReport;
    return { task, status: "done", runningEngine: null, reports: { modeltrace: report }, error: null };
    });
  },
}));
import { attributionScheduler } from "./scheduler";

const line = (provider: string): ScheduleTarget => ({ agent: "codex", provider, providerName: provider });

async function run(over: Partial<AttributionSchedule>, during?: () => Promise<unknown>, blocked?: string) {
  mock.during = during;
  let stored: unknown[] = [{
    v: SCHEDULE_VERSION, id: "s", name: "", enabled: true, model: "good", targets: [line("main")], mode: "modeltrace", runs: 3,
    intervalMinutes: 60, createdAt: 1, updatedAt: 1, lastRunAt: null, nextRunAt: null, lastRun: null, ...over,
  }];
  vi.spyOn(api, "attributionSchedules").mockImplementation(async () => stored);
  vi.spyOn(api, "attributionScheduleSave").mockImplementation(async (e) => (stored = [{ ...e, updatedAt: 2 }]));
  vi.spyOn(api, "attributionTarget").mockImplementation(async (agent, provider, model) => ({ agent, provider, model, blocked: provider === blocked ? { message: "no key" } : null }) as unknown as AttributionTarget);
  const use = vi.fn(async () => true);
  const notify = vi.fn();
  attributionScheduler.setLineHost({ open: () => ({ current: async () => "main", use }), notify });
  await attributionScheduler.reload();
  await attributionScheduler.runNow("s");
  return { use, notify, saved: attributionScheduler.getSnapshot().schedules[0] };
}

afterEach(() => {
  attributionScheduler.setLineHost(null);
  vi.restoreAllMocks();
});

describe("scheduled runs", () => {
  it("fail over to a matching backup and keep every result", async () => {
    mock.answers = { main: "other", b1: "other", b2: "good" };
    const { use, notify, saved } = await run({ failover: { backups: [line("b1"), line("b2")] } });
    expect(use.mock.calls).toEqual([[line("main"), line("b2")]]);
    expect(saved.lastRun?.targets.map((x) => x.provider)).toEqual(["main", "b1", "b2"]);
    expect(saved.lastRun?.targets.map((x) => x.results[0].kind)).toEqual(["mismatch", "mismatch", "match"]);
    expect(saved.lastRun?.failover).toEqual({ status: "switched", from: "main", to: "b2", error: null });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(saved.failover?.backups).toHaveLength(2);
  });

  it("test the backups each time, also while the main line matches", async () => {
    mock.answers = { main: "good", b1: "other", b2: "good" };
    const { use, saved } = await run({ failover: { backups: [line("b1"), line("b2")] } });
    expect(saved.lastRun?.targets.map((x) => [x.provider, x.results[0].kind])).toEqual([["main", "match"], ["b1", "mismatch"], ["b2", "match"]]);
    expect(use).not.toHaveBeenCalled();
    expect(saved.lastRun?.failover).toBeUndefined();
  });

  it("test every provider and switch nothing without failover", async () => {
    mock.answers = { main: "other", b1: "good" };
    const { use, saved } = await run({ targets: [line("main"), line("b1")] });
    expect(use).not.toHaveBeenCalled();
    expect(saved.lastRun?.targets).toHaveLength(2);
    expect(saved.lastRun?.failover).toBeUndefined();
  });

  it("skip a blocked backup", async () => {
    mock.answers = { main: "other", b2: "good" };
    const { use, saved } = await run({ failover: { backups: [line("b1"), line("b2")] } }, undefined, "b1");
    expect(use.mock.calls).toEqual([[line("main"), line("b2")]]);
    expect(saved.lastRun?.targets.find((x) => x.provider === "b1")?.outcome).toBe("blocked");
  });

  const edit = (over: object) => () => attributionScheduler.save({
    id: "s", name: "n", enabled: true, model: "good", targets: [line("main")], failover: { backups: [line("b1")] }, mode: "modeltrace", runs: 3, intervalMinutes: 60, ...over,
  });
  it.each([["stopped", async () => attributionScheduler.cancel("s")], ["turned off in the form", edit({ enabled: false })], ["given other settings", edit({ runs: 2 })]])(
    "switch nothing when %s meanwhile", async (_what, during) => {
      mock.answers = { main: "other", b1: "good" };
      const { use } = await run({ failover: { backups: [line("b1")] } }, during);
      expect(use).not.toHaveBeenCalled();
    });

  it("go on when only the name changed, and keep no result of an older setup", async () => {
    mock.answers = { main: "other", b1: "good" };
    const renamed = await run({ failover: { backups: [line("b1")] } }, edit({ name: "new" }));
    expect(renamed.use).toHaveBeenCalledTimes(1);
    expect(renamed.saved.name).toBe("new");
    const changed = await run({ failover: { backups: [line("b1")] } }, edit({ model: "better" }));
    expect(changed.saved.lastRun).toBeNull();
  });
});
