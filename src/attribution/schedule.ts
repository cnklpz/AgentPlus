// Scheduled attribution test definitions, parsing, and next-run helpers.
import type { BatchItemState } from "./batch";
import { FAILOVER_STATUSES, type FailoverResult, type FailoverStatus } from "./failover";
import { ENGINE_IDS, type EngineId, type Verdict } from "./engines";
import { type Outcome, RESULT_KINDS, type ResultKind, classify, outcome, summarize } from "./history";
import { RUN_CHOICES, type Runs } from "./run";

export const SCHEDULE_VERSION = 1;
export const MIN_INTERVAL_MIN = 5;
export const MAX_INTERVAL_MIN = 10_080; // 7 days
export const INTERVAL_PRESETS = [15, 30, 60, 120, 360, 720, 1440] as const;

export type ScheduleMode = EngineId | "both";
export const SCHEDULE_MODES: readonly ScheduleMode[] = ["modeltrace", "dubias", "both"];

export interface ScheduleTarget {
  agent: string;
  provider: string;
  providerName: string;
}

export interface ScheduleEngineSummary {
  engine: EngineId;
  outcome: Outcome;
  /** Missing in runs saved before it was kept. */
  kind?: ResultKind;
  ownProbability: number | null;
  ownRank: number | null;
  bestModel: string | null;
  bestProbability: number | null;
  verdict: Verdict | null;
  accepted: boolean | null;
  valid: number;
  requested: number;
}

export interface ScheduleTargetSummary {
  agent: string;
  provider: string;
  providerName: string;
  outcome: Outcome | "blocked";
  error?: string | null;
  results: ScheduleEngineSummary[];
}

export interface ScheduleLastRun {
  at: number;
  durationMs: number;
  targets: ScheduleTargetSummary[];
  /** Set when the line in use answered as another model and failover was on. */
  failover?: FailoverResult;
}

/** Switch the agent to a backup when its line answers as another model. */
export interface ScheduleFailover {
  /** Other providers of the main line's agent, in the order to try them. */
  backups: ScheduleTarget[];
}

export interface AttributionSchedule {
  v: typeof SCHEDULE_VERSION;
  id: string;
  name: string;
  enabled: boolean;
  model: string;
  /** With `failover`: the main line only. */
  targets: ScheduleTarget[];
  /** Missing = off. */
  failover?: ScheduleFailover;
  mode: ScheduleMode;
  runs: Runs;
  intervalMinutes: number;
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastRun: ScheduleLastRun | null;
}

/** Every provider a run tests: the targets, then the failover backups. */
export function scheduleLines(s: Pick<AttributionSchedule, "targets" | "failover">): ScheduleTarget[] {
  return [...s.targets, ...(s.failover?.backups ?? [])];
}

export function clampInterval(minutes: number): number {
  if (!Number.isFinite(minutes)) return 60;
  return Math.max(MIN_INTERVAL_MIN, Math.min(MAX_INTERVAL_MIN, Math.round(minutes)));
}

export function computeNextRun(intervalMinutes: number, now = Date.now()): number {
  return now + clampInterval(intervalMinutes) * 60_000;
}

/**
 * Computes the next run time when loading schedules on app startup:
 * - disabled -> null
 * - future nextRunAt -> kept as-is
 * - overdue or missing -> delayed by `graceMs` (default 30 s) so startup settles cleanly
 */
export function startupNextRun(s: Pick<AttributionSchedule, "enabled" | "nextRunAt">, now = Date.now(), graceMs = 30_000): number | null {
  if (!s.enabled) return null;
  if (s.nextRunAt !== null && s.nextRunAt > now) return s.nextRunAt;
  return now + graceMs;
}

