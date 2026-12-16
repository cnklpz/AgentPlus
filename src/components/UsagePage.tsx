import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type AgentId,
  type UsageCell,
  type UsageHourCell,
  type UsageMonthPaceCell,
  type UsagePrevCell,
  type UsagePrice,
  type UsagePriceValue,
  type UsageReport,
  type UsageSessionGroup,
  type UsageSource,
  type UsageTopSession,
} from "../api";
import { locale, type TKey, t, tn, tx, useLang } from "../i18n";
import { useLoad, usePopover } from "../hooks";
import { usePrivacy } from "../privacy";
import { agentLabel } from "../services";
import { errText, type Flash } from "../util";
import { ErrorBox, Seg, SegMulti } from "./controls";
import { AgentIcon, Icon } from "./icons";
import { Modal } from "./Modal";

type Range = "today" | "7d" | "30d" | "90d" | "all" | "custom";
/** A custom range: its first and last minute, both included, as `datetime-local` values
 *  (yyyy-mm-ddThh:mm; a bare yyyy-mm-dd is the whole day). */
type Days = { from: string; to: string };
type Metric = "cost" | "tokens" | "requests";
type StackBy = "model" | "agent" | "source" | "type";
type TableKind = "models" | "agents" | "sources" | "time";
type SortKey = "name" | "requests" | "input" | "output" | "cacheRead" | "cacheWrite" | "cacheRate" | "tokens" | "cost" | "change";
type Group = "hour" | "day" | "month";

const RANGES: [Exclude<Range, "custom">, TKey][] = [
  ["today", "usagePage.today"],
  ["7d", "usagePage.days7"],
  ["30d", "usagePage.days30"],
  ["90d", "usagePage.days90"],
  ["all", "usagePage.all"],
];

const SOURCES: UsageSource[] = ["official", "thirdParty", "gateway"];
const SOURCE_BIT: Record<UsageSource, number> = { official: 1, thirdParty: 2, gateway: 4 };
const SOURCE_NAME: Record<UsageSource, TKey> = {
  official: "usagePage.official",
  thirdParty: "usagePage.thirdParty",
  gateway: "usagePage.gateway",
};
const SOURCE_HINT: Record<UsageSource, TKey> = {
  official: "usagePage.officialHint",
  thirdParty: "usagePage.thirdPartyHint",
  gateway: "usagePage.gatewayHint",
};
const SOURCE_COLOR: Record<UsageSource, string> = {
  official: "var(--src-official)",
  thirdParty: "var(--src-third)",
  gateway: "var(--src-gateway)",
};

const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];
const OTHER_KEY = "__other__";
const OTHER_COLOR = "var(--faint)";

type TokenKind = "cacheRead" | "cacheWrite" | "input" | "output";
const TOKEN_KINDS: { key: TokenKind; label: TKey; color: string }[] = [
  { key: "cacheRead", label: "usagePage.cacheReadCol", color: "var(--tok-cr)" },
  { key: "cacheWrite", label: "usagePage.cacheWriteCol", color: "var(--tok-cw)" },
  { key: "input", label: "usagePage.freshInput", color: "var(--tok-in)" },
  { key: "output", label: "usagePage.outputIncl", color: "var(--tok-out)" },
];

const WEEKDAY_KEYS: TKey[] = [
  "usagePage.wd0",
  "usagePage.wd1",
  "usagePage.wd2",
  "usagePage.wd3",
  "usagePage.wd4",
  "usagePage.wd5",
  "usagePage.wd6",
];

type Window = { from: number; to: number; bucket: "hour" | "day" };

/** The local time a range value starts at; with `end`, the moment after it (the next minute,
 *  or for a bare day the next midnight). Null when invalid. */
const at = (s: string, end = false): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return null;
  const [h, min] = m[4] ? [+m[4], +m[5]] : [0, 0];
  if (h > 23 || min > 59) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], h, min);
  if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
  if (end) {
    if (m[4]) d.setMinutes(d.getMinutes() + 1);
    else d.setDate(d.getDate() + 1);
  }
  return d;
};

/** yyyy-mm-dd of a local date. */
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** [from, to) for the local minutes `from` … `to` (to included, cut at now); null when invalid
 *  or empty. Up to two days in hours. */
export function customWindow(r: Days, now = new Date()): Window | null {
  const a = at(r.from), b = at(r.to, true);
  if (!a || !b || a >= b) return null;
  const from = Math.floor(a.getTime() / 1000);
  const to = Math.min(Math.floor(b.getTime() / 1000), Math.floor(now.getTime() / 1000) + 60);
  if (to <= from) return null;
  return { from, to, bucket: (b.getTime() - a.getTime()) / 86_400_000 <= 2 ? "hour" : "day" };
}

/** Whether a custom range covers whole days (shown without times): from 00:00 to 23:59. */
const wholeDays = (r: Days) => !/T(?!00:00)/.test(r.from) && !/T(?!23:59)/.test(r.to);

/** Splits `yyyy-mm-dd[Thh:mm]` into its day and time parts. */
const splitAt = (s: string, fallbackTime: string): [string, string] => {
  const [day, tm] = s.split("T");
  return [day || isoDay(new Date()), tm && /^\d{2}:\d{2}$/.test(tm) ? tm : fallbackTime];
};

/** Monday-first 7-column calendar cells (`null` for leading empty slots, else `yyyy-mm-dd`). */
export function monthCells(year: number, month: number): (string | null)[] {
  const first = new Date(year, month, 1);
  const pad = (first.getDay() + 6) % 7; // Mon = 0 .. Sun = 6
  const total = new Date(year, month + 1, 0).getDate();
  const out: (string | null)[] = Array.from({ length: pad }, () => null);
  const ym = `${year}-${String(month + 1).padStart(2, "0")}`;
  for (let d = 1; d <= total; d++) out.push(`${ym}-${String(d).padStart(2, "0")}`);
  return out;
}

/** Shifts a `{ year, month }` pair by `delta` months. */
function shiftMonth(ym: { year: number; month: number }, delta: number): { year: number; month: number } {
  const d = new Date(ym.year, ym.month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

/** Handles one click in a two-click calendar date range picker (auto-orders start <= end). */
export function pickRangeDay(cur: { from: string; to: string | null }, day: string): { from: string; to: string | null } {
  if (cur.to !== null) return { from: day, to: null };
  return day < cur.from ? { from: day, to: cur.from } : { from: cur.from, to: day };
}

/** Quick preset date ranges for the custom calendar popover. */
export function quickRange(kind: "yesterday" | "14d" | "thisMonth" | "lastMonth", now = new Date()): { from: string; to: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (kind === "yesterday") {
    const d = new Date(today);
    d.setDate(d.getDate() - 1);
    const s = isoDay(d);
    return { from: s, to: s };
  }
  if (kind === "14d") {
    const d = new Date(today);
    d.setDate(d.getDate() - 13);
    return { from: isoDay(d), to: isoDay(today) };
  }
  if (kind === "thisMonth") {
    return { from: isoDay(new Date(today.getFullYear(), today.getMonth(), 1)), to: isoDay(today) };
  }
  const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const last = new Date(today.getFullYear(), today.getMonth(), 0);
  return { from: isoDay(first), to: isoDay(last) };
}

/** Inclusive calendar day count between two `yyyy-mm-dd` dates. */
export function daysBetween(fromDay: string, toDay: string): number {
  const [fy, fm, fd] = fromDay.split("-").map(Number);
  const [ty, tm, td] = toDay.split("-").map(Number);
  if (!fy || !ty) return 0;
  return Math.max(1, Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000) + 1);
}

/** [from, to) in Unix seconds and the backend's bucket for a range, as of now. */
export function rangeWindow(r: Exclude<Range, "custom">, now = new Date()): Window {
  const to = Math.floor(now.getTime() / 1000) + 60;
  if (r === "all") return { from: 0, to, bucket: "day" };
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (r !== "today") d.setDate(d.getDate() - (parseInt(r, 10) - 1));
  return { from: Math.floor(d.getTime() / 1000), to, bucket: r === "today" ? "hour" : "day" };
}

/** Start of the local hour / day / month holding `t` (Unix seconds). */
function groupStart(t: number, g: Group): number {
  const d = new Date(t * 1000);
  if (g === "hour") d.setMinutes(0, 0, 0);
  else {
    d.setHours(0, 0, 0, 0);
    if (g === "month") d.setDate(1);
  }
  return Math.floor(d.getTime() / 1000);
}

/** Minimum `t` across cells (loop-based so large arrays never overflow the call stack). */
function minCellTime(cells: { t: number }[], fallback: number): number {
  let m = fallback;
  for (const c of cells) if (c.t < m) m = c.t;
  return m;
}

/** Every bucket start from `from` (or the first cell) up to `to`. */
export function bucketTimes(from: number, to: number, g: Group, cells: { t: number }[]): number[] {
  const first = from > 0 ? from : minCellTime(cells, to);
  if (first >= to) return [];
  const d = new Date(groupStart(first, g) * 1000);
  const out: number[] = [];
  while (d.getTime() / 1000 < to && out.length < 5000) {
    out.push(Math.floor(d.getTime() / 1000));
    if (g === "hour") d.setHours(d.getHours() + 1);
    else if (g === "day") d.setDate(d.getDate() + 1);
    else d.setMonth(d.getMonth() + 1);
  }
  return out;
}

interface Sum {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  inputCost: number;
  outputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  cacheWriteExtra: number;
  cacheSaved: number;
  unpriced: number;
}

const zero = (): Sum => ({
  requests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  inputCost: 0,
  outputCost: 0,
  cacheReadCost: 0,
  cacheWriteCost: 0,
  cacheWriteExtra: 0,
  cacheSaved: 0,
  unpriced: 0,
});

function add(s: Sum, c: Partial<Sum> & Pick<Sum, "requests" | "input" | "output" | "cacheRead" | "cacheWrite" | "cost">): Sum {
  s.requests += c.requests;
  s.input += c.input;
  s.output += c.output;
  s.cacheRead += c.cacheRead;
  s.cacheWrite += c.cacheWrite;
  s.cost += c.cost;
  s.inputCost += c.inputCost ?? 0;
  s.outputCost += c.outputCost ?? 0;
  s.cacheReadCost += c.cacheReadCost ?? 0;
  s.cacheWriteCost += c.cacheWriteCost ?? 0;
  s.cacheWriteExtra += c.cacheWriteExtra ?? 0;
  s.cacheSaved += c.cacheSaved ?? 0;
  s.unpriced += c.unpriced ?? 0;
  return s;
}

export const totalTokens = (s: Pick<Sum, "input" | "output" | "cacheRead" | "cacheWrite">) =>
  s.input + s.output + s.cacheRead + s.cacheWrite;

/** Share of the prompt read from the cache; null without input. */
export function cacheRate(s: Pick<Sum, "input" | "cacheRead" | "cacheWrite">): number | null {
  const prompt = s.input + s.cacheRead + s.cacheWrite;
  return prompt > 0 ? s.cacheRead / prompt : null;
}

/** Relative change from `prev` to `cur`; null when there is no prior baseline. */
export function pctDelta(cur: number, prev: number): number | null {
  if (!(prev > 0)) return null;
  return (cur - prev) / prev;
}

/** Counts distinct sessions matching the selected agent (`"all"` or one id) and sources. */
export function countSessions(groups: UsageSessionGroup[], visible: string[], agent: string, sources: UsageSource[]): number {
  const mask = sources.reduce((m, s) => m | SOURCE_BIT[s], 0);
  if (!mask) return 0;
  let n = 0;
  for (const g of groups) {
    if (!visible.includes(g.agent)) continue;
    if (agent !== "all" && g.agent !== agent) continue;
    if ((g.sourceMask & mask) !== 0) n += g.count;
  }
  return n;
}

/** Sorts entries descending, keeps at most `limit`, and folds any positive remainder into `OTHER_KEY`. */
export function topGroups<K extends string>(entries: [K, number][], limit: number): { key: K | typeof OTHER_KEY; value: number }[] {
  const sorted = entries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (sorted.length <= limit) return sorted.map(([key, value]) => ({ key, value }));
  const head: { key: K | typeof OTHER_KEY; value: number }[] = sorted.slice(0, limit).map(([key, value]) => ({ key, value }));
  const rest = sorted.slice(limit).reduce((n, [, v]) => n + v, 0);
  if (rest > 0) head.push({ key: OTHER_KEY, value: rest });
  return head;
}

/** Non-linear (square-root) intensity bucket 0..4 for heatmap cells so spikes don't flatten regular hours. */
export function heatLevel(v: number, max: number): number {
  if (v <= 0 || max <= 0) return 0;
  const r = Math.sqrt(Math.min(1, v / max));
  if (r < 0.28) return 1;
  if (r < 0.54) return 2;
  if (r < 0.78) return 3;
  return 4;
}

function metricVal(s: Pick<Sum, "input" | "output" | "cacheRead" | "cacheWrite" | "cost" | "requests">, m: Metric): number {
  if (m === "cost") return s.cost;
  if (m === "requests") return s.requests;
  return totalTokens(s);
}

function tokenPartVal(s: Sum, k: TokenKind, metric: Metric): number {
  if (metric === "cost") {
    if (k === "cacheRead") return s.cacheReadCost;
    if (k === "cacheWrite") return s.cacheWriteCost;
    if (k === "input") return s.inputCost;
    return s.outputCost;
  }
  return s[k];
}

function by<K extends string>(cells: UsageCell[], key: (c: UsageCell) => K): Map<K, Sum> {
  const m = new Map<K, Sum>();
  for (const c of cells) add(m.get(key(c)) ?? m.set(key(c), zero()).get(key(c))!, c);
  return m;
}

function byPrev<K extends string>(cells: UsagePrevCell[], key: (c: UsagePrevCell) => K): Map<K, Sum> {
  const m = new Map<K, Sum>();
  for (const c of cells) add(m.get(key(c)) ?? m.set(key(c), zero()).get(key(c))!, c);
  return m;
}

const fmtTokens = (n: number) => n.toLocaleString(locale(), { notation: "compact", maximumFractionDigits: n >= 1000 ? 1 : 0 });
const fmtInt = (n: number) => n.toLocaleString(locale());
const fmtPct = (r: number | null) => (r === null ? "–" : r.toLocaleString(locale(), { style: "percent", maximumFractionDigits: 1 }));
const fmtAbsPct = (r: number) => Math.abs(r).toLocaleString(locale(), { style: "percent", maximumFractionDigits: 1 });
const fmtPp = (diff: number) => {
  const pts = (diff * 100).toLocaleString(locale(), { signDisplay: "exceptZero", maximumFractionDigits: 1 });
  return t("usagePage.deltaPp", { n: pts });
};

export function fmtCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return `<${(0.01).toLocaleString(locale(), { style: "currency", currency: "USD" })}`;
  return usd.toLocaleString(locale(), { style: "currency", currency: "USD", maximumFractionDigits: usd >= 1000 ? 0 : 2 });
}

