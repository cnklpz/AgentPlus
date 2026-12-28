// App-level persistent scheduler for scheduled attribution tests. Runs while AgentPlus is
// open (including when hidden in the tray), persists state via backend commands, and writes
// every finished run to attribution history.
import { api } from "../api";
import { t } from "../i18n";
import { errText } from "../util";
import { loadModelTrace, matchCandidate } from "./bank";
import { type BatchEnginePlan, type BatchTask, runBatchAttribution } from "./batch";
import { loadDubias, matchDubias } from "./dubias";
import { type EngineId, modelTraceEngine } from "./engines";
import { historyEntry } from "./history";
import { CancelToken } from "./run";
import {
  type AttributionSchedule,
  SCHEDULE_VERSION,
  type ScheduleMode,
  type ScheduleTarget,
  clampInterval,
  computeNextRun,
  parseSchedules,
  startupNextRun,
  summarizeScheduleRun,
} from "./schedule";
import type { Runs } from "./run";

export interface RunningScheduleState {
  startedAt: number;
  completed: number;
  total: number;
  current?: string;
}

export interface SchedulerSnapshot {
  loaded: boolean;
  schedules: AttributionSchedule[];
  running: Record<string, RunningScheduleState>;
  error: string | null;
  /** Monotonic counter bumped whenever a scheduled run adds a history entry. */
  historyVersion: number;
}

export interface ScheduleDraftInput {
  id?: string;
  name: string;
  enabled: boolean;
  model: string;
  targets: ScheduleTarget[];
  mode: ScheduleMode;
  runs: Runs;
  intervalMinutes: number;
}

const TICK_MS = 15_000;
const enginesOf = (m: ScheduleMode): EngineId[] => (m === "both" ? ["modeltrace", "dubias"] : [m]);

class AttributionScheduler {
  private snap: SchedulerSnapshot = { loaded: false, schedules: [], running: {}, error: null, historyVersion: 0 };
  private listeners = new Set<() => void>();
  private tokens = new Map<string, CancelToken>();
  private timer: number | null = null;
  private started = false;

