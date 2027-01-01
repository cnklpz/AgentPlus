import { describe, expect, it, vi } from "vitest";
import type { BatchItemState } from "./batch";
import { type FailoverRun, lineResult, runFailover } from "./failover";
import type { ResultKind } from "./history";
import type { RunReport } from "./run";
import { type AttributionSchedule, type ScheduleTarget, SCHEDULE_VERSION, parseSchedules } from "./schedule";

const line = (provider: string, agent = "codex"): ScheduleTarget => ({ agent, provider, providerName: provider.toUpperCase() });
const LINES = [line("main"), line("b1"), line("b2")];

function setup(kinds: Record<string, ResultKind>, current: string | null, over: Partial<FailoverRun> = {}) {
  const tested: string[] = [];
  const use = vi.fn(async (_from: ScheduleTarget, _to: ScheduleTarget) => true);
  const run = () => runFailover({
    lines: LINES,
    switcher: { current: async () => current, use },
    test: async (l) => { tested.push(l.provider); return kinds[l.provider] ?? "failed"; },
    stopped: () => false,
    errorText: String,
    ...over,
  });
  return { run, tested, use };
}

describe("runFailover", () => {
  it("switches to the first backup that matches, in order", async () => {
    const s = setup({ main: "mismatch", b1: "mismatch", b2: "match" }, "main");
    expect(await s.run()).toEqual({ status: "switched", from: "MAIN", to: "B2", error: null });
    expect(s.tested).toEqual(["main", "b1", "b2"]);
    expect(s.use.mock.calls).toEqual([[LINES[0], LINES[2]]]);
  });

  it.each(["match", "uncertain", "failed"] as const)("leaves the line alone when its test is %s", async (kind) => {
    const s = setup({ main: kind, b1: "match" }, "main");
    expect(await s.run()).toBeNull();
    expect(s.tested).toEqual(["main"]);
    expect(s.use).not.toHaveBeenCalled();
  });

  it("tests the backup in use after a switch, and tries the main line first from there", async () => {
    const s = setup({ main: "match", b1: "mismatch", b2: "match" }, "b1");
    expect((await s.run())?.to).toBe("MAIN");
    expect(s.tested).toEqual(["b1", "main"]);
  });

  it("does not move an agent that uses another provider, before or during the test", async () => {
    const s = setup({ main: "mismatch", b1: "match" }, "own-choice");
    expect((await s.run())?.status).toBe("notInUse");
    expect(s.tested).toEqual(["main"]);
    const moved = setup({ main: "mismatch", b1: "match" }, "main", { switcher: { current: async () => "main", use: async () => false } });
    expect((await moved.run())?.status).toBe("notInUse");
  });

  it("stays when no backup matches, uncertain ones included", async () => {
    const s = setup({ main: "mismatch", b1: "uncertain", b2: "failed" }, "main");
    expect(await s.run()).toEqual({ status: "noMatch", from: "MAIN", to: null, error: null });
    expect(s.use).not.toHaveBeenCalled();
  });

  it("switches nothing once stopped", async () => {
    let stopped = false;
    const use = vi.fn(async () => true);
    const s = setup({}, "main", {
      switcher: { current: async () => "main", use },
      stopped: () => stopped,
      test: async (l) => { if (l.provider === "b1") stopped = true; return l.provider === "main" ? "mismatch" : "match"; },
    });
    expect(await s.run()).toBeNull();
    expect(use).not.toHaveBeenCalled();
  });

  it("reports a refused switch and a state that couldn't be read", async () => {
    const refused = setup({ main: "mismatch", b1: "match" }, "main", { switcher: { current: async () => "main", use: async () => { throw "no key"; } } });
    expect(await refused.run()).toEqual({ status: "failed", from: "MAIN", to: "B1", error: "no key" });
    const unread = setup({ main: "mismatch", b1: "match" }, "main", { switcher: { current: async () => { throw "gone"; }, use: async () => true } });
    expect((await unread.run())?.error).toBe("gone");
    expect(unread.tested).toEqual(["main"]);
  });
});

