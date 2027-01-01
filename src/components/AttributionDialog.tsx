import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type AttributionBankProgress, type AttributionLive, type AttributionTarget, api } from "../api";
import { BANK_SOURCE, type Match, type ModelTraceData, loadModelTrace, matchCandidate } from "../attribution/bank";
import { type BatchEnginePlan, type BatchItemState, type BatchTask, runBatchAttribution } from "../attribution/batch";
import { AttributionError } from "../attribution/core";
import { DUBIAS_SOURCE, type DubiasData, loadDubias, matchDubias } from "../attribution/dubias";
import { DUBIAS_MIN_RUNS, failoverText } from "../attribution/failover";
import { ENGINE_NAMES, type EngineId, modelTraceEngine } from "../attribution/engines";
import { type HistoryEntry, type ResultSummary, combineKinds, engineOf, historyEntry, outcome, parseHistory, summarize } from "../attribution/history";
import { type AttributionProviderOption, collectModelSuggestions, providerKey } from "../attribution/providers";
import { CancelToken, RUN_CHOICES, type Runs, type SampleRow } from "../attribution/run";
import {
  type AttributionSchedule,
  INTERVAL_PRESETS,
  MAX_INTERVAL_MIN,
  MIN_INTERVAL_MIN,
  SCHEDULE_MODES,
  type ScheduleMode,
  type ScheduleTarget,
  type ScheduleTargetSummary,
  clampInterval,
} from "../attribution/schedule";
import { attributionScheduler } from "../attribution/scheduler";
import license from "../attribution/LICENSE-ModelTrace.txt?raw";
import dubiasLicense from "../attribution/dubias/LICENSE-dubias.txt?raw";
import { API_LABEL } from "../draft";
import { locale, t, tn, useLang } from "../i18n";
import { scrub } from "../privacy";
import { errText } from "../util";
import { ComboBox } from "./ComboBox";
import { ask } from "./Confirm";
import { Seg, Switch, ToggleRow } from "./controls";
import { type DropdownOption, Dropdown, MultiDropdown } from "./Dropdown";
import { Icon } from "./icons";
import { Modal } from "./Modal";

interface Props {
  agent: string;
  /** The model list's provider: an id, or `CATALOG` for Codex's shared catalog. */
  provider: string;
  /** The model id as the row lists it: what the requests send. */
  model: string;
  /** Provider names by id, for display. */
  names: Record<string, string>;
  /** Whether a provider has changes not applied yet (the test only uses the saved config). */
  pending: (provider: string) => boolean;
  /** Selectable providers across the current agent, library, and other agents. */
  providerOptions?: AttributionProviderOption[];
  /** Initial selected provider key (`${agent}:${provider}`). */
  initialProviderKey?: string;
  /** Known catalog models (e.g. Codex shared catalog) for model suggestions. */
  catalogModels?: string[];
  /** Notifies parent when history changes so provider cards and model rows refresh immediately. */
  onHistoryChange?: (entries: HistoryEntry[]) => void;
  onClose: () => void;
}

/** Which banks a test scores against. */
type Mode = ScheduleMode;
const MODES: readonly Mode[] = SCHEDULE_MODES;
const enginesOf = (m: Mode): EngineId[] => (m === "both" ? ["modeltrace", "dubias"] : [m]);

const fmt = (p: number) => p.toLocaleString(locale(), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** A probability as a percentage; a tiny one shows as "<0.1%" rather than a flat 0, none as a dash. */
const pct = (p: number | null) => (p === null ? "—" : p > 0 && p < 0.0005 ? t("attributionDialog.below", { value: fmt(0.001) }) : fmt(p));
const secs = (ms: number) => (ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 1 });
const mb = (bytes: number) => (bytes / (1 << 20)).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString(locale()) : "");
const apiLabel = (api: string) => API_LABEL[api as keyof typeof API_LABEL] ?? api;

function formatInterval(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) return tn("attributionDialog.scheduleEveryDay", minutes / 1440);
  if (minutes >= 60 && minutes % 60 === 0) return t("attributionDialog.scheduleEveryHour", { n: minutes / 60 });
  return t("attributionDialog.scheduleEveryMin", { n: minutes });
}

function errorOf(e: unknown): string {
  if (e instanceof AttributionError) {
    if (e.code === "bankInvalid") return t("attributionDialog.errBankInvalid", { detail: e.detail });
    if (e.code === "bankMissing") return t("attributionDialog.errBankMissing");
    return t("attributionDialog.errNoValid");
  }
  return errText(e);
}

/** One sample's part of the live log: what streamed in, in order. */
interface LogSample {
  index: number;
  requests: number;
  status: number | null;
  parts: { reasoning: boolean; text: string }[];
}

/** Text kept per sample in the log; the start of a longer one is dropped. */
const LOG_KEEP = 60_000;

function appendLog(logs: LogSample[], index: number, e: AttributionLive): LogSample[] {
  const at = logs.findIndex((l) => l.index === index);
  const cur: LogSample = at < 0 ? { index, requests: 0, status: null, parts: [] } : { ...logs[at], parts: [...logs[at].parts] };
  if (e.type === "request") {
    cur.requests = e.n;
    cur.status = null;
  } else if (e.type === "status") {
    cur.status = e.status;
  } else {
    const reasoning = e.type === "reasoning";
    const last = cur.parts[cur.parts.length - 1];
    if (last && last.reasoning === reasoning) cur.parts[cur.parts.length - 1] = { reasoning, text: last.text + e.text };
    else cur.parts.push({ reasoning, text: e.text });
    let total = cur.parts.reduce((s, p) => s + p.text.length, 0);
    while (total > LOG_KEEP && cur.parts.length) {
      const cut = Math.min(cur.parts[0].text.length, total - LOG_KEEP);
      total -= cut;
      cur.parts[0] = { ...cur.parts[0], text: cur.parts[0].text.slice(cut) };
      if (!cur.parts[0].text) cur.parts.shift();
    }
  }
  return at < 0 ? [...logs, cur] : logs.map((l, i) => (i === at ? cur : l));
}

type View = "test" | "schedule" | "history";

/** The ModelTrace bank: loading (null), loaded, or unreadable. */
export type ModelTraceState = ModelTraceData | null | { error: string };
const mtData = (m: ModelTraceState): ModelTraceData | null => (m && !("error" in m) ? m : null);

/** The Dubias bank: loading (undefined), not downloaded (null), loaded, or unreadable. */
export type DubiasState = DubiasData | null | undefined | { error: string };
const dubiasData = (d: DubiasState): DubiasData | null => (d && !("error" in d) ? d : null);

type TargetEntry = { target: AttributionTarget } | { error: string } | "loading";

/**
 * Sends N fingerprint challenges to one or more providers and shows how each provider's
 * answers match ModelTrace, Dubias, or both — interactively, in batch, or on a schedule.
 */
