import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type AgentId, type AgentState, type ApiKind, type ApplyResult, type DiffGroup, type EnvInfo, type GatewayRouteView, type GatewayStatus, type ImportItem, type ImportRequest, type LibEntry, type McpLink, type ModelGuess, type Op, type ProjectEntry, type ProviderInput, type SyncAutoResult, type SyncSuggestion, api, isProjectId, sameLaunch } from "./api";
import {
  CATALOG, type Draft, type ViewProvider, currentProvider, defaultModel, deleteModel, deleteProvider, discardNewModel, draftAfterWrite, editProvider, guessedModel, hasDefaultModel, importProvider, isEnabled, isVisible, keys, opCount, writeOrder,
  opsToWrite, pendingTotal, removeProvider, setDefaultModel, setModelVisible, setProviderEnabled, setSetting, shouldAutoRestart, upsertModel, upsertProvider, viewModels, viewProviders,
  withOp,
} from "./draft";
import { AgentPage, EDIT_MODEL_EVENT, type EditModelDetail, type Tab } from "./components/AgentPage";
import { Aside } from "./components/Aside";
import { CommandPalette, type Target } from "./components/CommandPalette";
import { HistoryPage } from "./components/HistoryPage";
import { UsagePage } from "./components/UsagePage";
import { AgentIcon, Icon } from "./components/icons";
import { type Latency, testUrl } from "./components/ProviderCard";
import { ProviderDetail } from "./components/ProviderDetail";
import { ProviderDialog, type ProviderSave } from "./components/ProviderDialog";
import { ProvidersHub } from "./components/ProvidersHub";
import { HubAside } from "./components/HubAside";
import { ServiceDetail } from "./components/ServiceDetail";
import { ImportLinkDialog } from "./components/ImportLink";
import { ExportProviderDialog } from "./components/ExportProvider";
import { type ServiceSave, ServiceDialog } from "./components/ServiceDialog";
import { EnvSwitch } from "./components/EnvSwitch";
import { checkUpdate, forgetOptionalUpdate, takeJustUpdated, updateRequired, useUpdate } from "./updater";
import { UpdateRequired } from "./components/UpdateRequired";
import { type SettingsTab, SettingsPage } from "./components/SettingsPage";
import { PendingDialog } from "./components/PendingDialog";
import { type CloseChoice, CloseDialog } from "./components/CloseDialog";
import { type Prefs, applyPrefs, loadPrefs, savePrefs } from "./prefs";
import { mergeOrder, sortByOrder } from "./order";
import { t, tn, tSaved, useLang } from "./i18n";
import {
  API_LABEL, type ExportSource, GATEWAY_KEY, type Group, type Station, type Use, apiFor, buildStations, cannotAdd, exportSources, findRoute, gatewayEntry, gatewayPoolBase, gatewayPoolIds, gatewayRouteId, gatewayUses,
  hostKey, importKey, importMatches, importOp, importRoute, isGatewayHost, keySource, mergeReplaced, movedGatewayUrl, newRouteId, orphanImports, plainRoute, routesOnLibs, sameEndpoint, stationDeletePlan,
} from "./services";
import { type Page, Sidebar } from "./components/Sidebar";
import { AgentMcpTab, McpPage } from "./components/McpPage";
import { AgentSkillsTab, SkillsPage } from "./components/SkillsPage";
import { SyncPage } from "./components/SyncPage";
import { WechatPage } from "./components/WechatPage";
import { NotifyPage } from "./components/NotifyPage";
import { SYNC_ENABLED } from "./features";
import { GatewayPage } from "./components/GatewayPage";
import { CodexTimezone } from "./components/CodexTimezone";
import { GatewayAside } from "./components/GatewayAside";
import { ConfirmHost, ask, askCheck } from "./components/Confirm";
import { AttributionDialog } from "./components/AttributionDialog";
import { type HistoryEntry, parseHistory } from "./attribution/history";
import { buildProviderOptions } from "./attribution/providers";
import { failoverText } from "./attribution/failover";
import type { ScheduleTarget } from "./attribution/schedule";
import { attributionScheduler } from "./attribution/scheduler";
import { ContextMenu, type MenuItem, editableOf, insertText, selectedIn } from "./components/ContextMenu";
import { ProjectHead, ProjectList } from "./components/ProjectsPage";
import { type CopyPick, CopyProviderDialog } from "./components/CopyProviderDialog";
import { type RestartRun, RestartDialog, applyProgress, finishRun, newRun } from "./components/RestartDialog";
import { useDismiss, useLatest } from "./hooks";
import { inTauri } from "./tauri";
import { scrub, usePrivacy } from "./privacy";
import { copyText, errText } from "./util";
import { joinList } from "./format";
import { isMac, localEnvLabel, shortcut } from "./platform";

/** Windows-style caption buttons; the system title bar is turned off. macOS keeps its own
 * traffic lights over the top bar (tauri.macos.conf.json). */
function WindowControls() {
  if (!inTauri || isMac) return null;
  const win = getCurrentWindow();
  const glyph = (d: string) => (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true"><path d={d} /></svg>
  );
  return (
    <div className="winctl">
      <button aria-label={t("app.minimize")} onClick={() => win.minimize()}>{glyph("M0 5.5h10")}</button>
      <button aria-label={t("app.maximize")} onClick={() => win.toggleMaximize()}>{glyph("M0.5 0.5h9v9h-9z")}</button>
      <button aria-label={t("common.close")} className="close" onClick={() => win.close()}>{glyph("M0 0l10 10M10 0L0 10")}</button>
    </div>
  );
}

/** Agents without MCP servers (pi has no MCP support; Trae is detect-only). */
const NO_MCP: AgentId[] = ["pi", "trae"];

/** `imported`: a new provider filled in from an import link; `n` tells one import from the next. */
type Dialog = { editing: ViewProvider | null; imported?: ImportRequest; n?: number } | null;
/** Hub dialog: undefined = closed; group null = add (optionally inside a station, or from an import link).
 *  `others`: an import link's address already in use with another key. */
type HubDialog = { group: Group | null; prefill?: { name: string; baseUrl: string; station: string }; imported?: ImportRequest; others?: Group[]; n?: number } | undefined;