function fmtMetric(v: number, m: Metric): string {
  if (m === "cost") return fmtCost(v);
  if (m === "requests") return fmtInt(Math.round(v));
  return fmtTokens(v);
}

function fmtBucket(tSec: number, g: Group): string {
  const d = new Date(tSec * 1000);
  if (g === "hour") return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (g === "month") return d.toLocaleDateString(locale(), { year: "numeric", month: "short" });
  return d.toLocaleDateString(locale(), { month: "short", day: "numeric" });
}

function fmtSessionTime(tSec: number): string {
  const d = new Date(tSec * 1000);
  return d.toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function fmtHourSpan(h: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return t("usagePage.hourSpan", { from: pad(h), to: pad((h + 1) % 24) });
}

function shortSessionId(id: string): string {
  return id.length > 22 ? `${id.slice(0, 10)}…${id.slice(-8)}` : id;
}

/** What a top-sessions row shows for its session. In privacy mode the title and ID give way
 *  to the row's rank ("Session 1") with no tooltip; the numbers and the order stay. */
export function sessionLabel(
  s: Pick<UsageTopSession, "title" | "session">,
  index: number,
  privacy: boolean,
): { text: string; tip?: string; mono: boolean } {
  if (privacy) return { text: t("usagePage.sessionRank", { n: index + 1 }), mono: false };
  if (s.title) return { text: s.title, tip: `${s.title}\n${s.session}`, mono: false };
  return { text: shortSessionId(s.session), tip: s.session, mono: true };
}

/** Summarizes local weekday × hour activity cells for the heatmap and 24h profile. */
export function activitySummary(cells: UsageHourCell[], metric: Metric) {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ tokens: 0, requests: 0, cost: 0 })));
  const byHour = Array.from({ length: 24 }, () => ({ tokens: 0, requests: 0, cost: 0 }));
  const byDay = Array.from({ length: 7 }, () => 0);
  const pick = (x: { tokens: number; requests: number; cost: number }) => (metric === "cost" ? x.cost : metric === "requests" ? x.requests : x.tokens);

  for (const c of cells) {
    if (c.weekday < 0 || c.weekday > 6 || c.hour < 0 || c.hour > 23) continue;
    const cell = grid[c.weekday][c.hour];
    cell.tokens += c.tokens;
    cell.requests += c.requests;
    cell.cost += c.cost;
    const hr = byHour[c.hour];
    hr.tokens += c.tokens;
    hr.requests += c.requests;
    hr.cost += c.cost;
    byDay[c.weekday] += metric === "cost" ? c.cost : metric === "requests" ? c.requests : c.tokens;
  }

  let maxCell = 0;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const v = pick(grid[d][h]);
      if (v > maxCell) maxCell = v;
    }
  }

  let peakHour: number | null = null;
  let peakHourVal = 0;
  let daySum = 0;
  let nightSum = 0;
  for (let h = 0; h < 24; h++) {
    const v = pick(byHour[h]);
    if (v > peakHourVal) {
      peakHourVal = v;
      peakHour = h;
    }
    if (h >= 9 && h < 21) daySum += v;
    else nightSum += v;
  }

  let peakWeekday: number | null = null;
  let peakWeekdayVal = 0;
  for (let d = 0; d < 7; d++) {
    if (byDay[d] > peakWeekdayVal) {
      peakWeekdayVal = byDay[d];
      peakWeekday = d;
    }
  }

  const total = daySum + nightSum;
  return {
    grid,
    byHour,
    maxCell,
    peakHour,
    peakWeekday,
    dayShare: total > 0 ? daySum / total : null,
    nightShare: total > 0 ? nightSum / total : null,
  };
}

/** A scan of the logs at most this old (seconds) is reused when the page opens or the range changes. */
const REUSE_SCAN = 600;
/** A scan older than this (seconds) is read again in the background after it is shown. */
const STALE_AFTER = 15;

/** The logs behind a report were read more than `STALE_AFTER` seconds ago. */
export function isStale(scannedAt: number, now = Date.now()): boolean {
  return now / 1000 - scannedAt > STALE_AFTER;
}

/** Whether the previous window holds full history for the agents and sources shown. */
export function prevComplete(report: Pick<UsageReport, "hasPrevWindow" | "prevShort">, shown: (agent: string, source: UsageSource) => boolean): boolean {
  return report.hasPrevWindow && !report.prevShort.some((p) => shown(p.agent, p.source));
}

/** models.dev prices fetched longer ago than this (seconds) are fetched again when the page opens. */
const PRICES_MAX_AGE = 3600;

/** Whether opening the page should fetch models.dev's prices (never fetched, or over an hour ago). */
export function pricesDue(modelsDevAt: number | null, now = Date.now()): boolean {
  return modelsDevAt === null || now / 1000 - modelsDevAt > PRICES_MAX_AGE;
}

/** The agents among `visible` (the sidebar's, in its order) that have usage in the cells. */
export function agentsWithUsage(cells: { agent: string }[], visible: string[]): string[] {
  const used = new Set(cells.map((c) => c.agent));
  return visible.filter((a) => used.has(a));
}

/** Positions a chart tooltip inside the plot opposite the hovered bar (never slides or covers the header). */
function tipStyle(barCenterX: number, chartWidth: number): CSSProperties {
  const margin = 12;
  const maxOffset = Math.max(4, chartWidth - 200);
  if (barCenterX < chartWidth * 0.55) {
    return { left: Math.min(maxOffset, Math.max(4, barCenterX + margin)) };
  }
  return { left: "auto", right: Math.min(maxOffset, Math.max(4, chartWidth - barCenterX + margin)) };
}