/** Summarizes a finished batch run into a compact `ScheduleLastRun` record. */
export function summarizeScheduleRun(
  items: readonly BatchItemState[],
  blocked: readonly { target: ScheduleTarget; error: string }[],
  candidates: Partial<Record<EngineId, string>>,
  durationMs: number,
  at = Date.now(),
): ScheduleLastRun {
  const targets: ScheduleTargetSummary[] = [];

  for (const b of blocked) {
    targets.push({
      agent: b.target.agent,
      provider: b.target.provider,
      providerName: b.target.providerName,
      outcome: "blocked",
      error: b.error,
      results: [],
    });
  }

  for (const item of items) {
    const results: ScheduleEngineSummary[] = [];
    for (const id of ENGINE_IDS) {
      const r = item.reports[id];
      const candidate = candidates[id];
      if (!r || !candidate) continue;
      const sum = summarize(r, candidate);
      const best = sum.scores?.top[0] ?? null;
      results.push({
        engine: id,
        outcome: outcome(sum),
        kind: classify(sum, candidate),
        ownProbability: sum.scores?.own?.probability ?? null,
        ownRank: sum.scores?.own?.rank ?? null,
        bestModel: best?.displayName ?? null,
        bestProbability: best?.probability ?? null,
        verdict: sum.scores?.verdict ?? null,
        accepted: sum.scores?.decision?.accepted ?? null,
        valid: sum.valid,
        requested: sum.requested,
      });
    }
    const overall: Outcome =
      item.status === "error" ? "failed"
      : item.status === "cancelled" ? "cancelled"
      : results.length === 0 ? "failed"
      : results.every((r) => r.outcome === "complete") ? "complete"
      : results.some((r) => r.outcome === "complete" || r.outcome === "incomplete") ? "incomplete"
      : results.some((r) => r.outcome === "cancelled") ? "cancelled"
      : "failed";
    targets.push({
      agent: item.task.agent,
      provider: item.task.provider,
      providerName: item.task.providerName,
      outcome: overall,
      error: item.error,
      results,
    });
  }

  return { at, durationMs, targets };
}

// ---------------------------------------------------------------- parsing

type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown): v is number | null => v === null || num(v);
const strOrNull = (v: unknown): v is string | null => v === null || str(v);
const boolOrNull = (v: unknown): v is boolean | null => v === null || typeof v === "boolean";
const OUTCOMES = ["complete", "incomplete", "cancelled", "failed", "blocked"] as const;

function isTarget(v: unknown): v is ScheduleTarget {
  return isObj(v) && str(v.agent) && str(v.provider) && str(v.providerName);
}

function isEngineSummary(v: unknown): v is ScheduleEngineSummary {
  return isObj(v)
    && ENGINE_IDS.includes(v.engine as EngineId)
    && OUTCOMES.includes(v.outcome as Outcome)
    && (v.kind === undefined || RESULT_KINDS.includes(v.kind as ResultKind))
    && numOrNull(v.ownProbability)
    && numOrNull(v.ownRank)
    && strOrNull(v.bestModel)
    && numOrNull(v.bestProbability)
    && strOrNull(v.verdict)
    && boolOrNull(v.accepted)
    && num(v.valid)
    && num(v.requested);
}

function isTargetSummary(v: unknown): v is ScheduleTargetSummary {
  return isObj(v)
    && str(v.agent)
    && str(v.provider)
    && str(v.providerName)
    && OUTCOMES.includes(v.outcome as ScheduleTargetSummary["outcome"])
    && (v.error === undefined || strOrNull(v.error))
    && Array.isArray(v.results)
    && v.results.every(isEngineSummary);
}

function isLastRun(v: unknown): v is ScheduleLastRun {
  return isObj(v) && num(v.at) && num(v.durationMs) && Array.isArray(v.targets) && v.targets.every(isTargetSummary)
    && (v.failover === undefined || isFailoverResult(v.failover));
}

function isFailoverResult(v: unknown): v is FailoverResult {
  return isObj(v) && FAILOVER_STATUSES.includes(v.status as FailoverStatus) && str(v.from) && strOrNull(v.to) && strOrNull(v.error);
}

function isFailover(v: unknown, targets: ScheduleTarget[]): v is ScheduleFailover {
  // Lines of another agent couldn't be switched to.
  return isObj(v) && Array.isArray(v.backups) && v.backups.length > 0 && targets.length === 1
    && new Set(v.backups.map((b) => (isObj(b) ? b.provider : b))).size === v.backups.length
    && v.backups.every((b) => isTarget(b) && b.agent === targets[0].agent && b.provider !== targets[0].provider);
}

function isSchedule(v: unknown): v is AttributionSchedule {
  if (!isObj(v) || v.v !== SCHEDULE_VERSION) return false;
  return str(v.id)
    && str(v.name)
    && typeof v.enabled === "boolean"
    && str(v.model)
    && Array.isArray(v.targets)
    && v.targets.every(isTarget)
    && (v.failover === undefined || isFailover(v.failover, v.targets))
    && SCHEDULE_MODES.includes(v.mode as ScheduleMode)
    && RUN_CHOICES.includes(v.runs as Runs)
    && num(v.intervalMinutes)
    && num(v.createdAt)
    && num(v.updatedAt)
    && numOrNull(v.lastRunAt)
    && numOrNull(v.nextRunAt)
    && (v.lastRun === null || isLastRun(v.lastRun));
}

export function parseSchedules(list: unknown[]): AttributionSchedule[] {
  return list.filter(isSchedule).sort((a, b) => b.updatedAt - a.updatedAt);
}