  getSnapshot = (): SchedulerSnapshot => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private emit(patch: Partial<SchedulerSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  /** Starts the background tick loop and loads saved schedules. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.reload(true);
    this.timer = window.setInterval(() => { this.tick(); }, TICK_MS);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    for (const tok of this.tokens.values()) tok.cancel();
    this.tokens.clear();
  }

  async reload(isStartup = false): Promise<void> {
    try {
      const raw = await api.attributionSchedules();
      const parsed = parseSchedules(raw);
      const now = Date.now();
      const schedules = isStartup
        ? parsed.map((s) => ({ ...s, nextRunAt: startupNextRun(s, now) }))
        : parsed;
      this.emit({ loaded: true, schedules, error: null });
    } catch (e) {
      this.emit({ loaded: true, error: errText(e) });
    }
  }

  async save(input: ScheduleDraftInput): Promise<AttributionSchedule[]> {
    const existing = input.id ? this.snap.schedules.find((s) => s.id === input.id) : undefined;
    const now = Date.now();
    const intervalMinutes = clampInterval(input.intervalMinutes);
    const intervalChanged = existing && existing.intervalMinutes !== intervalMinutes;
    const nextRunAt = !input.enabled
      ? null
      : existing?.enabled && !intervalChanged && existing.nextRunAt && existing.nextRunAt > now
        ? existing.nextRunAt
        : computeNextRun(intervalMinutes, now);
    const entry: Omit<AttributionSchedule, "id" | "createdAt" | "updatedAt"> & { id?: string; createdAt?: number } = {
      ...(existing ? { id: existing.id, createdAt: existing.createdAt } : {}),
      v: SCHEDULE_VERSION,
      name: input.name.trim(),
      enabled: input.enabled,
      model: input.model.trim(),
      targets: input.targets,
      mode: input.mode,
      runs: input.runs,
      intervalMinutes,
      lastRunAt: existing?.lastRunAt ?? null,
      nextRunAt,
      lastRun: existing?.lastRun ?? null,
    };
    const raw = await api.attributionScheduleSave(entry);
    const schedules = parseSchedules(raw);
    this.emit({ loaded: true, schedules, error: null });
    return schedules;
  }

  async toggle(id: string, enabled: boolean): Promise<void> {
    const s = this.snap.schedules.find((x) => x.id === id);
    if (!s) return;
    if (!enabled) this.cancel(id);
    const next: AttributionSchedule = {
      ...s,
      enabled,
      nextRunAt: enabled ? computeNextRun(s.intervalMinutes) : null,
    };
    const raw = await api.attributionScheduleSave(next);
    this.emit({ schedules: parseSchedules(raw), error: null });
  }

  async remove(id: string): Promise<void> {
    this.cancel(id);
    const raw = await api.attributionScheduleDelete(id);
    this.emit({ schedules: parseSchedules(raw), error: null });
  }

  cancel(id: string): void {
    const tok = this.tokens.get(id);
    if (tok) tok.cancel();
  }

  private tick(): void {
    if (!this.snap.loaded) return;
    const now = Date.now();
    for (const s of this.snap.schedules) {
      if (!s.enabled || !s.targets.length || !s.model) continue;
      if (this.tokens.has(s.id)) continue;
      if (s.nextRunAt !== null && now >= s.nextRunAt) {
        void this.runNow(s.id);
      }
    }
  }

  async runNow(id: string): Promise<void> {
    const s = this.snap.schedules.find((x) => x.id === id);
    if (!s || this.tokens.has(id)) return;
    const token = new CancelToken();
    this.tokens.set(id, token);
    const startedAt = Date.now();
    const setRun = (patch: RunningScheduleState | null) => {
      const next = { ...this.snap.running };
      if (patch) next[id] = patch;
      else delete next[id];
      this.emit({ running: next });
    };
    setRun({ startedAt, completed: 0, total: s.targets.length });

    try {
      const used = enginesOf(s.mode);
      const plan: BatchEnginePlan[] = [];
      const candidates: Partial<Record<EngineId, string>> = {};
      let bankErr: string | null = null;

      for (const engineId of used) {
        if (engineId === "modeltrace") {
          try {
            const mt = await loadModelTrace();
            const m = matchCandidate(s.model, mt.bank.models);
            if (!m) {
              bankErr = t("attributionDialog.unsupportedModelTrace", { model: s.model });
              break;
            }
            candidates.modeltrace = m.candidate;
            plan.push({ id: "modeltrace", engine: modelTraceEngine(mt.bank), candidate: m.candidate, bank: mt.commit });
          } catch (e) {
            bankErr = errText(e);
            break;
          }
        } else {
          try {
            const db = await loadDubias();
            if (!db) {
              bankErr = t("attributionDialog.notDownloadedBlock");
              break;
            }
            const m = matchDubias(s.model, db.models);
            if (!m) {
              bankErr = t("attributionDialog.unsupportedDubias", { model: s.model });
              break;
            }
            candidates.dubias = m.candidate;
            plan.push({ id: "dubias", engine: db.engine, candidate: m.candidate, bank: db.info.commit });
          } catch (e) {
            bankErr = errText(e);
            break;
          }
        }
      }

      const tasks: BatchTask[] = [];
      const blocked: { target: ScheduleTarget; error: string }[] = [];

      if (bankErr) {
        for (const t of s.targets) blocked.push({ target: t, error: bankErr });
      } else {
        for (const t of s.targets) {
          if (token.cancelled) break;
          try {
            const resolved = await api.attributionTarget(t.agent, t.provider, s.model);
            if (resolved.blocked) {
              blocked.push({ target: t, error: resolved.blocked.message });
            } else {
              tasks.push({
                key: `${t.agent}:${t.provider}`,
                agent: t.agent,
                provider: t.provider,
                providerName: t.providerName,
                model: s.model,
                target: resolved,
              });
            }
          } catch (e) {
            blocked.push({ target: t, error: errText(e) });
          }
        }
      }

      const results = tasks.length && !token.cancelled
        ? await runBatchAttribution({
            tasks,
            plan,
            runs: s.runs,
            token,
            sample: (task, c) => api.attributionSample(task.agent, task.provider, task.model, c.prompt, task.target.fp),
            onUpdate: (items) => {
              const completed = items.filter((x) => x.status === "done" || x.status === "error" || x.status === "cancelled").length;
              const active = items.find((x) => x.status === "running");
              setRun({ startedAt, completed: completed + blocked.length, total: s.targets.length, current: active?.task.providerName });
            },
            onFinishedEngine: (task, planItem, report) => {
              if (report.requests === 0) return;
              const entry = historyEntry(
                planItem.id,
                task.target,
                task.providerName,
                planItem.candidate,
                report,
                planItem.bank,
                { id: s.id, name: s.name || s.model },
              );
              api.attributionHistoryAdd(entry)
                .then(() => this.emit({ historyVersion: this.snap.historyVersion + 1 }))
                .catch(() => undefined);
            },
            errorText: errText,
          })
        : [];

      const finishedAt = Date.now();
      const latest = this.snap.schedules.find((x) => x.id === id);
      if (latest) {
        const lastRun = summarizeScheduleRun(results, blocked, candidates, finishedAt - startedAt, finishedAt);
        const updated: AttributionSchedule = {
          ...latest,
          lastRunAt: finishedAt,
          nextRunAt: latest.enabled ? computeNextRun(latest.intervalMinutes, finishedAt) : null,
          lastRun,
        };
        try {
          const raw = await api.attributionScheduleSave(updated);
          this.emit({ schedules: parseSchedules(raw), error: null });
        } catch (e) {
          this.emit({ error: errText(e) });
        }
      }
    } finally {
      this.tokens.delete(id);
      setRun(null);
    }
  }
}

export const attributionScheduler = new AttributionScheduler();