/** `visible`: the agents the sidebar lists (detected, not hidden in Settings), in its order. */
export function UsagePage({ flash, visible }: { flash: Flash; visible: string[] }) {
  const lang = useLang();
  const [range, setRange] = useState<Range>("7d");
  const [days, setDays] = useState<Days>(() => {
    const d = new Date();
    const to = `${isoDay(d)}T23:59`;
    d.setDate(d.getDate() - 6);
    return { from: `${isoDay(d)}T00:00`, to };
  });
  const [agent, setAgent] = useState("all");
  const [sources, setSources] = useState<UsageSource[]>(SOURCES);
  const [metric, setMetric] = useState<Metric>("cost");
  const [stackBy, setStackBy] = useState<StackBy>("model");
  const [table, setTable] = useState<TableKind>("models");
  const [pricesOpen, setPricesOpen] = useState(false);
  /** The price dialog: the model, or "" to add one. */
  const [pricing, setPricing] = useState<string | null>(null);
  // Entrance animation plays only once when the first report arrives, not when filters re-mount blocks.
  const [entered, setEntered] = useState(false);
  const [animating, setAnimating] = useState(false);
  // Requests in flight (a range switch can overlap the minute refresh): the page shows it loads.
  const [pending, setPending] = useState(0);
  const want = useRef({ maxAge: REUSE_SCAN, quiet: false });
  const { data: report, error, reload } = useLoad(() => {
    const w = range === "custom" ? customWindow(days) ?? rangeWindow("7d") : rangeWindow(range);
    const { maxAge, quiet } = want.current;
    want.current = { maxAge: REUSE_SCAN, quiet: false };
    if (!quiet) setPending((n) => n + 1);
    return api.usageReport(w.from, w.to, w.bucket, maxAge).finally(() => { if (!quiet) setPending((n) => n - 1); });
  }, [range, days, lang]);
  const loading = pending > 0;
  const load = (maxAge: number, quiet: boolean) => {
    want.current = { maxAge, quiet };
    return reload();
  };
  const refresh = async () => {
    await load(0, false);
    flash(t("usagePage.refreshed"));
  };
  const { data: prices, reload: reloadPrices } = useLoad(() => api.usagePrices(), []);
  // Opening the page fetches models.dev's prices quietly: on success the costs just update,
  // a failure leaves the prices as they were (the Prices panel can still fetch by hand).
  const pricesTried = useRef(false);
  useEffect(() => {
    if (!prices || pricesTried.current) return;
    pricesTried.current = true;
    if (!pricesDue(prices.modelsDevAt)) return;
    api.usageFetchPrices().then(() => {
      void reloadPrices();
      void load(REUSE_SCAN, true);
    }, () => {});
  }, [prices]);

  useEffect(() => {
    if (report && !entered) {
      setEntered(true);
      setAnimating(true);
      const timer = window.setTimeout(() => setAnimating(false), 750);
      return () => window.clearTimeout(timer);
    }
  }, [report, entered]);

  // Shown from an older scan: read the logs again, quietly (the numbers just update).
  useEffect(() => {
    if (report && isStale(report.scannedAt)) void load(0, true);
  }, [report?.scannedAt]);
  // Agents keep writing logs: refresh while the page is open.
  useEffect(() => {
    const id = window.setInterval(() => void load(0, true), 60_000);
    return () => window.clearInterval(id);
  }, [reload]);

  // Only the sidebar's agents count: an agent hidden there is hidden here too.
  const shownCells = useMemo(() => (report?.cells ?? []).filter((c) => visible.includes(c.agent)), [report, visible]);
  const agents = useMemo(() => agentsWithUsage(shownCells, visible), [shownCells, visible]);
  useEffect(() => { if (agent !== "all" && !agents.includes(agent)) setAgent("all"); }, [agent, agents]);

  const cells = useMemo(() => shownCells.filter((c) => (agent === "all" || c.agent === agent) && sources.includes(c.source)), [shownCells, agent, sources]);
  const allSourcesCells = useMemo(() => shownCells.filter((c) => agent === "all" || c.agent === agent), [shownCells, agent]);
  const sourceShares = useMemo(() => {
    const m = by(allSourcesCells, (c) => c.source);
    const sum = SOURCES.reduce((n, s) => n + metricVal(m.get(s) ?? zero(), metric), 0);
    return Object.fromEntries(SOURCES.map((s) => [s, sum > 0 ? metricVal(m.get(s) ?? zero(), metric) / sum : 0])) as Record<UsageSource, number>;
  }, [allSourcesCells, metric]);

  const hourlyCells = useMemo(
    () => (report?.hourly ?? []).filter((h) => visible.includes(h.agent) && (agent === "all" || h.agent === agent) && sources.includes(h.source)),
    [report, visible, agent, sources],
  );
  const filteredPrev = useMemo(
    () => (report?.prev ?? []).filter((p) => visible.includes(p.agent) && (agent === "all" || p.agent === agent) && sources.includes(p.source)),
    [report, visible, agent, sources],
  );
  const prevTotal = useMemo(() => filteredPrev.reduce((s, p) => add(s, p), zero()), [filteredPrev]);
  const prevFull = useMemo(
    () => !!report && prevComplete(report, (a, s) => visible.includes(a) && (agent === "all" || a === agent) && sources.includes(s)),
    [report, visible, agent, sources],
  );
  const sessionCount = useMemo(
    () => countSessions(report?.sessions ?? [], visible, agent, sources),
    [report, visible, agent, sources],
  );
  const topSessions = useMemo(() => {
    const mask = sources.reduce((m, s) => m | SOURCE_BIT[s], 0);
    const list: UsageTopSession[] = (report?.topSessions ?? []).filter(
      (s) => visible.includes(s.agent) && (agent === "all" || s.agent === agent) && (s.sourceMask & mask) !== 0,
    );
    const val = (s: UsageTopSession) => (metric === "cost" ? s.cost : metric === "requests" ? s.requests : s.tokens);
    return [...list].sort((a, b) => val(b) - val(a) || b.cost - a.cost || b.tokens - a.tokens).slice(0, 6);
  }, [report, visible, agent, sources, metric]);

  const pace = useMemo(() => {
    const rows: UsageMonthPaceCell[] = (report?.monthPace ?? []).filter(
      (p) => visible.includes(p.agent) && (agent === "all" || p.agent === agent) && sources.includes(p.source),
    );
    let mtdCost = 0, recent7dCost = 0;
    for (const r of rows) {
      mtdCost += r.mtdCost;
      recent7dCost += r.recent7dCost;
    }
    const totalDays = report?.monthDaysTotal ?? 0;
    const elapsedDays = report?.monthDaysElapsed ?? 0;
    const recentDays = Math.max(1, report?.recent7dDays ?? 7);
    const dailyRate = recent7dCost / recentDays;
    const remaining = Math.max(0, totalDays - elapsedDays);
    const projected = mtdCost + dailyRate * remaining;
    return { mtdCost, dailyRate, projected, totalDays, elapsedDays };
  }, [report, visible, agent, sources]);

  const scanned = useMemo(() => (report?.sources ?? []).filter((s) => visible.includes(s.agent)), [report, visible]);
  const total = useMemo(() => cells.reduce((s, c) => add(s, c), zero()), [cells]);
  const unpricedModels = useMemo(() => [...by(cells.filter((c) => c.unpriced > 0), (c) => c.model)].sort((a, b) => b[1].unpriced - a[1].unpriced), [cells]);
  const usedModels = useMemo(() => [...new Set(cells.map((c) => c.model))], [cells]);

  const group: Group = !report
    ? "day"
    : report.bucket === "hour"
      ? "hour"
      : range === "all" && cells.length && (report.to - minCellTime(cells, report.to)) > 120 * 86400
        ? "month"
        : "day";

  const spanDays = useMemo(() => {
    if (!report) return 0;
    const start = report.from > 0 ? report.from : minCellTime(cells, report.to);
    return Math.max(0, (report.to - start) / 86400);
  }, [report, cells]);

  const bucketStats = useMemo(() => {
    if (!report) return { totalBuckets: 0, peakTime: null as number | null };
    const times = bucketTimes(report.from, report.to, group, cells);
    const byT = new Map<number, number>();
    for (const c of cells) {
      const k = groupStart(c.t, group);
      byT.set(k, (byT.get(k) ?? 0) + metricVal(c, metric));
    }
    let peakTime: number | null = null;
    let peakVal = 0;
    for (const [tm, val] of byT) {
      if (val > peakVal) {
        peakVal = val;
        peakTime = tm;
      }
    }
    return { totalBuckets: times.length, peakTime };
  }, [report, group, cells, metric]);

  const effectiveStack: StackBy = metric === "requests" && stackBy === "type" ? "model" : stackBy;

  const hasPrev = prevFull && prevTotal.requests > 0;
  const tokTotal = totalTokens(total);
  const newTok = total.input + total.output;
  const tokDelta = hasPrev ? pctDelta(tokTotal, totalTokens(prevTotal)) : null;
  const costDelta = hasPrev ? pctDelta(total.cost, prevTotal.cost) : null;
  const reqDelta = hasPrev ? pctDelta(total.requests, prevTotal.requests) : null;
  const curCache = cacheRate(total);
  const prevCache = hasPrev ? cacheRate(prevTotal) : null;
  const cacheDeltaPp = curCache !== null && prevCache !== null ? curCache - prevCache : null;

  const avgDenom = Math.max(1, bucketStats.totalBuckets);
  const avgCost = total.cost / avgDenom;
  const avgKey: TKey = group === "hour" ? "usagePage.hourlyAvg" : group === "month" ? "usagePage.monthlyAvg" : "usagePage.dailyAvg";

  const barsKey = `${report?.from}|${report?.bucket}`;
  const priceChanged = () => {
    void reloadPrices();
    void load(REUSE_SCAN, false);
  };

  return (
    <main className="page">
      <div className="page-top">
        <div className="page-head">
          <span className="page-icon"><Icon.chart size={20} /></span>
          <div className="page-title">
            <h1>{t("usagePage.title")}</h1>
            <span className="muted small hint">{t("usagePage.subtitle")}</span>
          </div>
          <RangeControl range={range} days={days} onRange={setRange} onDays={(d) => { setDays(d); setRange("custom"); }} />
          <button className="btn usage-refresh" disabled={loading} onClick={() => void refresh()}>
            <span className={loading ? "usage-spin" : "usage-spin-off"}><Icon.refresh size={13} /></span>{t("common.refresh")}
          </button>
        </div>
      </div>
      <div className={`page-body usage${animating ? " usage-enter" : ""}${loading && report ? " reloading" : ""}`} aria-busy={loading}>
        {error && <ErrorBox text={error} />}
        {report?.errors.map((e) => <ErrorBox key={e} text={e} />)}
        {!report && !error && <Skeleton />}
        {report && (
          <>
            <div className="usage-filters">
              <Seg value={agent} onChange={setAgent} label={t("usagePage.agent")}
                options={[{ value: "all", label: t("usagePage.allAgents") }, ...agents.map((a) => ({ value: a, label: agentLabel(a) }))]} />
              <SegMulti value={sources} onChange={setSources} label={t("usagePage.source")}
                options={SOURCES.map((s) => ({
                  value: s,
                  label: t(SOURCE_NAME[s]),
                  title: `${t(SOURCE_HINT[s])} (${fmtPct(sourceShares[s])})`,
                }))} />
              <div className="usage-filters-right">
                <Seg
                  value={metric}
                  onChange={setMetric}
                  label={t("usagePage.metric")}
                  options={[
                    { value: "cost", label: t("usagePage.cost") },
                    { value: "tokens", label: t("usagePage.tokens") },
                    { value: "requests", label: t("usagePage.requests") },
                  ]}
                />
              </div>
            </div>

            <div className="usage-tiles">
              <Tile
                label={t("usagePage.cost")}
                value={fmtCost(total.cost)}
                delta={costDelta}
                warn={total.unpriced > 0}
                sub={total.unpriced
                  ? tn("usagePage.unpricedReq", total.unpriced)
                  : bucketStats.totalBuckets > 1
                    ? t(avgKey, { n: fmtCost(avgCost) })
                    : t("usagePage.costHint")}
              />
              <Tile
                label={t("usagePage.tokens")}
                value={fmtTokens(tokTotal)}
                delta={tokDelta}
                sub={bucketStats.peakTime !== null
                  ? `${t("usagePage.newTokens", { n: fmtTokens(newTok) })} · ${t("usagePage.peakShort", { when: fmtBucket(bucketStats.peakTime, group) })}`
                  : t("usagePage.newTokens", { n: fmtTokens(newTok) })}
              />
              <Tile
                label={t("usagePage.cacheRate")}
                value={fmtPct(curCache)}
                deltaPp={cacheDeltaPp}
                sub={total.cacheSaved > 0.005
                  ? `${t("usagePage.cacheNetSaved", { cost: fmtCost(total.cacheSaved) })} · ${t("usagePage.cacheRead", { n: fmtTokens(total.cacheRead) })}`
                  : total.cacheSaved < -0.005
                    ? t("usagePage.cacheNetLoss", { cost: fmtCost(-total.cacheSaved) })
                    : t("usagePage.cacheRead", { n: fmtTokens(total.cacheRead) })}
              />
              <Tile
                label={t("usagePage.requests")}
                value={fmtInt(total.requests)}
                delta={reqDelta}
                sub={sessionCount > 0
                  ? `${tn("usagePage.sessions", sessionCount)} · ${t("usagePage.avgContext", { n: fmtTokens(total.requests ? tokTotal / total.requests : 0) })}`
                  : t("usagePage.avgContext", { n: fmtTokens(total.requests ? tokTotal / total.requests : 0) })}
              />
            </div>

            {pace.mtdCost > 0 && pace.totalDays > 0 && (
              <div className="usage-pace">
                <span className="usage-pace-title">{t("usagePage.monthPaceTitle")}</span>
                <span className="usage-pace-text">
                  {t("usagePage.monthPaceText", {
                    mtd: fmtCost(pace.mtdCost),
                    rate: fmtCost(pace.dailyRate),
                    projected: fmtCost(pace.projected),
                  })}
                </span>
                <span
                  className="usage-pace-bar"
                  role="img"
                  aria-label={t("usagePage.monthPaceBar", { elapsed: fmtInt(Math.ceil(pace.elapsedDays)), total: fmtInt(pace.totalDays) })}
                  title={t("usagePage.monthPaceBar", { elapsed: fmtInt(Math.ceil(pace.elapsedDays)), total: fmtInt(pace.totalDays) })}
                >
                  <span style={{ width: `${Math.min(100, (pace.elapsedDays / pace.totalDays) * 100)}%` }} />
                </span>
              </div>
            )}

            <section className="card usage-card">
              <div className="usage-card-head">
                <h2>{t("usagePage.overTime")}</h2>
                <Seg
                  value={effectiveStack}
                  onChange={setStackBy}
                  label={t("usagePage.stackBy")}
                  options={[
                    { value: "model", label: t("usagePage.stackModel") },
                    { value: "agent", label: t("usagePage.stackAgent") },
                    { value: "source", label: t("usagePage.stackSource") },
                    { value: "type", label: t("usagePage.stackType"), disabled: metric === "requests" },
                  ]}
                />
              </div>
              <Bars key={barsKey} report={report} cells={cells} metric={metric} stackBy={effectiveStack} group={group} />
            </section>

            <div className="usage-grid-2">
              <CompositionCard total={total} />
              <TopSessionsCard sessions={topSessions} metric={metric} />
            </div>

            {hourlyCells.length > 0 && <ActivityCard hourly={hourlyCells} metric={metric} spanDays={spanDays} />}

            <section className="card usage-card">
              <Breakdown
                cells={cells}
                prev={filteredPrev}
                prevComplete={prevFull}
                metric={metric}
                kind={table}
                onKind={setTable}
                group={group}
                selectedAgent={agent}
                onPickAgent={setAgent}
                onPrice={setPricing}
              />
            </section>

            <Dedup report={report} />

            {unpricedModels.length > 0 && (
              <div className="notes">
                <span>{t("usagePage.unpricedNote")}</span>
                <div className="usage-chips">
                  {unpricedModels.slice(0, 12).map(([m, s]) => (
                    <button key={m} className="btn xs" onClick={() => setPricing(m)}>{t("usagePage.setPriceFor", { model: m, n: fmtInt(s.unpriced) })}</button>
                  ))}
                </div>
              </div>
            )}

            <section className="card usage-card">
              <button className="usage-fold" aria-expanded={pricesOpen} onClick={() => setPricesOpen(!pricesOpen)}>
                <span className="usage-h2">{t("usagePage.prices")}</span>
                <span className="muted small">{t("usagePage.pricesHint")}</span>
                <span className={`usage-chev${pricesOpen ? " open" : ""}`}><Icon.chevron /></span>
              </button>
              {pricesOpen && <Prices flash={flash} prices={prices} used={usedModels} onEdit={setPricing} onChanged={priceChanged} />}
            </section>

            <p className="muted tiny">
              {scanned.length
                ? t("usagePage.scanned", { list: scanned.map((s) => `${agentLabel(s.agent)} ${tn("usagePage.files", s.files)}`).join(t("common.listSep")) })
                : t("usagePage.noLogs")}
            </p>
          </>
        )}
      </div>
      {pricing !== null && (
        <PriceDialog model={pricing} entry={findPrice(prices?.entries ?? [], pricing)} flash={flash}
          onClose={() => setPricing(null)} onSaved={() => { setPricing(null); priceChanged(); }} />
      )}
    </main>
  );
}

