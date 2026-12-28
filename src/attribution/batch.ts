// Batch attribution runner: runs one or more provider targets against one or more fingerprint
// banks with bounded concurrency and shared cancellation.
import type { AttributionLive, AttributionSample, AttributionTarget } from "../api";
import type { Challenge } from "./challenge";
import type { Engine, EngineId } from "./engines";
import { CancelToken, type RunReport, type Runs, runAttribution } from "./run";

export const DEFAULT_BATCH_CONCURRENCY = 3;

export interface BatchTask {
  key: string;
  agent: string;
  provider: string;
  providerName: string;
  model: string;
  target: AttributionTarget;
}

export interface BatchEnginePlan {
  id: EngineId;
  engine: Engine;
  candidate: string;
  bank: string;
}

export type BatchItemStatus = "pending" | "running" | "done" | "cancelled" | "error";

export interface BatchItemState {
  task: BatchTask;
  status: BatchItemStatus;
  runningEngine: EngineId | null;
  reports: Partial<Record<EngineId, RunReport>>;
  error: string | null;
}

export interface BatchRunOptions {
  tasks: BatchTask[];
  plan: BatchEnginePlan[];
  runs: Runs;
  token: CancelToken;
  concurrency?: number;
  sample: (task: BatchTask, c: Challenge, live: (e: AttributionLive) => void) => Promise<AttributionSample>;
  onUpdate?: (items: BatchItemState[]) => void;
  onLive?: (taskKey: string, engineId: EngineId, sampleIndex: number, e: AttributionLive) => void;
  onFinishedEngine?: (task: BatchTask, planItem: BatchEnginePlan, report: RunReport) => void;
  errorText?: (e: unknown) => string;
}

function snapshot(items: BatchItemState[]): BatchItemState[] {
  return items.map((x) => ({ ...x, reports: { ...x.reports } }));
}

/**
 * Runs attribution tests across `tasks` with up to `concurrency` targets in flight at once.
 * Cancelling `token` stops every running task and marks unstarted tasks as `cancelled`.
 */
export async function runBatchAttribution(o: BatchRunOptions): Promise<BatchItemState[]> {
  const items: BatchItemState[] = o.tasks.map((task) => ({
    task,
    status: "pending",
    runningEngine: null,
    reports: {},
    error: null,
  }));
  const emit = () => {
    o.onUpdate?.(snapshot(items));
  };
  if (!items.length || !o.plan.length) {
    emit();
    return snapshot(items);
  }
  emit();

  let cursor = 0;
  const limit = Math.max(1, Math.min(o.concurrency ?? DEFAULT_BATCH_CONCURRENCY, items.length));

  const worker = async () => {
    while (true) {
      if (o.token.cancelled) break;
      const idx = cursor++;
      if (idx >= items.length) break;
      const item = items[idx];
      item.status = "running";
      emit();
      try {
        for (const p of o.plan) {
          if (o.token.cancelled) break;
          item.runningEngine = p.id;
          emit();
          const report = await runAttribution({
            runs: o.runs,
            engine: p.engine,
            token: o.token,
            sample: (c, live) => o.sample(item.task, c, live),
            onUpdate: (u) => {
              item.reports[p.id] = u;
              emit();
            },
            onLive: (sampleIndex, e) => o.onLive?.(item.task.key, p.id, sampleIndex, e),
            errorText: o.errorText,
          });
          item.reports[p.id] = report;
          o.onFinishedEngine?.(item.task, p, report);
          emit();
        }
        item.runningEngine = null;
        item.status = o.token.cancelled ? "cancelled" : "done";
      } catch (e) {
        item.runningEngine = null;
        item.status = "error";
        item.error = o.errorText ? o.errorText(e) : String(e);
      }
      emit();
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  for (const item of items) {
    if (item.status === "pending" || item.status === "running") {
      item.runningEngine = null;
      item.status = o.token.cancelled ? "cancelled" : "done";
    }
  }
  emit();
  return snapshot(items);
}
