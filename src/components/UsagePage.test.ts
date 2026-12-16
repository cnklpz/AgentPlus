import { describe, expect, it } from "vitest";
import { bucketTimes, cacheRate, niceMax, parseDraft, prevComplete, pricesDue, rangeWindow, sessionLabel } from "./UsagePage";

describe("prevComplete", () => {
  const report = { hasPrevWindow: true, prevShort: [{ agent: "gemini", source: "official" as const }] };
  it("holds unless a shown agent and source started inside the previous window", () => {
    expect(prevComplete(report, (a) => a === "claude")).toBe(true);
    expect(prevComplete(report, () => true)).toBe(false);
    expect(prevComplete(report, (a, s) => a === "gemini" && s === "gateway")).toBe(true);
  });
  it("needs a previous window", () => {
    expect(prevComplete({ hasPrevWindow: false, prevShort: [] }, () => true)).toBe(false);
  });
});

describe("pricesDue", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const ago = (s: number) => now / 1000 - s;
  it("fetches when never fetched or over an hour old", () => {
    expect(pricesDue(null, now)).toBe(true);
    expect(pricesDue(ago(3601), now)).toBe(true);
  });
  it("skips a fetch from the last hour", () => {
    expect(pricesDue(ago(3600), now)).toBe(false);
    expect(pricesDue(ago(5), now)).toBe(false);
  });
});

const sec = (d: Date) => Math.floor(d.getTime() / 1000);

describe("rangeWindow", () => {
  const now = new Date(2026, 10, 11, 15, 30, 0);
  it("today runs from local midnight in hours", () => {
    const w = rangeWindow("today", now);
    expect(w.from).toBe(sec(new Date(2026, 10, 11)));
    expect(w.bucket).toBe("hour");
    expect(w.to).toBeGreaterThan(sec(now));
  });
  it("7 days includes today and the six days before", () => {
    expect(rangeWindow("7d", now).from).toBe(sec(new Date(2026, 10, 5)));
    expect(rangeWindow("7d", now).bucket).toBe("day");
  });
  it("all starts at 0", () => {
    expect(rangeWindow("all", now).from).toBe(0);
  });
});

describe("bucketTimes", () => {
  it("steps by local days and hours", () => {
    const from = sec(new Date(2026, 2, 1));
    const days = bucketTimes(from, sec(new Date(2026, 2, 4)), "day", []);
    expect(days).toEqual([1, 2, 3].map((d) => sec(new Date(2026, 2, d))));
    expect(bucketTimes(from, from + 3 * 3600, "hour", [])).toHaveLength(3);
  });
  it("starts at the first cell when the range is open, and groups by month", () => {
    const first = sec(new Date(2026, 0, 15, 9));
    const months = bucketTimes(0, sec(new Date(2026, 3, 2)), "month", [{ t: first }, { t: first + 86400 * 40 }]);
    expect(months).toEqual([0, 1, 2, 3].map((m) => sec(new Date(2026, m, 1))));
  });
  it("is empty for an empty range", () => {
    expect(bucketTimes(100, 100, "day", [])).toEqual([]);
  });
});