function fmtAt(s: string, time: boolean): string {
  const d = at(s);
  if (!d) return s;
  const date = d.toLocaleDateString(locale(), { month: "short", day: "numeric" });
  return time ? `${date} ${d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}` : date;
}

/** The custom button's label: days, plus times when the range cuts into a day. */
function fmtDays(r: Days): string {
  const time = !wholeDays(r);
  return t("usagePage.dayRange", { from: fmtAt(r.from, time), to: fmtAt(r.to, time) });
}

const QUICK_RANGES: ["yesterday" | "14d" | "thisMonth" | "lastMonth", TKey][] = [
  ["yesterday", "usagePage.yesterday"],
  ["14d", "usagePage.days14"],
  ["thisMonth", "usagePage.quickThisMonth"],
  ["lastMonth", "usagePage.quickLastMonth"],
];

/** The presets and "Custom" as one segmented control (the glider slides onto Custom too), and the
 *  2-month interactive calendar date-range picker popover (a `.dd-menu`). */
function RangeControl({ range, days, onRange, onDays }: { range: Range; days: Days; onRange: (r: Range) => void; onDays: (d: Days) => void }) {
  const active = range === "custom";
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<{ from: string; to: string | null }>(() => {
    const [f] = splitAt(days.from, "00:00");
    const [e] = splitAt(days.to, "23:59");
    return { from: f, to: e };
  });
  const [hoverDay, setHoverDay] = useState<string | null>(null);
  const [showTime, setShowTime] = useState(false);
  const [fromTime, setFromTime] = useState("00:00");
  const [toTime, setToTime] = useState("23:59");
  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const root = useRef<HTMLDivElement>(null);
  usePopover(open, () => setOpen(false), [root]);

  const now = new Date();
  const todayIso = isoDay(now);
  const curMonth = { year: now.getFullYear(), month: now.getMonth() };
  const canNext = viewMonth.year < curMonth.year || (viewMonth.year === curMonth.year && viewMonth.month < curMonth.month);
  const leftMonth = shiftMonth(viewMonth, -1);

  const openPicker = () => {
    const [fd, ft] = splitAt(days.from, "00:00");
    const [td, tt] = splitAt(days.to, "23:59");
    setPick({ from: fd, to: td });
    setHoverDay(null);
    setFromTime(ft);
    setToTime(tt);
    setShowTime(!wholeDays(days));
    const endDate = at(td) ?? now;
    const clamped = endDate > now ? curMonth : { year: endDate.getFullYear(), month: endDate.getMonth() };
    setViewMonth(clamped);
    setOpen((o) => !o);
  };

  const resolvedEnd = pick.to ?? pick.from;
  const draft: Days = {
    from: `${pick.from}T${showTime ? fromTime : "00:00"}`,
    to: `${resolvedEnd}T${showTime ? toTime : "23:59"}`,
  };
  const ok = customWindow(draft) !== null;
  const apply = () => {
    if (!ok) return;
    onDays(draft);
    setOpen(false);
  };

  // Visual highlight range: live hover preview while picking the second endpoint.
  const previewLo = pick.to !== null ? pick.from : hoverDay && hoverDay < pick.from ? hoverDay : pick.from;
  const previewHi = pick.to !== null ? pick.to : hoverDay && hoverDay > pick.from ? hoverDay : pick.from;
  const countDays = pick.to !== null ? daysBetween(pick.from, pick.to) : hoverDay ? daysBetween(previewLo, previewHi) : 1;

  const pickQuick = (k: "yesterday" | "14d" | "thisMonth" | "lastMonth") => {
    const q = quickRange(k, now);
    setPick({ from: q.from, to: q.to });
    setHoverDay(null);
    setShowTime(false);
    setFromTime("00:00");
    setToTime("23:59");
    const endDate = at(q.to) ?? now;
    setViewMonth({ year: endDate.getFullYear(), month: endDate.getMonth() });
  };

  const renderMonth = (ym: { year: number; month: number }, side: "left" | "right") => {
    const title = new Date(ym.year, ym.month, 1).toLocaleDateString(locale(), { year: "numeric", month: "long" });
    const cells = monthCells(ym.year, ym.month);
    return (
      <div className="usage-cal-month">
        <div className="usage-cal-head">
          {side === "left" ? (
            <button type="button" className="usage-cal-nav" aria-label={t("usagePage.prevMonth")} onClick={() => setViewMonth((v) => shiftMonth(v, -1))}>‹</button>
          ) : <span className="usage-cal-nav-sp" />}
          <span className="usage-cal-title">{title}</span>
          {side === "right" ? (
            <button type="button" className="usage-cal-nav" aria-label={t("usagePage.nextMonth")} disabled={!canNext} onClick={() => setViewMonth((v) => shiftMonth(v, 1))}>›</button>
          ) : <span className="usage-cal-nav-sp" />}
        </div>
        <div className="usage-cal-grid">
          {WEEKDAY_KEYS.map((wk) => <span key={wk} className="usage-cal-wk">{t(wk)}</span>)}
          {cells.map((day, idx) => {
            if (!day) return <span key={`e-${idx}`} className="usage-cal-empty" />;
            const future = day > todayIso;
            const isStart = day === previewLo;
            const isEnd = day === previewHi;
            const inRange = day > previewLo && day < previewHi;
            const isPreview = pick.to === null && hoverDay !== null && day >= previewLo && day <= previewHi;
            const isToday = day === todayIso;
            const cls = [
              "usage-cal-day",
              isStart && "start",
              isEnd && "end",
              inRange && "in",
              isPreview && "preview",
              isToday && "today",
            ].filter(Boolean).join(" ");
            return (
              <button
                key={day}
                type="button"
                disabled={future}
                className={cls}
                aria-pressed={isStart || isEnd}
                onMouseEnter={() => { if (!future && pick.to === null) setHoverDay(day); }}
                onClick={() => {
                  setPick((cur) => pickRangeDay(cur, day));
                  setHoverDay(null);
                }}
              >
                {Number(day.slice(-2))}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="usage-range" ref={root}>
      <div className="seg" role="radiogroup" aria-label={t("usagePage.range")}>
        {RANGES.map(([v, k]) => (
          <button key={v} type="button" role="radio" aria-checked={range === v} className={range === v ? "on" : ""} onClick={() => { setOpen(false); onRange(v); }}>{t(k)}</button>
        ))}
        <button type="button" role="radio" aria-checked={active} className={active ? "on" : ""} aria-haspopup="dialog" aria-expanded={open}
          onClick={openPicker}>
          <Icon.calendar size={13} />
          {active ? fmtDays(days) : t("usagePage.custom")}
        </button>
      </div>
      {open && (
        <div className="dd-menu usage-range-pop" role="dialog" aria-label={t("usagePage.customRange")}
          onKeyDown={(e) => { if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); apply(); } }}>
          <div className="usage-cal-quick">
            {QUICK_RANGES.map(([k, lbl]) => {
              const q = quickRange(k, now);
              const isOn = pick.from === q.from && pick.to === q.to && !showTime;
              return (
                <button key={k} type="button" className={`usage-cal-chip${isOn ? " on" : ""}`} onClick={() => pickQuick(k)}>
                  {t(lbl)}
                </button>
              );
            })}
            <button type="button" className={`usage-cal-chip usage-cal-time-btn${showTime ? " on" : ""}`}
              onClick={() => {
                setShowTime((s) => {
                  if (s) { setFromTime("00:00"); setToTime("23:59"); }
                  return !s;
                });
              }}>
              {t("usagePage.specificTime")}
            </button>
          </div>

          <div className="usage-cal-months" onMouseLeave={() => setHoverDay(null)}>
            {renderMonth(leftMonth, "left")}
            {renderMonth(viewMonth, "right")}
          </div>

          {showTime && (
            <div className="usage-cal-times">
              <label className="usage-cal-time-field">
                <span className="muted tiny">{t("usagePage.fromDay")}</span>
                <input type="time" className="input small-input mono" value={fromTime} onChange={(e) => setFromTime(e.target.value || "00:00")} />
              </label>
              <span className="muted">–</span>
              <label className="usage-cal-time-field">
                <span className="muted tiny">{t("usagePage.toDay")}</span>
                <input type="time" className="input small-input mono" value={toTime} onChange={(e) => setToTime(e.target.value || "23:59")} />
              </label>
            </div>
          )}

          {!ok && <span className="field-err">{t("usagePage.badRange")}</span>}

          <div className="usage-range-foot">
            <span className="usage-cal-summary muted tiny">
              {pick.to === null && !hoverDay ? (
                <>
                  <b style={{ color: "var(--ink)" }}>{fmtAt(pick.from, false)}</b> · {t("usagePage.pickEnd")}
                </>
              ) : (
                <>
                  <b style={{ color: "var(--ink)" }}>{t("usagePage.dayRange", { from: fmtAt(previewLo, false), to: fmtAt(previewHi, false) })}</b>
                  {" · "}
                  {tn("usagePage.daysSelected", countDays)}
                </>
              )}
            </span>
            <button type="button" className="btn small" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
            <button type="button" className="btn small primary" disabled={!ok} onClick={apply}>{t("usagePage.apply")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The page's shape while the first report loads. */
function Skeleton() {
  return (
    <div className="usage-skeleton" aria-label={t("usagePage.loading")} role="status">
      <div className="usage-filters">
        <span className="sk sk-pill" style={{ width: 280 }} />
        <span className="sk sk-pill" style={{ width: 170 }} />
        <span className="sk sk-pill usage-filters-right" style={{ width: 170 }} />
      </div>
      <div className="usage-tiles">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="usage-tile">
            <span className="sk sk-text" style={{ width: 44 }} />
            <span className="sk sk-num" style={{ width: `${[52, 44, 60, 40][i]}%` }} />
            <span className="sk sk-text" style={{ width: `${[70, 58, 64, 54][i]}%` }} />
          </div>
        ))}
      </div>
      <div className="card usage-card">
        <div className="usage-card-head">
          <span className="sk sk-text" style={{ width: 56, height: 14 }} />
          <span className="sk sk-pill" style={{ width: 240 }} />
        </div>
        <div className="sk-bars">
          {[42, 66, 34, 78, 56, 90, 48, 70, 38, 60, 84, 52].map((h, i) => <span key={i} style={{ height: `${h}%`, "--i": i } as CSSProperties} />)}
        </div>
      </div>
      <div className="usage-grid-2">
        {[0, 1].map((i) => (
          <div key={i} className="card usage-card">
            <span className="sk sk-text" style={{ width: 120, height: 14 }} />
            <span className="sk sk-bar" />
            <span className="sk sk-text" style={{ width: "80%" }} />
          </div>
        ))}
      </div>
      <div className="card usage-card">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="sk-row">
            <span className="sk sk-text" style={{ width: `${[26, 20, 16, 22][i]}%` }} />
            <span className="sk sk-text" style={{ width: "34%" }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Tile({ label, value, sub, warn, delta, deltaPp }: {
  label: string;
  value: string;
  sub?: string;
  warn?: boolean;
  delta?: number | null;
  deltaPp?: number | null;
}) {
  const showPct = delta !== undefined && delta !== null && Math.abs(delta) >= 0.001;
  const showPp = deltaPp !== undefined && deltaPp !== null && Math.abs(deltaPp) >= 0.001;
  return (
    <div className="usage-tile">
      <div className="usage-tile-head">
        <span className="muted small">{label}</span>
        {showPct && (
          <span className="usage-delta" title={t("usagePage.vsPrev")}>
            <span aria-hidden="true">{delta > 0 ? "▲" : "▼"}</span>
            {fmtAbsPct(delta)}
          </span>
        )}
        {!showPct && showPp && (
          <span className={`usage-delta${deltaPp > 0 ? " good" : ""}`} title={t("usagePage.vsPrev")}>
            {fmtPp(deltaPp)}
          </span>
        )}
      </div>
      <span className="usage-tile-n">{value}</span>
      {sub && <span className={`tiny ${warn ? "usage-warn" : "muted"}`}>{sub}</span>}
    </div>
  );
}

function Dedup({ report }: { report: UsageReport }) {
  const since = report.ledgerSince ? new Date(report.ledgerSince * 1000).toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" }) : null;
  return (
    <div className="notes">
      <span>{since ? t("usagePage.ledgerSince", { date: since }) : t("usagePage.ledgerNone")}</span>
      {report.dedupedRequests > 0 && <span>{tn("usagePage.deduped", report.dedupedRequests, { tokens: fmtTokens(report.dedupedTokens) })}</span>}
      {report.repeatedRequests > 0 && <span>{tn("usagePage.repeated", report.repeatedRequests)}</span>}
    </div>
  );
}

const H = 196;
/** Equal side padding keeps the plot centred in its card; axis labels sit inside, above their line. */
const PAD = { top: 18, right: 4, bottom: 22, left: 4 };

interface SeriesDef {
  key: string;
  label: string;
  color: string;
  total: number;
}

function Bars({ report, cells, metric, stackBy, group }: {
  report: UsageReport;
  cells: UsageCell[];
  metric: Metric;
  stackBy: StackBy;
  group: Group;
}) {
  const lang = useLang();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const times = useMemo(() => bucketTimes(report.from, report.to, group, cells), [report, cells, group]);
  const index = useMemo(() => new Map(times.map((tm, i) => [tm, i])), [times]);

  const { series, stacks, bucketTotals } = useMemo(() => {
    const bt = times.map(() => zero());
    for (const c of cells) {
      const i = index.get(groupStart(c.t, group));
      if (i !== undefined) add(bt[i], c);
    }

    let defs: SeriesDef[] = [];
    let keySet: Set<string> | null = null;
    if (stackBy === "source") {
      const m = by(cells, (c) => c.source);
      defs = SOURCES.map((s) => ({
        key: s,
        label: t(SOURCE_NAME[s]),
        color: SOURCE_COLOR[s],
        total: metricVal(m.get(s) ?? zero(), metric),
      }));
    } else if (stackBy === "type") {
      const all = cells.reduce((s, c) => add(s, c), zero());
      defs = TOKEN_KINDS.map((tk) => ({
        key: tk.key,
        label: t(tk.label),
        color: tk.color,
        total: tokenPartVal(all, tk.key, metric),
      }));
    } else {
      const m = by(cells, (c) => (stackBy === "agent" ? c.agent : c.model));
      const top = topGroups([...m].map(([k, s]) => [k, metricVal(s, metric)] as [string, number]), 6);
      keySet = new Set(top.filter((x) => x.key !== OTHER_KEY).map((x) => x.key));
      defs = top.map((x, idx) => ({
        key: x.key,
        label: x.key === OTHER_KEY ? t("usagePage.other") : stackBy === "agent" ? agentLabel(x.key) : x.key,
        color: x.key === OTHER_KEY ? OTHER_COLOR : PALETTE[idx % PALETTE.length],
        total: x.value,
      }));
    }

    const rows = times.map(() => Object.fromEntries(defs.map((d) => [d.key, 0])) as Record<string, number>);
    for (const c of cells) {
      const i = index.get(groupStart(c.t, group));
      if (i === undefined) continue;
      if (stackBy === "source") {
        rows[i][c.source] = (rows[i][c.source] ?? 0) + metricVal(c, metric);
      } else if (stackBy === "type") {
        const s = add(zero(), c);
        for (const tk of TOKEN_KINDS) rows[i][tk.key] = (rows[i][tk.key] ?? 0) + tokenPartVal(s, tk.key, metric);
      } else {
        const raw = stackBy === "agent" ? c.agent : c.model;
        const k = keySet?.has(raw) ? raw : OTHER_KEY;
        if (k in rows[i]) rows[i][k] += metricVal(c, metric);
      }
    }
    return { series: defs, stacks: rows, bucketTotals: bt };
  }, [times, index, cells, group, metric, stackBy, lang]);

  const fmt = (v: number) => fmtMetric(v, metric);
  const barSums = stacks.map((row) => series.reduce((a, d) => a + (row[d.key] ?? 0), 0));
  const peak = Math.max(0, ...barSums);
  const avg = times.length > 1 ? barSums.reduce((a, b) => a + b, 0) / times.length : 0;
  const max = niceMax(peak);
  const iw = Math.max(10, w - PAD.left - PAD.right);
  const ih = H - PAD.top - PAD.bottom;
  const n = Math.max(1, times.length);
  const slot = iw / n;
  const bw = Math.max(1, Math.min(28, slot * 0.68));
  const y = (v: number) => PAD.top + ih - (max ? (v / max) * ih : 0);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 70))));

  const hv = hover === null ? null : stacks[hover];
  const hTotal = hover === null ? 0 : barSums[hover];
  const hBucket = hover === null ? null : bucketTotals[hover];

  if (!cells.length) return <div className="usage-chart" ref={box}><div className="usage-empty muted small">{t("usagePage.empty")}</div></div>;

  const visibleLegend = series.filter((d) => d.total > 0);
  const xOf = (i: number) => PAD.left + i * slot + slot / 2;
  const trendPath = times.length > 1
    ? barSums.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
    : "";
  const showDots = times.length <= 31;

  return (
    <>
      {(visibleLegend.length > 0 || avg > 0) && (
        <div className="usage-legend">
          {visibleLegend.map((d) => (
            <div key={d.key} className="usage-legend-item">
              <span className="usage-sw" style={{ background: d.color }} />
              <span className="strong">{d.label}</span>
              <span className="muted">{fmt(d.total)}</span>
            </div>
          ))}
          <div className="usage-legend-avg">
            {trendPath && (
              <span className="usage-legend-item">
                <span className="usage-trend-sw" />
                <span>{t("usagePage.lineTotal")}</span>
              </span>
            )}
            {avg > 0 && (
              <span className="usage-legend-item">
                <span className="usage-avg-sw" />
                <span>{t("usagePage.average", { val: fmt(avg) })}</span>
              </span>
            )}
          </div>
        </div>
      )}
      <div className="usage-chart" ref={box} onMouseLeave={() => setHover(null)}>
        <svg width={w} height={H} role="img" aria-label={t("usagePage.chartLabel", { n: times.length })} style={{ "--base": y(0) } as CSSProperties}
          onMouseMove={(e) => {
            const x = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left;
            const i = Math.floor(x / slot);
            setHover(i >= 0 && i < n ? i : null);
          }}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line className={f ? "gwc-grid" : "gwc-base"} x1={PAD.left} x2={PAD.left + iw} y1={y(max * f)} y2={y(max * f)} />
            </g>
          ))}
          {hover !== null && (
            <line className="usage-crosshair" x1={xOf(hover)} x2={xOf(hover)} y1={PAD.top} y2={y(0)} />
          )}
          {stacks.map((row, i) => {
            let acc = 0;
            const x = PAD.left + i * slot + (slot - bw) / 2;
            return (
              <g key={times[i]} className="usage-bar" style={{ "--i": Math.min(i, 40) } as CSSProperties} opacity={hover === null || hover === i ? 0.88 : 0.38}>
                {series.map((d) => {
                  const v = row[d.key] ?? 0;
                  const top = y(acc + v), bottom = y(acc);
                  acc += v;
                  return <rect key={d.key} className="usage-seg" x={x} y={0} width={bw} height={1} fill={d.color}
                    style={{ "--y": top, "--h": v > 0 ? Math.max(0.5, bottom - top) : 0 } as CSSProperties} />;
                })}
              </g>
            );
          })}
          {avg > 0 && max > 0 && (
            <line className="usage-avg-line" x1={PAD.left} x2={PAD.left + iw} y1={y(avg)} y2={y(avg)} />
          )}
          {trendPath && (
            <path className="usage-combo-line" d={trendPath} fill="none" />
          )}
          {barSums.map((v, i) => {
            const activePt = hover === i;
            if (!activePt && !showDots) return null;
            return (
              <circle
                key={`pt-${times[i]}`}
                className={`usage-combo-dot${activePt ? " on" : ""}`}
                cx={xOf(i)}
                cy={y(v)}
                r={activePt ? 4.5 : 3}
              />
            );
          })}
          {[0.5, 1].map((f) => <text key={f} className="gwc-axis usage-axis" x={PAD.left} y={y(max * f) - 4}>{fmt(max * f)}</text>)}
          {times.map((tm, i) => (i % labelEvery === 0 ? (
            <text key={tm} className="gwc-axis" x={xOf(i)} y={H - 6} textAnchor="middle">{fmtBucket(tm, group)}</text>
          ) : null))}
        </svg>
        {hv && hBucket && hover !== null && (
          <div className="gwc-tip usage-tip" style={tipStyle(PAD.left + hover * slot + slot / 2, w)}>
            <b>{fmtBucket(times[hover], group)} · {fmt(hTotal)}</b>
            {hBucket.requests > 0 && (
              <span className="usage-tip-sub">
                {metric === "cost"
                  ? t("usagePage.tipSummaryCost", { tokens: fmtTokens(totalTokens(hBucket)), req: tn("usagePage.reqCount", hBucket.requests) })
                  : metric === "requests"
                    ? `${fmtTokens(totalTokens(hBucket))} · ${fmtCost(hBucket.cost)}`
                    : t("usagePage.tipSummary", { req: tn("usagePage.reqCount", hBucket.requests), cost: fmtCost(hBucket.cost) })}
              </span>
            )}
            {series.filter((d) => (hv[d.key] ?? 0) > 0).map((d) => {
              const v = hv[d.key] ?? 0;
              return (
                <span key={d.key} className="usage-tip-row">
                  <span className="usage-sw" style={{ background: d.color }} />
                  <span className="usage-tip-name">{d.label}</span>
                  <span className="usage-tip-val">{fmt(v)}</span>
                  <span className="muted">{fmtPct(hTotal > 0 ? v / hTotal : null)}</span>
                </span>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

/** Cost composition & prompt cache payback card (focuses on spend breakdown + net cache savings). */
function CompositionCard({ total }: { total: Sum }) {
  const allTok = totalTokens(total);
  const allCost = total.cost;
  const withoutCache = total.cost + total.cacheSaved;
  const savedPct = withoutCache > 0 && total.cacheSaved > 0 ? total.cacheSaved / withoutCache : null;
  const readSaved = total.cacheSaved + total.cacheWriteExtra;

  return (
    <section className="card usage-card">
      <div className="usage-card-head">
        <h2>{t("usagePage.composition")}</h2>
      </div>
      {!allTok ? (
        <div className="usage-empty muted small">{t("usagePage.empty")}</div>
      ) : (
        <>
          <div className="usage-mix-row">
            <span className="muted tiny">{t("usagePage.costMix")}</span>
            <div className="usage-stack usage-stack-sm" role="img" aria-label={t("usagePage.costMix")}>
              {TOKEN_KINDS.map((tk) => {
                const c = tokenPartVal(total, tk.key, "cost");
                const share = allCost > 0 ? c / allCost : 0;
                return <span key={tk.key} className={share > 0 ? "on" : undefined} style={{ width: `${share * 100}%`, background: tk.color }} />;
              })}
            </div>
          </div>

          <table className="usage-comp-table">
            <thead>
              <tr>
                <th>{t("usagePage.stackType")}</th>
                <th>{t("usagePage.tokens")}</th>
                <th>{t("usagePage.cost")}</th>
              </tr>
            </thead>
            <tbody>
              {TOKEN_KINDS.map((tk) => {
                const tok = total[tk.key];
                const cost = tokenPartVal(total, tk.key, "cost");
                return (
                  <tr key={tk.key}>
                    <td>
                      <span className="usage-comp-name">
                        <span className="usage-sw" style={{ background: tk.color }} />
                        <span>{t(tk.label)}</span>
                      </span>
                    </td>
                    <td>
                      <span>{fmtTokens(tok)}</span>
                      <span className="usage-pct">{fmtPct(allTok ? tok / allTok : null)}</span>
                    </td>
                    <td>
                      <span>{allCost > 0 || cost > 0 ? fmtCost(cost) : "–"}</span>
                      <span className="usage-pct">{allCost > 0 ? fmtPct(cost / allCost) : ""}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {total.cacheSaved > 0.005 ? (
            <div className="usage-savings">
              <span className="usage-savings-badge">−{fmtCost(total.cacheSaved)}</span>
              <div className="usage-savings-body">
                <span className="small strong">{t("usagePage.cacheSavingsTitle")}</span>
                <span className="tiny muted">
                  {t("usagePage.cacheSavingsDetail", {
                    saved: fmtCost(total.cacheSaved),
                    without: fmtCost(withoutCache),
                    pct: fmtPct(savedPct),
                    readSaved: fmtCost(Math.max(0, readSaved)),
                    writeExtra: fmtCost(Math.max(0, total.cacheWriteExtra)),
                  })}
                </span>
              </div>
            </div>
          ) : total.cacheSaved < -0.005 ? (
            <div className="usage-savings usage-savings-neg">
              <span className="usage-savings-badge">+{fmtCost(-total.cacheSaved)}</span>
              <div className="usage-savings-body">
                <span className="small strong">{t("usagePage.cacheSavingsTitle")}</span>
                <span className="tiny muted">{t("usagePage.cacheSavingsNeg", { extra: fmtCost(-total.cacheSaved) })}</span>
              </div>
            </div>
          ) : (
            <div className="usage-savings usage-savings-zero">
              <span className="tiny muted">{t("usagePage.cacheSavingsZero")}</span>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Top conversations in the selected range ranked by the page's active metric. */
function TopSessionsCard({ sessions, metric }: { sessions: UsageTopSession[]; metric: Metric }) {
  const privacy = usePrivacy();
  const val = (s: UsageTopSession) => (metric === "cost" ? s.cost : metric === "requests" ? s.requests : s.tokens);
  const maxVal = sessions.reduce((m, s) => Math.max(m, val(s)), 0);
  const hintKey: TKey = metric === "cost"
    ? "usagePage.topSessionsHint"
    : metric === "tokens"
      ? "usagePage.topSessionsTokensHint"
      : "usagePage.topSessionsReqsHint";

  return (
    <section className="card usage-card">
      <div className="usage-card-head">
        <h2>{t("usagePage.topSessions")}</h2>
        <span className="muted tiny">{t(hintKey)}</span>
      </div>
      {!sessions.length ? (
        <div className="usage-empty muted small">{t("usagePage.noSessions")}</div>
      ) : (
        <div className="usage-sessions-list">
          {sessions.map((s, i) => {
            const v = val(s);
            const label = sessionLabel(s, i, privacy);
            const pct = maxVal > 0 ? (v / maxVal) * 100 : 0;
            return (
              <div key={`${s.agent}:${s.session}`} className="usage-session-row">
                <div className="usage-session-top">
                  <AgentIcon id={s.agent as AgentId} size={18} />
                  <div className="usage-session-main">
                    <div className="usage-session-id">
                      <span className={label.mono ? "mono" : "usage-session-title"} title={label.tip}>{label.text}</span>
                      <span className="muted tiny usage-session-time">{fmtSessionTime(s.lastAt)}</span>
                    </div>
                    <span className="usage-session-model">{agentLabel(s.agent)} · {s.model}</span>
                  </div>
                  <div className="usage-session-nums">
                    <span className="strong">{fmtMetric(v, metric)}</span>
                    <span className="muted tiny">
                      {metric === "cost"
                        ? `${fmtTokens(s.tokens)} · ${tn("usagePage.reqCount", s.requests)}`
                        : metric === "tokens"
                          ? `${fmtCost(s.cost)} · ${tn("usagePage.reqCount", s.requests)}`
                          : `${fmtCost(s.cost)} · ${fmtTokens(s.tokens)}`}
                    </span>
                  </div>
                </div>
                <div className="usage-mini-track">
                  <span className="usage-mini-fill" style={{ width: `${Math.max(pct, v > 0 ? 3 : 0)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Local weekday × 24h activity heatmap and 24-hour profile (defaults to 24h on ranges < 14 days). */
function ActivityCard({ hourly, metric, spanDays }: { hourly: UsageHourCell[]; metric: Metric; spanDays: number }) {
  const multiWeek = spanDays >= 13.5;
  const weeks = Math.max(1, Math.round(spanDays / 7));
  const [view, setView] = useState<"heatmap" | "hourly">(multiWeek ? "heatmap" : "hourly");
  const [hoverCell, setHoverCell] = useState<{ d: number; h: number } | null>(null);
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);

  // Follow smart default when range flips between short (<14d) and multi-week (>=14d).
  useEffect(() => {
    setView(multiWeek ? "heatmap" : "hourly");
    setHoverCell(null);
    setHoverHour(null);
  }, [multiWeek]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, [view]);

  const info = useMemo(() => activitySummary(hourly, metric), [hourly, metric]);
  const pick = (x: { tokens: number; requests: number; cost: number }) => (metric === "cost" ? x.cost : metric === "requests" ? x.requests : x.tokens);
  const levelClass = (v: number) => {
    const lv = heatLevel(v, info.maxCell);
    return lv ? `l${lv}` : "";
  };

  const activeCell = hoverCell ? info.grid[hoverCell.d][hoverCell.h] : null;
  const maxHr = niceMax(Math.max(0, ...info.byHour.map(pick)));
  const pH = 180;
  const pPad = { top: 16, right: 4, bottom: 22, left: 4 };
  const iw = Math.max(10, w - pPad.left - pPad.right);
  const ih = pH - pPad.top - pPad.bottom;
  const slot = iw / 24;
  const bw = Math.max(2, Math.min(24, slot * 0.66));
  const y = (v: number) => pPad.top + ih - (maxHr ? (v / maxHr) * ih : 0);

  return (
    <section className="card usage-card">
      <div className="usage-card-head">
        <h2>{t("usagePage.activity")}</h2>
        <Seg
          value={view}
          onChange={(v) => { setView(v); setHoverCell(null); setHoverHour(null); }}
          label={t("usagePage.activity")}
          options={[
            { value: "hourly", label: t("usagePage.hourly24") },
            { value: "heatmap", label: t("usagePage.heatmap") },
          ]}
        />
      </div>

      <div className="usage-rhythm-meta">
        {info.peakHour !== null && (
          <span>{tx("usagePage.peakHour", { when: <b>{fmtHourSpan(info.peakHour)}</b> })}</span>
        )}
        {multiWeek && info.peakWeekday !== null && (
          <span>{tx("usagePage.peakDay", { when: <b>{t(WEEKDAY_KEYS[info.peakWeekday])}</b> })}</span>
        )}
        {info.dayShare !== null && (
          <span>{tx("usagePage.dayNight", { share: <b>{fmtPct(info.dayShare)}</b> })}</span>
        )}
        {view === "heatmap" && multiWeek && (
          <span>{tn("usagePage.heatmapWeeks", weeks)}</span>
        )}
      </div>

      <div className="usage-rhythm-body">
        {view === "heatmap" ? (
          <>
            <div className="usage-hm-wrap" onMouseLeave={() => setHoverCell(null)}>
              <div className="usage-hm" role="img" aria-label={t("usagePage.heatmapLabel", { weeks: tn("usagePage.heatmapWeeks", weeks) })}>
                <span />
                {Array.from({ length: 24 }, (_, h) => (
                  <span key={h} className="usage-hm-hr">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>
                ))}
                {WEEKDAY_KEYS.map((wk, d) => (
                  <FragmentRow
                    key={wk}
                    label={t(wk)}
                    row={info.grid[d]}
                    d={d}
                    hoverCell={hoverCell}
                    level={(c) => levelClass(pick(c))}
                    onHover={setHoverCell}
                  />
                ))}
              </div>
            </div>
            <div className="usage-hm-foot">
              <span className="muted usage-hm-read">
                {hoverCell && activeCell ? (
                  <>
                    <b style={{ color: "var(--ink)" }}>{t(WEEKDAY_KEYS[hoverCell.d])} {fmtHourSpan(hoverCell.h)}</b>
                    {" · "}
                    {fmtCost(activeCell.cost)} · {fmtTokens(activeCell.tokens)} · {tn("usagePage.reqCount", activeCell.requests)}
                  </>
                ) : (
                  "\u00A0"
                )}
              </span>
              <span className="usage-hm-scale">
                <span>{t("usagePage.less")}</span>
                <i /><i className="l1" /><i className="l2" /><i className="l3" /><i className="l4" />
                <span>{t("usagePage.more")}</span>
              </span>
            </div>
          </>
        ) : (
          <div className="usage-chart" ref={box} onMouseLeave={() => setHoverHour(null)}>
            <svg
              width={w}
              height={pH}
              role="img"
              aria-label={t("usagePage.hourly24")}
              onMouseMove={(e) => {
                const x = e.clientX - e.currentTarget.getBoundingClientRect().left - pPad.left;
                const i = Math.floor(x / slot);
                setHoverHour(i >= 0 && i < 24 ? i : null);
              }}
            >
              <rect className="usage-day-band" x={pPad.left + 9 * slot} y={pPad.top} width={12 * slot} height={ih} rx={4} />
              {[0, 0.5, 1].map((f) => (
                <line key={f} className={f ? "gwc-grid" : "gwc-base"} x1={pPad.left} x2={pPad.left + iw} y1={y(maxHr * f)} y2={y(maxHr * f)} />
              ))}
              {info.byHour.map((hr, h) => {
                const v = pick(hr);
                const top = y(v);
                const barH = v > 0 ? Math.max(1, y(0) - top) : 0;
                const x = pPad.left + h * slot + (slot - bw) / 2;
                return (
                  <rect
                    key={h}
                    x={x}
                    y={top}
                    width={bw}
                    height={barH}
                    rx={2}
                    fill="var(--accent)"
                    opacity={hoverHour === null || hoverHour === h ? 1 : 0.42}
                  />
                );
              })}
              {[0.5, 1].map((f) => (
                <text key={f} className="gwc-axis usage-axis" x={pPad.left} y={y(maxHr * f) - 4}>{fmtMetric(maxHr * f, metric)}</text>
              ))}
              {Array.from({ length: 24 }, (_, h) => (h % 3 === 0 ? (
                <text key={h} className="gwc-axis" x={pPad.left + h * slot + slot / 2} y={pH - 6} textAnchor="middle">{String(h).padStart(2, "0")}</text>
              ) : null))}
            </svg>
            {hoverHour !== null && (
              <div className="gwc-tip usage-tip" style={tipStyle(pPad.left + hoverHour * slot + slot / 2, w)}>
                <b>{fmtHourSpan(hoverHour)} · {fmtMetric(pick(info.byHour[hoverHour]), metric)}</b>
                <span className="usage-tip-sub">
                  {fmtCost(info.byHour[hoverHour].cost)} · {fmtTokens(info.byHour[hoverHour].tokens)} · {tn("usagePage.reqCount", info.byHour[hoverHour].requests)}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function FragmentRow({ label, row, d, hoverCell, level, onHover }: {
  label: string;
  row: { tokens: number; requests: number; cost: number }[];
  d: number;
  hoverCell: { d: number; h: number } | null;
  level: (c: { tokens: number; requests: number; cost: number }) => string;
  onHover: (pos: { d: number; h: number } | null) => void;
}) {
  return (
    <>
      <span className="usage-hm-wd">{label}</span>
      {row.map((cell, h) => {
        const on = hoverCell?.d === d && hoverCell?.h === h;
        const lv = level(cell);
        return (
          <span
            key={h}
            className={`usage-hm-cell${lv ? ` ${lv}` : ""}${on ? " on" : ""}`}
            onMouseEnter={() => onHover({ d, h })}
          />
        );
      })}
    </>
  );
}

/** Left edge of a tooltip `width` wide centred on `x`, kept inside [0, chart]. */
export function tipLeft(x: number, width: number, chart: number): number {
  return Math.max(0, Math.min(x - width / 2, chart - width));
}

/** A round axis top at or above `v`: 1, 2 or 5 times a power of ten. */
export function niceMax(v: number): number {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((m) => m >= v)!;
}

function Breakdown({ cells, prev, prevComplete, metric, kind, onKind, group, selectedAgent, onPickAgent, onPrice }: {
  cells: UsageCell[];
  prev: UsagePrevCell[];
  prevComplete: boolean;
  metric: Metric;
  kind: TableKind;
  onKind: (k: TableKind) => void;
  group: Group;
  selectedAgent: string;
  onPickAgent: (a: string) => void;
  onPrice: (model: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "cost", dir: "desc" });
  const [query, setQuery] = useState("");
  const showChange = prevComplete && kind !== "time";

  const pickKind = (next: TableKind) => {
    onKind(next);
    setSort(next === "time" ? { key: "name", dir: "desc" } : { key: metric === "requests" ? "requests" : metric, dir: "desc" });
  };

  const toggleSort = (key: SortKey) => {
    setSort((cur) => (cur.key === key ? { key, dir: cur.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "name" && kind !== "time" ? "asc" : "desc" }));
  };

  const { rows, grand, grandDelta, totalModels } = useMemo(() => {
    const m = by(cells, (c) => {
      if (kind === "agents") return c.agent;
      if (kind === "sources") return c.source;
      if (kind === "time") return String(groupStart(c.t, group));
      return c.model;
    });
    const pm = showChange
      ? byPrev(prev, (p) => (kind === "agents" ? p.agent : kind === "sources" ? p.source : p.model))
      : new Map<string, Sum>();
    const agentsOf = new Map<string, Set<string>>();
    if (kind === "models") {
      for (const c of cells) (agentsOf.get(c.model) ?? agentsOf.set(c.model, new Set()).get(c.model)!).add(c.agent);
    }
    const q = kind === "models" ? query.trim().toLowerCase() : "";
    const allEntries = [...m].map(([k, s]) => {
      const ps = pm.get(k);
      const delta = ps ? pctDelta(metricVal(s, metric), metricVal(ps, metric)) : null;
      return {
        k,
        s,
        delta,
        agents: [...(agentsOf.get(k) ?? [])],
        tVal: kind === "time" ? Number(k) : 0,
      };
    });
    const filtered = q ? allEntries.filter((r) => r.k.toLowerCase().includes(q) || r.agents.some((a) => agentLabel(a).toLowerCase().includes(q))) : allEntries;

    const val = (r: (typeof filtered)[number]): number | string => {
      switch (sort.key) {
        case "name": return kind === "time" ? r.tVal : kind === "agents" ? agentLabel(r.k) : r.k;
        case "requests": return r.s.requests;
        case "input": return r.s.input;
        case "output": return r.s.output;
        case "cacheRead": return r.s.cacheRead;
        case "cacheWrite": return r.s.cacheWrite;
        case "cacheRate": return cacheRate(r.s) ?? -1;
        case "cost": return r.s.cost;
        case "change": return r.delta ?? -Infinity;
        default: return totalTokens(r.s);
      }
    };
    filtered.sort((a, b) => {
      const av = val(a), bv = val(b);
      const cmp = typeof av === "string" && typeof bv === "string" ? av.localeCompare(bv) : Number(av) - Number(bv);
      return sort.dir === "asc" ? cmp : -cmp;
    });

    const g = filtered.reduce((acc, r) => add(acc, r.s), zero());
    let gPrev = 0;
    if (showChange) {
      for (const r of filtered) {
        const ps = pm.get(r.k);
        if (ps) gPrev += metricVal(ps, metric);
      }
    }
    return { rows: filtered, grand: g, grandDelta: showChange ? pctDelta(metricVal(g, metric), gPrev) : null, totalModels: allEntries.length };
  }, [cells, prev, showChange, metric, kind, group, query, sort]);

  const grandTok = totalTokens(grand);
  const nameCol: TKey = kind === "agents"
    ? "usagePage.agent"
    : kind === "sources"
      ? "usagePage.sourceCol"
      : kind === "time"
        ? (group === "hour" ? "usagePage.timeCol" : group === "month" ? "usagePage.monthCol" : "usagePage.dateCol")
        : "usagePage.model";

  const SortTh = ({ col, label }: { col: SortKey; label: string }) => {
    const on = sort.key === col;
    return (
      <th>
        <button type="button" className={`usage-sort${on ? " on" : ""}`} title={t("usagePage.sortBy", { col: label })} onClick={() => toggleSort(col)}>
          {label}
          {on && <span aria-hidden="true">{sort.dir === "desc" ? "↓" : "↑"}</span>}
        </button>
      </th>
    );
  };

  return (
    <>
      <div className="usage-card-head">
        <Seg
          value={kind}
          onChange={pickKind}
          label={t("usagePage.breakdown")}
          options={[
            { value: "models", label: t("usagePage.byModel") },
            { value: "agents", label: t("usagePage.byAgent") },
            { value: "sources", label: t("usagePage.bySource") },
            { value: "time", label: t(group === "hour" ? "usagePage.byHour" : group === "month" ? "usagePage.byMonth" : "usagePage.byDay") },
          ]}
        />
        {kind === "models" && totalModels > 4 && (
          <div className="usage-card-controls">
            <span className="muted tiny">{tn("usagePage.modelsCount", rows.length)}</span>
            <input
              className="input usage-search"
              value={query}
              placeholder={t("usagePage.searchModels")}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      {!rows.length ? (
        <div className="usage-empty muted small">{t("usagePage.empty")}</div>
      ) : (
        <div className="usage-table-wrap">
          <table className="usage-table">
            <thead>
              <tr>
                <SortTh col="name" label={t(nameCol)} />
                <SortTh col="requests" label={t("usagePage.requests")} />
                <SortTh col="input" label={t("usagePage.freshInput")} />
                <SortTh col="output" label={t("usagePage.output")} />
                <SortTh col="cacheRead" label={t("usagePage.cacheReadCol")} />
                <SortTh col="cacheWrite" label={t("usagePage.cacheWriteCol")} />
                <SortTh col="cacheRate" label={t("usagePage.cacheHitCol")} />
                <SortTh col="tokens" label={t("usagePage.tokens")} />
                <SortTh col="cost" label={t("usagePage.cost")} />
                {showChange && <SortTh col="change" label={t("usagePage.changeCol")} />}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ k, s, delta, agents, tVal }) => {
                const tok = totalTokens(s);
                const tokShare = grandTok > 0 ? tok / grandTok : 0;
                const costShare = grand.cost > 0 ? s.cost / grand.cost : 0;
                return (
                  <tr key={k}>
                    <td>
                      {kind === "agents" ? (
                        <button
                          type="button"
                          className="usage-agent-btn"
                          title={t("usagePage.filterAgentTip", { name: agentLabel(k) })}
                          onClick={() => onPickAgent(selectedAgent === k ? "all" : k)}
                        >
                          <AgentIcon id={k as AgentId} size={18} />
                          <span className="strong">{agentLabel(k)}</span>
                        </button>
                      ) : kind === "sources" ? (
                        <span className="usage-agent-cell">
                          <span className="usage-sw" style={{ background: SOURCE_COLOR[k as UsageSource] }} />
                          <span className="strong">{t(SOURCE_NAME[k as UsageSource])}</span>
                        </span>
                      ) : kind === "time" ? (
                        <span className="strong">{fmtBucket(tVal, group)}</span>
                      ) : (
                        <>
                          <span className="mono">{k}</span>
                          <span className="muted tiny usage-sub">{agents.map(agentLabel).join(t("common.listSep"))}</span>
                        </>
                      )}
                    </td>
                    <td>{fmtInt(s.requests)}</td>
                    <td>{fmtTokens(s.input)}</td>
                    <td>{fmtTokens(s.output)}</td>
                    <td>{fmtTokens(s.cacheRead)}</td>
                    <td>{fmtTokens(s.cacheWrite)}</td>
                    <td>{fmtPct(cacheRate(s))}</td>
                    <td>
                      <div className="usage-share-cell">
                        <span>
                          <span className="strong">{fmtTokens(tok)}</span>
                          <span className="usage-pct">{fmtPct(grandTok ? tokShare : null)}</span>
                        </span>
                        <span className="usage-share-bar"><span style={{ width: `${Math.max(tokShare * 100, tok > 0 ? 2 : 0)}%` }} /></span>
                      </div>
                    </td>
                    <td>
                      {s.cost === 0 && s.unpriced > 0 ? "–" : (
                        <>
                          <span>{fmtCost(s.cost)}</span>
                          {grand.cost > 0 && <span className="usage-pct">{fmtPct(costShare)}</span>}
                        </>
                      )}
                      {kind === "models" && s.unpriced > 0 && <button className="usage-link" onClick={() => onPrice(k)}>{t("usagePage.setPrice")}</button>}
                    </td>
                    {showChange && (
                      <td>
                        {delta !== null && Math.abs(delta) >= 0.001 ? (
                          <span className="usage-delta-inline" title={t("usagePage.vsPrev")}>
                            {delta > 0 ? "▲" : "▼"} {fmtAbsPct(delta)}
                          </span>
                        ) : (
                          <span className="usage-delta-inline muted">–</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            {rows.length > 1 && (
              <tfoot>
                <tr>
                  <td>{t("usagePage.totalRow")}</td>
                  <td>{fmtInt(grand.requests)}</td>
                  <td>{fmtTokens(grand.input)}</td>
                  <td>{fmtTokens(grand.output)}</td>
                  <td>{fmtTokens(grand.cacheRead)}</td>
                  <td>{fmtTokens(grand.cacheWrite)}</td>
                  <td>{fmtPct(cacheRate(grand))}</td>
                  <td>{fmtTokens(grandTok)}</td>
                  <td>{fmtCost(grand.cost)}</td>
                  {showChange && (
                    <td>
                      {grandDelta !== null && Math.abs(grandDelta) >= 0.001 ? (
                        <span className="usage-delta-inline">
                          {grandDelta > 0 ? "▲" : "▼"} {fmtAbsPct(grandDelta)}
                        </span>
                      ) : "–"}
                    </td>
                  )}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </>
  );
}

const PRICE_FIELDS: [keyof UsagePriceValue, TKey][] = [
  ["input", "usagePage.input"],
  ["output", "usagePage.output"],
  ["cacheRead", "usagePage.cacheReadCol"],
  ["cacheWrite", "usagePage.cacheWriteCol"],
];

type Values = Record<keyof UsagePriceValue, string>;

const fieldOk = (s: string) => s.trim() === "" || (Number.isFinite(Number(s)) && Number(s) >= 0);

/** The fields as prices, or null while one is not a number ≥ 0 (empty counts as 0). */
export function parseDraft(values: Values): UsagePriceValue | null {
  const out = {} as UsagePriceValue;
  for (const [k] of PRICE_FIELDS) {
    if (!fieldOk(values[k])) return null;
    out[k] = Number(values[k].trim() || 0);
  }
  return out;
}

/** The model id the way the backend keys prices: lower case, no vendor prefix, context tag or date. */
export function normalizeModel(model: string): string {
  let m = model.trim().toLowerCase();
  m = m.slice(m.lastIndexOf("/") + 1);
  if (m.includes("[")) m = m.slice(0, m.indexOf("["));
  return m.replace(/[-@]20\d{6}$/, "").replace(/-20\d{2}-\d{2}-\d{2}$/, "").trim();
}

/** The price the backend bills `model` at: its own entry, else the longest entry it extends by a
 *  non-version suffix (`gpt-5.1-codex` → `gpt-5.1`, never `claude-opus-5-7` → `claude-opus-5`). */
export function findPrice(entries: UsagePrice[], model: string): UsagePrice | null {
  const k = normalizeModel(model);
  let best: UsagePrice | null = null;
  for (const e of entries) {
    if (e.model === k) return e;
    if (k.startsWith(`${e.model}-`) && !/\d/.test(k.charAt(e.model.length + 1)) && (!best || e.model.length > best.model.length)) best = e;
  }
  return best;
}

const ORIGIN: Record<UsagePrice["origin"], TKey> = { builtin: "usagePage.originBuiltin", modelsDev: "usagePage.originModelsDev", custom: "usagePage.originCustom" };

const fmtPrice = (n: number) => (n ? `$${n.toLocaleString(locale(), { maximumFractionDigits: 4 })}` : "–");

/** The price table: models used in the range plus custom ones; a search covers every known price. */
function Prices({ flash, prices, used, onEdit, onChanged }: {
  flash: Flash; prices: { entries: UsagePrice[]; modelsDevAt: number | null } | null; used: string[]; onEdit: (model: string) => void; onChanged: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [fetching, setFetching] = useState(false);
  const entries = prices?.entries ?? [];
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (q) return entries.filter((e) => e.model.includes(q)).slice(0, 100).map((e) => ({ model: e.model, e }));
    const out = new Map<string, UsagePrice | null>();
    for (const m of used) out.set(normalizeModel(m), findPrice(entries, m));
    for (const e of entries) if (e.origin === "custom") out.set(e.model, e);
    return [...out].sort(([a], [b]) => a.localeCompare(b)).map(([model, e]) => ({ model, e }));
  }, [entries, used, filter]);

  const fetchPrices = async () => {
    setFetching(true);
    try {
      const n = await api.usageFetchPrices();
      flash(tn("usagePage.fetched", n));
      onChanged();
    } catch (e) {
      flash(errText(e), true);
    } finally {
      setFetching(false);
    }
  };

  return (
    <div className="usage-prices">
      <div className="usage-prices-bar">
        <input className="input small-input" value={filter} placeholder={t("usagePage.filterModels", { n: fmtInt(entries.length) })} onChange={(e) => setFilter(e.target.value)} />
        <span className="muted tiny grow">
          {prices?.modelsDevAt ? t("usagePage.modelsDevAt", { date: new Date(prices.modelsDevAt * 1000).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) }) : t("usagePage.modelsDevNever")}
        </span>
        <button className="btn small" disabled={fetching} onClick={fetchPrices}>
          <span className={fetching ? "usage-spin" : undefined}><Icon.refresh size={12} /></span>{t(fetching ? "usagePage.fetching" : "usagePage.fetchModelsDev")}
        </button>
        <button className="btn small" onClick={() => onEdit("")}><Icon.plus size={12} />{t("usagePage.addModel")}</button>
      </div>
      <div className="usage-table-wrap">
        <table className="usage-table">
          <thead>
            <tr>
              <th>{t("usagePage.model")}</th>
              {PRICE_FIELDS.map(([k, label]) => <th key={k}>{t(label)}</th>)}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ model, e }) => (
              <tr key={model}>
                <td>
                  <span className="mono">{model}</span>
                  <span className={e ? "chip-muted usage-tag" : "chip-muted usage-tag usage-warn"}>{e ? t(e.origin === "custom" && !e.hasDefault ? "usagePage.added" : ORIGIN[e.origin]) : t("usagePage.noPrice")}</span>
                </td>
                {PRICE_FIELDS.map(([k]) => <td key={k}>{e ? fmtPrice(e[k]) : "–"}</td>)}
                <td className="usage-actions">
                  <button className="btn xs" onClick={() => onEdit(model)}><Icon.edit size={12} />{t(e ? "common.edit" : "usagePage.setPrice")}</button>
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="usage-empty muted small">{t("usagePage.noPrices")}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Add or change one model's price; a custom price can go back to the list price (or be removed). */
function PriceDialog({ model, entry, flash, onClose, onSaved }: { model: string; entry: UsagePrice | null; flash: Flash; onClose: () => void; onSaved: () => void }) {
  const isNew = model === "";
  const [id, setId] = useState(normalizeModel(model));
  const [values, setValues] = useState<Values>(() => {
    const v = (n: number | undefined) => (n === undefined ? "" : String(n));
    return { input: v(entry?.input), output: v(entry?.output), cacheRead: v(entry?.cacheRead), cacheWrite: v(entry?.cacheWrite) };
  });
  const [busy, setBusy] = useState(false);
  const parsed = parseDraft(values);
  const can = !!parsed && !!id.trim() && !busy;

  const run = async (price: UsagePriceValue | null) => {
    setBusy(true);
    try {
      await api.usageSetPrice(id.trim(), price);
      flash(t(price ? "usagePage.priceSaved" : "usagePage.priceReset", { model: id.trim() }));
      onSaved();
    } catch (e) {
      flash(errText(e), true);
      setBusy(false);
    }
  };

  const title = isNew ? t("usagePage.addModel") : t("usagePage.priceOf", { model: id });
  const custom = entry?.origin === "custom";
  return (
    <Modal label={title} title={title} onClose={onClose} busy={busy}
      onKeyDown={(e) => { if (e.key === "Enter" && can && parsed && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); void run(parsed); } }}
      foot={(
        <>
          {custom && <button className="btn" disabled={busy} onClick={() => run(null)}>{t(entry.hasDefault ? "usagePage.reset" : "common.delete")}</button>}
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button className="btn primary" disabled={!can} onClick={() => parsed && run(parsed)}>{t("common.save")}</button>
        </>
      )}>
      <div className="usage-price-form">
        {isNew && (
          <label className="field usage-price-model">
            <span>{t("usagePage.modelId")}</span>
            <input className="input mono" autoFocus value={id} placeholder="glm-5" onChange={(e) => setId(e.target.value)} />
          </label>
        )}
        {PRICE_FIELDS.map(([k, label], i) => (
          <label key={k} className="field">
            <span>{t(label)}</span>
            <span className="usage-money">
              <span className="muted">$</span>
              <input className={`input mono${fieldOk(values[k]) ? "" : " bad"}`} inputMode="decimal" placeholder="0" autoFocus={!isNew && i === 0}
                value={values[k]} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
            </span>
          </label>
        ))}
      </div>
      <p className="muted tiny">
        {t("usagePage.priceUnit")}
        {entry && entry.origin !== "custom" ? ` ${t("usagePage.priceFrom", { origin: t(ORIGIN[entry.origin]) })}` : ""}
      </p>
    </Modal>
  );
}