export function AttributionDialog({
  agent,
  provider,
  model: initialModel,
  names,
  pending,
  providerOptions,
  initialProviderKey,
  catalogModels = [],
  onHistoryChange,
  onClose,
}: Props) {
  const lang = useLang();
  const [view, setView] = useState<View>("test");
  const [model, setModel] = useState(initialModel);

  const options = useMemo<AttributionProviderOption[]>(() => {
    if (providerOptions && providerOptions.length > 0) return providerOptions;
    const key = providerKey(agent, provider);
    return [{
      key,
      agent,
      agentName: agent,
      provider,
      name: names[provider] ?? provider,
      api: "",
      baseUrl: null,
      models: initialModel ? [initialModel] : [],
      pending: pending(provider),
      switchable: false,
      group: "current",
    }];
  }, [providerOptions, agent, provider, names, initialModel, pending]);

  const defaultKey = initialProviderKey && options.some((o) => o.key === initialProviderKey)
    ? initialProviderKey
    : options[0]?.key ?? providerKey(agent, provider);

  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => (defaultKey ? [defaultKey] : []));
  const selectedOptions = useMemo(
    () => selectedKeys.map((k) => options.find((o) => o.key === k)).filter((x): x is AttributionProviderOption => !!x),
    [selectedKeys, options],
  );

  // Resolved targets keyed by `${opt.key}|${model}|${lang}`
  const [targets, setTargets] = useState<Record<string, TargetEntry>>({});
  const targetCacheKey = (opt: AttributionProviderOption) => `${opt.key}|${model.trim()}|${lang}`;

  const [mt, setMt] = useState<ModelTraceState>(null);
  const [dubias, setDubias] = useState<DubiasState>(undefined);
  const [dlMt, setDlMt] = useState<{ progress: AttributionBankProgress | null } | null>(null);
  const [dlMtNote, setDlMtNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [dlDb, setDlDb] = useState<{ progress: AttributionBankProgress | null } | null>(null);
  const [dlDbNote, setDlDbNote] = useState<{ ok: boolean; text: string } | null>(null);

  const [mode, setMode] = useState<Mode>("modeltrace");
  /** The user chose a mode: it is no longer picked for them. */
  const picked = useRef(false);
  const [runs, setRuns] = useState<Runs>(3);

  // Batch / single run results
  const [batchItems, setBatchItems] = useState<BatchItemState[]>([]);
  const [batchLogs, setBatchLogs] = useState<Record<string, Partial<Record<EngineId, LogSample[]>>>>({});
  const [ranAs, setRanAs] = useState<Partial<Record<EngineId, string>>>({});
  const [expandedTask, setExpandedTask] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const schedSnap = useSyncExternalStore(attributionScheduler.subscribe, attributionScheduler.getSnapshot);

  /** The current run; anything from another (older) run is dropped. */
  const run = useRef<CancelToken | null>(null);
  /** A run is on its way (set at once, so a double click can't start two). */
  const active = useRef(false);

  // Resolve target endpoints for every selected provider + current model.
  useEffect(() => {
    const trimmed = model.trim();
    if (!trimmed || !selectedOptions.length) return;
    let alive = true;
    for (const opt of selectedOptions) {
      const ck = `${opt.key}|${trimmed}|${lang}`;
      if (targets[ck]) continue;
      setTargets((prev) => (prev[ck] ? prev : { ...prev, [ck]: "loading" }));
      api.attributionTarget(opt.agent, opt.provider, trimmed)
        .then((x) => { if (alive) setTargets((prev) => ({ ...prev, [ck]: { target: x } })); })
        .catch((e) => { if (alive) setTargets((prev) => ({ ...prev, [ck]: { error: errText(e) } })); });
    }
    return () => { alive = false; };
  }, [selectedOptions, model, lang]);

  useEffect(() => {
    let alive = true;
    loadModelTrace().then((b) => { if (alive) setMt(b); }).catch((e) => { if (alive) setMt({ error: errorOf(e) }); });
    loadDubias().then((d) => { if (alive) setDubias(d); }).catch((e) => { if (alive) setDubias({ error: errorOf(e) }); });
    api.attributionHistory()
      .then((l) => { if (alive) setHistory(parseHistory(l)); })
      .catch((e) => { if (alive) setHistoryError(errText(e)); });
    return () => { alive = false; };
  }, []);

  // Refresh history whenever a background scheduled run records a new result.
  useEffect(() => {
    if (schedSnap.historyVersion === 0) return;
    api.attributionHistory()
      .then((l) => { setHistory(parseHistory(l)); setHistoryError(null); })
      .catch((e) => setHistoryError(errText(e)));
  }, [schedSnap.historyVersion]);

  // Closing stops an interactive run (scheduled tests keep running in background).
  useEffect(() => () => { run.current?.cancel(); run.current = null; }, []);

  const mtLoaded = mtData(mt);
  const db = dubiasData(dubias);
  const trimmedModel = model.trim();
  const matches: Record<EngineId, Match | null> = {
    modeltrace: mtLoaded && trimmedModel ? matchCandidate(trimmedModel, mtLoaded.bank.models) : null,
    dubias: db && trimmedModel ? matchDubias(trimmedModel, db.models) : null,
  };
  const loaded = mt !== null && dubias !== undefined;

  const modelSuggestions = useMemo(
    () => collectModelSuggestions(
      model,
      selectedOptions,
      catalogModels,
      [...(mtLoaded?.bank.models.map((m) => m.id) ?? []), ...(db?.models.map((m) => m.id) ?? [])],
    ),
    [model, selectedOptions, catalogModels, mtLoaded, db],
  );

  // Until the user picks one: ModelTrace when it covers the model, else Dubias when it does.
  useEffect(() => {
    if (!loaded || picked.current) return;
    setMode(matches.modeltrace ? "modeltrace" : matches.dubias ? "dubias" : "modeltrace");
  }, [loaded, matches.modeltrace?.candidate, matches.dubias?.candidate]);

  // Analyze selected providers' resolved status.
  const resolvedList = selectedOptions.map((opt) => {
    const entry = trimmedModel ? targets[targetCacheKey(opt)] : undefined;
    const target = entry && entry !== "loading" && "target" in entry ? entry.target : null;
    const error = entry && entry !== "loading" && "error" in entry ? entry.error : null;
    const isResolving = !entry || entry === "loading";
    const blockedMsg = error
      ? t("attributionDialog.targetFailed", { err: error })
      : target?.blocked?.message
        ?? (opt.pending || (target && target.agent === agent && pending(target.provider)) ? t("attributionDialog.pendingChanges") : null);
    return { opt, target, error, isResolving, blockedMsg };
  });

  const runnable = resolvedList.filter((r): r is typeof r & { target: AttributionTarget } => !!r.target && !r.blockedMsg);
  const blockedList = resolvedList.filter((r) => !!r.blockedMsg);
  const anyResolving = resolvedList.some((r) => r.isResolving);

  const used = enginesOf(mode);
  const bankBlock = trimmedModel ? bankProblem(used, mt, dubias, matches, trimmedModel) : null;
  const downloading = !!dlMt || !!dlDb;
  const canStart = !!trimmedModel && runnable.length > 0 && !anyResolving && !bankBlock && loaded && !running && !downloading;

  const keep = (id: EngineId, t0: AttributionTarget, providerName: string | null, candidate: string, bank: string, r: import("../attribution/run").RunReport) => {
    if (r.requests === 0) return;
    api.attributionHistoryAdd(historyEntry(id, t0, providerName, candidate, r, bank))
      .then((l) => { const next = parseHistory(l); setHistory(next); onHistoryChange?.(next); setHistoryError(null); })
      .catch((e) => setHistoryError(errText(e)));
  };

  const start = async () => {
    if (!canStart || active.current) return;
    const plan: BatchEnginePlan[] = [];
    for (const id of used) {
      const match = matches[id];
      if (!match) return;
      if (id === "modeltrace" && mtLoaded) plan.push({ id, engine: modelTraceEngine(mtLoaded.bank), candidate: match.candidate, bank: mtLoaded.commit });
      if (id === "dubias" && db) plan.push({ id, engine: db.engine, candidate: match.candidate, bank: db.info.commit });
    }
    const tasks: BatchTask[] = runnable.map((r) => ({
      key: r.opt.key,
      agent: r.opt.agent,
      provider: r.opt.provider,
      providerName: r.opt.name,
      model: trimmedModel,
      target: r.target,
    }));

    active.current = true;
    const token = new CancelToken();
    run.current = token;
    setView("test");
    setRunning(true);
    setBatchItems([]);
    setBatchLogs({});
    setRunError(null);
    setExpandedTask(tasks.length === 1 ? tasks[0].key : null);
    setRanAs(Object.fromEntries(plan.map((p) => [p.id, p.candidate])));

    try {
      await runBatchAttribution({
        tasks,
        plan,
        runs,
        token,
        sample: (task, c, live) => api.attributionSample(task.agent, task.provider, task.model, c.prompt, task.target.fp, live),
        onUpdate: (items) => {
          if (run.current === token) setBatchItems(items);
        },
        onLive: (taskKey, engineId, sampleIndex, e) => {
          if (run.current !== token) return;
          setBatchLogs((prev) => ({
            ...prev,
            [taskKey]: {
              ...(prev[taskKey] ?? {}),
              [engineId]: appendLog(prev[taskKey]?.[engineId] ?? [], sampleIndex, e),
            },
          }));
        },
        onFinishedEngine: (task, planItem, report) => {
          keep(planItem.id, task.target, task.providerName, planItem.candidate, planItem.bank, report);
        },
        errorText: errText,
      });
    } catch (e) {
      if (run.current === token) setRunError(errorOf(e));
    } finally {
      if (run.current === token) {
        active.current = false;
        setRunning(false);
      }
    }
  };
  const cancel = () => run.current?.cancel();

  const fetchModelTrace = () => {
    if (downloading || running) return;
    setDlMt({ progress: null });
    setDlMtNote(null);
    api.attributionMtBankDownload((p) => setDlMt({ progress: p }))
      .then(async (o) => {
        setMt(await loadModelTrace(true));
        setDlMtNote({
          ok: true,
          text: o.updated
            ? t("attributionDialog.dlUpdated", { commit: o.info.commit.slice(0, 7), date: day(o.info.committedAt) })
            : t("attributionDialog.dlUpToDate", { commit: o.info.commit.slice(0, 7) }),
        });
      })
      .catch((e) => setDlMtNote({ ok: false, text: t("attributionDialog.dlFailed", { err: errorOf(e) }) }))
      .finally(() => setDlMt(null));
  };

  const fetchDubias = () => {
    if (downloading || running) return;
    setDlDb({ progress: null });
    setDlDbNote(null);
    api.attributionBankDownload((p) => setDlDb({ progress: p }))
      .then(async (o) => {
        setDubias(await loadDubias(true));
        setDlDbNote({
          ok: true,
          text: o.updated
            ? t("attributionDialog.dlUpdated", { commit: o.info.commit.slice(0, 7), date: day(o.info.committedAt) })
            : t("attributionDialog.dlUpToDate", { commit: o.info.commit.slice(0, 7) }),
        });
      })
      .catch((e) => setDlDbNote({ ok: false, text: t("attributionDialog.dlFailed", { err: errorOf(e) }) }))
      .finally(() => setDlDb(null));
  };

  const singleItem = batchItems.length === 1 ? batchItems[0] : null;
  const doneBatchCount = batchItems.filter((x) => x.status === "done" || x.status === "error" || x.status === "cancelled").length;
  const singleRunningEngine = singleItem?.runningEngine ?? null;
  const singleCurrentRow = singleRunningEngine ? singleItem?.reports[singleRunningEngine]?.rows.find((r) => r.status === "running") : undefined;

  const foot = (
    <>
      <span className="grow tiny muted">
        {running && batchItems.length > 1 && (
          <><span className="spin" aria-hidden="true">↻</span>{" "}{t("attributionDialog.batchRunning", { done: doneBatchCount, total: batchItems.length })}</>
        )}
        {running && singleItem && singleCurrentRow && singleRunningEngine && (
          <><span className="spin" aria-hidden="true">↻</span>{" "}
            {used.length > 1
              ? t("attributionDialog.runningEngine", { engine: ENGINE_NAMES[singleRunningEngine], i: singleCurrentRow.index, n: singleItem.reports[singleRunningEngine]!.requested })
              : t("attributionDialog.running", { i: singleCurrentRow.index, n: singleItem.reports[singleRunningEngine]!.requested })}
          </>
        )}
      </span>
      {running && <button className="btn" onClick={cancel}>{t("common.cancel")}</button>}
      <button className="btn" onClick={onClose}>{t("common.close")}</button>
      {view === "test" && (
        <button className="btn primary" disabled={!canStart} onClick={() => { start(); }}>
          {batchItems.length > 0
            ? t("attributionDialog.again")
            : runnable.length > 1
              ? t("attributionDialog.startBatch", { n: runnable.length })
              : t("attributionDialog.start")}
        </button>
      )}
    </>
  );

  const singleSelected = resolvedList.length === 1 ? resolvedList[0] : null;
  const totalRequests = runs * used.length * Math.max(1, runnable.length);
  const activeSchedules = schedSnap.schedules.length;

  return (
    <Modal label={t("attributionDialog.title")} title={t("attributionDialog.title")} onClose={onClose} wide foot={foot} className="attr-modal" backdropClose={false}>
      <Seg value={view} label={t("attributionDialog.title")} onChange={setView} options={[
        { value: "test", label: t("attributionDialog.viewTest") },
        { value: "schedule", label: activeSchedules ? t("attributionDialog.viewScheduleCount", { n: activeSchedules }) : t("attributionDialog.viewSchedule") },
        { value: "history", label: history?.length ? t("attributionDialog.viewHistoryCount", { n: history.length }) : t("attributionDialog.viewHistory") },
      ]} />

      {view === "test" ? (
        <>
          <div className="attr-model-row">
            <span className="small">{t("attributionDialog.requestModel")}</span>
            <ComboBox
              value={model}
              options={modelSuggestions}
              onChange={setModel}
              placeholder={t("attributionDialog.modelPlaceholder")}
              label={t("attributionDialog.requestModel")}
              disabled={running}
            />
          </div>

          <ProviderPicker
            options={options}
            selectedKeys={selectedKeys}
            onChange={setSelectedKeys}
            disabled={running}
          />

          {selectedOptions.length === 0 ? (
            <div className="ptest-res attr-warn"><strong>{t("attributionDialog.providersNone")}</strong></div>
          ) : singleSelected ? (
            <>
              <TargetView
                target={singleSelected.target}
                error={singleSelected.error}
                provider={singleSelected.opt.provider}
                model={trimmedModel}
                names={{ ...names, [singleSelected.opt.provider]: singleSelected.opt.name }}
              />
              {singleSelected.blockedMsg && <div className="ptest-res bad"><span>{scrub(singleSelected.blockedMsg)}</span></div>}
            </>
          ) : (
            <div className="attr-batch-preview">
              <div className="tiny muted">
                {blockedList.length > 0
                  ? tn("attributionDialog.batchSummaryBlocked", selectedOptions.length, { total: selectedOptions.length, ready: runnable.length, blocked: blockedList.length })
                  : tn("attributionDialog.batchSummary", selectedOptions.length, { total: selectedOptions.length, ready: runnable.length })}
              </div>
              {!anyResolving && runnable.length === 0 && (
                <div className="ptest-res bad"><span>{t("attributionDialog.batchNoneReady")}</span></div>
              )}
              {blockedList.length > 0 && (
                <div className="attr-blocked-list">
                  {blockedList.map((b) => (
                    <div key={b.opt.key} className="tiny warn-text">
                      <strong>{b.opt.name}</strong>: {scrub(b.blockedMsg)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="attr-runs">
            <span className="small">{t("attributionDialog.bank")}</span>
            <Seg className="sm" value={mode} label={t("attributionDialog.bank")} onChange={(v) => { if (!running) { picked.current = true; setMode(v); } }}
              options={MODES.map((m) => ({ value: m, label: m === "both" ? t("attributionDialog.modeBoth") : ENGINE_NAMES[m], disabled: running }))} />
          </div>
          <BanksView
            mt={mt}
            dubias={dubias}
            matches={matches}
            used={used}
            dlMt={dlMt}
            dlMtNote={dlMtNote}
            dlDb={dlDb}
            dlDbNote={dlDbNote}
            busy={running || downloading}
            onDownloadMt={fetchModelTrace}
            onDownloadDb={fetchDubias}
          />
          {bankBlock && loaded && (
            <div className="ptest-res attr-warn">{bankBlock.map((line, i) => (i ? <span key={i} className="tiny">{line}</span> : <strong key={i}>{line}</strong>))}</div>
          )}

          <div className="attr-runs">
            <span className="small">{t("attributionDialog.samples")}</span>
            <Seg className="sm" value={runs} label={t("attributionDialog.samples")} onChange={(v) => { if (!running) setRuns(v); }}
              options={RUN_CHOICES.map((n) => ({ value: n, label: String(n), disabled: running }))} />
            <span className="tiny muted hint grow">{t("attributionDialog.samplesHint")}</span>
          </div>
          {used.includes("dubias") && runs < 3 && <div className="tiny muted">{t("attributionDialog.partialHint")}</div>}
          <div className="attr-cost tiny">
            {runnable.length > 1
              ? t("attributionDialog.costBatch", { n: totalRequests, providers: runnable.length })
              : tn("attributionDialog.cost", runs * used.length)}
          </div>

          {singleItem && (
            used.filter((id) => singleItem.reports[id]).map((id) => {
              const r = singleItem.reports[id]!;
              const candidate = ranAs[id] ?? "";
              const done = !r.rows.some((x) => x.status === "running" || x.status === "pending");
              return (
                <div key={id} className="stack8">
                  {used.length > 1 && <div className="attr-engine">{ENGINE_NAMES[id]}</div>}
                  <LiveLog logs={batchLogs[singleItem.task.key]?.[id] ?? []} rows={r.rows} />
                  <SummaryView s={summarize(r, candidate)} engine={id} candidate={candidate} done={done} />
                </div>
              );
            })
          )}

          {batchItems.length > 1 && (
            <BatchResultsView
              items={batchItems}
              used={used}
              ranAs={ranAs}
              logs={batchLogs}
              expanded={expandedTask}
              onToggleExpand={(k) => setExpandedTask((cur) => (cur === k ? null : k))}
            />
          )}

          {runError && <div className="ptest-res bad"><strong>{t("attributionDialog.statusFailed")}</strong><span>{scrub(runError)}</span></div>}
          {historyError && !running && batchItems.length > 0 && <div className="tiny warn-text">{t("attributionDialog.historySaveFailed", { err: scrub(historyError) })}</div>}

          <details className="attr-source tiny muted">
            <summary>{t("attributionDialog.sourceLicense")}</summary>
            <p>{t("attributionDialog.source", { commit: (mtLoaded?.commit ?? BANK_SOURCE.commit).slice(0, 7), n: mtLoaded?.bank.models.length ?? 0 })}</p>
            <p className="mono">{BANK_SOURCE.repository} @ {mtLoaded?.commit ?? BANK_SOURCE.commit}</p>
            <pre className="attr-license">{license}</pre>
            <p>{t("attributionDialog.sourceDubias", { commit: DUBIAS_SOURCE.commit.slice(0, 7) })}</p>
            <p className="mono">{DUBIAS_SOURCE.repository} @ {DUBIAS_SOURCE.commit}</p>
            <pre className="attr-license">{dubiasLicense}</pre>
          </details>
        </>
      ) : view === "schedule" ? (
        <ScheduleView
          options={options}
          modelSuggestions={modelSuggestions}
          initialModel={trimmedModel}
          initialSelectedKeys={selectedKeys}
          initialMode={mode}
          initialRuns={runs}
        />
      ) : (
        <HistoryView entries={history} error={historyError} model={trimmedModel} names={names}
          onChange={(l) => { const next = parseHistory(l); setHistory(next); onHistoryChange?.(next); setHistoryError(null); }} onError={setHistoryError} />
      )}
    </Modal>
  );
}

/**
 * Why the chosen banks can't test this model (first line the problem, then what to do), or
 * null when they can. Null too while a bank is still loading.
 */
export function bankProblem(used: EngineId[], mt: ModelTraceState, dubias: DubiasState, matches: Record<EngineId, Match | null>, model: string): string[] | null {
  const db = dubiasData(dubias);
  for (const id of used) {
    if (id === "modeltrace") {
      if (!mt) return null;
      if ("error" in mt) return [mt.error, t("attributionDialog.hintRedownload")];
      if (matches.modeltrace) continue;
      const hint = dubias === null ? t("attributionDialog.hintDownload")
        : matches.dubias ? t("attributionDialog.hintUseDubias")
        : db ? t("attributionDialog.hintUpdate") : null;
      return [t("attributionDialog.unsupportedModelTrace", { model }), ...(hint ? [hint] : [])];
    }
    if (dubias === undefined) return null;
    if (dubias && "error" in dubias) return [dubias.error, t("attributionDialog.hintRedownload")];
    if (!db) return [t("attributionDialog.notDownloadedBlock"), t("attributionDialog.hintDownload")];
    if (matches.dubias) continue;
    const hint = matches.modeltrace ? t("attributionDialog.hintUseModelTrace") : t("attributionDialog.hintUpdate");
    return [t("attributionDialog.unsupportedDubias", { model }), hint];
  }
  return null;
}

// ---------------------------------------------------------------- provider multi-select

type PickerFilter = "current" | "library" | "all";

function ProviderPicker({ options, selectedKeys, onChange, disabled }: {
  options: AttributionProviderOption[];
  selectedKeys: string[];
  onChange: (keys: string[]) => void;
  disabled?: boolean;
}) {
  const hasCurrent = options.some((o) => o.group === "current");
  const hasLibrary = options.some((o) => o.group === "library");
  const hasOther = options.some((o) => o.group === "other");
  const [filter, setFilter] = useState<PickerFilter>(() => {
    const selGroups = new Set(
      selectedKeys.map((k) => options.find((o) => o.key === k)?.group).filter((g): g is NonNullable<typeof g> => !!g),
    );
    if (selGroups.size > 1) return "all";
    if (selGroups.has("other")) return "all";
    if (selGroups.has("library")) return "library";
    return hasCurrent ? "current" : hasLibrary ? "library" : "all";
  });
  const [q, setQ] = useState("");

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    return options.filter((o) => {
      if (filter === "current" && o.group !== "current") return false;
      if (filter === "library" && o.group !== "library") return false;
      if (!term) return true;
      return o.name.toLowerCase().includes(term)
        || o.provider.toLowerCase().includes(term)
        || o.agentName.toLowerCase().includes(term)
        || (o.baseUrl?.toLowerCase().includes(term) ?? false);
    });
  }, [options, filter, q]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const toggle = (key: string) => {
    if (disabled) return;
    if (selectedSet.has(key)) onChange(selectedKeys.filter((k) => k !== key));
    else onChange([...selectedKeys, key]);
  };
  const selectVisible = () => {
    if (disabled) return;
    const next = new Set(selectedKeys);
    for (const o of visible) next.add(o.key);
    onChange([...next]);
  };
  const clearAll = () => {
    if (disabled) return;
    onChange([]);
  };

  const filterOptions: { value: PickerFilter; label: string }[] = [];
  if (hasCurrent) filterOptions.push({ value: "current", label: t("attributionDialog.filterCurrent") });
  if (hasLibrary) filterOptions.push({ value: "library", label: t("attributionDialog.filterLibrary") });
  if (hasOther || (hasCurrent && hasLibrary)) filterOptions.push({ value: "all", label: t("attributionDialog.filterAll") });

  return (
    <div className="attr-prov-box">
      <div className="attr-prov-head">
        <span className="small">{t("attributionDialog.providersLabel")}</span>
        <span className="tiny muted">{t("attributionDialog.providersSelected", { n: selectedKeys.length })}</span>
        <span className="grow" />
        {filterOptions.length > 1 && (
          <Seg className="sm" value={filter} label={t("attributionDialog.providersLabel")} onChange={setFilter} options={filterOptions} />
        )}
        <button type="button" className="link tiny" disabled={disabled || visible.length === 0} onClick={selectVisible}>{t("attributionDialog.selectAll")}</button>
        <button type="button" className="link tiny" disabled={disabled || selectedKeys.length === 0} onClick={clearAll}>{t("attributionDialog.clearSelection")}</button>
      </div>
      {options.length > 6 && (
        <label className="search-box attr-prov-search">
          <Icon.search size={12} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("attributionDialog.providerSearch")} disabled={disabled} />
        </label>
      )}
      <div className="attr-prov-list">
        {visible.map((o) => {
          const checked = selectedSet.has(o.key);
          return (
            <label key={o.key} className={`attr-prov-item${checked ? " on" : ""}${disabled ? " off" : ""}`}>
              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(o.key)} />
              <span className="small ellipsis">{o.name}</span>
              {o.provider !== o.name && <span className="mono tiny muted ellipsis">{o.provider}</span>}
              {filter === "all" && <span className="attr-badge engine">{o.agentName}</span>}
              {o.api && <span className={`api-chip api-${o.api}`}>{apiLabel(o.api)}</span>}
              {o.pending && <span className="attr-badge incomplete">{t("attributionDialog.providerPendingTag")}</span>}
              <span className="grow" />
              {o.baseUrl && <span className="mono tiny muted ellipsis attr-prov-url" title={scrub(o.baseUrl)}>{scrub(o.baseUrl)}</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- batch results

function BatchResultsView({ items, used, ranAs, logs, expanded, onToggleExpand }: {
  items: BatchItemState[];
  used: EngineId[];
  ranAs: Partial<Record<EngineId, string>>;
  logs: Record<string, Partial<Record<EngineId, LogSample[]>>>;
  expanded: string | null;
  onToggleExpand: (key: string) => void;
}) {
  const doneCount = items.filter((x) => x.status === "done" || x.status === "error" || x.status === "cancelled").length;
  return (
    <div className="stack6">
      <div className="row gap6">
        <span className="small strong">{t("attributionDialog.batchResultsTitle")}</span>
        <span className="tiny muted">{t("attributionDialog.batchProgress", { done: doneCount, total: items.length })}</span>
      </div>
      <div className="attr-batch">
        {items.map((item) => {
          const isOpen = expanded === item.task.key;
          const activeRow = item.runningEngine ? item.reports[item.runningEngine]?.rows.find((r) => r.status === "running") : undefined;
          const badge = (() => {
            if (item.status === "pending") return { cls: "engine", text: t("attributionDialog.batchQueued") };
            if (item.status === "running") {
              const txt = activeRow && item.runningEngine
                ? t("attributionDialog.runningEngine", { engine: ENGINE_NAMES[item.runningEngine], i: activeRow.index, n: item.reports[item.runningEngine]!.requested })
                : t("attributionDialog.rowRunning");
              return { cls: "incomplete", text: txt };
            }
            if (item.status === "error") return { cls: "failed", text: t("attributionDialog.statusFailed") };
            if (item.status === "cancelled") return { cls: "cancelled", text: t("attributionDialog.outcomeCancelled") };
            const outs = used.map((id) => item.reports[id] && ranAs[id] ? outcome(summarize(item.reports[id]!, ranAs[id]!)) : null).filter(Boolean);
            const allOk = outs.length > 0 && outs.every((o) => o === "complete");
            const anyFail = outs.every((o) => o === "failed");
            return allOk
              ? { cls: "complete", text: t("attributionDialog.statusComplete") }
              : anyFail
                ? { cls: "failed", text: t("attributionDialog.statusFailed") }
                : { cls: "incomplete", text: t("attributionDialog.outcomeIncomplete") };
          })();

          return (
            <div key={item.task.key} className={`attr-batch-item${isOpen ? " open" : ""}`}>
              <div className="attr-batch-row" role="button" tabIndex={0} aria-expanded={isOpen}
                onClick={() => onToggleExpand(item.task.key)}
                onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onToggleExpand(item.task.key); } }}>
                <span className="small strong ellipsis">{item.task.providerName}</span>
                <span className={`attr-badge ${badge.cls}`}>{badge.text}</span>
                <div className="attr-batch-scores grow minw0">
                  {used.map((id) => {
                    const r = item.reports[id];
                    const cand = ranAs[id];
                    if (!r || !cand) return null;
                    const sum = summarize(r, cand);
                    const best = sum.scores?.top[0];
                    return (
                      <span key={id} className="tiny attr-batch-chip">
                        {used.length > 1 && <span className="muted">{ENGINE_NAMES[id]}: </span>}
                        <strong>{sum.scores?.own ? pct(sum.scores.own.probability) : "—"}</strong>
                        {best && <span className="muted"> · {best.displayName} {pct(best.probability)}</span>}
                      </span>
                    );
                  })}
                  {item.error && <span className="tiny warn-text ellipsis">{scrub(item.error)}</span>}
                </div>
                <span className="tiny link">{t(isOpen ? "attributionDialog.batchCollapse" : "attributionDialog.batchExpand")}</span>
              </div>
              {isOpen && (
                <div className="attr-batch-detail">
                  <TargetView target={item.task.target} error={null} provider={item.task.provider} model={item.task.model} names={{ [item.task.provider]: item.task.providerName }} />
                  {used.filter((id) => item.reports[id]).map((id) => {
                    const r = item.reports[id]!;
                    const cand = ranAs[id] ?? "";
                    const done = !r.rows.some((x) => x.status === "running" || x.status === "pending");
                    return (
                      <div key={id} className="stack8">
                        {used.length > 1 && <div className="attr-engine">{ENGINE_NAMES[id]}</div>}
                        <LiveLog logs={logs[item.task.key]?.[id] ?? []} rows={r.rows} />
                        <SummaryView s={summarize(r, cand)} engine={id} candidate={cand} done={done} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- scheduled tests tab

/** The form's choice of a main line: backups belong to the same agent and don't repeat it. */
export function pickPrimary(options: readonly AttributionProviderOption[], primary: string, backups: readonly string[]): string[] {
  const agentOf = (k: string) => options.find((o) => o.key === k)?.agent ?? k.split(":")[0];
  return backups.filter((k) => k !== primary && agentOf(k) === agentOf(primary));
}

interface ScheduleFormDefaults {
  model: string;
  selectedKeys: string[];
  mode: Mode;
  runs: Runs;
}

const CUSTOM_INTERVAL = "custom";

/** Adds a scheduled test, or edits `schedule`, in a dialog over the list. */
function ScheduleEditor({ schedule, options, modelSuggestions, defaults, onClose }: {
  schedule: AttributionSchedule | null;
  options: AttributionProviderOption[];
  modelSuggestions: string[];
  defaults: ScheduleFormDefaults;
  onClose: () => void;
}) {
  const keysOf = (l: ScheduleTarget[]) => l.map((x) => providerKey(x.agent, x.provider));
  const [name, setName] = useState(schedule?.name ?? "");
  const [model, setModel] = useState(schedule?.model ?? defaults.model);
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => (schedule ? keysOf(schedule.targets) : defaults.selectedKeys));
  const [mode, setMode] = useState<Mode>(schedule?.mode ?? defaults.mode);
  const [runs, setRuns] = useState<Runs>(schedule?.runs ?? defaults.runs);
  const [interval, setIntervalText] = useState(String(schedule?.intervalMinutes ?? 60));
  const [custom, setCustom] = useState(() => !INTERVAL_PRESETS.some((m) => m === (schedule?.intervalMinutes ?? 60)));
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [failover, setFailover] = useState(!!schedule?.failover);
  const [primary, setPrimary] = useState(() => (schedule?.failover ? keysOf(schedule.targets)[0] : ""));
  const [backups, setBackups] = useState<string[]>(() => keysOf(schedule?.failover?.backups ?? []));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // A line saved earlier stays listed by name, also when its provider is gone.
  const savedTargets = schedule ? [...schedule.targets, ...(schedule.failover?.backups ?? [])] : [];
  const targetOf = (k: string): ScheduleTarget | null => {
    const opt = options.find((o) => o.key === k);
    if (opt) return { agent: opt.agent, provider: opt.provider, providerName: opt.name };
    const saved = savedTargets.find((x) => providerKey(x.agent, x.provider) === k);
    if (saved) return { ...saved };
    const [a, ...rest] = k.split(":");
    const p = rest.join(":");
    return a && p ? { agent: a, provider: p, providerName: p } : null;
  };
  const switchable = options.filter((o) => o.switchable);
  const lineOptions = (chosen: string[], from: AttributionProviderOption[], grouped: boolean): DropdownOption[] => [
    // Gone providers first, under their own agent's heading.
    ...chosen.filter((k) => k && !from.some((o) => o.key === k)).map((k) => {
      const target = targetOf(k);
      const agentName = options.find((o) => o.agent === target?.agent)?.agentName ?? target?.agent;
      return { value: k, label: target?.providerName ?? k, group: grouped ? agentName : undefined };
    }),
    ...from.map((o) => ({ value: o.key, label: o.name, hint: o.baseUrl ?? undefined, group: grouped ? o.agentName : undefined })),
  ];
  const primaryAgent = targetOf(primary)?.agent;
  const backupChoices = switchable.filter((o) => o.agent === primaryAgent && o.key !== primary);

  const choosePrimary = (k: string) => {
    setPrimary(k);
    setBackups(pickPrimary(options, k, backups));
  };
  const toggleFailover = (on: boolean) => {
    setFailover(on);
    if (!on || primary) return;
    // Start from the providers already ticked.
    const ticked = selectedKeys.filter((k) => switchable.some((o) => o.key === k));
    const first = ticked[0] ?? switchable[0]?.key ?? "";
    setPrimary(first);
    setBackups(pickPrimary(options, first, ticked));
  };

  const save = async () => {
    const trimmedModel = model.trim();
    const toTargets = (ks: string[]) => ks.map(targetOf).filter((x): x is ScheduleTarget => !!x);
    const targets = toTargets(failover ? [primary] : selectedKeys);
    if (!trimmedModel || !targets.length) return;
    setSaving(true);
    setErr(null);
    try {
      await attributionScheduler.save({
        id: schedule?.id,
        name: name.trim() || `${trimmedModel} · ${failover ? targets[0].providerName : tn("attributionDialog.scheduleProvidersCount", targets.length)}`,
        enabled,
        model: trimmedModel,
        targets,
        failover: failover ? { backups: toTargets(backups) } : undefined,
        mode,
        runs,
        intervalMinutes: clampInterval(minutes),
      });
      onClose();
    } catch (e) {
      setErr(errText(e));
      setSaving(false);
    }
  };

  // Dubias alone can't tell with fewer samples, so failover would never act.
  const tooFewRuns = failover && mode === "dubias" && runs < DUBIAS_MIN_RUNS;
  const minutes = Number(interval);
  const badInterval = !(minutes >= MIN_INTERVAL_MIN && minutes <= MAX_INTERVAL_MIN);
  const canSave = !!model.trim() && !badInterval && !tooFewRuns && (failover ? !!primary && backups.length > 0 : selectedKeys.length > 0) && !saving;

  const title = t(schedule ? "attributionDialog.scheduleEdit" : "attributionDialog.scheduleNew");
  return (
    <Modal label={title} title={title} className="attr-sched-modal" backdropClose={false} busy={saving} onClose={onClose} foot={<>
      <Switch on={enabled} onChange={setEnabled} label={t("attributionDialog.scheduleEnabled")} />
      <span className="small muted">{t(enabled ? "attributionDialog.scheduleEnabled" : "attributionDialog.schedulePaused")}</span>
      <span className="grow" />
      <button type="button" className="btn" disabled={saving} onClick={onClose}>{t("common.cancel")}</button>
      <button type="button" className="btn primary" disabled={!canSave} onClick={() => { save(); }}>{t("attributionDialog.scheduleSave")}</button>
    </>}>
      {err && <div className="ptest-res bad"><span>{scrub(err)}</span></div>}

      <div className="attr-form">
        <span>{t("attributionDialog.scheduleName")}</span>
        <input className="input" value={name} aria-label={t("attributionDialog.scheduleName")} onChange={(e) => setName(e.target.value)} placeholder={t("attributionDialog.scheduleNamePlaceholder")} />
        <span>{t("attributionDialog.requestModel")}</span>
        <ComboBox value={model} options={modelSuggestions} onChange={setModel} placeholder={t("attributionDialog.modelPlaceholder")} label={t("attributionDialog.requestModel")} />
      </div>

      <div className={`attr-failover${failover ? " on" : ""}`}>
        <ToggleRow title={t("attributionDialog.failover")} on={failover} onChange={toggleFailover}
          disabled={!failover && !switchable.length} keepHint={!switchable.length}
          hint={t(switchable.length ? "attributionDialog.failoverHint" : "attributionDialog.failoverNoLines")} />
        {failover && (
          <div className="attr-form">
            <span>{t("attributionDialog.failoverPrimary")}</span>
            <Dropdown value={primary} label={t("attributionDialog.failoverPrimary")} onChange={choosePrimary}
              options={primary ? lineOptions([primary], switchable, true) : [{ value: "", label: t("attributionDialog.failoverPickPrimary") }, ...lineOptions([], switchable, true)]} />
            <span>{t("attributionDialog.failoverBackups")}</span>
            {backupChoices.length || backups.length ? (
              <MultiDropdown values={backups} label={t("attributionDialog.failoverBackups")} onChange={setBackups}
                placeholder={t("attributionDialog.failoverPickBackups")} options={lineOptions(backups, backupChoices, false)} />
            ) : (
              <span className="tiny muted">{t("attributionDialog.failoverNoBackups", { agent: switchable.find((o) => o.agent === primaryAgent)?.agentName ?? primaryAgent ?? "" })}</span>
            )}
          </div>
        )}
      </div>

      {!failover && <ProviderPicker options={options} selectedKeys={selectedKeys} onChange={setSelectedKeys} />}

      <div className="attr-form">
        <span>{t("attributionDialog.bank")}</span>
        <Seg className="sm" value={mode} label={t("attributionDialog.bank")} onChange={setMode}
          options={MODES.map((m) => ({ value: m, label: m === "both" ? t("attributionDialog.modeBoth") : ENGINE_NAMES[m] }))} />
        <span>{t("attributionDialog.samples")}</span>
        <div className="row gap10">
          <Seg className="sm" value={runs} label={t("attributionDialog.samples")} onChange={setRuns}
            options={RUN_CHOICES.map((n) => ({ value: n, label: String(n) }))} />
          {tooFewRuns && <span className="tiny warn-text">{t("attributionDialog.failoverFewRuns", { n: DUBIAS_MIN_RUNS })}</span>}
        </div>
        <span>{t("attributionDialog.scheduleInterval")}</span>
        <div className="row gap10">
          <Dropdown value={custom ? CUSTOM_INTERVAL : interval} label={t("attributionDialog.scheduleInterval")}
            onChange={(v) => { setCustom(v === CUSTOM_INTERVAL); if (v !== CUSTOM_INTERVAL) setIntervalText(v); }}
            options={[...INTERVAL_PRESETS.map((m) => ({ value: String(m), label: formatInterval(m) })), { value: CUSTOM_INTERVAL, label: t("attributionDialog.scheduleCustom") }]} />
          {custom && (
            <label className="attr-custom-min small muted">
              <input type="number" className={`input mono${badInterval ? " bad" : ""}`} aria-label={t("attributionDialog.scheduleInterval")}
                min={MIN_INTERVAL_MIN} max={MAX_INTERVAL_MIN} value={interval} onChange={(e) => setIntervalText(e.target.value)} />
              {t("attributionDialog.scheduleMinutes")}
            </label>
          )}
          {custom && badInterval && <span className="tiny warn-text">{t("attributionDialog.scheduleIntervalRange", { min: MIN_INTERVAL_MIN, max: MAX_INTERVAL_MIN })}</span>}
        </div>
      </div>
    </Modal>
  );
}

/** A scheduled line's badge: whether the model fits, or why there is no answer. */
function lineBadge(tr: ScheduleTargetSummary): { cls: string; text: string } {
  if (tr.outcome === "blocked") return { cls: "failed", text: t("attributionDialog.scheduleBlocked") };
  const kinds = tr.results.map((r) => r.kind).filter((k) => k !== undefined);
  const answered = kinds.length > 0 && (tr.outcome === "complete" || tr.outcome === "incomplete");
  const kind = answered ? combineKinds(kinds) : null;
  if (kind === "match") return { cls: "complete", text: t("attributionDialog.kindMatch") };
  if (kind === "mismatch") return { cls: "failed", text: t("attributionDialog.kindMismatch") };
  if (kind === "uncertain") return { cls: "incomplete", text: t("attributionDialog.kindUncertain") };
  if (kind === "failed") return { cls: "failed", text: t("attributionDialog.badgeFailed") };
  return { cls: tr.outcome, text: t(OUTCOME_KEY[tr.outcome]) };
}

function ScheduleCard({ s, onEdit, onRemove }: { s: AttributionSchedule; onEdit: () => void; onRemove: () => void }) {
  const runState = useSyncExternalStore(attributionScheduler.subscribe, attributionScheduler.getSnapshot).running[s.id];
  const time = (at: number) => new Date(at).toLocaleString(locale());
  const title = s.name || s.model;
  const facts = [
    // Names made up for a schedule start with the model already.
    ...(title.includes(s.model) ? [] : [s.model]),
    s.failover
      ? t("attributionDialog.failoverMeta", { main: s.targets[0].providerName, backups: s.failover.backups.map((x) => x.providerName).join(t("common.listSep")) })
      : s.targets.map((x) => x.providerName).join(t("common.listSep")),
    s.mode === "both" ? t("attributionDialog.modeBoth") : ENGINE_NAMES[s.mode],
    tn("attributionDialog.scheduleSamplesCount", s.runs),
    formatInterval(s.intervalMinutes),
  ];
  return (
    <div className={`attr-sched-card${s.enabled ? "" : " off"}`}>
      <div className="attr-sched-head">
        <div className="grow minw0">
          <div className="attr-sched-name ellipsis" title={title}>{title}</div>
          <div className="tiny muted">{facts.join(" · ")}</div>
        </div>
        {runState ? (
          <button type="button" className="btn xs" onClick={() => attributionScheduler.cancel(s.id)}>{t("attributionDialog.scheduleStop")}</button>
        ) : (
          <button type="button" className="btn xs" onClick={() => { attributionScheduler.runNow(s.id); }}>
            <Icon.play size={11} />{t("attributionDialog.scheduleRunNow")}
          </button>
        )}
        <button type="button" className="icon-btn" aria-label={t("common.edit")} onClick={onEdit}><Icon.edit size={12} /></button>
        <button type="button" className="icon-btn" aria-label={t("common.delete")} onClick={onRemove}><Icon.trash size={12} /></button>
        <Switch on={s.enabled} onChange={(on) => { attributionScheduler.toggle(s.id, on); }} label={title} />
      </div>

      {s.lastRun && s.lastRun.targets.length > 0 && (
        <div className="attr-sched-results tiny">
          {s.lastRun.targets.map((tr) => (
            <div key={`${tr.agent}:${tr.provider}`} className="attr-sched-res">
              <span className="strong ellipsis" title={tr.providerName}>{tr.providerName}</span>
              <span>
                <span className={`attr-badge ${lineBadge(tr).cls}`}>{lineBadge(tr).text}</span>
              </span>
              <span className="minw0">
                {tr.results.map((r) => (
                  <span key={r.engine} className="block muted">
                    {tr.results.length > 1 ? `${ENGINE_NAMES[r.engine]}: ` : ""}
                    <strong>{pct(r.ownProbability)}</strong>
                    {r.bestModel ? ` · ${t("attributionDialog.historyBest", { model: r.bestModel, value: pct(r.bestProbability) })}` : ""}
                  </span>
                ))}
                {tr.error && <span className="block warn-text">{scrub(tr.error)}</span>}
              </span>
            </div>
          ))}
          {s.lastRun.failover && (
            <div className={`attr-sched-note ${s.lastRun.failover.status === "switched" ? "ok-text" : "warn-text"}`}>{scrub(failoverText(s.lastRun.failover))}</div>
          )}
        </div>
      )}

      <div className="attr-sched-times tiny muted">
        {runState ? (
          <span><span className="spin" aria-hidden="true">↻</span> {t("attributionDialog.scheduleRunning", { done: runState.completed, total: runState.total })}</span>
        ) : (
          <>
            <span>{s.lastRunAt ? t("attributionDialog.scheduleLastRun", { time: time(s.lastRunAt) }) : t("attributionDialog.scheduleNeverRun")}</span>
            <span>{s.enabled && s.nextRunAt ? t("attributionDialog.scheduleNextRun", { time: time(s.nextRunAt) }) : t("attributionDialog.schedulePaused")}</span>
          </>
        )}
      </div>
    </div>
  );
}

export function ScheduleView({ options, modelSuggestions, initialModel, initialSelectedKeys, initialMode, initialRuns }: {
  options: AttributionProviderOption[];
  modelSuggestions: string[];
  initialModel: string;
  initialSelectedKeys: string[];
  initialMode: Mode;
  initialRuns: Runs;
}) {
  const snap = useSyncExternalStore(attributionScheduler.subscribe, attributionScheduler.getSnapshot);
  /** The open editor: a copy of the schedule as it was, or null for a new one. */
  const [editing, setEditing] = useState<{ schedule: AttributionSchedule | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const remove = async (s: AttributionSchedule) => {
    if (await ask({
      title: t("attributionDialog.scheduleDeleteTitle", { name: s.name || s.model }),
      message: t("attributionDialog.scheduleDeleteMsg"),
      danger: true,
      confirmText: t("common.delete"),
    })) {
      attributionScheduler.remove(s.id).catch((e) => setErr(errText(e)));
    }
  };

  return (
    <div className="stack8">
      <div className="row gap10">
        <span className="tiny muted grow">{t("attributionDialog.scheduleHint")}</span>
        <button type="button" className="btn primary" onClick={() => setEditing({ schedule: null })}>
          <Icon.plus size={13} />{t("attributionDialog.scheduleNew")}
        </button>
      </div>

      {(err || snap.error) && <div className="ptest-res bad"><span>{scrub(err ?? snap.error)}</span></div>}

      {!snap.loaded ? (
        <div className="tiny muted">{t("common.reading")}</div>
      ) : snap.schedules.length === 0 ? (
        <div className="empty tiny">{t("attributionDialog.scheduleEmpty")}</div>
      ) : (
        <div className="attr-sched-list">
          {snap.schedules.map((s) => <ScheduleCard key={s.id} s={s} onEdit={() => setEditing({ schedule: s })} onRemove={() => { remove(s); }} />)}
        </div>
      )}

      {editing && (
        <ScheduleEditor schedule={editing.schedule} options={options} modelSuggestions={modelSuggestions}
          defaults={{ model: initialModel, selectedKeys: initialSelectedKeys, mode: initialMode, runs: initialRuns }} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/** What the model sends back, as it streams in; reasoning is shown dimmed and never scored. */
function LiveLog({ logs, rows }: { logs: LogSample[]; rows: SampleRow[] }) {
  const box = useRef<HTMLDivElement>(null);
  /** Follow new text, unless the user scrolled up to read. */
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [logs]);
  const shown = rows.filter((r) => r.status !== "pending" && r.status !== "skipped");
  return (
    <div className="stack6">
      <div className="row gap6">
        <span className="small">{t("attributionDialog.log")}</span>
        <span className="tiny muted hint">{t("attributionDialog.logHint")}</span>
      </div>
      <div ref={box} className="attr-log sensitive" role="log" aria-live="off"
        onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        {shown.map((r) => {
          const l = logs.find((x) => x.index === r.index);
          return (
            <div key={r.index} className="attr-log-sample">
              <div className="attr-log-head">
                {t("attributionDialog.logSample", { i: r.index, n: r.expectedCount })}
                {l && l.requests > 1 && <> · {t("attributionDialog.logRequest", { n: l.requests })}</>}
                {l?.status != null && <> · HTTP {l.status}</>}
              </div>
              {l?.parts.map((p, i) => <span key={i} className={p.reasoning ? "attr-log-think" : undefined}>{p.text}</span>)}
              {!l?.parts.length && <span className="attr-log-wait">{r.status === "running" ? t("attributionDialog.rowRunning") : t("attributionDialog.logNothing")}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TargetView({ target, error, provider, model, names }: {
  target: AttributionTarget | null; error: string | null; provider: string; model: string; names: Record<string, string>;
}) {
  const shown = target?.provider ?? (provider === "*" ? null : provider);
  const g = target?.gateway;
  return (
    <div className="kv">
      <div className="kv-row">
        <span className="tiny muted">{t("common.provider")}</span>
        <span className="attr-lines">
          <span>{shown ? <>{names[shown] ?? shown} <span className="mono tiny muted">{shown}</span></> : "…"}</span>
          {provider === "*" && <span className="tiny muted">{t("attributionDialog.codexCurrent")}</span>}
          {target?.entry && <span className="tiny muted">{t("attributionDialog.configEntry", { entry: target.entry })}</span>}
        </span>
      </div>
      <div className="kv-row">
        <span className="tiny muted">{t("attributionDialog.endpoint")}</span>
        {error ? <span className="tiny warn-text">{t("attributionDialog.targetFailed", { err: scrub(error) })}</span>
          : !target ? <span className="tiny muted">{t("attributionDialog.resolving")}</span>
          : (
            <span className="attr-lines minw0">
              <span className="mono tiny">{target.api ? `${apiLabel(target.api)} · ` : ""}{scrub(target.url)}</span>
              {!target.hasKey && !target.blocked && <span className="tiny warn-text">{t("attributionDialog.noKey")}</span>}
            </span>
          )}
      </div>
      {g && (
        <div className="kv-row">
          <span className="tiny muted">{t("attributionDialog.gateway")}</span>
          <span className="attr-lines minw0">
            <span className="tiny">{t("attributionDialog.gatewayRoute", { route: g.routeName, upstream: g.upstreamName, url: scrub(g.upstreamUrl), api: apiLabel(g.upstreamApi) })}</span>
            {g.pinned && <span className="tiny muted">{t(g.entry === "unified" ? "attributionDialog.pinnedUnified" : "attributionDialog.pinnedCombined")}</span>}
            {g.skipped.length > 0 && <span className="tiny muted">{t("attributionDialog.skipped", { ids: g.skipped.join(t("common.listSep")) })}</span>}
            {g.mappedModel && <span className="tiny warn-text">{t("attributionDialog.mapped", { model: g.mappedModel })}</span>}
          </span>
        </div>
      )}
      <div className="kv-row">
        <span className="tiny muted">{t("attributionDialog.requestModel")}</span>
        <span className="mono tiny">{model}</span>
      </div>
    </div>
  );
}

/** How the model is compared in a bank, or that it isn't there. */
function MatchLine({ match, displayName }: { match: Match | null; displayName?: string }) {
  if (!match) return <span className="tiny warn-text">{t("attributionDialog.notInBank")}</span>;
  return (
    <span className="tiny">
      {t("attributionDialog.comparedAsModel", { model: displayName ?? match.candidate })}
      {match.via === "alias" && <span className="muted"> · {t("attributionDialog.viaAlias", { id: match.candidate })}</span>}
      {match.via === "prefix" && <span className="muted"> · {t("attributionDialog.viaPrefix", { id: match.candidate })}</span>}
      {match.via === "normalized" && <span className="muted"> · {t("attributionDialog.viaNormalized", { id: match.candidate })}</span>}
    </span>
  );
}

function progressText(dl: { progress: AttributionBankProgress | null } | null): string | null {
  if (!dl) return null;
  const p = dl.progress;
  if (!p || p.step === "check") return t("attributionDialog.dlChecking");
  const file = p.step === "bank" ? "unified_bank.json" : "shared_detector.bin";
  return p.total
    ? t("attributionDialog.dlFile", { file, done: mb(p.received), total: mb(p.total) })
    : t("attributionDialog.dlFileNoTotal", { file, done: mb(p.received) });
}

/** The two banks: where each comes from, how this model is compared in it, and GitHub update controls. */
function BanksView({ mt, dubias, matches, used, dlMt, dlMtNote, dlDb, dlDbNote, busy, onDownloadMt, onDownloadDb }: {
  mt: ModelTraceState;
  dubias: DubiasState;
  matches: Record<EngineId, Match | null>;
  used: EngineId[];
  dlMt: { progress: AttributionBankProgress | null } | null;
  dlMtNote: { ok: boolean; text: string } | null;
  dlDb: { progress: AttributionBankProgress | null } | null;
  dlDbNote: { ok: boolean; text: string } | null;
  busy: boolean;
  onDownloadMt: () => void;
  onDownloadDb: () => void;
}) {
  const db = dubiasData(dubias);
  const mtInfo = mtData(mt);
  const mtProgress = progressText(dlMt);
  const dbProgress = progressText(dlDb);
  return (
    <div className="kv">
      <div className={`kv-row attr-bank${used.includes("modeltrace") ? "" : " attr-off"}`}>
        <span className="small">ModelTrace</span>
        <span className="attr-lines minw0">
          {!mt ? <span className="tiny muted">{t("common.reading")}</span>
            : "error" in mt ? <span className="tiny warn-text">{mt.error}</span>
            : (
              <>
                <MatchLine match={matches.modeltrace} displayName={mtInfo!.bank.models.find((m) => m.id === matches.modeltrace?.candidate)?.display_name} />
                <span className="tiny muted">
                  {mtInfo!.source === "github"
                    ? tn("attributionDialog.downloaded", mtInfo!.bank.models.length, { commit: mtInfo!.commit.slice(0, 7), date: day(mtInfo!.committedAt) })
                    : tn("attributionDialog.builtIn", mtInfo!.bank.models.length, { commit: mtInfo!.commit.slice(0, 7) })}
                </span>
              </>
            )}
          {mtProgress && <span className="tiny muted"><span className="spin" aria-hidden="true">↻</span> {mtProgress}</span>}
          {dlMtNote && !mtProgress && <span className={`tiny${dlMtNote.ok ? " ok-text" : " warn-text"}`}>{scrub(dlMtNote.text)}</span>}
        </span>
        <button className="btn xs" disabled={mt === null || busy} onClick={onDownloadMt}>
          <Icon.download size={12} />{t("attributionDialog.checkUpdate")}
        </button>
      </div>
      <div className={`kv-row attr-bank${used.includes("dubias") ? "" : " attr-off"}`}>
        <span className="small">Dubias</span>
        <span className="attr-lines minw0">
          {dubias === undefined ? <span className="tiny muted">{t("common.reading")}</span> : (
            <>
              {db && <MatchLine match={matches.dubias} displayName={db.models.find((m) => m.id === matches.dubias?.candidate)?.display_name} />}
              <span className="tiny muted">
                {db ? tn("attributionDialog.downloaded", db.models.length, { commit: db.info.commit.slice(0, 7), date: day(db.info.committedAt) })
                  : dubias && "error" in dubias ? <span className="warn-text">{dubias.error}</span>
                  : <>{t("attributionDialog.notDownloaded")} · {t("attributionDialog.downloadSize")}</>}
              </span>
              {dbProgress && <span className="tiny muted"><span className="spin" aria-hidden="true">↻</span> {dbProgress}</span>}
              {dlDbNote && !dbProgress && <span className={`tiny${dlDbNote.ok ? " ok-text" : " warn-text"}`}>{scrub(dlDbNote.text)}</span>}
            </>
          )}
        </span>
        <button className="btn xs" disabled={dubias === undefined || busy} onClick={onDownloadDb}>
          <Icon.download size={12} />{db ? t("attributionDialog.checkUpdate") : t("attributionDialog.download")}
        </button>
      </div>
    </div>
  );
}

function statusLine(s: ResultSummary): { tone: "good" | "attr-warn" | "bad"; text: string } {
  switch (outcome(s)) {
    case "complete": return { tone: "good", text: t("attributionDialog.statusComplete") };
    case "incomplete": return { tone: "attr-warn", text: tn("attributionDialog.statusIncomplete", s.requested, { valid: s.valid }) };
    case "cancelled": return s.scores
      ? { tone: "attr-warn", text: tn("attributionDialog.statusCancelled", s.requested, { valid: s.valid }) }
      : { tone: "bad", text: t("attributionDialog.statusCancelledNone") };
    case "failed": return { tone: "bad", text: t("attributionDialog.statusFailed") };
  }
}

/** A run's result: live while it runs, or as kept in the history. */
function SummaryView({ s, engine, candidate, done }: { s: ResultSummary; engine: EngineId; candidate: string; done: boolean }) {
  const sc = s.scores;
  const status = done ? statusLine(s) : null;
  const best = sc?.top[0];
  const verdict = sc?.verdict ?? "scored";
  return (
    <div className="stack6">
      {status && (
        <div className={`ptest-res ${status.tone}`}>
          <strong>{status.text}</strong>
          {s.cancelled && <span className="tiny">{t("attributionDialog.cancelledNote")}</span>}
          {!sc && <span className="tiny">{t("attributionDialog.errNoValid")}</span>}
        </div>
      )}
      {sc && verdict === "notModel" && (
        <div className="ptest-res attr-warn">
          <strong>{t("attributionDialog.verdictNotModel")}</strong>
          <span className="tiny">{t("attributionDialog.verdictNotModelNote")}</span>
        </div>
      )}
      {sc && (verdict === "partial" || verdict === "uncalibrated") && (
        <div className="ptest-res attr-warn">
          <strong>{verdict === "partial" ? tn("attributionDialog.verdictPartial", s.valid) : t("attributionDialog.verdictUncalibrated")}</strong>
        </div>
      )}
      {sc && sc.own && best && (
        <>
          {sc.decision && <VerdictView d={sc.decision} unknown={sc.unknown} names={sc.top} />}
          <div className="attr-head">
            <div className="attr-stat">
              <span className="tiny muted">{t("attributionDialog.thisModel", { id: candidate })}</span>
              <strong className="attr-big">{pct(sc.own.probability)}</strong>
              <span className="tiny muted">{t("attributionDialog.rank", { rank: sc.own.rank, total: sc.candidates })}</span>
            </div>
            <div className="attr-stat">
              <span className="tiny muted">{t("attributionDialog.bestMatch")}</span>
              <strong className="attr-big">{pct(best.probability)}</strong>
              <span className="mono tiny">{best.displayName}</span>
            </div>
          </div>
          <div className="attr-top">
            <span className="tiny muted">{t("attributionDialog.topCandidates")}</span>
            {sc.top.map((r, i) => (
              <div key={r.model} className={`attr-cand${r.model === candidate ? " self" : ""}`}>
                <span className="tiny muted">{i + 1}</span>
                <span className="mono tiny ellipsis">{r.displayName}</span>
                <span className="attr-bar"><i style={{ width: `${Math.max(0, Math.min(1, r.probability ?? 0)) * 100}%` }} /></span>
                <span className="mono tiny attr-pct">{pct(r.probability)}</span>
              </div>
            ))}
          </div>
          {(sc.families.length > 0 || sc.unknown !== undefined) && (
            <div className="tiny muted">
              {sc.families.length > 0 && <>{t("attributionDialog.families")} {sc.families.map((f) => `${f.displayName} ${pct(f.probability)}`).join(t("common.listSep"))}</>}
              {sc.unknown !== undefined && <> · {t("attributionDialog.unknownSource", { value: pct(sc.unknown) })}</>}
            </div>
          )}
        </>
      )}
      <div className="attr-rows">
        {s.rows.map((r) => <RowView key={r.index} r={r} />)}
      </div>
      <div className="tiny muted">
        {t(s.requestsExact ? "attributionDialog.stats" : "attributionDialog.statsAtLeast", { requests: s.requests, valid: s.valid, n: s.requested })}
        {sc?.calibration && <> · {tn("attributionDialog.calibration", Number(sc.calibration.queries), { beta: sc.calibration.beta.toLocaleString(locale(), { maximumFractionDigits: 2 }) })}</>}
      </div>
      {sc && <div className="tiny attr-disclaimer">{t(engine === "dubias" ? "attributionDialog.disclaimerDubias" : "attributionDialog.disclaimer")}</div>}
    </div>
  );
}

type Scores = NonNullable<ResultSummary["scores"]>;

/** Whether the scoring named a model, or why it declined to. */
function VerdictView({ d, unknown, names }: { d: NonNullable<Scores["decision"]>; unknown: number | undefined; names: Scores["top"] }) {
  if (d.accepted && d.model) {
    const name = names.find((x) => x.model === d.model)?.displayName ?? d.model;
    return (
      <div className="ptest-res good">
        <strong>{t("attributionDialog.verdictAccepted", { model: name })}</strong>
      </div>
    );
  }
  const why = d.reason === "outsideLibrary" && unknown !== undefined
    ? t("attributionDialog.rejectOutside", { value: pct(unknown) })
    : d.reason === "rivalTooClose" ? t("attributionDialog.rejectRival")
    : d.reason === "belowFloor" ? t("attributionDialog.rejectFloor")
    : null;
  return (
    <div className="ptest-res attr-warn">
      <strong>{t("attributionDialog.verdictRejected")}</strong>
      {why && <span className="tiny">{why}</span>}
    </div>
  );
}

function RowView({ r }: { r: SampleRow }) {
  const text = (() => {
    switch (r.status) {
      case "pending": return t("attributionDialog.rowQueued");
      case "running": return t("attributionDialog.rowRunning");
      case "valid": return t("attributionDialog.rowValid", { parsed: r.parsedNumbers ?? 0 });
      case "tooShort": return t("attributionDialog.rowTooShort", { parsed: r.parsedNumbers ?? 0, min: r.minimumNumbers });
      case "discarded": return t("attributionDialog.rowDiscarded");
      case "skipped": return t("attributionDialog.rowSkipped");
      case "failed": return scrub(r.error) ?? r.kind ?? "";
    }
  })();
  const tone = r.status === "valid" ? "ok" : r.status === "failed" || r.status === "tooShort" ? "bad" : "";
  return (
    <div className={`attr-row ${tone}`}>
      <span className="mono tiny muted">#{r.index}</span>
      <span className="tiny muted">{t("attributionDialog.rowAsked", { n: r.expectedCount })}</span>
      <span className="tiny grow minw0">{text}</span>
      {r.requests > 1 && <span className="tiny muted">{tn("attributionDialog.rowRequests", r.requests)}</span>}
      {r.ms > 0 && <span className="mono tiny muted">{t("attributionDialog.seconds", { s: secs(r.ms) })}</span>}
    </div>
  );
}

const OUTCOME_KEY = {
  complete: "attributionDialog.statusComplete",
  incomplete: "attributionDialog.outcomeIncomplete",
  cancelled: "attributionDialog.outcomeCancelled",
  failed: "attributionDialog.statusFailed",
} as const;

/** Earlier results: this model's by default, or all. */
function HistoryView({ entries, error, model, names, onChange, onError }: {
  entries: HistoryEntry[] | null; error: string | null; model: string; names: Record<string, string>;
  onChange: (list: unknown[]) => void; onError: (e: string) => void;
}) {
  const [scope, setScope] = useState<"model" | "all">("model");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = (entries ?? []).filter((e) => scope === "all" || e.model === model);
  const remove = (ids: string[] | null) => {
    setBusy(true);
    api.attributionHistoryDelete(ids).then(onChange).catch((e) => onError(errText(e))).finally(() => setBusy(false));
  };
  const clearAll = async () => {
    if (await ask({ title: t("attributionDialog.clearTitle"), message: t("attributionDialog.clearMsg"), danger: true, confirmText: t("attributionDialog.clear") })) remove(null);
  };
  return (
    <div className="stack8">
      <div className="row gap6">
        <Seg className="sm" value={scope} label={t("attributionDialog.viewHistory")} onChange={setScope} options={[
          { value: "model", label: t("attributionDialog.scopeModel") },
          { value: "all", label: t("attributionDialog.scopeAll") },
        ]} />
        <span className="grow" />
        <button className="btn" disabled={busy || !entries?.length} onClick={() => { clearAll(); }}><Icon.trash size={12} />{t("attributionDialog.clear")}</button>
      </div>
      {error && <div className="tiny warn-text">{scrub(error)}</div>}
      {entries === null && !error && <div className="tiny muted">{t("common.reading")}</div>}
      {entries !== null && !list.length && <div className="empty tiny">{t(scope === "all" ? "attributionDialog.historyEmpty" : "attributionDialog.historyEmptyModel")}</div>}
      <div className="attr-hist">
        {list.map((e) => {
          const o = outcome(e);
          const best = e.scores?.top[0];
          const expanded = open === e.id;
          const engine = engineOf(e);
          return (
            <div key={e.id} className={`attr-hist-item${expanded ? " open" : ""}`}>
              <div className="attr-hist-row" role="button" tabIndex={0} aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : e.id)} onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); setOpen(expanded ? null : e.id); } }}>
                <span className="mono tiny muted">{new Date(e.at).toLocaleString(locale())}</span>
                <span className="tiny ellipsis minw0">
                  {scope === "all" && <span className="mono">{e.model} · </span>}
                  {e.providerName ?? names[e.provider] ?? e.provider}
                  {e.scheduleId && <> <span className="attr-badge engine">{t("attributionDialog.historyScheduledBadge")}</span></>}
                </span>
                <span className="attr-badge engine">{ENGINE_NAMES[engine]}</span>
                <span className={`attr-badge ${o}`}>{t(OUTCOME_KEY[o])}</span>
                <span className="tiny attr-hist-own">{e.scores?.own ? pct(e.scores.own.probability) : "—"}</span>
                <span className="tiny muted ellipsis minw0">{best ? t("attributionDialog.historyBest", { model: best.displayName, value: pct(best.probability) }) : ""}</span>
                <span className="mono tiny muted">{e.valid}/{e.requested}</span>
                <button className="icon-btn" aria-label={t("common.delete")} disabled={busy} onClick={(ev) => { ev.stopPropagation(); remove([e.id]); }}><Icon.trash size={12} /></button>
              </div>
              {expanded && (
                <div className="attr-hist-detail">
                  <div className="tiny muted attr-lines">
                    <span className="mono">{apiLabel(e.api)} · {scrub(e.url)}</span>
                    {e.forward && <span>{t("attributionDialog.historyForward", { route: e.forward })}</span>}
                    <span>{t("attributionDialog.historyCompared", { model: e.model, candidate: e.candidate, engine: ENGINE_NAMES[engine], bank: e.bank.slice(0, 7) })}</span>
                  </div>
                  <SummaryView s={e} engine={engine} candidate={e.candidate} done />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
