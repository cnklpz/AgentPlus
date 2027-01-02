// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttributionProviderOption } from "../attribution/providers";
import { type SchedulerSnapshot, attributionScheduler } from "../attribution/scheduler";
import { t } from "../i18n";
import { ScheduleView, pickPrimary } from "./AttributionDialog";

const opt = (agent: string, provider: string, switchable = true): AttributionProviderOption => ({
  key: `${agent}:${provider}`, agent, agentName: agent, provider, name: provider.toUpperCase(), api: "responses",
  baseUrl: `https://${provider}.example/v1`, models: [], pending: false, switchable, group: "current",
});
const SNAP: SchedulerSnapshot = { loaded: true, schedules: [], running: {}, error: null, historyVersion: 0 };
const OPTIONS = [opt("codex", "a"), opt("codex", "b"), opt("codex", "c"), opt("claude", "d"), opt("library", "e", false)];

let host: HTMLDivElement;
let root: Root;
const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const item = (name: string) => items().find((b) => b.querySelector(".ellipsis")?.textContent === name)!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const render = (options: AttributionProviderOption[], selected: string[]) => act(async () => {
  root.render(<ScheduleView options={options} modelSuggestions={[]} initialModel="gpt-6.2-sol" initialSelectedKeys={selected} initialMode="modeltrace" initialRuns={3} />);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = () => undefined;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("failover in the schedule form", () => {
  it("saves one main line and the backups in the order picked", async () => {
    const save = vi.spyOn(attributionScheduler, "save").mockResolvedValue([]);
    await render(OPTIONS, ["codex:a"]);
    await click(byText(t("attributionDialog.scheduleNew")));
    await click(labelled(t("attributionDialog.failover")));
    expect(byText(t("attributionDialog.scheduleSave")).disabled).toBe(true);

    await click(labelled(t("attributionDialog.failoverBackups")));
    // Only the same agent's other providers.
    expect(items().map((b) => b.querySelector(".ellipsis")?.textContent)).toEqual(["B", "C"]);
    await click(item("C"));
    await click(item("B"));
    await click(byText(t("attributionDialog.scheduleSave")));
    const sent = save.mock.calls[0][0];
    expect(sent.targets.map((x) => x.provider)).toEqual(["a"]);
    expect(sent.failover?.backups.map((x) => x.provider)).toEqual(["c", "b"]);
  });

  it("is driven by the keyboard from the button, and unticks a provider that is gone", async () => {
    const gone = { agent: "codex", provider: "gone", providerName: "GONE" };
    const a = { agent: "codex", provider: "a", providerName: "A" };
    vi.spyOn(attributionScheduler, "getSnapshot").mockReturnValue(SNAP);
    SNAP.schedules = [{ v: 1, id: "s", name: "Edit me", enabled: true, model: "m", targets: [a], failover: { backups: [gone] }, mode: "dubias", runs: 3,
      intervalMinutes: 60, createdAt: 1, updatedAt: 1, lastRunAt: null, nextRunAt: null, lastRun: null }];
    await render(OPTIONS, []);
    await click(labelled(t("common.edit")));
    const btn = () => labelled(t("attributionDialog.failoverBackups"));
    const key = (k: string) => act(async () => { btn().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
    expect(btn().textContent).toBe("GONE");
    await key("ArrowDown");
    await key("Enter");
    expect(items().map((b) => b.querySelector(".ellipsis")?.textContent)).toEqual(["B", "C"]);
    await key("ArrowDown");
    await key("ArrowDown");
    await key(" ");
    expect(btn().textContent).toBe("C");
    expect(document.getElementById(btn().getAttribute("aria-activedescendant")!)).toBe(item("C"));
    await key("Tab");
    expect(items()).toEqual([]);
    // Dubias alone with fewer than three samples could never switch.
    expect(byText(t("attributionDialog.scheduleSave")).disabled).toBe(false);
    await click(byText("1"));
    expect(byText(t("attributionDialog.scheduleSave")).disabled).toBe(true);
  });

  it("can't be turned on without a provider to switch to", async () => {
    await render([opt("library", "e", false)], ["library:e"]);
    await click(byText(t("attributionDialog.scheduleNew")));
    expect(labelled(t("attributionDialog.failover")).disabled).toBe(true);
  });

  it("edits in a dialog of its own; Cancel keeps the schedule and a bad interval can't be saved", async () => {
    const save = vi.spyOn(attributionScheduler, "save").mockResolvedValue([]);
    vi.spyOn(attributionScheduler, "getSnapshot").mockReturnValue(SNAP);
    const line = (kind?: "mismatch") => ({ agent: "codex", provider: kind ?? "old", providerName: kind ?? "old", outcome: "complete" as const,
      results: [{ engine: "modeltrace" as const, outcome: "complete" as const, kind, ownProbability: 0.1, ownRank: 2, bestModel: "x", bestProbability: 0.9, verdict: "scored" as const, accepted: true, valid: 3, requested: 3 }] });
    SNAP.schedules = [{ v: 1, id: "s", name: "Edit me", enabled: true, model: "m", targets: [{ agent: "codex", provider: "a", providerName: "A" }], mode: "modeltrace", runs: 3,
      intervalMinutes: 45, createdAt: 1, updatedAt: 1, lastRunAt: 1, nextRunAt: null, lastRun: { at: 1, durationMs: 1, targets: [line("mismatch"), line()] } }];
    await render(OPTIONS, []);
    // A run saved before the kind was kept only says that it finished.
    expect([...document.querySelectorAll(".attr-sched-res .attr-badge")].map((b) => b.textContent)).toEqual([t("attributionDialog.kindMismatch"), t("attributionDialog.statusComplete")]);
    await click(labelled(t("common.edit")));
    const dialog = () => document.querySelector('[role="dialog"]');
    expect(dialog()).not.toBeNull();
    // 45 is no preset: shown as a custom interval.
    const minutes = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(minutes.value).toBe("45");
    const type = (v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(minutes, v);
      minutes.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("");
    expect(byText(t("attributionDialog.scheduleSave")).disabled).toBe(true);
    await type("50");
    await click(byText(t("attributionDialog.scheduleSave")));
    expect(save.mock.calls[0][0]).toMatchObject({ id: "s", intervalMinutes: 50 });
    expect(dialog()).toBeNull();
    await click(labelled(t("common.edit")));
    await click(byText(t("common.cancel")));
    expect(dialog()).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("drops backups that don't fit a new main line", () => {
    expect(pickPrimary(OPTIONS, "codex:b", ["codex:b", "codex:c"])).toEqual(["codex:c"]);
    expect(pickPrimary(OPTIONS, "claude:d", ["codex:b", "codex:c"])).toEqual([]);
  });
});
