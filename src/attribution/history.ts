// Attribution results kept across runs. The backend only stores the entries (see
// attribution::history); they are built here from a finished run, and every entry read back
// is checked: one that doesn't fit (another version, a damaged file) is left out.
import type { AttributionTarget } from "../api";
import type { RejectCode } from "./core";
import { ENGINE_IDS, type EngineId, type Verdict } from "./engines";
import type { RunReport, SampleRow, SampleStatus } from "./run";

/** 2 adds `engine` (and Dubias's results, whose probabilities can be null); 1 is ModelTrace only. */
export const HISTORY_VERSION = 2;
/** Candidates kept per result. */
const TOP = 3;

/** What a run came to, as shown live and as kept. */
export interface ResultSummary {
  requested: number;
  requests: number;
  requestsExact: boolean;
  valid: number;
  cancelled: boolean;
  rows: SampleRow[];
  /** Null when no answer counted. */
  scores: {
    /** The tested model's own global probability and rank (not the winner's). The probability
     *  is null when the bank gave a ranking only (Dubias with fewer than three valid answers). */
    own: { probability: number | null; rank: number } | null;
    candidates: number;
    top: { model: string; displayName: string; probability: number | null }[];
    families: { family: string; displayName: string; probability: number }[];
    /** Probability of a source outside the bank (from bank v6 on). */
    unknown?: number;
    /** Whether a candidate was named (ModelTrace, from bank v6 on). */
    decision?: { accepted: boolean; model: string | null; reason: RejectCode | null };
    /** How the bank scored (from history v2; older entries are ModelTrace's, always scored). */
    verdict?: Verdict;
    /** The softmax temperature used: only entries kept with the older bank have one. */
    calibration?: { queries: string; beta: number };
  } | null;
}

export interface HistoryEntry extends ResultSummary {
  /** Set by the backend. */
  id: string;
  /** Unix milliseconds, set by the backend. */
  at: number;
  v: 1 | typeof HISTORY_VERSION;
  /** The bank scored against; absent from v1 entries, which are all ModelTrace's. */
  engine?: EngineId;
  agent: string;
  /** The provider tested (for Codex's catalog, the one it was on). */
  provider: string;
  providerName: string | null;
  /** The model id requested. */
  model: string;
  /** The bank candidate it was compared as. */
  candidate: string;
  api: string;
  url: string;
  /** The gateway forward the requests went through. */
  forward: string | null;
  /** Commit of the bank used (ModelTrace's pinned one, or the Dubias commit downloaded). */
  bank: string;
  /** Set when produced by a scheduled attribution test. */
  scheduleId?: string;
  scheduleName?: string;
}

export type Outcome = "complete" | "incomplete" | "cancelled" | "failed";

/** The bank an entry was scored against. */
export const engineOf = (e: Pick<HistoryEntry, "engine">): EngineId => e.engine ?? "modeltrace";

export function summarize(r: RunReport, candidate: string): ResultSummary {
  const a = r.analysis;
  const at = a ? a.results.findIndex((x) => x.model === candidate) : -1;
  const own = a && at >= 0 ? { result: a.results[at], rank: at + 1 } : null;
  return {
    requested: r.requested,
    requests: r.requests,
    requestsExact: r.requestsExact,
    valid: r.valid,
    cancelled: r.cancelled,
    rows: r.rows.map((x) => ({ ...x })),
    scores: a && {
      own: own && { probability: own.result.probability, rank: own.rank },
      candidates: a.results.length,
      top: a.results.slice(0, TOP).map((x) => ({ model: x.model, displayName: x.displayName, probability: x.probability })),
      families: a.families.map((f) => ({ ...f })),
      ...(a.unknown !== undefined ? { unknown: a.unknown } : {}),
      ...(a.decision ? { decision: { ...a.decision } } : {}),
      verdict: a.verdict,
    },
  };
}

/** The entry to keep for a run of `target` (the backend adds `id` and `at`). */
export function historyEntry(
  engine: EngineId,
  target: AttributionTarget,
  providerName: string | null,
  candidate: string,
  r: RunReport,
  bank: string,
  schedule?: { id: string; name: string },
): Omit<HistoryEntry, "id" | "at"> {
  return {
    v: HISTORY_VERSION,
    engine,
    agent: target.agent,
    provider: target.provider,
    providerName,
    model: target.model,
    candidate,
    api: target.api,
    url: target.url,
    forward: target.gateway?.route ?? null,
    bank,
    ...(schedule ? { scheduleId: schedule.id, scheduleName: schedule.name } : {}),
    ...summarize(r, candidate),
  };
}

export function outcome(s: ResultSummary): Outcome {
  if (!s.scores) return s.cancelled ? "cancelled" : "failed";
  if (s.cancelled) return "cancelled";
  return s.valid < s.requested ? "incomplete" : "complete";
}

export const RESULT_KINDS = ["match", "mismatch", "uncertain", "failed"] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

