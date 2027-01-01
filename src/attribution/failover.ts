// Automatic failover for scheduled attribution tests: when the line (provider) an agent uses
// answers as another model, switch to the first of the other lines that matches.
import { t } from "../i18n";
import type { BatchItemState } from "./batch";
import type { EngineId } from "./engines";
import { type ResultKind, type ResultSummary, classify, combineKinds, summarize } from "./history";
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
  return combineKinds(kinds);
}

export interface FailoverRun {
  /** The main line first, then the backups in the order to prefer them. */
  lines: ScheduleTarget[];
  switcher: LineSwitcher;
  /** Tests every line; the results are in the order of `lines`. */
  test: (lines: ScheduleTarget[]) => Promise<ResultKind[]>;
  /** True once the run was stopped or the schedule changed: nothing may be switched any more. */
  stopped: () => boolean;
  errorText: (e: unknown) => string;
}

/**
 * Tests all lines, backups included, so each has a current result. When the one in use (the main
 * line when the agent uses none of them) mismatches, switches to the first that matches. Null
 * when nothing had to be done. A line the user picked by hand is left alone.
 */
export async function runFailover(o: FailoverRun): Promise<FailoverResult | null> {
  const kinds = await o.test(o.lines);
  if (o.stopped()) return null;
  let current: string | null = null;
  let error: string | null = null;
  try {
    // Read after the tests: the user may have switched meanwhile.
    current = await o.switcher.current();
  } catch (e) {
    error = o.errorText(e);
  }
  if (o.stopped()) return null;
  const at = o.lines.findIndex((l) => l.provider === current);
  const from = o.lines[Math.max(0, at)];
  if (kinds[Math.max(0, at)] !== "mismatch") return null;

  const result = (status: FailoverStatus, to: string | null = null, err: string | null = null): FailoverResult =>
    ({ status, from: from.providerName, to, error: err });
  if (error !== null) return result("failed", null, error);
  if (at < 0) return result("notInUse");
  const to = o.lines.find((_, i) => kinds[i] === "match");
  if (!to) return result("noMatch");
  try {
    return (await o.switcher.use(from, to)) ? result("switched", to.providerName) : result("notInUse");
  } catch (e) {
    return result("failed", to.providerName, o.errorText(e));
  }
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
