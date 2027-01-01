// Compact attribution status summaries for provider cards and model list rows, computed
// from persisted attribution history and active schedules.
import { locale, t } from "../i18n";
import { ENGINE_NAMES, type EngineId } from "./engines";
import { type HistoryEntry, type ResultKind, classify, engineOf } from "./history";
import { type AttributionSchedule, scheduleLines } from "./schedule";

export type AttributionTone = "ok" | "warn" | "bad" | "idle";
export type AttributionKind = ResultKind | "scheduled";
const TONES: Record<ResultKind, AttributionTone> = { match: "ok", mismatch: "bad", uncertain: "warn", failed: "bad" };

export interface AttributionBadge {
  tone: AttributionTone;
  kind: AttributionKind;
  /** The model id tested (or monitored by a schedule). */
  model: string;
  /** True when the result came from a schedule, or an enabled schedule monitors this target. */
  scheduled: boolean;
  ownProbability: number | null;
  bestModel: string | null;
  bestProbability: number | null;
  at: number | null;
  engine: EngineId | null;
  nextRunAt: number | null;
}

const fmtPct = (p: number) => p.toLocaleString(locale(), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (p: number | null) => (p === null ? "—" : p > 0 && p < 0.0005 ? t("attributionDialog.below", { value: fmtPct(0.001) }) : fmtPct(p));

/** Classifies a single history entry into a compact badge. */
export function badgeFromEntry(e: HistoryEntry, nextRunAt: number | null = null): AttributionBadge {
  const sc = e.scores;
  const top0 = sc?.top[0] ?? null;
  const ownProb = sc?.own?.probability ?? null;
  const scheduled = !!e.scheduleId || nextRunAt !== null;

  const kind = classify(e, e.candidate);

  return {
    tone: TONES[kind],
    kind,
    model: e.model,
    scheduled,
    ownProbability: ownProb,
    bestModel: top0?.displayName ?? null,
    bestProbability: top0?.probability ?? null,
    at: e.at,
    engine: engineOf(e),
    nextRunAt,
  };
}

function nextScheduleFor(schedules: readonly AttributionSchedule[], agent: string, provider: string, model?: string): AttributionSchedule | null {
  let best: AttributionSchedule | null = null;
  for (const s of schedules) {
    if (!s.enabled) continue;
    if (model !== undefined && s.model !== model) continue;
    if (!scheduleLines(s).some((x) => x.agent === agent && x.provider === provider)) continue;
    if (!best || (s.nextRunAt ?? Infinity) < (best.nextRunAt ?? Infinity)) best = s;
  }
  return best;
}

/** Latest scheduled-test badge for one provider (manual tests are never shown). */
export function latestProviderBadge(
  history: readonly HistoryEntry[],
  schedules: readonly AttributionSchedule[],
  agent: string,
  provider: string,
): AttributionBadge | null {
  const scheduleIds = new Set(schedules.map((s) => s.id));
  const entry = history.find((e) => !!e.scheduleId && scheduleIds.has(e.scheduleId) && e.agent === agent && e.provider === provider);
  const sched = nextScheduleFor(schedules, agent, provider, entry?.model) ?? nextScheduleFor(schedules, agent, provider);
  if (entry) return badgeFromEntry(entry, sched?.nextRunAt ?? null);
  if (sched) {
    return {
      tone: "idle",
      kind: "scheduled",
      model: sched.model,
      scheduled: true,
      ownProbability: null,
      bestModel: null,
      bestProbability: null,
      at: null,
      engine: null,
      nextRunAt: sched.nextRunAt,
    };
  }
  return null;
}

/** Latest scheduled-test badge for one (provider, model) row (manual tests are never shown). */
export function latestModelBadge(
  history: readonly HistoryEntry[],
  schedules: readonly AttributionSchedule[],
  agent: string,
  provider: string,
  model: string,
): AttributionBadge | null {
  const scheduleIds = new Set(schedules.map((s) => s.id));
  const entry = history.find((e) => !!e.scheduleId && scheduleIds.has(e.scheduleId) && e.agent === agent && e.provider === provider && e.model === model);
  const sched = nextScheduleFor(schedules, agent, provider, model);
  if (entry) return badgeFromEntry(entry, sched?.nextRunAt ?? null);
  if (sched) {
    return {
      tone: "idle",
      kind: "scheduled",
      model: sched.model,
      scheduled: true,
      ownProbability: null,
      bestModel: null,
      bestProbability: null,
      at: null,
      engine: null,
      nextRunAt: sched.nextRunAt,
    };
  }
  return null;
}

/** Compact label for a provider card (includes model name so the card is self-explanatory). */
export function providerBadgeLabel(b: AttributionBadge): string {
  const prefix = b.scheduled ? `${t("attributionDialog.badgeScheduledPrefix")} ` : "";
  switch (b.kind) {
    case "match":
      return `${prefix}${b.model} ${pct(b.ownProbability)}`;
    case "mismatch":
      return `${prefix}${t("attributionDialog.badgeSuspect", { model: b.bestModel ?? "?" })}`;
    case "uncertain":
      return `${prefix}${t("attributionDialog.badgeUncertainModel", { model: b.model, value: pct(b.ownProbability) })}`;
    case "failed":
      return `${prefix}${t("attributionDialog.badgeFailed")}`;
    case "scheduled":
      return t("attributionDialog.badgeMonitoring", { model: b.model });
  }
}

/** Compact label for a model list row (model ID is already on the row). */
export function modelBadgeLabel(b: AttributionBadge): string {
  const prefix = b.scheduled ? `${t("attributionDialog.badgeScheduledPrefix")} ` : "";
  switch (b.kind) {
    case "match":
      return `${prefix}${pct(b.ownProbability)}`;
    case "mismatch":
      return `${prefix}${t("attributionDialog.badgeSuspect", { model: b.bestModel ?? "?" })}`;
    case "uncertain":
      return `${prefix}${t("attributionDialog.badgeUncertain", { value: pct(b.ownProbability) })}`;
    case "failed":
      return `${prefix}${t("attributionDialog.badgeFailed")}`;
    case "scheduled":
      return t("attributionDialog.badgeMonitoringShort");
  }
}

/** Detailed tooltip for both provider cards and model rows. */
export function badgeTooltip(b: AttributionBadge): string {
  const parts: string[] = [];
  if (b.engine) parts.push(ENGINE_NAMES[b.engine]);
  if (b.scheduled) parts.push(t("attributionDialog.historyScheduledBadge"));
  if (b.at) parts.push(new Date(b.at).toLocaleString(locale()));
  if (b.kind === "scheduled") {
    parts.push(t("attributionDialog.badgeMonitoring", { model: b.model }));
  } else if (b.kind === "failed") {
    parts.push(`${b.model} · ${t("attributionDialog.badgeFailed")}`);
  } else {
    parts.push(`${b.model}: ${pct(b.ownProbability)}`);
    if (b.bestModel) parts.push(t("attributionDialog.historyBest", { model: b.bestModel, value: pct(b.bestProbability) }));
  }
  if (b.nextRunAt) parts.push(t("attributionDialog.scheduleNextRun", { time: new Date(b.nextRunAt).toLocaleString(locale()) }));
  return parts.join(" · ");
}