describe("helpers", () => {
  it("niceMax rounds up to 1, 2 or 5 × 10^k", () => {
    expect(niceMax(0)).toBe(0);
    expect(niceMax(3)).toBe(5);
    expect(niceMax(12)).toBe(20);
    expect(niceMax(50)).toBe(50);
    expect(niceMax(51)).toBe(100);
    expect(niceMax(0.003)).toBe(0.005);
  });
  it("cacheRate is the cached share of the prompt", () => {
    const s = { requests: 1, input: 10, output: 999, cacheRead: 80, cacheWrite: 10, cost: 0, unpriced: 0 };
    expect(cacheRate(s)).toBeCloseTo(0.8);
    expect(cacheRate({ ...s, input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
  it("parseDraft accepts empty fields as 0 and rejects negatives and text", () => {
    expect(parseDraft({ input: "1.5", output: "", cacheRead: " 0.1 ", cacheWrite: "0" })).toEqual({ input: 1.5, output: 0, cacheRead: 0.1, cacheWrite: 0 });
    expect(parseDraft({ input: "-1", output: "", cacheRead: "", cacheWrite: "" })).toBeNull();
    expect(parseDraft({ input: "abc", output: "", cacheRead: "", cacheWrite: "" })).toBeNull();
  });
});

describe("custom range", () => {
  const now = new Date(2026, 10, 11, 15, 30);
  it("covers whole days, the last one included, cut at now", async () => {
    const { customWindow } = await import("./UsagePage");
    const w = customWindow({ from: "2026-11-01", to: "2026-11-05" }, now)!;
    expect(w.from).toBe(sec(new Date(2026, 10, 1)));
    expect(w.to).toBe(sec(new Date(2026, 10, 6)));
    expect(w.bucket).toBe("day");
    expect(customWindow({ from: "2026-11-11", to: "2026-11-11" }, now)!.to).toBe(sec(now) + 60);
  });
  it("uses hours for up to two days and rejects bad input", async () => {
    const { customWindow } = await import("./UsagePage");
    expect(customWindow({ from: "2026-11-09", to: "2026-11-10" }, now)!.bucket).toBe("hour");
    expect(customWindow({ from: "2026-11-05", to: "2026-11-01" }, now)).toBeNull();
    expect(customWindow({ from: "", to: "2026-11-01" }, now)).toBeNull();
    expect(customWindow({ from: "2026-02-30", to: "2026-03-01" }, now)).toBeNull();
    expect(customWindow({ from: "2026-12-01", to: "2026-12-02" }, now)).toBeNull();
  });
  it("starts and ends at the picked minutes, the last one included", async () => {
    const { customWindow } = await import("./UsagePage");
    const w = customWindow({ from: "2026-11-01T08:30", to: "2026-11-05T17:59" }, now)!;
    expect(w.from).toBe(sec(new Date(2026, 10, 1, 8, 30)));
    expect(w.to).toBe(sec(new Date(2026, 10, 5, 18)));
    expect(w.bucket).toBe("day");
    // 23:59 runs to midnight; a few hours of one day go by the hour.
    expect(customWindow({ from: "2026-11-05T09:00", to: "2026-11-05T23:59" }, now)!.to).toBe(sec(new Date(2026, 10, 6)));
    expect(customWindow({ from: "2026-11-05T09:00", to: "2026-11-05T11:59" }, now)!.bucket).toBe("hour");
    // A single minute is a range; today until later is cut at now.
    expect(customWindow({ from: "2026-11-05T09:00", to: "2026-11-05T09:00" }, now)!.to).toBe(sec(new Date(2026, 10, 5, 9, 1)));
    expect(customWindow({ from: "2026-11-11T10:00", to: "2026-11-11T20:00" }, now)!.to).toBe(sec(now) + 60);
  });
  it("rejects a reversed, impossible or future range", async () => {
    const { customWindow } = await import("./UsagePage");
    expect(customWindow({ from: "2026-11-05T14:00", to: "2026-11-05T09:00" }, now)).toBeNull();
    expect(customWindow({ from: "2026-11-05T24:00", to: "2026-11-06T01:00" }, now)).toBeNull();
    expect(customWindow({ from: "2026-11-05T10:60", to: "2026-11-06T01:00" }, now)).toBeNull();
    expect(customWindow({ from: "2026-11-05T9:00", to: "2026-11-06T01:00" }, now)).toBeNull();
    // Starts after now.
    expect(customWindow({ from: "2026-11-11T16:00", to: "2026-11-11T20:00" }, now)).toBeNull();
  });
  it("normalizes model ids like the backend", async () => {
    const { normalizeModel } = await import("./UsagePage");
    expect(normalizeModel("Anthropic/Claude-Sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
    expect(normalizeModel("claude-opus-5-5[1m]")).toBe("claude-opus-5-5");
    expect(normalizeModel("gpt-5.1-codex")).toBe("gpt-5.1-codex");
  });
});

describe("tipLeft", () => {
  it("centres the tooltip on the bar but keeps it inside the chart", async () => {
    const { tipLeft } = await import("./UsagePage");
    expect(tipLeft(300, 100, 600)).toBe(250);
    expect(tipLeft(10, 100, 600)).toBe(0);
    expect(tipLeft(590, 100, 600)).toBe(500);
    expect(tipLeft(50, 800, 600)).toBe(0);
  });
});

describe("agentsWithUsage", () => {
  it("keeps the sidebar's agents that have usage, in sidebar order", async () => {
    const { agentsWithUsage } = await import("./UsagePage");
    const cells = [{ agent: "codex" }, { agent: "claude" }, { agent: "hermes" }, { agent: "agentplus" }, { agent: "claude" }];
    expect(agentsWithUsage(cells, ["claude", "gemini", "codex"])).toEqual(["claude", "codex"]);
    expect(agentsWithUsage(cells, [])).toEqual([]);
  });
});

describe("findPrice", () => {
  const e = (model: string) => ({ model, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, origin: "builtin" as const, hasDefault: false });
  it("matches like the backend: exact, then the longest entry extended by a non-version suffix", async () => {
    const { findPrice } = await import("./UsagePage");
    const list = [e("gpt-5"), e("gpt-5.1"), e("claude-opus-5"), e("gpt-4o"), e("gpt-4o-mini")];
    expect(findPrice(list, "gpt-5.1-codex")?.model).toBe("gpt-5.1");
    expect(findPrice(list, "GPT-5")?.model).toBe("gpt-5");
    expect(findPrice(list, "claude-opus-5-7")).toBeNull();
    expect(findPrice(list, "gpt-4o-mini-2024-07-18")?.model).toBe("gpt-4o-mini");
    expect(findPrice(list, "glm-5")).toBeNull();
  });
});

describe("isStale", () => {
  it("re-reads logs scanned more than 15 seconds ago", async () => {
    const { isStale } = await import("./UsagePage");
    const now = 1_800_000_000_000;
    expect(isStale(now / 1000 - 5, now)).toBe(false);
    expect(isStale(now / 1000 - 15, now)).toBe(false);
    expect(isStale(now / 1000 - 16, now)).toBe(true);
  });
});

describe("enriched analytics helpers", () => {
  it("pctDelta returns signed relative change and null without a positive baseline", async () => {
    const { pctDelta } = await import("./UsagePage");
    expect(pctDelta(150, 100)).toBeCloseTo(0.5);
    expect(pctDelta(75, 100)).toBeCloseTo(-0.25);
    expect(pctDelta(100, 0)).toBeNull();
    expect(pctDelta(0, 0)).toBeNull();
  });

  it("countSessions respects visible agents, agent filter, and source bitmasks without double-counting", async () => {
    const { countSessions } = await import("./UsagePage");
    const groups = [
      { agent: "claude", sourceMask: 1, count: 10 }, // official only
      { agent: "claude", sourceMask: 3, count: 4 },  // official + thirdParty
      { agent: "codex", sourceMask: 4, count: 6 },   // gateway only
      { agent: "hidden", sourceMask: 1, count: 99 },
    ];
    expect(countSessions(groups, ["claude", "codex"], "all", ["official", "thirdParty", "gateway"])).toBe(20);
    expect(countSessions(groups, ["claude", "codex"], "claude", ["official"])).toBe(14);
    expect(countSessions(groups, ["claude", "codex"], "claude", ["thirdParty"])).toBe(4);
    expect(countSessions(groups, ["claude", "codex"], "all", ["gateway"])).toBe(6);
    expect(countSessions(groups, ["claude", "codex"], "all", [])).toBe(0);
  });

  it("topGroups keeps top N and folds the remainder into __other__", async () => {
    const { topGroups } = await import("./UsagePage");
    const out = topGroups([["a", 10], ["b", 50], ["c", 30], ["d", 5], ["zero", 0]], 2);
    expect(out).toEqual([
      { key: "b", value: 50 },
      { key: "c", value: 30 },
      { key: "__other__", value: 15 },
    ]);
    expect(topGroups([["a", 10], ["b", 20]], 5)).toEqual([
      { key: "b", value: 20 },
      { key: "a", value: 10 },
    ]);
  });

  it("activitySummary computes peak hour, peak weekday, and day vs night share", async () => {
    const { activitySummary } = await import("./UsagePage");
    const s = activitySummary([
      { weekday: 2, hour: 14, agent: "claude", source: "official", requests: 10, tokens: 600, cost: 6 },
      { weekday: 2, hour: 14, agent: "codex", source: "official", requests: 5, tokens: 100, cost: 1 },
      { weekday: 5, hour: 23, agent: "claude", source: "official", requests: 4, tokens: 300, cost: 3 },
    ], "tokens");
    expect(s.peakHour).toBe(14);
    expect(s.peakWeekday).toBe(2);
    expect(s.maxCell).toBe(700);
    expect(s.dayShare).toBeCloseTo(0.7);
    expect(s.nightShare).toBeCloseTo(0.3);
    expect(activitySummary([], "tokens").peakHour).toBeNull();
  });

  it("heatLevel uses a non-linear sqrt scale so spikes don't flatten regular hours", async () => {
    const { heatLevel } = await import("./UsagePage");
    expect(heatLevel(0, 100)).toBe(0);
    expect(heatLevel(100, 0)).toBe(0);
    expect(heatLevel(5, 100)).toBe(1);   // sqrt(0.05) = 0.22
    expect(heatLevel(16, 100)).toBe(2);  // sqrt(0.16) = 0.40 (linear would be l1!)
    expect(heatLevel(49, 100)).toBe(3);  // sqrt(0.49) = 0.70
    expect(heatLevel(100, 100)).toBe(4);
  });

  it("calendar range picker helpers build Monday-first grids, auto-order clicks, and compute quick ranges", async () => {
    const { daysBetween, monthCells, pickRangeDay, quickRange } = await import("./UsagePage");
    // Dec 2026 starts on Tuesday (index 1 in Mon..Sun) and has 31 days.
    const dec = monthCells(2026, 11);
    expect(dec[0]).toBeNull();
    expect(dec[1]).toBe("2026-12-01");
    expect(dec[dec.length - 1]).toBe("2026-12-31");
    expect(dec).toHaveLength(32);

    // Two-click range selection auto-orders when second click is earlier.
    const step1 = pickRangeDay({ from: "2026-11-19", to: "2026-12-02" }, "2026-11-28");
    expect(step1).toEqual({ from: "2026-11-28", to: null });
    expect(pickRangeDay(step1, "2026-11-20")).toEqual({ from: "2026-11-20", to: "2026-11-28" });
    expect(pickRangeDay(step1, "2026-12-01")).toEqual({ from: "2026-11-28", to: "2026-12-01" });

    // Inclusive day count and quick ranges.
    expect(daysBetween("2026-11-19", "2026-12-02")).toBe(14);
    expect(daysBetween("2026-12-02", "2026-12-02")).toBe(1);
    const now = new Date(2026, 11, 2, 15, 0);
    expect(quickRange("yesterday", now)).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(quickRange("14d", now)).toEqual({ from: "2026-11-19", to: "2026-12-02" });
    expect(quickRange("thisMonth", now)).toEqual({ from: "2026-12-01", to: "2026-12-02" });
    expect(quickRange("lastMonth", now)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });
});

describe("sessionLabel", () => {
  const titled = { title: "Fix the login bug", session: "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" };
  const bare = { title: null, session: "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" };
  it("shows the title with the full title and ID on hover", () => {
    expect(sessionLabel(titled, 0, false)).toEqual({ text: titled.title, tip: `${titled.title}\n${titled.session}`, mono: false });
  });
  it("falls back to a shortened ID", () => {
    expect(sessionLabel(bare, 0, false)).toEqual({ text: "0199a1b2-c…2e3f4a5b", tip: bare.session, mono: true });
  });
  it("hides the title and ID in privacy mode, numbering rows by rank", () => {
    for (const s of [titled, bare]) {
      const l = sessionLabel(s, 2, true);
      expect(l.tip).toBeUndefined();
      expect(l.text).toMatch(/\b3$/);
      expect(l.text).not.toContain("Fix");
      expect(l.text).not.toContain("0199");
    }
  });
});
