import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "./history";
import { SCHEDULE_VERSION, type AttributionSchedule } from "./schedule";
import { badgeFromEntry, latestModelBadge, latestProviderBadge } from "./status";

const baseEntry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: "1",
  at: 1_700_000_000_000,
  v: 2,
  engine: "modeltrace",
  agent: "codex",
  provider: "relay",
  providerName: "Relay",
  model: "gpt-6.3-astra",
  candidate: "gpt-6.3-astra",
  api: "responses",
  url: "https://relay.example/v1/responses",
  forward: null,
  bank: "9dfc8ae",
  requested: 3,
  requests: 3,
  requestsExact: true,
  valid: 3,
  cancelled: false,
  rows: [],
  scores: {
    own: { probability: 0.986, rank: 1 },
    candidates: 23,
    top: [{ model: "gpt-6.3-astra", displayName: "gpt-6.3-astra", probability: 0.986 }],
    families: [{ family: "gpt", displayName: "GPT", probability: 0.99 }],
    unknown: 0.01,
    decision: { accepted: true, model: "gpt-6.3-astra", reason: null },
    verdict: "scored",
  },
  ...over,
});

const baseSchedule = (over: Partial<AttributionSchedule> = {}): AttributionSchedule => ({
  v: SCHEDULE_VERSION,
  id: "sch-1",
  name: "Hourly",
  enabled: true,
  model: "gpt-6.3-astra",
  targets: [{ agent: "codex", provider: "relay", providerName: "Relay" }],
  mode: "modeltrace",
  runs: 3,
  intervalMinutes: 60,
  createdAt: 1000,
  updatedAt: 2000,
  lastRunAt: null,
  nextRunAt: 9_000_000,
  lastRun: null,
  ...over,
});

describe("attribution status badges", () => {
  it("classifies match, mismatch, uncertain, and failed runs", () => {
    expect(badgeFromEntry(baseEntry())).toMatchObject({ tone: "ok", kind: "match", scheduled: false });

    const mismatch = baseEntry({
      scheduleId: "sch-1",
      scores: {
        own: { probability: 0.02, rank: 8 },
        candidates: 23,
        top: [{ model: "gpt-5.5", displayName: "gpt-5.5", probability: 0.94 }],
        families: [],
        unknown: 0.01,
        decision: { accepted: true, model: "gpt-5.5", reason: null },
        verdict: "scored",
      },
    });
    expect(badgeFromEntry(mismatch)).toMatchObject({ tone: "bad", kind: "mismatch", bestModel: "gpt-5.5", scheduled: true });

    const uncertain = baseEntry({
      scores: {
        own: { probability: 0.42, rank: 1 },
        candidates: 23,
        top: [{ model: "gpt-6.3-astra", displayName: "gpt-6.3-astra", probability: 0.42 }],
        families: [],
        unknown: 0.35,
        decision: { accepted: false, model: null, reason: "outsideLibrary" },
        verdict: "scored",
      },
    });
    expect(badgeFromEntry(uncertain)).toMatchObject({ tone: "warn", kind: "uncertain" });

    expect(badgeFromEntry(baseEntry({ valid: 0, scores: null }))).toMatchObject({ tone: "bad", kind: "failed" });
  });

  it("shows only scheduled runs (ignores manual runs and deleted schedules)", () => {
    const manual = baseEntry({ id: "m1", provider: "relay", model: "gpt-6-sol" });
    const scheduled = baseEntry({ id: "s1", provider: "relay", model: "gpt-6.3-astra", scheduleId: "sch-1", scheduleName: "Hourly" });
    const orphan = baseEntry({ id: "s2", provider: "other", model: "gpt-6.3-astra", scheduleId: "sch-deleted", scheduleName: "Old" });
    const hist = [manual, scheduled, orphan];
    const scheds = [
      baseSchedule({ id: "sch-1", targets: [{ agent: "codex", provider: "relay", providerName: "Relay" }], model: "gpt-6.3-astra" }),
      baseSchedule({ id: "sch-2", targets: [{ agent: "codex", provider: "openrouter", providerName: "OpenRouter" }], model: "gpt-6-sol" }),
    ];

    // Provider card ignores the newer manual run on relay and shows the scheduled one.
    expect(latestProviderBadge(hist, scheds, "codex", "relay")).toMatchObject({ tone: "ok", kind: "match", model: "gpt-6.3-astra", scheduled: true });
    // Enabled schedule without a run yet shows scheduled monitoring.
    expect(latestProviderBadge(hist, scheds, "codex", "openrouter")).toMatchObject({ tone: "idle", kind: "scheduled", model: "gpt-6-sol" });
    // Orphaned entry whose schedule was deleted is not shown.
    expect(latestProviderBadge(hist, scheds, "codex", "other")).toBeNull();

    // Model rows: scheduled run shows, manual run does NOT show, active schedule without run shows monitoring.
    expect(latestModelBadge(hist, scheds, "codex", "relay", "gpt-6.3-astra")).toMatchObject({ tone: "ok", kind: "match", scheduled: true });
    expect(latestModelBadge(hist, scheds, "codex", "relay", "gpt-6-sol")).toBeNull();
    expect(latestModelBadge(hist, scheds, "codex", "openrouter", "gpt-6-sol")).toMatchObject({ tone: "idle", kind: "scheduled" });
  });

  it("marks a failover backup as monitored too", () => {
    const s = baseSchedule({ failover: { backups: [{ agent: "codex", provider: "spare", providerName: "Spare" }] } });
    expect(latestProviderBadge([], [s], "codex", "spare")?.kind).toBe("scheduled");
    expect(latestProviderBadge([], [s], "codex", "other")).toBeNull();
  });
});