/** Several banks' results as one. Banks that contradict each other prove nothing either way. */
export function combineKinds(kinds: readonly ResultKind[]): ResultKind {
  const match = kinds.includes("match");
  const mismatch = kinds.includes("mismatch");
  if (match && mismatch) return "uncertain";
  if (mismatch) return "mismatch";
  if (match) return "match";
  return kinds.includes("uncertain") ? "uncertain" : "failed";
}

/** Whether a result says the line serves `candidate`, another model, or neither for sure. */
export function classify(s: ResultSummary, candidate: string): ResultKind {
  const sc = s.scores;
  if (!sc || outcome(s) === "failed" || sc.verdict === "notModel") return "failed";
  const top = sc.top[0] ?? null;
  const own = sc.own?.probability ?? null;
  if (sc.decision) {
    const { accepted, model } = sc.decision;
    if (accepted && model === candidate) return "match";
    if (accepted && model) return "mismatch";
    return top && top.model !== candidate && (top.probability ?? 0) >= 0.5 && (own ?? 0) < 0.25 ? "mismatch" : "uncertain";
  }
  if (!top) return "uncertain";
  if (top.model !== candidate) return "mismatch";
  return own === null || own >= 0.5 ? "match" : "uncertain";
}

// ---------------------------------------------------------------- reading back

type Loose = Record<string, unknown>;
const STATUSES: readonly SampleStatus[] = ["pending", "running", "valid", "tooShort", "failed", "discarded", "skipped"];
const isObj = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => typeof v === "string";
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const strOrNull = (v: unknown) => v === null || str(v);
const numOrNull = (v: unknown) => v === null || num(v);
const prob = (v: unknown) => num(v) && (v as number) >= 0 && (v as number) <= 1;
const REJECT_CODES: readonly RejectCode[] = ["outsideLibrary", "rivalTooClose", "belowFloor"];
const VERDICTS: readonly Verdict[] = ["scored", "partial", "uncalibrated", "notModel"];

function isRow(v: unknown): boolean {
  return isObj(v) && num(v.index) && num(v.expectedCount) && STATUSES.includes(v.status as SampleStatus) && strOrNull(v.kind) && strOrNull(v.error)
    && numOrNull(v.httpStatus) && num(v.requests) && num(v.ms) && numOrNull(v.parsedNumbers) && num(v.minimumNumbers);
}

/** `ranked`: probabilities may be null (Dubias's ranking-only results). */
function isScores(v: unknown, ranked: boolean): boolean {
  if (v === null) return true;
  if (!isObj(v) || !num(v.candidates) || !Array.isArray(v.top) || !Array.isArray(v.families)) return false;
  const p = (x: unknown) => prob(x) || (ranked && x === null);
  const own = v.own;
  if (own !== null && !(isObj(own) && p(own.probability) && num(own.rank))) return false;
  if (v.verdict !== undefined && !VERDICTS.includes(v.verdict as Verdict)) return false;
  // Entries kept with the older bank have a calibration and no verdict; newer ones the reverse.
  const { calibration: cal, decision: d } = v;
  if (cal !== undefined && !(isObj(cal) && str(cal.queries) && num(cal.beta))) return false;
  if (v.unknown !== undefined && !prob(v.unknown)) return false;
  if (d !== undefined && !(isObj(d) && typeof d.accepted === "boolean" && strOrNull(d.model) && (d.reason === null || REJECT_CODES.includes(d.reason as RejectCode)))) return false;
  return v.top.every((x) => isObj(x) && str(x.model) && str(x.displayName) && p(x.probability))
    && v.families.every((x) => isObj(x) && str(x.family) && str(x.displayName) && prob(x.probability));
}

function isEntry(v: unknown): v is HistoryEntry {
  if (!isObj(v)) return false;
  // v1: ModelTrace, no `engine`; v2: `engine` names the bank.
  const engine = v.v === 1 ? (v.engine === undefined ? "modeltrace" : null) : v.v === HISTORY_VERSION && ENGINE_IDS.includes(v.engine as EngineId) ? v.engine : null;
  if (!engine) return false;
  if (v.scheduleId !== undefined && !str(v.scheduleId)) return false;
  if (v.scheduleName !== undefined && !str(v.scheduleName)) return false;
  return str(v.id) && num(v.at)
    && [v.agent, v.provider, v.model, v.candidate, v.api, v.url, v.bank].every(str) && strOrNull(v.providerName) && strOrNull(v.forward)
    && num(v.requested) && num(v.requests) && typeof v.requestsExact === "boolean" && num(v.valid) && typeof v.cancelled === "boolean"
    && Array.isArray(v.rows) && v.rows.every(isRow) && isScores(v.scores, engine === "dubias");
}

/** The entries the backend returned that are whole results of this version, newest first. */
export function parseHistory(list: unknown[]): HistoryEntry[] {
  return list.filter(isEntry).sort((a, b) => b.at - a.at);
}
