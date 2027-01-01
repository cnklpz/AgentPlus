// Automatic failover for scheduled attribution tests: when the line (provider) an agent uses
// answers as another model, test the backups in order and switch to the first that matches.
import { t } from "../i18n";
import type { BatchItemState } from "./batch";
import type { EngineId } from "./engines";
import { type ResultKind, type ResultSummary, classify, summarize } from "./history";
import type { ScheduleTarget } from "./schedule";

export const FAILOVER_STATUSES = ["switched", "noMatch", "notInUse", "failed"] as const;
export type FailoverStatus = (typeof FAILOVER_STATUSES)[number];

/** What failover did in a run. Names, not ids: it is only shown. */
export interface FailoverResult {
  status: FailoverStatus;
  /** The line that answered as another model. */
  from: string;
  /** The backup chosen; null when none was. */
  to: string | null;
  error: string | null;
}

/** Reads and changes the provider one agent uses (the app's side, see `setLineHost`). */
export interface LineSwitcher {
  current: () => Promise<string | null>;
  /** Switches from one provider to another; false when the agent no longer uses `from`. */
  use: (from: ScheduleTarget, to: ScheduleTarget) => Promise<boolean>;
}

/** Dubias gives no probabilities for fewer samples, which is too little to move an agent on. */
export const DUBIAS_MIN_RUNS = 3;

/**
 * `classify` for moving an agent: a bank without a decision of its own (Dubias) needs a clear
 * probability. Its badge also calls a bare ranking or a near tie a match or mismatch.
 */
function certain(s: ResultSummary, candidate: string): ResultKind {
  const kind = classify(s, candidate);
  const sc = s.scores;
  if (!sc || sc.decision || (kind !== "match" && kind !== "mismatch")) return kind;
  const own = sc.own?.probability ?? 0;
  const top = sc.top[0]?.probability ?? 0;
  const clear = sc.verdict === "scored" && (kind === "match" ? own >= 0.5 : top >= 0.5 && own < 0.25);
  return clear ? kind : "uncertain";
}

/**
 * One line's result over all banks used. Banks that contradict each other are no proof either
 * way, so only an undisputed mismatch moves the agent and only an undisputed match takes it.
 */
export function lineResult(item: BatchItemState | undefined, candidates: Partial<Record<EngineId, string>>): ResultKind {
  if (!item || item.status !== "done") return "failed";
  const kinds = (Object.keys(item.reports) as EngineId[]).map((id) => {
    const r = item.reports[id];
    const c = candidates[id];
    return r && c ? certain(summarize(r, c), c) : "failed";
  });
  const match = kinds.includes("match");
  const mismatch = kinds.includes("mismatch");
  if (match && mismatch) return "uncertain";
  if (mismatch) return "mismatch";
  if (match) return "match";
  return kinds.includes("uncertain") ? "uncertain" : "failed";
}

export interface FailoverRun {
  /** The main line first, then the backups in the order to try them. */
  lines: ScheduleTarget[];
  switcher: LineSwitcher;
  test: (line: ScheduleTarget) => Promise<ResultKind>;
  /** True once the run was stopped or the schedule changed: nothing may be switched any more. */
  stopped: () => boolean;
  errorText: (e: unknown) => string;
}

/**
 * Tests the line in use (the main line when the agent uses none of them) and fails over on a
 * mismatch. Null when nothing had to be done. A line the user picked by hand is left alone.
 */
export async function runFailover(o: FailoverRun): Promise<FailoverResult | null> {
  let current: string | null = null;
  let error: string | null = null;
  try {
    current = await o.switcher.current();
  } catch (e) {
    error = o.errorText(e);
  }
  if (o.stopped()) return null;
  const used = o.lines.find((l) => l.provider === current);
  const from = used ?? o.lines[0];
  if ((await o.test(from)) !== "mismatch" || o.stopped()) return null;

  const result = (status: FailoverStatus, to: string | null = null, err: string | null = null): FailoverResult =>
    ({ status, from: from.providerName, to, error: err });
  if (error !== null) return result("failed", null, error);
  if (!used) return result("notInUse");

  for (const line of o.lines) {
    if (line === from) continue;
    const kind = await o.test(line);
    if (o.stopped()) return null;
    if (kind !== "match") continue;
    try {
      return (await o.switcher.use(from, line)) ? result("switched", line.providerName) : result("notInUse");
    } catch (e) {
      return result("failed", line.providerName, o.errorText(e));
    }
  }
  return result("noMatch");
}

/** The result in words, for the notice and the schedule list. */
export function failoverText(r: FailoverResult): string {
  switch (r.status) {
    case "switched":
      return t("attributionDialog.failoverSwitched", { from: r.from, to: r.to ?? "" });
    case "noMatch":
      return t("attributionDialog.failoverNoMatch", { from: r.from });
    case "notInUse":
      return t("attributionDialog.failoverNotInUse", { from: r.from });
    case "failed":
      return t("attributionDialog.failoverFailed", { from: r.from, err: r.error ?? "" });
  }
}