describe("lineResult", () => {
  const report = (model: string): RunReport => ({
    requested: 3, requests: 3, requestsExact: true, valid: 3, cancelled: false, rows: [],
    analysis: {
      results: [{ model, displayName: model, family: "gpt", familyName: "GPT", probability: 0.95 }],
      usedOutputs: 3, verdict: "scored", families: [], decision: { accepted: true, model, reason: null },
    },
  } as unknown as RunReport);
  const item = (reports: BatchItemState["reports"], status: BatchItemState["status"] = "done") => ({ status, reports } as BatchItemState);
  const both = { modeltrace: "a", dubias: "a" };

  it("needs an undisputed result from the banks used", () => {
    expect(lineResult(item({ modeltrace: report("a") }), both)).toBe("match");
    expect(lineResult(item({ modeltrace: report("b") }), both)).toBe("mismatch");
    expect(lineResult(item({ modeltrace: report("b"), dubias: report("b") }), both)).toBe("mismatch");
    expect(lineResult(item({ modeltrace: report("a"), dubias: report("b") }), both)).toBe("uncertain");
  });

  it("wants a clear probability from a bank without a decision", () => {
    const ranked = (rows: [string, number | null][], verdict = "scored") => ({
      ...report("a"), analysis: { results: rows.map(([m, probability]) => ({ model: m, displayName: m, family: "gpt", familyName: "GPT", probability })), usedOutputs: 3, verdict, families: [] },
    } as unknown as RunReport);
    const of = (rows: [string, number | null][], verdict?: string) => lineResult(item({ dubias: ranked(rows, verdict) }), both);
    expect(of([["b", 0.9], ["a", 0.05]])).toBe("mismatch");
    expect(of([["a", 0.9], ["b", 0.05]])).toBe("match");
    expect(of([["b", 0.21], ["a", 0.2]])).toBe("uncertain");
    expect(of([["b", null], ["a", null]], "partial")).toBe("uncertain");
    expect(of([["a", null], ["b", null]], "uncalibrated")).toBe("uncertain");
  });

  it("is a failure for a blocked, broken or stopped line", () => {
    expect(lineResult(undefined, both)).toBe("failed");
    expect(lineResult(item({}), both)).toBe("failed");
    expect(lineResult(item({ modeltrace: report("b") }, "cancelled"), both)).toBe("failed");
    expect(lineResult(item({ modeltrace: report("b") }, "error"), both)).toBe("failed");
  });
});

describe("saved failover", () => {
  const base: AttributionSchedule = {
    v: SCHEDULE_VERSION, id: "s", name: "", enabled: true, model: "m", targets: [line("main")], mode: "modeltrace", runs: 3,
    intervalMinutes: 60, createdAt: 1, updatedAt: 1, lastRunAt: null, nextRunAt: null, lastRun: null,
  };
  const ok = (over: object) => parseSchedules([{ ...base, ...over }]).length === 1;

  it("accepts schedules with and without it", () => {
    expect(ok({})).toBe(true);
    expect(ok({ failover: { backups: [line("b1")] } })).toBe(true);
    expect(ok({ lastRun: { at: 1, durationMs: 1, targets: [], failover: { status: "switched", from: "A", to: "B", error: null } } })).toBe(true);
  });

  it("refuses backups that can't work and unknown results", () => {
    expect(ok({ failover: { backups: [] } })).toBe(false);
    expect(ok({ failover: { backups: [line("main")] } })).toBe(false);
    expect(ok({ failover: { backups: [line("b1"), line("b1")] } })).toBe(false);
    expect(ok({ failover: { backups: [line("b1", "claude")] } })).toBe(false);
    expect(ok({ targets: [line("main"), line("x")], failover: { backups: [line("b1")] } })).toBe(false);
    expect(ok({ lastRun: { at: 1, durationMs: 1, targets: [], failover: { status: "other", from: "A", to: null, error: null } } })).toBe(false);
  });
});