export default function App() {
  const [agents, setAgents] = useState<AgentState[]>([]);
  const [selected, setSelected] = useState<AgentId>("codex");
  const [page, setPage] = useState<Page | null>(null);
  // The WeChat page has a right pane only once connected.
  const [wechatAside, setWechatAside] = useState(false);
  const [notifyAside, setNotifyAside] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [diff, setDiff] = useState<DiffGroup[]>([]);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [latency, setLatency] = useState<Record<string, Latency>>({});
  const [busy, setBusyShown] = useState(false);
  /** Writes running now; read by code that may hold an older render's `busy` (timers, after a dialog). */
  const writes = useRef(0);
  const setBusy = (on: boolean) => {
    writes.current = Math.max(0, writes.current + (on ? 1 : -1));
    setBusyShown(writes.current > 0);
  };
  const [restarting, setRestarting] = useState<AgentId | null>(null);
  /** The agent being restarted, read by handlers that may run before a re-render. */
  const restartingRef = useRef<AgentId | null>(null);
  const [stopping, setStopping] = useState<AgentId | null>(null);
  /** The restart shown in the progress dialog; null when closed or sent to the background. */
  const [run, setRun] = useState<RestartRun | null>(null);
  /** The running restart isn't shown in the dialog: report its result as a notice. */
  const runHidden = useRef(false);
  /** The restart in progress was cancelled from its dialog. */
  const runCancelled = useRef(false);
  const [toast, setToast] = useState<{ id: number; text: string; error?: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [palette, setPalette] = useState(false);
  const [sessionQuery, setSessionQuery] = useState<string | undefined>(undefined);
  const [lib, setLib] = useState<LibEntry[]>([]);
  const [envs, setEnvs] = useState<EnvInfo[]>([]);
  const [switching, setSwitching] = useState(false);
  const switchingRef = useRef(false);
  const envRevision = useRef(0);
  const revision = envRevision.current;
  // Async callbacks from the previous environment must not repopulate this one's UI.
  const activeScope = () => !switchingRef.current && revision === envRevision.current;
  // main.tsx applied these before the first render (nothing sensitive is ever painted).
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  // Settings is a full-window page; remember where to go back to.
  const [beforeSettings, setBeforeSettings] = useState<Page | null>(null);
  const openSettings = () => {
    reloadEnvs();
    if (page !== "settings") setBeforeSettings(page);
    setPage("settings");
  };
  // The page settings was opened from may have been switched off there.
  const closeSettings = () => setPage((beforeSettings === "mcp" && !prefs.showMcp) || (beforeSettings === "skills" && !prefs.showSkills) || (beforeSettings === "wechat" && !prefs.showClaw) || (beforeSettings === "notify" && !prefs.showNotify) || (beforeSettings === "usage" && !prefs.showUsage) ? null : beforeSettings);
  const [hubSel, setHubSel] = useState<string | null>(null);
  const [hubDialog, setHubDialog] = useState<HubDialog>(undefined);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  // Project folders (per-project OpenCode configs): history, the open one, and loaded states.
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [projPath, setProjPath] = useState<string | null>(null);
  const [projStates, setProjStates] = useState<Record<string, AgentState>>({});
  const [copyOpen, setCopyOpen] = useState(false);
  // Attribution test: the open dialog (it loads the fingerprint banks itself).
  const [attr, setAttr] = useState<{ n: number; agent: string; provider: string; model: string; names: Record<string, string>; pending: (pid: string) => boolean } | null>(null);
  const [attrHistory, setAttrHistory] = useState<HistoryEntry[]>([]);
  const schedSnap = useSyncExternalStore(attributionScheduler.subscribe, attributionScheduler.getSnapshot);
  // Persistent scheduler for scheduled attribution tests (runs while AgentPlus stays open / in tray).
  useEffect(() => {
    attributionScheduler.start();
    api.attributionHistory().then((l) => setAttrHistory(parseHistory(l))).catch(() => undefined);
    return () => attributionScheduler.stop();
  }, []);
  useEffect(() => {
    if (schedSnap.historyVersion === 0) return;
    api.attributionHistory().then((l) => setAttrHistory(parseHistory(l))).catch(() => undefined);
  }, [schedSnap.historyVersion]);
  const setPrefs = (p: Prefs) => { setPrefsState(p); savePrefs(p); };
  useEffect(() => applyPrefs(prefs), [prefs.motion, prefs.theme, prefs.lang, prefs.privacy, prefs.hints]);
  // The window starts hidden (tauri.conf.json) so the WebView's blank white never shows;
  // reveal it once the first frame is committed with theme and styles in place.
  useEffect(() => { if (inTauri) getCurrentWindow().show().catch(() => {}); }, []);
  // Closing the window (× / Alt+F4, or the red button / ⌘W on macOS) hides it in the tray (macOS: the
  // menu bar) or quits, per Settings › Interface › When closing the window. ⌘Q always quits.
  const [closeAsk, setCloseAsk] = useState<((c: CloseChoice | null) => void) | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  useEffect(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    let asking = false;
    const unlisten = win.onCloseRequested(async (e) => {
      e.preventDefault();
      let action = prefsRef.current.closeAction;
      if (action === "ask") {
        if (asking) return;
        asking = true;
        // Closed from the taskbar while minimized: bring the window up so the question is seen.
        if (await win.isMinimized()) await win.unminimize();
        await win.setFocus();
        const choice = await new Promise<CloseChoice | null>((resolve) => setCloseAsk(() => resolve));
        asking = false;
        setCloseAsk(null);
        if (!choice) return;
        action = choice.action;
        if (choice.remember) setPrefs({ ...prefsRef.current, closeAction: action });
      }
      if (action === "tray") await api.hideToTray();
      else await api.quitApp();
    });
    return () => { unlisten.then((f) => f()); };
  }, []);
  // Re-render on a language switch, and reload what the backend rendered in the old one.
  const lang = useLang();
  // Re-render everything that masks text when Privacy mode is switched.
  usePrivacy();

  // Per-agent page state, kept here so the detail panel and search can drive it.
  const [tabs, setTabs] = useState<Record<string, Tab>>({});
  const [rails, setRails] = useState<Record<string, string | null>>({});
  const [picked, setPicked] = useState<Record<string, string | null>>({});

  // Agents that were not found in this environment are not shown anywhere.
  const shown = useMemo(() => agents.filter((a) => a.installed), [agents]);
  /** Detected agents minus the ones hidden in Settings › Agent detection (sidebar, search, agent pages),
   *  in the order dragged in the sidebar. */
  const listed = useMemo(
    () => sortByOrder(shown.filter((a) => !prefs.hiddenAgents.includes(a.id)), prefs.agentOrder),
    [shown, prefs.hiddenAgents, prefs.agentOrder],
  );
  /** The usage page counts only the sidebar's agents. */
  const usageAgents = useMemo(() => listed.map((a) => a.id), [listed]);
  const agentSt = listed.find((a) => a.id === selected) ?? listed[0];
  useEffect(() => { if (agentSt && agentSt.id !== selected) setSelected(agentSt.id); }, [agentSt?.id]);
  const projEntry = projects.find((p) => p.path === projPath);
  /** A project opened from OpenCode's Projects tab replaces the OpenCode page until "back". */
  const projSt = !page && agentSt?.id === "opencode" && projEntry ? projStates[projEntry.agent] : undefined;
  /** The page's subject: the selected agent, or the open project's OpenCode config. */
  const st = projSt ?? agentSt;
  const sid = st?.id ?? selected;
  const draft = drafts[sid] ?? {};
  const ops = useMemo(() => Object.values(draft), [draft]);

  /** Each notice has its own id: an older one's timer never clears a newer one, even with the same text. */
  const toastSeq = useRef(0);
  /** A notice at the bottom of the window; errors stay up longer. */
  const flash = useCallback((text: string, error = false, ms = error ? 7000 : 3600) => {
    const id = ++toastSeq.current;
    setToast({ id, text, error });
    window.setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), ms);
  }, []);
  /** A notice that stays until the next one (a restart running in the background). */
  const showSticky = (text: string) => setToast({ id: ++toastSeq.current, text });

  // A new release: look once shortly after startup (Settings › About › Check for updates at startup).
  // The check runs even with that switch off, so a required update (UpdateRequired) is never
  // missed; an optional one is then dropped without a word.
  const update = useUpdate();
  // First start after an in-app update: say it is done.
  useEffect(() => {
    if (!inTauri) return;
    getVersion().then((v) => {
      const to = takeJustUpdated(v);
      if (to) flash(t("app.updatedToast", { version: to }), false, 6000);
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!inTauri) return;
    const timer = window.setTimeout(() => {
      checkUpdate(true).then((info) => {
        if (!info || info.mandatory) return;
        if (prefs.autoUpdate) flash(t("app.updateToast", { version: info.version }), false, 9000);
        else forgetOptionalUpdate();
      });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, []);

  const reload = () => activeScope() ? api.listAgents().then((s) => { if (activeScope()) setAgents(s); }).catch((e) => { if (activeScope()) setLoadError(errText(e)); }) : Promise.resolve();
  const reloadLib = () => api.libraryList().then(setLib).catch(() => undefined);
  const reloadEnvs = () => activeScope() ? api.listEnvs().then((s) => { if (activeScope()) setEnvs(s); }).catch(() => undefined) : Promise.resolve();
  const reloadProjects = () => activeScope() ? api.projectsList().then((s) => { if (activeScope()) setProjects(s); }).catch(() => undefined) : Promise.resolve();
  /** Re-reads the open project configs (a project closed meanwhile stays closed). */
  const reloadProjStates = () => {
    if (!activeScope()) return;
    for (const id of Object.keys(projStates) as AgentId[]) {
      api.getAgent(id).then((s) => { if (activeScope()) setProjStates((m) => (m[id] ? { ...m, [id]: s } : m)); }).catch(() => undefined);
    }
  };
  const reloadGateway = () => api.gatewayStatus().then(setGateway).catch(() => undefined);
  /** Everything read from the agents' config files (after a language switch, F5 or a rollback). */
  const reloadConfigs = () => { reload(); reloadLib(); reloadProjects(); reloadProjStates(); };
  // Backend-rendered text follows the language too.
  useEffect(() => { reloadConfigs(); reloadEnvs(); }, [lang]);

  // Gateway status: poll while it is on or its page is open.
  const gwOn = !!gateway?.enabled;
  useEffect(() => {
    const load = reloadGateway;
    load();
    if (!gwOn && page !== "gateway") return;
    const timer = window.setInterval(load, page === "gateway" ? 1000 : 5000);
    return () => window.clearInterval(timer);
  }, [gwOn, page, lang]);

  // Say so when the gateway's error breaker pauses a forward (once per trip).
  const tripsSeen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!gateway) return;
    const open = gateway.routes.filter((r) => r.breaker?.state === "open");
    const keysNow = new Set(open.map((r) => `${r.id}@${r.breaker!.at}`));
    for (const r of open) {
      if (tripsSeen.current && !tripsSeen.current.has(`${r.id}@${r.breaker!.at}`)) {
        flash(t("app.breakerPaused", { name: r.name, secs: r.breaker!.pausedSecs, reason: r.breaker!.reason ?? t("app.upstreamError") }), true, 9000);
      }
    }
    tripsSeen.current = keysNow;
  }, [gateway]);

  /** The current gateway host first, then earlier ports: addresses there still point at the gateway. */
  const formerKey = (gateway?.formerPorts ?? []).join(",");
  const gatewayHosts = useMemo(() => (gateway ? [gateway.port, ...(gateway.formerPorts ?? [])].map((p) => `127.0.0.1:${p}`) : []), [gateway?.port, formerKey]);
  /** Every agent shown here plus the open project configs: what "apply all" / "discard all" act on. */
  const allStates = useMemo(() => [...shown, ...Object.values(projStates)], [shown, projStates]);
  const stations = useMemo(() => buildStations(shown, drafts, lib, gatewayHosts), [shown, drafts, lib, gatewayHosts, lang]);
  /** Hub groups agents reach through a gateway forward (their entries sit under the gateway station). */
  const viaGw = useMemo(() => gatewayUses(stations, gateway?.routes ?? [], gatewayHosts), [stations, gateway?.routes, gatewayHosts]);
  /** Add-provider dialog: the provider library's groups (a project config isn't among the
   * hub's agents, so its own entries are grouped for it). Built only while the dialog is open. */
  const libOpen = !!dialog && !dialog.editing;
  const libGroups = useMemo(() => {
    if (!libOpen || !st) return [];
    return (isProjectId(st.id) ? buildStations([st], drafts, lib, gatewayHosts) : stations).flatMap((x) => x.groups).filter((g) => g.lib);
  }, [libOpen, st, drafts, lib, gatewayHosts, stations, lang]);

  /** Drafts with every agent address at one of `from` (gateway ports) moved to `port`, and how many moved. */
  const moveGatewayPort = (all: Record<string, Draft>, from: number[], port: number) => {
    const next = { ...all };
    let n = 0;
    for (const a of allStates) {
      if (a.readonly) continue;
      let d = next[a.id] ?? {};
      const before = d;
      // Pending edits (new entries, switches to the gateway) keep everything but the address.
      for (const [k, op] of Object.entries(d)) {
        if (op.op !== "upsert_provider") continue;
        const url = movedGatewayUrl(op.provider.baseUrl, from, port);
        if (url) {
          d = withOp(d, k, { ...op, provider: { ...op.provider, baseUrl: url } });
          n++;
        }
      }
      for (const p of a.providers) {
        if (!p.editable || d[keys.upsertProvider(p.id)] || d[keys.deleteProvider(p.id)]) continue;
        const url = movedGatewayUrl(p.baseUrl, from, port);
        if (url) {
          d = upsertProvider(d, { id: p.id, name: p.name, baseUrl: url, api: p.api, apiKey: GATEWAY_KEY, models: [] });
          n++;
        }
      }
      if (d !== before) next[a.id] = d;
    }
    return { next, n };
  };

  // When the gateway's port changes (on the gateway page, or in store.json), agent addresses
  // at the old port stop working: queue them to the new port. On first sight, addresses left
  // at an earlier port (e.g. changed while the app was closed) are picked up the same way.
  const portSeen = useRef<number | null>(null);
  const agentsReady = agents.length > 0;
  useEffect(() => {
    if (!gateway || !agentsReady) return;
    const prev = portSeen.current;
    portSeen.current = gateway.port;
    if (prev === gateway.port) return;
    const from = [...(prev === null ? [] : [prev]), ...(gateway.formerPorts ?? [])];
    const { n } = moveGatewayPort(drafts, from, gateway.port);
    if (!n) return;
    setDrafts((all) => moveGatewayPort(all, from, gateway.port).next);
    flash(tn("app.gatewayPortMoved", n, { port: gateway.port }), false, 8000);
  }, [gateway?.port, agentsReady]);
  const hubStation = stations.find((s) => s.key === hubSel) ?? null;
  const totalPending = pendingTotal(drafts);
  const curEnv = envs.find((e) => e.current);

  // Ctrl+K opens search from anywhere; Ctrl+Shift+H switches Privacy mode.
  const togglePrivacy = () => {
    const next = { ...prefsRef.current, privacy: !prefsRef.current.privacy };
    setPrefs(next);
    flash(t(next.privacy ? "app.privacyOnToast" : "app.privacyOffToast"));
  };
  // F5 / Ctrl+R would reload the webview and lose pending changes: re-read configs instead.
  const refreshRef = useRef(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        togglePrivacy();
      } else if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r")) {
        e.preventDefault();
        refreshRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // macOS menu bar and the tray menu (appmenu.rs, tray.rs): their AgentPlus items arrive as `menu` events.
  const menuRef = useRef((_id: string) => {});
  menuRef.current = (id: string) => {
    if (id === "settings") openSettings();
    else if (id === "check-update") {
      openSettings();
      checkUpdate();
      window.setTimeout(() => document.getElementById("update-row")?.scrollIntoView({ behavior: "smooth", block: "center" }), 120);
    } else if (id === "search") setPalette(true);
    else if (id === "reload") refreshRef.current();
    else if (id === "privacy") togglePrivacy();
    else if (id === "providers" || id === "gateway" || id === "history") setPage(id);
    // The page may be hidden: then Settings, where it can be shown again.
    else if (id === "notify") { if (prefs.showNotify) setPage("notify"); else openSettings(); }
  };
  useEffect(() => {
    if (!inTauri) return;
    const off = listen<string>("menu", (e) => menuRef.current(e.payload));
    return () => { off.then((f) => f()); };
  }, []);

  /** Bumped after an automatic sync, so an open sync page reloads its status and records. */
  const [syncTick, setSyncTick] = useState(0);
  // Automatic sync: once at start; after changes the backend runs it and reports here.
  useEffect(() => {
    if (!SYNC_ENABLED || !inTauri) return;
    const report = (r: SyncAutoResult) => {
      if (r.outcome === "off" || r.outcome === "unchanged") return;
      setSyncTick((n) => n + 1);
      if (r.message) flash(r.message, r.outcome === "failed" || r.outcome === "locked");
    };
    api.syncAuto("start").then(report).catch(() => undefined);
    const off = listen<SyncAutoResult>("sync-auto", (e) => report(e.payload));
    return () => { off.then((f) => f()); };
  }, []);

  // Live diff preview for the selected agent.
  useEffect(() => {
    if (!st) return;
    if (ops.length === 0) {
      // `ops` is a fresh [] on every render while there is no draft; keep the same array so this doesn't loop.
      setDiff((d) => (d.length ? [] : d));
      setDiffError(null);
      return;
    }
    let alive = true;
    api.preview(st.id, opsToWrite(st, draft))
      .then((d) => { if (alive) { setDiff(d); setDiffError(null); } })
      .catch((e) => { if (alive) { setDiff([]); setDiffError(errText(e)); } });
    return () => { alive = false; };
  }, [st, ops]);

  const testOne = (url: string) => {
    setLatency((l) => ({ ...l, [url]: "pending" }));
    api.testLatency(url)
      .then((ms) => setLatency((l) => ({ ...l, [url]: ms })))
      .catch((e) => setLatency((l) => ({ ...l, [url]: errText(e) })));
  };

  const testAll = useCallback((force: boolean) => {
    if (!st) return;
    const urls = [...new Set(st.providers.filter((p) => p.compatible).map(testUrl).filter((u): u is string => !!u))];
    for (const u of urls) {
      if (force || latency[u] === undefined) testOne(u);
    }
  }, [st, latency]);

  // Measure latency once per agent when it is first shown.
  useEffect(() => { if (prefs.autoLatency && !page) testAll(false); }, [st?.id, agents.length, page]);

  const testHub = useCallback((force: boolean) => {
    for (const u of new Set(stations.filter((s) => s.baseUrl).map((s) => s.baseUrl!))) {
      if (force || latency[u] === undefined) testOne(u);
    }
  }, [stations, latency]);
  useEffect(() => { if (prefs.autoLatency && page === "providers") testHub(false); }, [page, stations.length]);

  const agentsRef = useLatest(agents);
  /** Drafts being written right now, per agent. */
  const inFlight = useRef<Record<string, Draft>>({});
  /** The drafts as they are now: a handler that awaited (a confirm dialog) holds an older `drafts`. */
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  /** Sets an agent's draft. After an `await`, pass a function of the current draft: a value
   *  computed from the handler's `draft` would bring back ops written meanwhile. */
  const setDraftFor = (agent: string, next: Draft | ((cur: Draft) => Draft)) => {
    if (!activeScope()) return;
    // Undoing a change that is being written would be lost: the file gets it anyway, and
    // afterwards no pending op would be left to show or revert it.
    const sending = inFlight.current[agent];
    const cur = draftsRef.current[agent] ?? {};
    const d = typeof next === "function" ? next(cur) : next;
    if (sending && Object.keys(sending).some((k) => k in cur && cur[k] === sending[k] && !(k in d))) {
      flash(t("app.undoWhileWriting"), true);
      return;
    }
    // Seen by a second call before the next render, too.
    draftsRef.current = { ...draftsRef.current, [agent]: d };
    setDrafts((all) => ({ ...all, [agent]: d }));
  };
  const setDraft = (d: Draft | ((cur: Draft) => Draft)) => setDraftFor(sid, d);

  // Codex's fixed id is on by default but never a pending change of its own
  // (see opsToWrite). Declining it is remembered by the backend.
  const declineFixed = async () => {
    try {
      await api.dismissFixedPrompt();
      replaceAgent(await api.getAgent("codex"));
    } catch (e) {
      flash(errText(e), true);
      return;
    }
    flash(t("app.fixedDeclined"));
  };

  const providerAction = (p: ViewProvider) => {
    if (!st || p.isNew || p.isDeleted) return;
    if (st.mode === "single") {
      setDraft(withOp(draft, keys.cur(), p.id === st.currentProvider ? null : { op: "set_current_provider", provider: p.id }));
    } else {
      const next = !isEnabled(p, draft);
      setDraft(setProviderEnabled(draft, p, next));
    }
  };

  const shownProviders = st ? viewProviders(st, draft, isProjectId(st.id)) : [];
  const pickedProvider = shownProviders.find((p) => p.id === picked[sid]) ?? null;
  const closeDetail = () => setPicked((m) => ({ ...m, [sid]: null }));

  // Clicking outside the cards / detail panel, or pressing Esc, closes the details.
  useDismiss(!!pickedProvider && !dialog && !palette && !copyOpen, ".pcard, .pdetail, .toast, .modal-bg", closeDetail);

  const askDeleteProvider = async (p: ViewProvider) => {
    if (!st) return;
    if (!(await ask({ title: t("app.deleteProviderTitle", { name: p.name }), message: t("app.deleteProviderMsg", { agent: st.name }), danger: true }))) return;
    setDraftFor(st.id, (d) => deleteProvider(d, p.id));
  };
  /** Undoes a pending add (the card goes away) or a pending delete. */
  /** A built-in provider with only an API key: queue a config entry of its own at its
   *  official address (the key stays where it is), after which it is edited like any other. */
  const convertProvider = (p: ViewProvider) => {
    if (!p.probeUrl) return;
    setDraft(upsertProvider(draft, { id: p.id, name: p.name, baseUrl: p.probeUrl, api: "chat", apiKey: null, models: [] }));
  };

  const undoProvider = (p: ViewProvider) => {
    if (p.isNew) {
      if (p.draftKey) setDraft(withOp(draft, p.draftKey, null));
      if (picked[sid] === p.id) closeDetail();
    } else {
      setDraft(withOp(draft, keys.deleteProvider(p.id), null));
    }
  };

  /** Codex without a catalog: create one from the model list built into Codex. */
  const createCodexCatalog = async () => {
    const list = await api.codexBuiltinCatalog();
    replaceAgent(await api.getAgent("codex"));
    flash(tn("app.builtinCatalogDone", list.length));
  };
  /** The provider dialog was saved after reading Codex's built-in list again: write it as the catalog. */
  const commitCodexCatalog = async () => {
    await api.codexBuiltinCommit();
    replaceAgent(await api.getAgent("codex"));
  };
  const replaceAgent = (next: AgentState) => activeScope() && (isProjectId(next.id)
    ? setProjStates((m) => ({ ...m, [next.id]: next }))
    : setAgents((list) => list.map((a) => (a.id === next.id ? next : a))));

  /** Restarts an agent, or starts it when it isn't running; progress as chosen in Settings › Interface.
   *  `plain` skips Codex's UI patches (no debug port), for a quicker restart that only re-reads files. */
  const restartAgent = async (a: AgentState, plain?: boolean) => {
    // One at a time (the backend refuses a second): a second would replace the running one's
    // progress and cancel button, and clear `restarting` while the first still runs.
    if (restartingRef.current) {
      flash(t("app.restartBusy"), true);
      return;
    }
    restartingRef.current = a.id;
    const starting = !a.running;
    const showDialog = prefs.restartProgress === "dialog";
    setRestarting(a.id);
    runHidden.current = !showDialog;
    runCancelled.current = false;
    if (showDialog) setRun(newRun(a.id, a.name, starting));
    else showSticky(t(starting ? "app.starting" : "app.restarting", { name: a.name }));
    const mine = (f: (r: RestartRun) => RestartRun) => setRun((r) => (r && r.agent === a.id && !r.result ? f(r) : r));
    try {
      const msg = await api.restart(a.id, showDialog ? (p) => mine((r) => applyProgress(r, p)) : undefined, plain);
      mine((r) => finishRun(r, true, msg));
      if (runHidden.current) flash(t("app.nameMsg", { name: a.name, msg }), false, 5000);
      replaceAgent(await api.getAgent(a.id));
    } catch (e) {
      mine((r) => finishRun(r, false, errText(e)));
      if (runCancelled.current) flash(t(starting ? "app.startCancelled" : "app.restartCancelled", { name: a.name }));
      else if (runHidden.current) flash(t(starting ? "app.startFailed" : "app.restartFailed", { name: a.name, err: errText(e) }), true, 8000);
    } finally {
      restartingRef.current = null;
      setRestarting(null);
    }
  };
  /** Restart / Start clicked: unapplied changes won't be read, so offer to apply them first. */
  const restartAsked = async (a: AgentState, plain?: boolean) => {
    const n = opCount(drafts[a.id]);
    if (n) {
      const starting = !a.running;
      const applyFirst = await askCheck({
        title: tn("app.restartPendingTitle", n, { name: a.name }),
        message: t(starting ? "app.startPendingMsg" : "app.restartPendingMsg", { name: a.name }),
        confirmText: t(starting ? "common.startAgent" : "common.restartAgent", { name: a.name }),
        check: { label: t("app.applyFirst"), hint: t("app.applyFirstHint"), value: true },
      });
      if (applyFirst === null) return;
      if (applyFirst && !(await applyAgents([a.id], false))) return;
    }
    await restartAgent(a, plain);
  };
  const restart = () => { if (st) restartAsked(st); };
  const restartPlain = () => { if (st) restartAsked(st, true); };
  /** Stops the agent's web UI server (dsh web) after asking. */
  const stopAgent = async (a: AgentState) => {
    if (!(await ask({ title: t("app.stopAsk", { name: a.name }), message: t("app.stopAskMsg"), danger: true, confirmText: t("aside.stop") }))) return;
    setStopping(a.id);
    try {
      flash(t("app.nameMsg", { name: a.name, msg: await api.stopAgent(a.id) }));
      replaceAgent(await api.getAgent(a.id));
    } catch (e) {
      flash(t("app.stopFailed", { name: a.name, err: errText(e) }), true, 8000);
    } finally {
      setStopping(null);
    }
  };
  /** Closes the dialog; while the restart still runs it carries on with a notice instead. */
  const closeRun = () => {
    if (run && !run.result) {
      runHidden.current = true;
      showSticky(t(run.starting ? "app.starting" : "app.restarting", { name: run.name }));
    }
    setRun(null);
  };
  /** Cancels the running restart: the dialog closes and a notice follows once it has stopped. */
  const cancelRun = () => {
    if (!run || run.result) return;
    runCancelled.current = true;
    runHidden.current = true;
    showSticky(t("app.cancelling"));
    setRun(null);
    api.cancelRestart().catch(() => undefined);
  };

  // Keep the Start / Restart button honest: the app can be closed or opened outside AgentPlus.
  const pollRunning = !page && st?.restartable && !restarting ? st.id : null;
  useEffect(() => {
    if (!pollRunning) return;
    const check = () => {
      if (document.hidden) return;
      api.agentRunning(pollRunning)
        // Same list when nothing changed, so everything that depends on `agents` stays put.
        .then(({ running, launch }) => setAgents((list) => (list.some((a) => a.id === pollRunning && (a.running !== running || !sameLaunch(a.launch, launch)))
          ? list.map((a) => (a.id === pollRunning ? { ...a, running, launch } : a))
          : list)))
        .catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, 4000);
    // Checks are skipped while the window is hidden (on macOS also while another window
    // covers it): look again as soon as it shows, not at the next tick.
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [pollRunning]);

  /**
   * Writes `sent` (a snapshot of the agent's draft; `ops` is what goes to its files). Edits made
   * meanwhile stay pending. Then the optional auto-restart (off by default), when something
   * the agent reads changed.
   */
  const writeAgent = async (a: AgentState, sent: Draft, ops: Op[] = opsToWrite(a, sent), autoRestart = true): Promise<ApplyResult> => {
    if (!activeScope() || !curEnv) throw new Error(t("app.loadingConfig"));
    inFlight.current[a.id] = sent;
    let r: ApplyResult;
    try {
      r = await api.apply(a.id, ops, curEnv.id);
    } finally {
      delete inFlight.current[a.id];
    }
    replaceAgent(r.state);
    setDrafts((all) => ({ ...all, [a.id]: draftAfterWrite(all[a.id] ?? {}, sent) }));
    // The project list shows each project's provider count and whether its config exists.
    if (isProjectId(a.id)) reloadProjects();
    if (autoRestart && shouldAutoRestart(r.state, ops)) await restartAgent(r.state);
    return r;
  };

  /** A scheduled test found `from` answering as another model: switch to `to`, as the card's button
   *  and Apply would. False when the agent is no longer on `from`. Other pending changes stay pending. */
  const switchLine = async (from: ScheduleTarget, to: ScheduleTarget): Promise<boolean> => {
    const id = from.agent as AgentId;
    const a = await api.getAgent(id);
    if (!activeScope()) throw new Error(t("app.lineEnvChanged"));
    if (a.currentProvider !== from.provider) return false;
    const d = draftsRef.current[id] ?? {};
    // Any restart: only one runs at a time, so this agent's own couldn't follow.
    if (writes.current || restartingRef.current) throw new Error(t("app.lineBusy"));
    // The user is choosing a provider, or removing this one: theirs to decide.
    if (d[keys.cur()] || d[keys.deleteProvider(to.provider)]) throw new Error(t("app.linePending"));
    const op: Op = { op: "set_current_provider", provider: to.provider };
    const sent: Draft = { [keys.cur()]: op };
    const ops = d[keys.setting("fixed_id")] ? [op] : opsToWrite(a, sent);
    setBusy(true);
    try {
      const r = await writeAgent(a, sent, ops, false);
      flash(t("app.nameMsg", { name: a.name, msg: failoverText({ status: "switched", from: from.providerName, to: to.providerName, error: null }) }), false, 8000);
      // Not awaited: the switch is done, and the restart reports for itself.
      if (shouldAutoRestart(r.state, ops)) void restartAgent(r.state);
      return true;
    } finally {
      setBusy(false);
    }
  };
  const lineRef = useLatest({ switchLine, activeScope });
  useEffect(() => {
    attributionScheduler.setLineHost({
      open: (agent) => {
        // The environment the test starts in: its providers are the ones tested.
        const inScope = lineRef.current.activeScope;
        const guard = () => { if (!inScope()) throw new Error(t("app.lineEnvChanged")); };
        return {
          current: async () => {
            guard();
            return (await api.getAgent(agent as AgentId)).currentProvider;
          },
          use: async (from, to) => {
            guard();
            return lineRef.current.switchLine(from, to);
          },
        };
      },
      // A switch has its own notice, given before the restart's.
      notify: (agent, r) => {
        if (r.status !== "noMatch" && r.status !== "failed") return;
        const name = agentsRef.current.find((a) => a.id === agent)?.name ?? agent;
        flash(t("app.nameMsg", { name, msg: failoverText(r) }), true, 10_000);
      },
    });
    return () => attributionScheduler.setLineHost(null);
  }, []);

  /** Notice after writing several agents: all of them, or which ones were written before `err`. */
  const reportBatch = (done: string[], err: string | null = null) => {
    if (err !== null) flash(done.length ? t("app.wrotePartial", { names: joinList(done), err }) : err, true, 8000);
    else if (done.length) flash(t("app.wroteAgents", { names: joinList(done) }));
  };

  const apply = async () => {
    if (!st || !activeScope() || writes.current) return;
    setBusy(true);
    const sentOps = opsToWrite(st, draft);
    try {
      // The notice comes before the restart's own.
      const r = await writeAgent(st, draft, sentOps, false);
      setPicked((m) => ({ ...m, [st.id]: null }));
      flash(r.files.length ? tn("app.wroteFiles", r.files.length) : t("app.saved"));
      if (shouldAutoRestart(r.state, sentOps)) await restartAgent(r.state);
    } catch (e) {
      flash(errText(e), true);
    } finally {
      setBusy(false);
    }
  };

  /** Applies the given agents' pending changes one by one; true when all succeeded. */
  const applyAgents = async (ids: AgentId[], autoRestart = true): Promise<boolean> => {
    if (!activeScope() || writes.current) return false;
    setBusy(true);
    const done: string[] = [];
    try {
      // Every agent with a draft, also one that no longer reads as installed: the pending count includes it.
      for (const a of writeOrder([...agents, ...Object.values(projStates)], drafts)) {
        if (!ids.includes(a.id) || !opCount(drafts[a.id])) continue;
        await writeAgent(a, drafts[a.id], undefined, autoRestart)
          .catch((e) => { throw new Error(t("app.nameMsg", { name: a.name, msg: errText(e) })); });
        done.push(a.name);
      }
      reportBatch(done);
      return true;
    } catch (e) {
      reportBatch(done, errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const applyAll = () => applyAgents([...agents.map((a) => a.id), ...(Object.keys(projStates) as AgentId[])]);

  /** Env switch with pending changes: ask which to apply, discard the rest, then switch. */
  const [envAsk, setEnvAsk] = useState<string | null>(null);
  const doSwitch = async (id: string) => {
    if (switchingRef.current || Object.keys(inFlight.current).length) return;
    switchingRef.current = true;
    envRevision.current++;
    setSwitching(true);
    setAgents([]);
    setProjects([]);
    setDrafts({});
    setPicked({});
    setRails({});
    setHubSel(null);
    setProjStates({});
    setProjPath(null);
    setDialog(null);
    setHubDialog(undefined);
    setLinkOpen(null);
    setExporting(null);
    setCopyOpen(false);
    setPalette(false);
    setAttr(null);
    setLoadError(null);
    try {
      await api.setEnv(id);
      const [states, list, projectList] = await Promise.all([api.listAgents(), api.listEnvs(), api.projectsList().catch(() => [])]);
      setAgents(states);
      setEnvs(list);
      setProjects(projectList);
      flash(t("app.switchedTo", { env: list.find((e) => e.current)?.label ?? id }));
    } catch (e) {
      // Keep the old configs out even if loading the new environment failed.
      setLoadError(errText(e));
      setEnvs(await api.listEnvs().catch(() => []));
      flash(t("app.switchFailed", { err: errText(e) }), true);
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  };
  const switchEnv = (id: string) => {
    if (!activeScope() || busy) return;
    if (totalPending) setEnvAsk(id);
    else doSwitch(id);
  };
  const confirmSwitch = async (apply: AgentId[]) => {
    const id = envAsk!;
    if (apply.length && !(await applyAgents(apply))) return;
    setEnvAsk(null);
    await doSwitch(id);
  };

  // ------------------------------------------------------------ projects
  /** Opens a project folder: records it in the history and loads its OpenCode config. */
  const openProject = async (path: string) => {
    try {
      const e = await api.projectOpen(path);
      const s = await api.getAgent(e.agent);
      if (!activeScope()) return;
      setProjStates((m) => ({ ...m, [e.agent]: s }));
      setPage(null);
      setSelected("opencode");
      setProjPath(e.path);
      reloadProjects();
    } catch (err) {
      flash(errText(err), true);
    }
  };
  const pickProject = async () => {
    try {
      const p = await api.pickFolder(projEntry?.path ?? projects[0]?.path ?? null);
      if (p) await openProject(p);
    } catch (err) {
      flash(t("app.pickFolderFailed", { err: errText(err) }), true);
    }
  };
  const forgetProject = async (p: ProjectEntry) => {
    const n = opCount(drafts[p.agent]);
    if (n && !(await ask({ title: t("app.forgetTitle", { name: p.name }), message: tn("app.forgetMsg", n), danger: true, confirmText: t("common.remove") }))) return;
    try {
      await api.projectForget(p.path);
    } catch (e) {
      // Still in the list: keep its pending changes too.
      flash(errText(e), true);
      return;
    }
    setDraftFor(p.agent, {});
    if (p.path === projPath) setProjPath(null);
    reloadProjects();
  };
  /** Copy dialog → pending imports (the backend resolves address and key). */
  const copyToProject = (picks: CopyPick[]) => {
    if (!st) return;
    let d = drafts[st.id] ?? {};
    for (const x of picks) {
      d = importProvider(d, { fromAgent: x.fromAgent, provider: x.provider, api: x.api, name: x.name, label: x.label });
      // An inherited original that is already off needs no pending change.
      if (x.disableInherited) d = setProviderEnabled(d, st.providers.find((p) => p.id === x.provider) ?? { id: x.provider, enabled: true }, false);
    }
    setDraftFor(st.id, d);
    setCopyOpen(false);
    flash(tn("app.copyQueued", picks.length));
  };
  /** Add-provider dialog → library entries queued as imports (the backend resolves address and key). */
  const addFromLibrary = (gs: Group[]) => {
    if (!st) return;
    let d = drafts[st.id] ?? {};
    let n = 0;
    for (const g of gs) {
      const op = importOp(g, st.id);
      if (!op) continue;
      d = withOp(d, importKey(g), op);
      n++;
    }
    // None could be queued (the library changed meanwhile): keep the dialog open.
    if (!n) {
      flash(t("app.cannotAdd"), true);
      return;
    }
    setDraftFor(st.id, d);
    setDialog(null);
    flash(tn("app.libraryQueued", n));
  };
  // ------------------------------------------------------------ hub actions
  const hubAdd = (g: Group, to: AgentId) => {
    const op = importOp(g, to);
    if (!op) {
      flash(cannotAdd(g, to) ?? t("app.cannotAdd"), true);
      return;
    }
    setDraftFor(to, withOp(drafts[to] ?? {}, importKey(g), op));
  };
  const hubRemove = async (u: Use) => {
    if (!u.p) return;
    if (!(await ask({ title: t("app.hubRemoveTitle", { agent: u.agent.name, name: u.p.name }), message: t("app.hubRemoveMsg"), danger: true, confirmText: t("common.remove") }))) return;
    const p = u.p;
    setDraftFor(u.agent.id, (d) => removeProvider(d, p));
  };
  const hubUndo = (u: Use) => {
    const k = u.importKey ?? (u.state === "new" ? u.p?.draftKey : u.p ? keys.deleteProvider(u.p.id) : undefined);
    if (k) setDraftFor(u.agent.id, withOp(drafts[u.agent.id] ?? {}, k, null));
  };
  const confirmList = (items: string[]) => <ul className="confirm-list">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
  const useLine = (u: Use) => t("app.hubDeleteUse", { agent: u.agent.name, name: u.p?.name ?? "" });
  const importLine = (u: Use) => t("app.hubDeleteImport", { agent: u.agent.name });
  /** Lines for the gateway forwards that lose their upstream with these library entries (read fresh: the gateway page may not have been opened). */
  const routeLines = async (libs: LibEntry[]): Promise<string[]> => {
    if (!libs.length) return [];
    const routes = await api.gatewayStatus().then((s) => s.routes, () => gateway?.routes ?? []);
    return routesOnLibs(routes, libs.map((e) => e.id)).map((r) => t("app.hubDeleteRoute", { name: r.name }));
  };
  /** Carries out a confirmed hub deletion: queues the agent removals, cancels the pending adds, deletes the library entries. */
  const runHubDelete = async (uses: Use[], imports: Use[], libs: LibEntry[]) => {
    setDrafts((all) => {
      const next = { ...all };
      for (const u of uses) {
        // A pending new entry (id = its draft key) is dropped; the agent has nothing to delete yet.
        if (u.p) next[u.agent.id] = removeProvider(next[u.agent.id] ?? {}, u.p);
      }
      for (const u of imports) if (u.importKey) next[u.agent.id] = withOp(next[u.agent.id] ?? {}, u.importKey, null);
      return next;
    });
    if (libs.length) {
      try {
        for (const e of libs) await api.libraryDelete(e.id);
      } catch (e) {
        // The agent deletes are queued; only (some of) the library entries are still there.
        flash(uses.length ? tn("app.queuedDeletesLibFailed", uses.length, { err: errText(e) }) : errText(e), true);
        await reloadLib();
        return;
      }
      await reloadLib();
    }
    flash(uses.length ? tn(libs.length ? "app.queuedDeletesAndLib" : "app.queuedDeletes", uses.length)
      : libs.length ? t("app.removedFromLib")
      : tn("app.cancelledAdds", imports.length));
  };
  const hubDelete = async (g: Group, uses: Use[], fromLib: boolean) => {
    const libs = fromLib && g.lib ? [g.lib] : [];
    // Pending adds that copy from what is deleted would fail on apply.
    const imports = orphanImports([g], drafts, uses, libs.map((e) => e.id));
    const parts = [...uses.map(useLine), ...imports.map(importLine), ...(libs.length ? [t("app.hubDeleteLib")] : []), ...(await routeLines(libs))];
    if (!(await ask({ title: t("app.deleteGroupTitle", { name: g.name }), message: confirmList(parts), danger: true }))) return;
    await runHubDelete(uses, imports, libs);
  };
  /** Hub: delete a whole provider (station) — every group, from every agent that can let it go, and the library. */
  const askDeleteStation = async (s: Station) => {
    const plan = stationDeletePlan(s);
    const parts = [...plan.uses.map(useLine), ...plan.imports.map(importLine), ...plan.libs.map((e) => t("app.hubDeleteLibNamed", { name: e.name })), ...(await routeLines(plan.libs))];
    if (!parts.length) return;
    const kept = plan.kept.map(({ u, why }) => t("app.hubDeleteKept", { agent: u.agent.name, name: u.p?.name ?? "", why }));
    const message = <>
      {confirmList(parts)}
      {kept.length > 0 && <><div className="small muted confirm-sub">{t("app.hubDeleteKeptLabel")}</div>{confirmList(kept)}</>}
    </>;
    if (!(await ask({ title: t("app.deleteStationTitle", { name: s.name }), message, danger: true }))) return;
    await runHubDelete(plan.uses, plan.imports, plan.libs);
  };
  /** Why a station can't be deleted (nothing it holds can go), else null. */
  const stationUndeletable = (s: Station): string | null => {
    const plan = stationDeletePlan(s);
    if (plan.uses.length || plan.imports.length || plan.libs.length) return null;
    return plan.kept[0]?.why ?? t("app.nothingToDelete");
  };
  /** Library entries the open hub dialog has already created (a failed save can be retried). */
  const hubSaved = useRef<{ main: string | null; alt: Partial<Record<ApiKind, string>> }>({ main: null, alt: {} });
  useEffect(() => { hubSaved.current = { main: null, alt: {} }; }, [hubDialog]);
  const hubSave = async (v: ServiceSave) => {
    const s = hubDialog?.group ?? null;
    const src = s ? keySource(s.uses) : undefined;
    // Entries saved by an earlier attempt of this dialog are updated, not added again.
    const saved = hubSaved.current;
    const entry = await api.librarySave({
      id: s?.lib?.id ?? saved.main, name: v.name, baseUrl: v.baseUrl, api: v.api, apiKey: v.apiKey, models: v.models,
      adoptFrom: src ? [src.agent.id, src.p!.id] : null,
    });
    saved.main = entry.id;
    // Template: agents that need another protocol get the same key at that protocol's address.
    const alts: { e: LibEntry; addTo: AgentId[] }[] = [];
    for (const a of v.alt) {
      const e = await api.librarySave({ id: saved.alt[a.api] ?? null, name: tSaved("app.libAltName", { name: v.name, api: API_LABEL[a.api] }), baseUrl: a.baseUrl, api: a.api, apiKey: v.apiKey, models: v.models, adoptFrom: null });
      saved.alt[a.api] = e.id;
      alts.push({ e, addTo: a.addTo });
    }
    // Through the gateway: one forward for the new entry, and every picked agent points at it.
    let route: GatewayRouteView | null = null;
    if (v.gateway && v.addTo.length) {
      try {
        route = await routeForLib(entry.id, v.api, v.name);
      } catch (e) {
        flash(t("app.savedForwardFailed", { err: errText(e) }), true);
        await reloadLib();
        setHubDialog(undefined);
        return;
      }
    }
    setDrafts((all) => {
      const next = { ...all };
      for (const u of v.sync) {
        // The whole group moves to the new protocol, except in agents that speak only one (ONLY_API): they keep theirs.
        // Merged into a pending edit of it, so a key typed there and not here isn't dropped.
        next[u.agent.id] = editProvider(next[u.agent.id] ?? {}, u.p!, { baseUrl: v.baseUrl, api: apiFor(u.agent.id, v.api), ...(v.apiKey ? { apiKey: v.apiKey } : {}) });
      }
      for (const a of v.addTo) {
        next[a] = route
          ? upsertProvider(next[a] ?? {}, gatewayEntry(route.localBase, a, apiFor(a, v.api), tSaved("app.gatewayName", { name: v.name }), v.models), keys.gatewayProvider(route.id))
          : importProvider(next[a] ?? {}, { fromAgent: "library", provider: entry.id, api: v.api, name: v.name });
      }
      for (const { e, addTo } of alts) {
        for (const a of addTo) next[a] = importProvider(next[a] ?? {}, { fromAgent: "library", provider: e.id, api: e.api, name: v.name });
      }
      return next;
    });
    await reloadLib();
    setHubDialog(undefined);
    setHubSel(hostKey(v.baseUrl));
    const n = v.sync.length + v.addTo.length + alts.reduce((k, x) => k + x.addTo.length, 0);
    flash(n ? (route ? tn("app.savedViaQueued", n, { url: route.localBase }) : tn("app.savedQueued", n)) : t("app.savedToLib"));
  };

  /** Turns the gateway on when it is off; returns its status. */
  const ensureGateway = async () => {
    let s = await api.gatewayStatus();
    if (!s.running) s = await api.gatewaySet(true, null);
    setGateway(s);
    return s;
  };

  /** Library id for a group, adopting it (with its key) when it only lives in an agent. */
  const ensureLibrary = async (g: Group): Promise<string> => {
    if (g.lib) return g.lib.id;
    const src = keySource(g.uses);
    if (!src) throw new Error(t("app.groupNoSource"));
    const e = await api.librarySave({ id: null, name: g.name, baseUrl: g.baseUrl, api: g.api, apiKey: null, models: null, adoptFrom: [src.agent.id, src.p!.id] });
    await reloadLib();
    return e.id;
  };

  /**
   * The gateway route that forwards to a group: reuses one with the same library entry
   * and protocol, or creates it; turns the gateway on when it is off.
   */
  const routeFor = async (g: Group): Promise<GatewayRouteView> => routeForLib(await ensureLibrary(g), g.api, g.name);
  const routeForLib = async (libId: string, upstreamApi: ApiKind, name: string): Promise<GatewayRouteView> => {
    let gs = await api.gatewayStatus();
    let r = findRoute(gs.routes, libId, upstreamApi);
    if (!r) {
      const id = newRouteId(name, gs.routes);
      gs = await api.gatewaySaveRoute({ id, name, library: libId, upstreamApi, modelMap: [], enabled: true, weight: 100 }, null);
      r = gs.routes.find((x) => x.id === id)!;
    } else if (!r.enabled) {
      gs = await api.gatewaySaveRoute({ ...plainRoute(r), enabled: true }, r.id);
    }
    if (!gs.running) gs = await api.gatewaySet(true, null);
    setGateway(gs);
    return gs.routes.find((x) => x.id === r!.id)!;
  };

  /** Hub: add a group to an agent through the gateway (works for any protocol pair). */
  const viaGateway = async (g: Group, agent: AgentId) => {
    try {
      const r = await routeFor(g);
      gatewayToAgent(r, agent, apiFor(agent, g.api));
    } catch (e) {
      flash(t("app.forwardFailed", { err: errText(e) }), true);
    }
  };

  /**
   * Gateway page: forward a group; with `replace`, the agent entries using its address are
   * switched to the forward (pending changes) and remembered on the route for restoring.
   */
  const forwardGroup = async (g: Group, replace: boolean): Promise<GatewayRouteView> => {
    const r = await routeFor(g);
    if (!replace) return r;
    const targets = g.uses.filter((u) => u.p && u.p.editable && !u.p.isNew && !u.p.isDeleted && u.p.baseUrl && gatewayRouteId(u.p.baseUrl, gatewayHosts) === null);
    if (!targets.length) return r;
    setDrafts((all) => {
      const next = { ...all };
      for (const u of targets) {
        const p = u.p!;
        next[u.agent.id] = upsertProvider(next[u.agent.id] ?? {}, {
          id: p.id, name: p.name, baseUrl: r.localBase, api: apiFor(u.agent.id, p.api), apiKey: GATEWAY_KEY, models: [],
        });
      }
      return next;
    });
    const replaced = mergeReplaced(r.replaced, targets.map((u) => [u.agent.id, u.p!.id] as [string, string]));
    const gs = await api.gatewaySaveRoute({ ...plainRoute(r), replaced }, r.id);
    setGateway(gs);
    return gs.routes.find((x) => x.id === r.id) ?? r;
  };

  /** Drafts with the entries a forward replaced pointed back at its upstream, and how many there were. */
  const restoreReplaced = (all: Record<string, Draft>, r: GatewayRouteView) => {
    const e = lib.find((x) => x.id === r.library);
    let n = 0;
    const next = { ...all };
    for (const [aid, pid] of r.replaced ?? []) {
      const a = shown.find((x) => x.id === aid);
      if (!a) continue;
      const d = next[aid] ?? {};
      const p = viewProviders(a, d).find((x) => x.id === pid && !x.isDeleted);
      if (!p || gatewayRouteId(p.baseUrl, gatewayHosts) !== r.id) continue;
      const applied = a.providers.find((x) => x.id === pid);
      if (applied && gatewayRouteId(applied.baseUrl, gatewayHosts) !== r.id) {
        // The switch was never applied: dropping the pending change is enough.
        next[aid] = withOp(d, keys.upsertProvider(pid), null);
      } else if (e) {
        next[aid] = upsertProvider(d, { id: pid, name: p.name, baseUrl: e.baseUrl, api: e.api, apiKey: null, models: [], keyFromLibrary: e.id });
      } else continue;
      n++;
    }
    return { next, n };
  };

  /** Deletes a forward after confirming; offers to restore the addresses it replaced. */
  const deleteRoute = async (r: GatewayRouteView): Promise<boolean> => {
    const title = t("app.deleteRouteTitle", { name: r.name });
    const message = t("app.deleteRouteMsg");
    let restore = false;
    if (r.replaced?.length) {
      const v = await askCheck({
        title, message, danger: true,
        check: { label: t("app.restoreLabel"), hint: tn("app.restoreHint", r.replaced.length, { url: r.upstreamUrl ?? "" }), value: true },
      });
      if (v === null) return false;
      restore = v;
    } else if (!(await ask({ title, message, danger: true }))) return false;
    try {
      setGateway(await api.gatewayDeleteRoute(r.id));
    } catch (e) {
      flash(errText(e), true);
      return false;
    }
    const n = restore ? restoreReplaced(drafts, r).n : 0;
    if (n) setDrafts((all) => restoreReplaced(all, r).next);
    flash(n ? tn("app.routeDeletedRestored", n) : t("app.routeDeleted"));
    return true;
  };

  /** Gateway route an agent's provider points at: undefined = direct; null = route no longer exists. */
  const routeOfProvider = (p: ViewProvider | null): GatewayRouteView | null | undefined => {
    const id = p ? gatewayRouteId(p.baseUrl, gatewayHosts) : null;
    return id === null ? undefined : gateway?.routes.find((r) => r.id === id) ?? null;
  };

  /** Gateway route → a provider in an agent that points at the local address. */
  const gatewayToAgent = (r: GatewayRouteView, agent: AgentId, apiKind: ApiKind) => {
    const models = lib.find((e) => e.id === r.library)?.models ?? [];
    setDraftFor(agent, upsertProvider(drafts[agent] ?? {}, gatewayEntry(r.localBase, agent, apiKind, tSaved("app.gatewayName", { name: r.name }), models), keys.gatewayProvider(r.id)));
    flash(t("app.queuedForAgent", { agent: shown.find((a) => a.id === agent)?.name ?? agent, url: r.localBase }));
  };

  /**
   * Agent entries that point at the gateway without that agent's own key: written before
   * per-agent keys (the shared "agentplus-gateway"), copied from another agent, or keyless.
   */
  const staleGatewayKeys = useMemo(() => {
    if (!gateway) return [];
    const out: { agent: AgentState; p: ViewProvider }[] = [];
    for (const a of allStates) {
      if (a.readonly) continue;
      // Gateway keys are per agent: a project config uses its agent's.
      const own = gateway.keyFps[a.id.split("@")[0]];
      for (const p of viewProviders(a, drafts[a.id] ?? {})) {
        if (p.isDeleted || p.isNew || !p.editable || !p.baseUrl) continue;
        if (gatewayRouteId(p.baseUrl, gatewayHosts) === null && gatewayPoolIds(p.baseUrl) === null) continue;
        // A pending edit with a key has no fingerprint yet (keyFp null): not stale.
        if (!p.hasKey || (p.keyFp !== null && p.keyFp !== own)) out.push({ agent: a, p });
      }
    }
    return out;
  }, [gateway, allStates, drafts, gatewayHosts]);

  /**
   * Lists those entries, then writes each with the gateway key placeholder (the backend fills in
   * that agent's key) right away. Other pending edits of the same agents stay pending; a pending
   * edit of the same provider is written along with the key.
   */
  const updateGatewayKeys = async () => {
    const stale = staleGatewayKeys;
    if (!stale.length) return;
    const ok = await ask({
      title: tn("app.gatewayKeysTitle", stale.length),
      message: (
        <>
          {t("app.gatewayKeysMsg")}
          <ul className="confirm-list">
            {stale.map(({ agent, p }) => <li key={`${agent.id}|${p.id}`}>{t("app.gatewayKeysItem", { agent: agent.name, provider: p.name })}</li>)}
          </ul>
        </>
      ),
      confirmText: t("app.gatewayKeysConfirm"),
    });
    if (!ok) return;
    // Per agent: the ops to write, and the pending ops they include (only those stop being pending).
    const byAgent = new Map<AgentId, { agent: AgentState; ops: Op[]; sent: Draft }>();
    for (const { agent, p } of stale) {
      const key = keys.upsertProvider(p.id);
      const pending = drafts[agent.id]?.[key];
      const input: ProviderInput = pending?.op === "upsert_provider"
        ? { ...pending.provider, apiKey: GATEWAY_KEY }
        : { id: p.id, name: p.name, baseUrl: p.baseUrl!, api: p.api, apiKey: GATEWAY_KEY, models: [] };
      const e = byAgent.get(agent.id) ?? { agent, ops: [], sent: {} };
      e.ops.push({ op: "upsert_provider", provider: input });
      if (pending) e.sent[key] = pending;
      byAgent.set(agent.id, e);
    }
    setBusy(true);
    const done: string[] = [];
    try {
      for (const { agent, ops, sent } of byAgent.values()) {
        await writeAgent(agent, sent, ops)
          .catch((e) => { throw new Error(t("app.nameMsg", { name: agent.name, msg: errText(e) })); });
        done.push(agent.name);
      }
      reportBatch(done);
    } catch (e) {
      reportBatch(done, errText(e));
    } finally {
      setBusy(false);
    }
  };

  // Hub details close on outside click / Esc, like the agent page.
  useDismiss(page === "providers" && !!hubSel && hubDialog === undefined && !palette, ".hcard, .acct, .sdetail, .toast, .modal-bg, .aside-diff, .aside-foot", () => setHubSel(null));

  const openAgent = (id: AgentId) => {
    setPage(null);
    setSelected(id);
    setProjPath(null);
  };

  // Import links (agentplus://, or ccswitch:// when taken over): each opens the add-provider
  // dialog filled in. The backend keeps them until they are taken here, so a link that
  // started the app waits for the agents to load.
  // The import dialog; `agent` = the page it was opened from, whose agent gets the provider.
  const [linkOpen, setLinkOpen] = useState<{ agent: AgentState["id"] | null } | null>(null);
  const [exporting, setExporting] = useState<ExportSource[] | null>(null);
  const importSeq = useRef(0);
  // An MCP link fills in the add-MCP dialog on the MCP page.
  const [mcpLink, setMcpLink] = useState<{ link: McpLink; n: number } | null>(null);
  const importRef = useRef((_i: ImportItem) => {});
  importRef.current = (item: ImportItem) => {
    const n = ++importSeq.current;
    setLinkOpen(null);
    setPalette(false);
    if (item.mcp) {
      if (!prefs.showMcp) {
        flash(t("app.importMcpHidden"), true);
        return;
      }
      setDialog(null);
      setHubDialog(undefined);
      setPage("mcp");
      setMcpLink({ link: item.mcp, n });
      return;
    }
    const r = item.request;
    if (!r) return;
    // Gemini CLI speaks only Gemini's protocol, which the provider library doesn't keep: its own dialog.
    if (r.api === "gemini") {
      if (!shown.some((a) => a.id === "gemini" && !a.readonly)) {
        flash(t("app.importNeedsGemini"), true);
        return;
      }
      setHubDialog(undefined);
      openAgent("gemini");
      setDialog({ editing: null, imported: r, n });
      return;
    }
    setDialog(null);
    setPage("providers");
    // A provider the user already has is edited, not added again.
    const m = importMatches(stations, r.baseUrl, r.api, r.keyFp);
    setHubDialog({ group: m.same, imported: r, others: m.others, n });
  };
  /** An import started from an agent (its page or its menu): added to that agent, unless it can't take it. */
  const importInto = useLatest((item: ImportItem, agent: AgentState["id"] | null) => {
    const r = item.request;
    const a = agent === st?.id ? st : shown.find((x) => x.id === agent);
    if (!r || !a || a.readonly || a.accountOnly) return importRef.current(item);
    const id: AgentId = isProjectId(a.id) ? "opencode" : a.id;
    const route = importRoute(id, r.api);
    setLinkOpen(null);
    if (route === "none") {
      flash(t("app.importNoGemini", { agent: a.name }), true);
      return;
    }
    // Needs converting: the library's dialog, which offers the gateway for it.
    if (route === "library") return importRef.current({ ...item, request: { ...r, agent: id } });
    if (page || a.id !== st?.id) openAgent(id);
    setTabs((m) => ({ ...m, [a.id]: "prov" }));
    const same = viewProviders(a, drafts[a.id] ?? {}).find((p) => p.editable && !p.isDeleted && p.baseUrl && sameEndpoint(p, r));
    if (same) {
      setPicked((m) => ({ ...m, [a.id]: same.id }));
      flash(t("app.importExists", { agent: a.name, name: same.name }));
      return;
    }
    setHubDialog(undefined);
    setDialog({ editing: null, imported: r, n: ++importSeq.current });
  });
  useEffect(() => {
    if (!inTauri || !agentsReady) return;
    const take = () => api.takeImports().then((items) => {
      for (const i of items) if (i.error) flash(t("app.importFailed", { err: i.error }), true);
      const last = items.filter((i) => i.request || i.mcp).pop();
      if (last) importRef.current(last);
    }).catch(() => undefined);
    void take();
    const off = listen("import-link", () => { void take(); });
    return () => { off.then((f) => f()); };
  }, [agentsReady]);

  const goTo = (target: Target) => {
    if (target.kind === "page") {
      if (target.page === "settings") {
        if (target.settingsTab) setSettingsTab(target.settingsTab);
        openSettings();
      } else setPage(target.page);
      return;
    }
    const { agent, tab, provider, setting } = target;
    openAgent(agent);
    if (tab) setTabs((m) => ({ ...m, [agent]: tab }));
    if (provider && tab === "prov") setPicked((m) => ({ ...m, [agent]: provider }));
    if (provider && tab === "models") setRails((m) => ({ ...m, [agent]: provider }));
    setSessionQuery(tab === "sessions" ? target.query : undefined);
    if (setting) {
      window.setTimeout(() => {
        const el = document.getElementById(`setting-${setting}`);
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
        el?.classList.add("flash-row");
        window.setTimeout(() => el?.classList.remove("flash-row"), 1600);
      }, 80);
    }
  };

  /** Library entry the open provider dialog has already created (template through a forward). */
  const dialogSaved = useRef<{ ids: string[] }>({ ids: [] });
  useEffect(() => { dialogSaved.current = { ids: [] }; }, [dialog]);
  /** Provider dialog on an agent page: edits, connection (direct / gateway) and this agent's model list. */
  const saveProvider = async (sv: ProviderSave) => {
    if (!st) return;
    const editing = dialog?.editing ?? null;
    // This open of the dialog: a save that finishes after it was closed (or reopened) is dropped.
    const slot = dialogSaved.current;
    const stale = () => slot !== dialogSaved.current;
    let input: ProviderInput | null = sv.input;
    try {
      if (sv.viaForward) {
        // New provider through the gateway: a library entry and a forward per protocol.
        const f = sv.viaForward;
        const routes: GatewayRouteView[] = [];
        for (const [i, p] of f.parts.entries()) {
          // A retry after a forward failed updates the entries saved the first time.
          const e = await api.librarySave({ id: slot.ids[i] ?? null, name: p.name, baseUrl: p.baseUrl, api: p.api, apiKey: f.apiKey || null, models: p.models, adoptFrom: null });
          slot.ids[i] = e.id;
          routes.push(await routeForLib(e.id, e.api, e.name));
        }
        await reloadLib();
        // Several protocols: their combined entry, which routes each model to its forward.
        const base = routes.length > 1 ? gatewayPoolBase((await api.gatewayStatus()).port, routes.map((r) => r.id)) : routes[0].localBase;
        input = { ...gatewayEntry(base, st.id, apiFor(st.id, f.parts[0].api), f.name, f.models), officialAuth: f.officialAuth };
      }
      if (sv.connect && editing) {
        const base: ProviderInput = input ?? { id: editing.id, name: editing.name, baseUrl: editing.baseUrl ?? "", api: editing.api, apiKey: null, models: [] };
        if (sv.connect === "gateway") {
          // A project config isn't among the hub's agents: group its own entries.
          const pool = isProjectId(st.id) ? buildStations([st], drafts, lib, gatewayHosts) : stations;
          const g = pool.flatMap((x) => x.groups).find((x) => x.uses.some((u) => u.agent.id === st.id && u.p?.id === editing.id));
          if (!g) throw new Error(t("app.noGroupForProvider"));
          const r = await routeFor(g);
          input = { ...base, baseUrl: r.localBase, api: apiFor(st.id, base.api), apiKey: GATEWAY_KEY };
        } else {
          const r = routeOfProvider(editing);
          const e = r ? lib.find((x) => x.id === r.library) : undefined;
          if (!e) throw new Error(t("app.noUpstream"));
          if (apiFor(st.id, e.api) !== e.api) throw new Error(t("app.upstreamGatewayOnly", { api: API_LABEL[e.api], agent: st.name }));
          input = { ...base, baseUrl: e.baseUrl, api: e.api, apiKey: null, keyFromLibrary: e.id };
        }
      }
    } catch (e) {
      flash(errText(e), true);
      return;
    }
    if (sv.unified) {
      try {
        await ensureGateway();
      } catch (e) {
        flash(t("app.gatewayStartFailed", { err: errText(e) }), true);
        return;
      }
    }
    // Models added to an existing provider: context window and settings from the model catalogs.
    const added = editing && sv.models ? sv.models.added : [];
    const guesses = added.length ? await api.guessModels(st.id, added).catch(() => ({}) as Record<string, ModelGuess>) : {};
    if (stale()) return;
    const agentId = st.id;
    const build = (d0: Draft): Draft => {
      let d = d0;
      if (input) d = upsertProvider(d, input, sv.draftKey);
      // Draft keys of their own, so each extra provider is a separate pending add.
      for (const [i, x] of (sv.extra ?? []).entries()) d = upsertProvider(d, x, `pu:new-${Date.now()}-${i + 1}`);
      if (editing && sv.roles !== undefined) {
        d = withOp(d, keys.roles(editing.id), sv.roles ? { op: "set_model_roles", provider: editing.id, roles: sv.roles } : null);
      }
      if (editing && sv.codexModels !== undefined) {
        d = withOp(d, keys.providerModels(editing.id), sv.codexModels ? { op: "set_provider_models", provider: editing.id, models: sv.codexModels } : null);
      }
      if (editing && sv.models) {
        for (const m of editing.models) {
          const want = sv.models.visible[m.id];
          if (want !== undefined) d = setModelVisible(d, editing.id, m, want);
        }
        for (const id of sv.models.added) d = upsertModel(d, editing.id, guessedModel(id, guesses[id]));
      }
      for (const k of sv.settingsOn ?? []) {
        const s = st.settings.find((x) => x.key === k);
        if (s) d = setSetting(d, s, true);
      }
      return d;
    };
    // From the latest drafts: other edits may have landed while this save was waiting.
    setDrafts((all) => ({ ...all, [agentId]: build(all[agentId] ?? {}) }));
    setDialog(null);
    flash(t(sv.connect === "gateway" || sv.viaForward ? "app.queuedViaGateway" : sv.connect === "direct" ? "app.queuedDirect" : "app.queuedApply"));
  };

  /** Library changes (providers and MCP) are written right away; agent changes go to the drafts. False when writing failed. */
  const adoptSync = async (list: SyncSuggestion[]): Promise<boolean> => {
    const libChanges = list.flatMap((s) => (s.lib ? [s.lib] : []));
    const mcpChanges = list.flatMap((s) => (s.mcp ? [s.mcp] : []));
    const skillChanges = list.flatMap((s) => (s.skill ? [s.skill] : []));
    const agentSugs = list.filter((s): s is SyncSuggestion & { agent: AgentId } => !s.lib && !s.mcp && !s.skill && s.agent !== "library");
    let libDone: string | null = null;
    try {
      const done: string[] = [];
      if (libChanges.length > 0) {
        done.push(await api.syncAdoptLibrary(libChanges));
        reloadLib();
      }
      if (mcpChanges.length > 0) done.push(await api.syncAdoptMcp(mcpChanges));
      if (skillChanges.length > 0) done.push(await api.syncAdoptSkills(skillChanges));
      libDone = done.length ? done.join(" · ") : null;
    } catch (e) {
      flash(errText(e), true);
      return false;
    }
    if (agentSugs.length === 0) {
      if (libDone) flash(libDone);
      return true;
    }
    setDrafts((all) => {
      const next = { ...all };
      for (const s of agentSugs) next[s.agent] = { ...(next[s.agent] ?? {}), ...Object.fromEntries(s.ops) };
      return next;
    });
    const agentsTouched = [...new Set(agentSugs.map((s) => s.agent))];
    openAgent(agentsTouched[0]);
    const queued = tn("app.queuedAgents", agentsTouched.length);
    flash(libDone ? `${libDone} · ${queued}` : queued);
    return true;
  };

  // ------------------------------------------------------------ right-click menu
  const refreshAll = () => {
    if (!activeScope()) return;
    reloadConfigs();
    reloadEnvs();
    reloadGateway();
    flash(t("app.reloaded"));
  };
  refreshRef.current = refreshAll;
  const copy = (s: string) => copyText(s, flash);
  /** Fire-and-forget action: only a failure is reported. */
  const attempt = (p: Promise<unknown>) => { p.catch((e) => flash(errText(e), true)); };
  /** Opens an agent's model list at one provider. */
  const showModels = (agent: string, pid: string) => {
    setRails((m) => ({ ...m, [agent]: pid }));
    setTabs((m) => ({ ...m, [agent]: "models" }));
  };
  /** Add-group dialog inside a station (its name and first address suggested). */
  const addGroupIn = (s: Station) => setHubDialog({ group: null, prefill: { name: `${s.name} — `, baseUrl: s.groups[0]?.baseUrl ?? "", station: s.name } });

  /** Import a provider, into `a` or (null) the provider library. */
  const importItems = (a: AgentState | null): MenuItem[] => (a && (a.readonly || a.accountOnly) ? [] : [
    { label: t("app.importProvider"), icon: <Icon.download size={13} />, disabled: busy, action: () => setLinkOpen({ agent: a?.id ?? null }) },
  ]);

  /** Actions for the thing that was right-clicked (agent, provider, model, station, forward, session). */
  const contextItems = (target: Element): MenuItem[] => {
    const el = target.closest("[data-ctx]");
    if (!el) return [];
    const d = (k: string) => el.getAttribute(`data-${k}`) ?? "";
    switch (el.getAttribute("data-ctx")) {
      case "agent": {
        const a = shown.find((x) => x.id === d("agent"));
        if (!a) return [];
        const n = opCount(drafts[a.id]);
        return [
          { label: t("app.openAgent", { name: a.name }), icon: <AgentIcon id={a.id} size={14} />, action: () => openAgent(a.id) },
          ...(a.restartable ? [{ label: t(a.running ? "common.restartAgent" : "common.startAgent", { name: a.name }), icon: a.running ? <Icon.refresh size={13} /> : <Icon.play size={13} />, disabled: !!restarting, action: () => { restartAsked(a); } }] : []),
          { label: t("common.openConfigDir"), icon: <Icon.folder size={13} />, action: () => attempt(api.openConfigDir(a.id)) },
          "sep",
          ...importItems(a),
          ...(n ? [
            "sep" as const,
            { label: tn("app.applyAgentChanges", n, { name: a.name }), icon: <Icon.check size={13} />, disabled: busy, action: () => { applyAgents([a.id]); } },
            { label: t("app.discardAgentChanges", { name: a.name }), icon: <Icon.close size={11} />, danger: true, action: async () => {
              if (await ask({ title: tn("app.discardAgentTitle", n, { name: a.name }), message: t("app.discardMsg"), danger: true, confirmText: t("common.discard") })) setDraftFor(a.id, {});
            } },
          ] : []),
          "sep",
          { label: t("app.hideAgent", { name: a.name }), icon: <Icon.eyeOff size={13} />, action: () => {
            setPrefs({ ...prefs, hiddenAgents: [...new Set([...prefs.hiddenAgents, a.id])] });
            flash(t("app.agentHidden", { name: a.name }));
          } },
          "sep",
        ];
      }
      case "provider": {
        const p = shownProviders.find((x) => x.id === d("pid"));
        if (!p || !st) return [];
        const isCur = st.mode === "single" && currentProvider(st, draft) === p.id;
        const on = isEnabled(p, draft);
        return [
          { label: t("app.viewDetails"), action: () => setPicked((m) => ({ ...m, [st.id]: p.id })) },
          ...(p.editable && !p.isDeleted ? [{ label: t("app.editMenu"), icon: <Icon.edit size={12} />, disabled: st.readonly, action: () => setDialog({ editing: p }) }] : []),
          ...(p.compatible && !p.isNew && !p.isDeleted && !(st.mode === "multi" && p.builtin)
            ? [st.mode === "single"
              ? { label: t(isCur ? "common.inUse" : "app.setCurrent"), icon: <Icon.check size={13} />, disabled: isCur || st.readonly, action: () => providerAction(p) }
              : { label: t(on ? "app.disable" : "app.enable"), icon: <Icon.check size={13} />, disabled: st.readonly, action: () => providerAction(p) }]
            : []),
          ...(p.convertible && !p.isEdited ? [{ label: t("app.convertMenu"), icon: <Icon.edit size={12} />, disabled: st.readonly || !p.probeUrl, note: p.probeUrl ? undefined : t("app.convertNoUrl"), action: () => convertProvider(p) }] : []),
          ...(p.convertible && p.isEdited ? [{ label: t("app.undoConvert"), icon: <Icon.back size={12} />, action: () => setDraft(withOp(draft, keys.upsertProvider(p.id), null)) }] : []),
          ...(p.models.length ? [{ label: t("common.viewModels"), action: () => showModels(st.id, p.id) }] : []),
          ...(p.baseUrl ? (() => {
            const gw = isGatewayHost(hostKey(p.baseUrl), gatewayHosts);
            const pending = !!(p.isNew || p.isEdited);
            return [{
              label: t("app.exportMenu"), icon: <Icon.external size={13} />, disabled: gw || pending, note: gw ? t("app.exportGateway") : pending ? t("app.exportPending") : undefined,
              action: () => setExporting([{ agent: st.id, provider: p.id, name: p.name, baseUrl: p.baseUrl!, api: p.api, hasKey: p.hasKey, keyHint: p.keyHint }]),
            }];
          })() : []),
          ...(p.editable && !p.isNew && !p.isDeleted ? ["sep" as const, { label: t("app.deleteProviderMenu"), icon: <Icon.trash size={12} />, danger: true, disabled: st.readonly || isCur, note: isCur && !st.readonly ? t("common.deleteInUse") : undefined, action: () => { askDeleteProvider(p); } }] : []),
          ...(p.isNew || p.isDeleted ? ["sep" as const, { label: t(p.isNew ? "common.undoAdd" : "common.undoDelete"), icon: <Icon.back size={12} />, action: () => undoProvider(p) }] : []),
          "sep",
        ];
      }
      case "model": {
        if (!st) return [];
        const pid = d("pid"), mid = d("mid");
        const base = pid === CATALOG ? st.catalog ?? [] : st.providers.find((p) => p.id === pid)?.models ?? [];
        const m = viewModels(pid, base, draft).find((x) => x.id === mid);
        if (!m) return [];
        const vis = isVisible(pid, m, draft);
        // Attribution test: for every model; the dialog says when no fingerprint bank covers
        // it. Tests use the saved config, so changes to this model or its provider (or a
        // provider switch for Codex's catalog) must be applied first. A read-only config can
        // still be tested.
        const attrItems = (): MenuItem[] => {
          const catalog = pid === CATALOG;
          const pending = (p: string) => !!(draft[keys.upsertProvider(p)] || draft[keys.deleteProvider(p)] || (catalog && draft[keys.cur()]));
          const target = catalog ? st.currentProvider : pid;
          const blocked = !!(m.isNew || m.isDeleted || (catalog && draft[keys.cur()]) || (target && pending(target)));
          const names = Object.fromEntries(st.providers.map((p) => [p.id, p.name]));
          return ["sep", {
            label: t("app.attributionTest"), icon: <Icon.pulse size={13} />, disabled: blocked, note: blocked ? t("app.attributionPending") : undefined,
            action: () => setAttr({ n: Date.now(), agent: st.id, provider: pid, model: mid, names, pending }),
          }];
        };
        return [
          // The table decides what can be edited (a disabled or built-in provider's models can't).
          ...(el.getAttribute("data-editable") ? [{
            label: t("app.editMenu"), icon: <Icon.edit size={12} />,
            action: () => window.dispatchEvent(new CustomEvent<EditModelDetail>(EDIT_MODEL_EVENT, { detail: { agent: st.id, pid, mid } })),
          }] : []),
          { label: t("app.copyModelId"), icon: <Icon.copy size={13} />, action: () => copy(mid) },
          // Hermes: the provider's default model (a model added in this draft can't be one yet).
          ...(hasDefaultModel(st.id) && !m.isDeleted && !m.readonly && !m.isNew && vis ? [{
            label: t("app.setDefaultModel"), icon: <Icon.check size={13} />, disabled: st.readonly || defaultModel(draft, pid, base).id === mid,
            action: () => setDraft(setDefaultModel(draft, pid, base, mid)),
          }] : []),
          ...(!m.isDeleted && !m.readonly ? [{ label: t(vis ? "app.hideInPicker" : "app.showInPicker"), disabled: st.readonly, action: () => setDraft(setModelVisible(draft, pid, m, !vis)) }] : []),
          ...attrItems(),
          ...((m.deletable && !m.isDeleted) ? ["sep" as const, { label: t("app.deleteModelMenu"), icon: <Icon.trash size={12} />, danger: true, disabled: st.readonly, action: async () => {
            if (!(await ask({ title: t("app.deleteModelTitle", { id: mid }), message: t(m.isNew ? "agentPage.deleteNewConfirmMsg" : "app.deleteModelMsg"), danger: true }))) return;
            setDraftFor(st.id, (d) => (m.isNew ? discardNewModel(d, pid, mid) : deleteModel(d, pid, mid)));
          } }] : []),
          "sep",
        ];
      }
      case "station": {
        const stn = stations.find((x) => x.key === d("station"));
        if (!stn) return [];
        return [
          { label: t("app.viewDetails"), action: () => setHubSel(stn.key) },
          ...(!stn.builtin ? [{ label: t("app.addGroupMenu"), icon: <Icon.plus size={12} />, action: () => addGroupIn(stn) }] : []),
          ...(!stn.builtin ? (() => {
            const gw = isGatewayHost(stn.key, gatewayHosts);
            const sources = gw ? [] : exportSources(stn);
            return [{
              label: t("app.exportMenu"), icon: <Icon.external size={13} />, disabled: !sources.length, note: gw ? t("app.exportGateway") : sources.length ? undefined : t("app.exportPending"),
              action: () => setExporting(sources),
            }];
          })() : []),
          ...(!stn.builtin ? (() => {
            const why = stationUndeletable(stn);
            return ["sep" as const, { label: t("app.deleteProviderMenu"), icon: <Icon.trash size={12} />, danger: true, disabled: !!why, note: why ?? undefined, action: () => { askDeleteStation(stn); } }];
          })() : []),
          "sep",
        ];
      }
      case "route": {
        const r = gateway?.routes.find((x) => x.id === d("route"));
        if (!r) return [];
        return [
          { label: t(r.enabled ? "common.pauseRoute" : "common.resumeRoute"), action: () => attempt(api.gatewaySaveRoute({ ...plainRoute(r), enabled: !r.enabled }, r.id).then(setGateway)) },
          { label: t("app.deleteForwardMenu"), icon: <Icon.trash size={12} />, danger: true, action: () => { deleteRoute(r); } },
          "sep",
        ];
      }
      case "session": {
        const path = d("path");
        return [
          { label: t("app.copySessionId"), icon: <Icon.copy size={13} />, action: () => copy(d("sid")) },
          ...(d("title") ? [{ label: t("app.copyTitle"), action: () => copy(d("title")) }] : []),
          ...(path ? [{ label: t("app.showInFolder"), icon: <Icon.folder size={13} />, action: () => attempt(api.revealPath(path)) }] : []),
          "sep",
        ];
      }
    }
    return [];
  };

  const buildMenu = (target: Element): MenuItem[] => {
    const items: MenuItem[] = [];
    const ed = editableOf(target);
    const sel = window.getSelection()?.toString() ?? "";
    if (ed) {
      const s = selectedIn(ed);
      const ro = ed.readOnly || ed.disabled;
      const secret = ed instanceof HTMLInputElement && ed.type === "password";
      items.push(
        { label: t("app.cut"), hint: shortcut("X"), disabled: !s || ro || secret, action: () => { navigator.clipboard.writeText(s).then(() => insertText(ed, "")).catch(() => undefined); } },
        { label: t("common.copy"), hint: shortcut("C"), icon: <Icon.copy size={13} />, disabled: !s || secret, action: () => copy(s) },
        { label: t("app.paste"), hint: shortcut("V"), disabled: ro, action: () => { api.readClipboard().then((x) => insertText(ed, x)).catch(() => flash(t("app.clipboardReadFailed", { keys: shortcut("V", false, "+") }), true)); } },
        { label: t("common.selectAll"), hint: shortcut("A"), disabled: !ed.value, action: () => { ed.focus(); ed.select(); } },
        "sep",
      );
    } else if (sel.trim()) {
      items.push({ label: t("app.copySelection"), hint: shortcut("C"), icon: <Icon.copy size={13} />, action: () => copy(sel) }, "sep");
    }
    items.push(...contextItems(target));
    const url = target.closest("[data-url]")?.getAttribute("data-url");
    if (url) {
      items.push(
        { label: t("common.copyUrl"), icon: <Icon.copy size={13} />, action: () => copy(url) },
        { label: t("app.retest"), icon: <Icon.pulse size={13} />, action: () => testOne(url) },
        "sep",
      );
    }
    // Right-clicked something specific (text, input, card, URL…): show only its actions,
    // the app-wide items below are for right-clicking empty space.
    if (items.length) return items;
    if (page === "providers") items.push(...importItems(null), "sep");
    else if (!page && st) items.push(...importItems(st), "sep");
    items.push(
      { label: t("app.searchMenu"), hint: shortcut("K"), icon: <Icon.search size={13} />, action: () => setPalette(true) },
      { label: t("app.reloadConfig"), hint: "F5", icon: <Icon.refresh size={13} />, action: refreshAll },
    );
    if (totalPending) {
      items.push(
        "sep",
        { label: t("app.applyAll", { n: totalPending }), icon: <Icon.check size={13} />, disabled: busy, action: () => { applyAll(); } },
        { label: t("app.discardAll"), icon: <Icon.close size={11} />, danger: true, disabled: busy, action: async () => {
          if (!(await ask({ title: tn("app.discardAllTitle", totalPending), message: t("app.discardAllMsg"), danger: true, confirmText: t("common.discard") }))) return;
          setDrafts({});
          flash(t("app.discardedAll"));
        } },
      );
    }
    items.push("sep");
    if (!page && st) {
      items.push(
        ...(st.restartable ? [{ label: t(st.running ? "common.restartAgent" : "common.startAgent", { name: st.name }), icon: st.running ? <Icon.refresh size={13} /> : <Icon.play size={13} />, disabled: !st.installed || !!restarting, action: restart }] : []),
        { label: t("app.openAgentConfigDir", { name: st.name }), icon: <Icon.folder size={13} />, action: () => attempt(api.openConfigDir(st.id)) },
      );
    }
    items.push({
      label: t(gateway?.running ? "app.gatewayTurnOff" : "app.gatewayTurnOn"),
      icon: <Icon.gateway size={13} />,
      action: () => attempt(api.gatewaySet(!gateway?.running, null).then((g) => { setGateway(g); flash(t(g.running ? "common.gatewayStarted" : "common.gatewayStopped")); })),
    });
    items.push(
      "sep",
      { label: t("common.providers"), icon: <Icon.layers size={13} />, disabled: page === "providers", action: () => setPage("providers") },
      ...(prefs.showMcp ? [{ label: t("sidebar.mcp"), icon: <Icon.plug size={13} />, disabled: page === "mcp", action: () => setPage("mcp") }] : []),
      ...(prefs.showSkills ? [{ label: t("sidebar.skills"), icon: <Icon.book size={13} />, disabled: page === "skills", action: () => setPage("skills") }] : []),
      { label: t("app.navGateway"), icon: <Icon.gateway size={13} />, disabled: page === "gateway", action: () => setPage("gateway") },
      ...(prefs.showUsage ? [{ label: t("app.navUsage"), icon: <Icon.chart size={13} />, disabled: page === "usage", action: () => setPage("usage") }] : []),
      ...(prefs.showClaw ? [{ label: t("app.navWechat"), icon: <Icon.chat size={13} />, disabled: page === "wechat", action: () => setPage("wechat") }] : []),
      ...(prefs.showNotify ? [{ label: t("app.navNotify"), icon: <Icon.bell size={13} />, disabled: page === "notify", action: () => setPage("notify") }] : []),
      { label: t("app.navHistory"), icon: <Icon.history size={13} />, disabled: page === "history", action: () => setPage("history") },
      { label: t("app.navSettings"), icon: <Icon.gear size={13} />, disabled: page === "settings", action: openSettings },
      "sep",
      { label: t("app.openDataDir"), icon: <Icon.folder size={13} />, action: () => attempt(api.openDataDir()) },
    );
    return items;
  };

  return (
    <div className="app">
      {!switching && <ContextMenu build={buildMenu} />}
      <ConfirmHost />
      <header className="topbar" data-tauri-drag-region>
        {/* macOS shows neither app icon nor name in the title bar, only the traffic lights;
            the empty cell keeps the search box where it is and stays draggable. */}
        <div className="brand" data-tauri-drag-region>{!isMac && <><Icon.logo /><span data-tauri-drag-region>AgentPlus</span></>}</div>
        <button className="search" onClick={() => setPalette(true)}>
          <Icon.search /><span>{t("app.searchPlaceholder")}</span><kbd>{shortcut("K")}</kbd>
        </button>
        <div className="top-end" data-tauri-drag-region>
        <div className="top-right" data-tauri-drag-region>
          {!isMac && <EnvSwitch envs={envs} current={curEnv} switching={switching} disabled={busy} onOpen={reloadEnvs} onPick={switchEnv} />}
          <button className="gear-btn" aria-label={t("app.navSettings")} aria-pressed={page === "settings"} title={update.kind === "available" ? t("app.updateDot") : undefined}
            onClick={() => (page === "settings" ? closeSettings() : openSettings())}>
            <span className="gear-ico"><Icon.gear />{update.kind === "available" && <span className="gear-dot" />}</span><span className="gear-label">{t("app.settings")}</span>
          </button>
        </div>
        <WindowControls />
        </div>
      </header>

      <div className={`body${page === "settings" ? " solo" : page && !["providers", "mcp", "skills", "history", ...(gateway?.running ? ["gateway"] : []), ...(SYNC_ENABLED ? ["sync"] : []), ...(wechatAside ? ["wechat"] : []), ...(notifyAside ? ["notify"] : [])].includes(page) ? " wide" : ""}`}>
        {switching ? <main className="page"><div className="empty" role="status">{t("envSwitch.switching")}</div></main> : <>
        {page !== "settings" && <Sidebar gateway={gateway} agents={listed} drafts={drafts} selected={page ? null : selected} page={page} onSelect={openAgent} onPage={setPage} showMcp={prefs.showMcp} showSkills={prefs.showSkills} showClaw={prefs.showClaw} showNotify={prefs.showNotify} showUsage={prefs.showUsage}
          onReorder={(ids) => setPrefs({ ...prefsRef.current, agentOrder: mergeOrder(ids, prefsRef.current.agentOrder) })} />}

        {page === "providers" && (
          <ProvidersHub
            agents={shown}
            stations={stations}
            viaGateway={viaGw}
            latency={latency}
            selected={hubSel}
            onSelect={setHubSel}
            onAdd={() => setHubDialog({ group: null })}
            onImportLink={() => setLinkOpen({ agent: null })}
            onTestAll={() => testHub(true)}
            onTestOne={testOne}
            onAttribution={() => {
              const firstLib = lib[0];
              const firstAgent = allStates.find((a) => a.providers.some((p) => p.baseUrl));
              const targetAgent = firstLib ? "library" : (firstAgent?.id ?? "codex");
              const targetProv = firstLib ? firstLib.id : (firstAgent?.providers.find((p) => p.baseUrl)?.id ?? "*");
              const targetModel = firstLib?.models[0] ?? firstAgent?.providers.find((p) => p.baseUrl)?.models[0]?.id ?? "gpt-6.3-astra";
              setAttr({ n: Date.now(), agent: targetAgent, provider: targetProv, model: targetModel, names: {}, pending: () => false });
            }}
            envLabel={curEnv?.label ?? localEnvLabel()}
          />
        )}
        {page === "providers" && (
          <HubAside
            agents={shown}
            pending={allStates}
            drafts={drafts}
            stations={stations}
            busy={busy}
            onDiscard={(a) => (a ? setDraftFor(a, {}) : setDrafts({}))}
            onApplyAll={applyAll}
            detail={hubStation && (
              <ServiceDetail
                key={hubStation.key}
                s={hubStation}
                agents={shown}
                viaGateway={viaGw}
                latency={latency}
                onClose={() => setHubSel(null)}
                onTest={testOne}
                onCopy={(text) => copyText(text, flash, t("app.urlCopied"))}
                onAddGroup={() => addGroupIn(hubStation)}
                onEditGroup={(g) => setHubDialog({ group: g })}
                onAddTo={hubAdd}
                onRemove={hubRemove}
                onUndo={hubUndo}
                onModels={(u) => goTo({ kind: "agent", agent: u.agent.id, tab: "models", provider: u.p?.id })}
                onDeleteGroup={hubDelete}
                onDeleteStation={() => { askDeleteStation(hubStation); }}
                deleteBlocked={stationUndeletable(hubStation)}
                onViaGateway={viaGateway}
                gatewayHost={gatewayHosts}
              />
            )}
          />
        )}
        {page === "gateway" && (
          <GatewayPage
            status={gateway}
            setStatus={setGateway}
            agents={shown}
            stations={stations}
            gatewayHost={gatewayHosts}
            onForward={forwardGroup}
            onDeleteRoute={deleteRoute}
            onAddToAgent={gatewayToAgent}
            staleKeys={staleGatewayKeys.length}
            onUpdateKeys={updateGatewayKeys}
            flash={flash}
          />
        )}
        {page === "gateway" && gateway?.running && <GatewayAside status={gateway} agents={shown} />}
        {page === "mcp" && prefs.showMcp && (
          <McpPage agents={listed} pending={allStates} drafts={drafts} setDraftFor={setDraftFor} busy={busy} flash={flash} link={mcpLink} onLinkUsed={() => setMcpLink(null)}
            onApplyAll={applyAll} onDiscard={(a) => (a ? setDraftFor(a, {}) : setDrafts({}))} />
        )}
        {page === "skills" && prefs.showSkills && <SkillsPage agents={listed} flash={flash} />}
        {page === "history" && <HistoryPage flash={flash} onChanged={reloadConfigs} />}
        {page === "usage" && prefs.showUsage && <UsagePage flash={flash} visible={usageAgents} />}
        {SYNC_ENABLED && page === "sync" && <SyncPage flash={flash} onAdopt={adoptSync} tick={syncTick} />}
        {page === "wechat" && prefs.showClaw && <WechatPage flash={flash} onAside={setWechatAside} />}
        {page === "notify" && prefs.showNotify && <NotifyPage flash={flash} onAside={setNotifyAside} agents={shown} />}
        {page === "settings" && (
          <SettingsPage
            tab={settingsTab}
            setTab={setSettingsTab}
            prefs={prefs}
            setPrefs={setPrefs}
            envs={envs}
            switching={switching || busy}
            onEnv={switchEnv}
            onHistory={() => setPage("history")}
            onClose={closeSettings}
            onAgentsChanged={reload}
            flash={flash}
          />
        )}

        {!page && (st ? (
          <AgentPage
            key={st.id}
            st={st}
            draft={draft}
            setDraft={setDraft}
            latency={latency}
            onTestAll={() => testAll(true)}
            onTestOne={testOne}
            restarting={restarting === st.id}
            restartBlocked={!!restarting}
            onRestart={restart}
            onRestartPlain={restartPlain}
            onOpenDir={() => attempt(isProjectId(st.id) ? api.openPath(st.configDir) : api.openConfigDir(st.id))}
            tab={tabs[st.id] ?? "prov"}
            setTab={(tab) => setTabs((m) => ({ ...m, [st.id]: tab }))}
            railSel={rails[st.id] ?? null}
            setRailSel={(id) => setRails((m) => ({ ...m, [st.id]: id }))}
            selectedProvider={picked[st.id] ?? null}
            onSelectProvider={(id) => setPicked((m) => ({ ...m, [st.id]: m[st.id] === id ? null : id }))}
            onProviderAction={providerAction}
            onAddProvider={() => setDialog({ editing: null })}
            flash={flash}
            sessionQuery={sessionQuery}
            onDeclineFixed={declineFixed}
            onReload={() => { api.getAgent(st.id).then(replaceAgent).catch(() => undefined); }}
            onRefresh={() => api.getAgent(st.id).then(
              (s) => { replaceAgent(s); flash(t("app.agentReloaded", { name: s.name })); },
              (e) => flash(errText(e), true),
            )}
            onEditProvider={(p) => setDialog({ editing: p })}
            onCreateCatalog={createCodexCatalog}
            head={projSt ? (
              <ProjectHead st={projSt} project={projEntry} projects={projects} onBack={() => setProjPath(null)} onSwitch={openProject}
                onOpenDir={() => attempt(api.openPath(projSt.configDir))} />
            ) : undefined}
            onCopyProvider={projSt ? () => setCopyOpen(true) : undefined}
            settingsExtra={st.id === "codex" && gateway
              ? <CodexTimezone zone={gateway.timezone} setStatus={setGateway} flash={flash} /> : undefined}
            showPlugins={prefs.showPlugins}
            attrHistory={attrHistory}
            attrSchedules={schedSnap.schedules}
            onOpenAttribution={(pid, mid) => {
              const names = Object.fromEntries(st.providers.map((p) => [p.id, p.name]));
              const catalog = pid === CATALOG;
              const isPend = (p: string) => !!(draft[keys.upsertProvider(p)] || draft[keys.deleteProvider(p)] || (catalog && draft[keys.cur()]));
              setAttr({ n: Date.now(), agent: st.id, provider: pid, model: mid, names, pending: isPend });
            }}
            mcpTab={prefs.showMcp &&!projSt && !NO_MCP.includes(st.id) ? (
              <AgentMcpTab agent={st.id} agents={listed} drafts={drafts} setDraftFor={setDraftFor} flash={flash} onOpenPage={() => setPage("mcp")} />
            ) : undefined}
            skillsTab={prefs.showSkills && !projSt && st.id !== "trae" ? (
              <AgentSkillsTab agent={st.id} agents={listed} flash={flash} onOpenPage={() => setPage("skills")} />
            ) : undefined}
            projectsTab={st.id === "opencode" ? {
              count: projects.length,
              body: (
                <ProjectList
                  projects={projects}
                  busy={busy}
                  pending={Object.fromEntries(Object.entries(drafts).map(([k, d]) => [k, opCount(d)]))}
                  onOpen={openProject}
                  onPick={pickProject}
                  onForget={forgetProject}
                  onReveal={(p) => attempt(api.openPath(p))}
                />
              ),
            } : undefined}
          />
        ) : (
          <main className="page"><div className="empty">{scrub(loadError) ?? t("app.loadingConfig")}</div></main>
        ))}

        {!page && st && (
          <Aside
            st={st}
            diff={diff}
            pending={ops.length}
            error={diffError}
            busy={busy}
            onDiscard={() => setDraft({})}
            onApply={apply}
            onStop={() => stopAgent(st)}
            stopping={stopping === st.id || restarting === st.id}
            detail={pickedProvider && (
              <ProviderDetail
                st={st}
                p={pickedProvider}
                draft={draft}
                agents={shown}
                latency={testUrl(pickedProvider) ? latency[testUrl(pickedProvider)!] : undefined}
                onClose={closeDetail}
                onTest={() => { const u = testUrl(pickedProvider); if (u) testOne(u); }}
                onAction={() => providerAction(pickedProvider)}
                onModels={() => showModels(st.id, pickedProvider.id)}
                onCopy={(text) => copyText(text, flash, t("app.urlCopied"))}
                onEdit={() => setDialog({ editing: pickedProvider })}
                onDelete={() => askDeleteProvider(pickedProvider)}
                gatewayRoute={routeOfProvider(pickedProvider)}
                onUndo={() => undoProvider(pickedProvider)}
              />
            )}
          />
        )}
        </>}
      </div>

      {dialog && st && <ProviderDialog key={dialog.n} imported={dialog.imported} library={libOpen ? { groups: libGroups, onAdd: addFromLibrary } : undefined} st={st} draft={draft} editing={dialog.editing} gatewayRoute={routeOfProvider(dialog.editing)} gateway={gateway} ensureGateway={ensureGateway} onCreateCatalog={createCodexCatalog} onCommitCatalog={commitCodexCatalog} flash={flash} onSave={saveProvider} onClose={() => setDialog(null)} />}
      {palette && <CommandPalette agents={listed} onGo={goTo} onClose={() => setPalette(false)} showMcp={prefs.showMcp} showSkills={prefs.showSkills} showNotify={prefs.showNotify} showUsage={prefs.showUsage} />}
      {copyOpen && st && isProjectId(st.id) && <CopyProviderDialog target={st} agents={shown} lib={lib} onCopy={copyToProject} onClose={() => setCopyOpen(false)} />}
      {hubDialog !== undefined && <ServiceDialog key={hubDialog.n} agents={shown} group={hubDialog.group} prefill={hubDialog.prefill} imported={hubDialog.imported} others={hubDialog.others}
        onReplace={(g) => {
          const n = ++importSeq.current;
          setHubDialog((d) => d && { group: g, imported: d.imported, n });
        }} onSave={hubSave} onClose={() => setHubDialog(undefined)} />}
      {attr && (() => {
        const built = buildProviderOptions({
          currentAgent: attr.agent,
          currentProvider: attr.provider,
          agents: allStates,
          library: lib,
          drafts,
          libraryLabel: t("common.providers"),
        });
        const catalogModels = allStates.find((a) => a.id === attr.agent)?.catalog?.map((m) => m.id) ?? [];
        return (
          <AttributionDialog
            key={attr.n}
            agent={attr.agent}
            provider={attr.provider}
            model={attr.model}
            names={attr.names}
            pending={attr.pending}
            providerOptions={built.options}
            initialProviderKey={built.initialKey}
            catalogModels={catalogModels}
            onHistoryChange={setAttrHistory}
            onClose={() => setAttr(null)}
          />
        );
      })()}
      {linkOpen && <ImportLinkDialog onImport={(r) => importInto.current(r, linkOpen.agent)} onClose={() => setLinkOpen(null)} />}
      {exporting && <ExportProviderDialog sources={exporting} flash={flash} onClose={() => setExporting(null)} />}
      {envAsk && (
        <PendingDialog
          title={t("app.beforeSwitch", { env: envs.find((e) => e.id === envAsk)?.label ?? envAsk })}
          agents={allStates}
          drafts={drafts}
          busy={busy || switching}
          onConfirm={confirmSwitch}
          onCancel={() => setEnvAsk(null)}
        />
      )}
      {run && <RestartDialog run={run} onClose={closeRun} onCancel={cancelRun} />}
      {closeAsk && <CloseDialog onDone={closeAsk} />}
      {updateRequired(update) && <UpdateRequired />}
      {toast && <div className={`toast${toast.error ? " error" : ""}`} role="status">{scrub(toast.text)}</div>}
    </div>
  );
}
