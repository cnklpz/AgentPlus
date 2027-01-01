import { Channel, invoke as tauriInvoke, type InvokeArgs } from "@tauri-apps/api/core";
import { whenReady } from "./i18n";
import { inTauri } from "./tauri";
import { demoAgent, demoAgents, demoLib, demoPreview, demoRunning, demoWrite, l, setDemoLib, type DemoBase } from "./demo/backend";

/** Every call waits until the backend renders text in the UI language. A failed call goes to
 *  the diagnostic log with the command's name (never its arguments: they can hold keys). */
const invoke = <T>(cmd: string, args?: InvokeArgs) =>
  whenReady().then(() => tauriInvoke<T>(cmd, args)).catch((e: unknown) => {
    if (!cmd.startsWith("log_")) logClient("error", cmd, e);
    throw e;
  });

/** Adds an entry to the diagnostic log (scrubbed by the backend); never fails. */
export function logClient(level: "error" | "warn" | "info", source: string, e: unknown): void {
  if (!inTauri) return;
  const message = e instanceof Error ? `${e.message}${e.stack ? `\n${e.stack}` : ""}` : typeof e === "string" ? e : JSON.stringify(e) ?? String(e);
  tauriInvoke("log_client", { level, source, message }).catch(() => undefined);
}

export type AgentId =
  | "codex" | "claude" | "opencode" | "zcode" | "mimo"
  | "hermes" | "gemini" | "pi" | "openclaw" | "qwen" | "kimi" | "droid" | "codebuddy" | "workbuddy" | "workbuddy-ai" | "kilo" | "dsh" | "antigravity"
  | "trae";

/** A badge on a model: `id` is stable (`fast`, `custom`, `cap:image`, `role:default`…) and is
 * what the UI checks; `label` is display text in the current language. */
export interface ModelTag {
  id: string;
  label: string;
}

export interface Model {
  id: string;
  visible: boolean;
  readonly: boolean;
  tags: ModelTag[];
  ctx: string | null;
  name: string | null;
  context: number | null;
  deletable: boolean;
  /** Values of the agent's model fields that are set, by field key. */
  extra?: Record<string, ModelFieldValue>;
}

export type ModelFieldValue = boolean | number | string | string[];

/** A per-model setting beyond name / context (image input, max output…), declared by the agent. */
export interface ModelField {
  key: string;
  /** Stable group id ("io" | "gen"); `group` is its display label. */
  gid: string;
  group: string;
  label: string;
  desc: string;
  kind: "bool" | "number" | "chips" | "select";
  options: string[];
  /** Label per option. */
  hints: string[];
  /** Short tags for the model table's capability column: one for a bool input field (shown when on); one per option for chips, or none to use `hints`. */
  caps: string[];
}

/** Wire protocol. "gemini" is shown for Gemini-only agents; the gateway converts the other three. */
export type ApiKind = "responses" | "chat" | "anthropic" | "gemini";

export interface ProviderInput {
  id: string | null;
  name: string;
  baseUrl: string;
  api: ApiKind;
  apiKey: string | null;
  models: string[];
  /** Use this library entry's key (the backend fills it in). */
  keyFromLibrary?: string | null;
  /** Use the key the encrypted sync file holds under this fingerprint (the backend fills it in). */
  keyFromSync?: string | null;
  /** Codex: keep the ChatGPT sign-in while requests go to this provider. Omitted/null = keep. */
  officialAuth?: boolean | null;
}

export interface ModelInput {
  id: string;
  name: string | null;
  context: number | null;
  /** Fields to change, by key; null clears one (back to the agent's default). */
  extra?: Record<string, ModelFieldValue | null>;
}

/** What the model catalogs know about a model id, as one agent's settings. */
export interface ModelGuess {
  context: number | null;
  /** The agent's model fields, by key. */
  extra: Record<string, ModelFieldValue>;
  /** The catalog id that matched. */
  matched: string;
  source: "builtin" | "modelsDev";
}

export interface Provider {
  id: string;
  name: string;
  baseUrl: string | null;
  /** A built-in provider's official endpoint, only for the latency test. */
  probeUrl?: string | null;
  /** A built-in provider that "Convert to custom provider" can give a config entry of its own. */
  convertible?: boolean;
  host: string;
  apis: string[];
  builtin: boolean;
  enabled: boolean;
  compatible: boolean;
  reason: string | null;
  models: Model[];
  details: Kv[];
  editable: boolean;
  api: ApiKind;
  hasKey: boolean;
  /** One-way fingerprint of the key (groups a relay's entries by key). */
  keyFp: string | null;
  keyHint: string | null;
  /** Codex: official sign-in mix (`requires_openai_auth`). */
  officialAuth: boolean;
}

export interface Setting {
  key: string;
  group: string;
  label: string;
  desc: string;
  /** select: options are values, hints their labels; text: options are suggestions; list: one entry per line. */
  kind: "bool" | "chips" | "select" | "text" | "list";
  value: SettingValue;
  options: string[];
  /** One short explanation per option (may be empty). */
  hints: string[];
  /** Switches turned off when this one is turned on (mutually exclusive), by key. */
  excludes?: string[];
}

export type SettingValue = boolean | string | string[];

export interface Kv {
  k: string;
  v: string;
  mono: boolean;
}

export interface AgentState {
  id: AgentId;
  name: string;
  installed: boolean;
  version: string | null;
  running: boolean;
  mode: "single" | "multi";
  configDir: string;
  files: string[];
  currentProvider: string | null;
  providers: Provider[];
  catalog: Model[] | null;
  catalogFile: string | null;
  settings: Setting[];
  current: Kv[];
  /** The model requests go out with, whichever provider is active (Codex, Gemini); null when unset or per provider. */
  currentModel: string | null;
  notes: string[];
  readonly: boolean;
  /** Codex: not on the fixed id yet, but could be. */
  fixedPending: boolean;
  /** Codex: prefill "turn on fixed id" as a pending change (not declined before). */
  fixedPrompt: boolean;
  /** A desktop app AgentPlus can restart; CLIs pick up changes on their next run. */
  restartable: boolean;
  /** Per-model settings this agent's config understands. */
  modelFields?: ModelField[];
  /** How the running desktop app was started; null unless restartable and running. */
  launch?: Launch | null;
  /** What Start runs serves a browser UI (dsh web): Open shows it while it runs. */
  webUi?: boolean;
  /** Installed plugins; null (or missing, in old snapshots) for agents without plugins. */
  plugins?: PluginInfo[] | null;
  /** What in the config isn't the way AgentPlus writes it, or keeps a setting from working. */
  issues?: Issue[];
  /** Codex: how it is signed in. */
  signIn?: SignInMode | null;
  /** The agent only uses its own account (Antigravity): no providers can be added. */
  accountOnly?: boolean;
}

export type SignInMode = "chatgpt" | "apikey" | "none" | "unknown";

/**
 * Something in an agent's config that differs from how AgentPlus writes it. `kind` is stable:
 * "key-elsewhere" (editing the provider moves its key where AgentPlus keeps keys), "key-missing"
 * (the user adds one), "api-key-sign-in" (sign out in the agent, or turn the sign-in mix off),
 * "not-signed-in". `text` is in the UI language.
 */
export interface Issue {
  kind: "key-elsewhere" | "key-missing" | "api-key-sign-in" | "not-signed-in";
  provider: string | null;
  text: string;
}

/** Whether the running desktop app is the one AgentPlus started. */
export interface Launch {
  byAgentplus: boolean;
  /** Started with AgentPlus's DevTools port (UI injection can reach it). */
  debugPort: boolean;
  /** UI injection is on but doesn't reach this process: restart it from AgentPlus. */
  uiInactive: boolean;
}

export const sameLaunch = (a: Launch | null | undefined, b: Launch | null | undefined): boolean =>
  (a ?? null) === (b ?? null) || (!!a && !!b && a.byAgentplus === b.byAgentplus && a.debugPort === b.debugPort && a.uiInactive === b.uiInactive);

export interface RunState {
  running: boolean;
  launch: Launch | null;
}

export type Op =
  | { op: "set_current_provider"; provider: string }
  | { op: "set_provider_enabled"; provider: string; enabled: boolean }
  | { op: "set_model_visible"; provider: string; model: string; visible: boolean }
  | { op: "set_setting"; key: string; value: SettingValue }
  | { op: "upsert_provider"; provider: ProviderInput }
  | { op: "delete_provider"; provider: string }
  | { op: "upsert_model"; provider: string; model: ModelInput }
  | { op: "delete_model"; provider: string; model: string }
  | { op: "set_provider_models"; provider: string; models: string[] }
  | { op: "set_model_roles"; provider: string; roles: Record<string, string> }
  | { op: "import_provider"; fromAgent: string; provider: string; api?: ApiKind; name?: string; label?: string }
  | { op: "upsert_mcp"; server: McpInput }
  | { op: "delete_mcp"; name: string }
  | { op: "set_mcp_enabled"; name: string; enabled: boolean }
  | { op: "set_plugin_enabled"; plugin: string; enabled: boolean };

/** Where AgentPlus reads and writes configs. */
export interface EnvInfo {
  id: string;
  label: string;
  detail: string;
  current: boolean;
}

export interface GatewayRoute {
  id: string;
  name: string;
  /** Library entry holding the upstream address and key. */
  library: string;
  upstreamApi: ApiKind;
  modelMap: [string, string][];
  enabled: boolean;
  /** Share of the unified entry when several forwards serve the same model. */
  weight: number;
  /** [agent, provider] entries whose address was switched to this forward when it was added. */
  replaced?: [string, string][];
}

export interface GatewayRouteView extends GatewayRoute {
  localBase: string;
  upstreamName: string | null;
  upstreamUrl: string | null;
  upstreamMissing: boolean;
  /** Models this forward is known to serve. */
  models: string[];
  /** Error breaker; null while there is nothing to report. */
  breaker: GatewayBreakerView | null;
}

/** Error breaker settings: pause a forward after `threshold` upstream errors in a row. */
export interface GatewayBreaker {
  enabled: boolean;
  threshold: number;
  /** First pause; doubles on every trip in a row (up to 10 minutes). */
  cooldownSecs: number;
}

export interface GatewayBreakerView {
  /** open = paused; probe = pause over, the next request tests it; closed = errors so far, still working. */
  state: "open" | "probe" | "closed";
  remainingSecs: number;
  pausedSecs: number;
  /** The error that paused it (or the latest one). */
  reason: string | null;
  /** When it paused, HH:MM:SS. */
  at: string | null;
  fails: number;
  trips: number;
}

export interface GatewayLog {
  at: string;
  route: string;
  method: string;
  path: string;
  inbound: string;
  upstream: string;
  model: string;
  status: number;
  ms: number;
  stream: boolean;
  converted: boolean;
  error: string | null;
  /** [input, output] tokens the upstream reported. */
  usage: [number, number] | null;
  /** Agent whose gateway key the request carried ("legacy" = the old shared key, "agentplus" = AgentPlus's own test); null when refused. */
  agent: string | null;
}

/** One agent's share of a minute of gateway traffic. */
export interface GatewayAgentUse {
  requests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
}

/** Where a token count comes from: the vendor's own service, a provider set up in the agent, or the local gateway. */
export type UsageSource = "official" | "thirdParty" | "gateway";

/** Usage of one time bucket × agent × source × model. */
export interface UsageCell {
  /** Unix seconds at the start of the bucket (local time). */
  t: number;
  agent: string;
  source: UsageSource;
  model: string;
  requests: number;
  /** Input tokens not read from or written to the cache. */
  input: number;
  /** Output tokens, reasoning included. */
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** API-equivalent cost in USD of the requests whose model has a price. */
  cost: number;
  /** Per-component API costs (USD); sum equals `cost`. */
  inputCost: number;
  outputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  /** Extra USD paid for cache writes above the regular input price. */
  cacheWriteExtra: number;
  /** Net USD saved by prompt caching (read discount minus cache-write premium). */
  cacheSaved: number;
  /** Requests whose model has no price. */
  unpriced: number;
}

/** Usage aggregated by local weekday (0 = Mon .. 6 = Sun), hour (0..23), agent and source. */
export interface UsageHourCell {
  weekday: number;
  hour: number;
  agent: string;
  source: UsageSource;
  requests: number;
  tokens: number;
  cost: number;
}

/** Distinct conversation count per agent and bitmask of sources (1=official, 2=thirdParty, 4=gateway). */
export interface UsageSessionGroup {
  agent: string;
  sourceMask: number;
  count: number;
}

/** One high-spend conversation in the selected range. */
export interface UsageTopSession {
  session: string;
  title?: string | null;
  agent: string;
  sourceMask: number;
  model: string;
  requests: number;
  tokens: number;
  cost: number;
  lastAt: number;
}

/** Preceding equal-length period totals grouped by agent, source, and model. */
export interface UsagePrevCell {
  agent: string;
  source: UsageSource;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  cacheSaved: number;
}

/** Month-to-date and trailing 7-day totals per agent and source. */
export interface UsageMonthPaceCell {
  agent: string;
  source: UsageSource;
  mtdCost: number;
  mtdTokens: number;
  recent7dCost: number;
  recent7dTokens: number;
}

export interface UsageReport {
  from: number;
  to: number;
  bucket: "hour" | "day";
  cells: UsageCell[];
  /** Local weekday × hour distribution across the selected range. */
  hourly: UsageHourCell[];
  /** Distinct sessions per agent and source bitmask. */
  sessions: UsageSessionGroup[];
  /** Top conversations by spend/tokens in the selected range. */
  topSessions: UsageTopSession[];
  /** Preceding equal-length period totals for delta comparison (empty when `from === 0`). */
  prev: UsagePrevCell[];
  /** The range has a previous window to compare with (it has a start). */
  hasPrevWindow: boolean;
  /** Agents and sources whose records start inside the previous window: a change against it
   * would compare with a partial period. */
  prevShort: { agent: string; source: UsageSource }[];
  /** Current-month spend and trailing 7-day pace per agent and source. */
  monthPace: UsageMonthPaceCell[];
  monthDaysTotal: number;
  monthDaysElapsed: number;
  recent7dDays: number;
  /** Agent log records left out because the gateway counted them. */
  dedupedRequests: number;
  dedupedTokens: number;
  /** Records repeated across log files (forks, resumes), counted once. */
  repeatedRequests: number;
  /** When the agents' logs were read (Unix seconds). */
  scannedAt: number;
  /** First request in the gateway's usage ledger (Unix seconds). */
  ledgerSince: number | null;
  sources: { agent: string; files: number; path: string }[];
  errors: string[];
}

/** Price per million tokens, USD. */
export interface UsagePriceValue {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsagePrice extends UsagePriceValue {
  /** Normalized model id (lower case, no vendor prefix or date). */
  model: string;
  /** Where the price comes from: AgentPlus's list, models.dev, or the user. */
  origin: "builtin" | "modelsDev" | "custom";
  /** A custom price that replaces a built-in or models.dev one. */
  hasDefault: boolean;
}

export interface UsagePrices {
  entries: UsagePrice[];
  /** Last fetch from models.dev (Unix seconds). */
  modelsDevAt: number | null;
}

/** One minute of gateway traffic. */
export interface GatewayMinute {
  /** Unix seconds at the start of the minute. */
  t: number;
  requests: number;
  failures: number;
  msTotal: number;
  msMax: number;
  inputTokens: number;
  outputTokens: number;
  peakActive: number;
  /** Requests by calling agent (see `GatewayLog.agent`). */
  agents: Record<string, GatewayAgentUse>;
}

/** One line of the WeChat bridge's recent activity. */
export interface WechatLogLine {
  at: number;
  kind: "in" | "out" | "info" | "error";
  text: string;
}

/** A numbered Codex session the WeChat bridge is using. */
export interface WechatSession {
  no: number;
  title: string;
  cwd: string;
  state: "idle" | "running" | "waiting";
  queued: number;
  current: boolean;
  /** The model and reasoning effort Codex reports ("" when unknown). */
  model: string;
  effort: string;
  /** Chosen from WeChat, taking effect with the next turn. */
  nextModel: string | null;
  nextEffort: string | null;
  /** `/mode`; null: Codex's own setting. */
  mode: WechatMode | null;
}

export type WechatMode = "ask" | "auto" | "full" | "readonly";

/** Set on the page. */
/** Agents the completion watcher can follow. */
export type NotifyAgent = "codex" | "claude" | "opencode" | "zcode";
/** Push channels for completion notifications. */
export type NotifyChannel = "bark" | "ntfy" | "gotify" | "serverchan" | "webhook";

export interface NotifyConfig {
  enabled: boolean;
  agents: NotifyAgent[];
  channels: NotifyChannel[];
  /** Turns shorter than this many seconds aren't reported (0 = all). */
  minSecs: number;
  /** Put the agent's reply in the message (off by default: it goes to the push service). */
  includeReply: boolean;
  /** With `includeReply`: a model's summary of the reply instead of its first lines. */
  summary: boolean;
  /** Where the summarizing provider is configured: an agent id, or "library". */
  summaryAgent: string;
  /** That provider's id. */
  summaryProvider: string;
  summaryModel: string;
  settings: {
    bark: { server: string; key: string; sound: string };
    ntfy: { server: string; topic: string; token: string };
    /** `priority`: 0–10 as typed; blank = 5. */
    gotify: { server: string; token: string; priority: string };
    serverchan: { key: string };
    webhook: { url: string };
  };
}

export interface NotifyRecord {
  atMs: number;
  agent: NotifyAgent;
  project: string;
  title: string;
  body: string;
  /** One per channel; `error` null = delivered. */
  sent: { channel: NotifyChannel; error: string | null }[];
}

/** Turns reported in one hour. */
export interface NotifyHour {
  /** Start of the hour (Unix seconds). */
  t: number;
  turns: number;
  /** Turns at least one channel failed to deliver. */
  failed: number;
  agents: Partial<Record<NotifyAgent, number>>;
  /** When the hour's last turn ended (ms). */
  lastMs: number;
}

export interface NotifyStatus {
  config: NotifyConfig;
  /** `found`: the agent's session records exist on this machine. */
  agents: { id: NotifyAgent; found: boolean }[];
  /** Newest first; kept in memory only. */
  recent: NotifyRecord[];
  /** On, with at least one agent and one channel. */
  watching: boolean;
  /** When the watcher started following (ms), while it does. */
  sinceMs: number | null;
  /** The last 7 days, oldest first; hours without turns are left out. */
  hours: NotifyHour[];
  /** When the last reported turn ended (ms); kept across restarts. */
  lastMs: number | null;
  nowMs: number;
}

export interface WechatOptions {
  /** Send Codex's messages during a turn too, not only its final answer. */
  relayProgress: boolean;
  /** Tell WeChat when a Codex desktop or CLI session finishes a turn. */
  notifyDesktop: boolean;
  /** `/mode` for sessions started from WeChat; null keeps Codex's own setting. */
  defaultMode: WechatMode | null;
}

export interface WechatLogin {
  state: "wait" | "scanned" | "needCode" | "badCode" | "done" | "failed";
  qrSvg: string | null;
  message: string | null;
}

/** Counters since the bridge last started. Times are Unix ms. */
export interface WechatStats {
  since: number | null;
  lastIn: number | null;
  lastOut: number | null;
  received: number;
  sent: number;
  turnsDone: number;
  turnsFailed: number;
  approvals: number;
  errors: number;
  /** The Codex program the bridge runs, while it runs. */
  codexExe: string | null;
}

export interface WechatStatus {
  enabled: boolean;
  bound: boolean;
  state: "off" | "starting" | "running" | "expired" | "error";
  error: string | null;
  botId: string | null;
  userId: string | null;
  boundAt: number | null;
  defaultCwd: string | null;
  /** Used when `defaultCwd` isn't set (DocumentsAgentPlus). */
  fallbackCwd: string;
  codexReady: boolean;
  login: WechatLogin | null;
  sessions: WechatSession[];
  log: WechatLogLine[];
  stats: WechatStats;
  options: WechatOptions;
}

export interface GatewayStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  error: string | null;
  requests: number;
  failures: number;
  active: number;
  routes: GatewayRouteView[];
  log: GatewayLog[];
  /** Last hour, per minute; quiet minutes are left out. */
  series: GatewayMinute[];
  /** Gateway clock, unix seconds. */
  now: number;
  /** Unified entry (picks a forward by model): http://127.0.0.1:<port>/v1 */
  unifiedBase: string;
  breaker: GatewayBreaker;
  /** IANA time zone put in Codex's environment context; null leaves the one Codex sends. */
  timezone: string | null;
  /** Agent → fingerprint of its own gateway key (compare with `Provider.keyFp`). */
  keyFps: Record<string, string>;
  /** Fingerprint of the old shared key "agentplus-gateway". */
  legacyFp: string;
  /** Earlier ports, newest first: agent addresses there still point at this gateway (and get moved). */
  formerPorts: number[];
}

/** Codex: fetching the official model list through a temporary ChatGPT login. */
export interface OfficialFetch {
  active: boolean;
  startedAt: string | null;
  backupDir: string | null;
  cacheReady: boolean;
  cacheModels: number;
  cachePath: string;
  catalogPath: string;
  chatgptLogin: boolean;
}

export interface FetchedModel {
  slug: string;
  name: string;
  visible: boolean;
}

/** One real request sent through a provider. */
export interface TestResult {
  ok: boolean;
  status: number | null;
  ms: number;
  model: string;
  url: string;
  reply: string | null;
  error: string | null;
  usage: [number, number] | null;
}

/** How an attribution test reaches the model through the local gateway. */
export interface AttributionGatewayPath {
  /** The provider's address: one forward, the unified entry, or a combined address. */
  entry: "route" | "unified" | "combined";
  route: string;
  routeName: string;
  upstreamName: string;
  upstreamUrl: string;
  upstreamApi: string;
  /** What the forward's model map sends upstream instead of the requested model. */
  mappedModel: string | null;
  /** A unified or combined entry sent straight to its one forward for this model. */
  pinned: boolean;
  /** Forwards the entry could fail over to, left out of the pinned test. */
  skipped: string[];
}

/** What an attribution test of a model row goes to, from the saved config (never a draft). */
export interface AttributionTarget {
  agent: string;
  /** The provider tested; for Codex's shared catalog, the one Codex is on. */
  provider: string;
  /** The config entry read instead, when it isn't `provider` (Codex's fixed-id mirror). */
  entry: string | null;
  /** The model id sent: always the row's own id. */
  model: string;
  api: string;
  url: string;
  hasKey: boolean;
  gateway: AttributionGatewayPath | null;
  /** `code`: "noEndpoint" | "signIn" | "protocol" | "gatewayOff" | "gatewayRoute" | "gatewayPool". */
  blocked: { code: string; message: string } | null;
  /** Identifies endpoint, protocol, key and model; each sample of a run passes it back. */
  fp: string;
}

/** One attribution challenge sent. `kind` is stable; `error` is display text. */
export interface AttributionSample {
  ok: boolean;
  /** The whole final answer (reasoning left out); only when ok. */
  text: string | null;
  kind: string | null;
  error: string | null;
  status: number | null;
  /** HTTP requests sent for this sample. */
  requests: number;
  ms: number;
  usage: [number, number] | null;
}

/** What a sample reports while it runs: a request going out, its HTTP status, and the
 *  answer (and any reasoning) as it streams in. */
export type AttributionLive =
  | { type: "request"; n: number }
  | { type: "status"; status: number }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string };

/** The downloaded Dubias fingerprint bank. `bank` keeps the upstream field names, as the
 *  copied scoring code reads them. */
export interface AttributionBankInfo {
  repository: string;
  /** The commit the files come from, and when it was made (ISO 8601). */
  commit: string;
  committedAt: string;
  /** Unix milliseconds. */
  downloadedAt: number;
  checkedAt: number;
  bankBlob: string;
  detectorBlob: string;
  bank: {
    schema: string;
    built_at: string;
    models: { id: string; display_name: string; family: string; family_name: string; response_count: number }[];
  };
}

/** The downloaded ModelTrace fingerprint bank metadata. */
export interface ModelTraceBankInfo {
  repository: string;
  commit: string;
  committedAt: string;
  downloadedAt: number;
  checkedAt: number;
  bankBlob: string;
  modelsCount: number;
}

/** Download progress: bytes of the bank or detector as they arrive, out of `total` when known. */
export interface AttributionBankProgress {
  step: "check" | "bank" | "detector";
  received: number;
  total: number | null;
}

/** Result of looking for an agent in the current environment. */
export interface AgentDetect {
  id: AgentId;
  name: string;
  appFound: boolean;
  version: string | null;
  running: boolean;
  defaultDir: string;
  customDir: string | null;
  configDir: string;
  configFound: boolean;
  enabled: boolean;
  note: string | null;
  /** Detected only; AgentPlus cannot edit it (the note has manual steps). */
  manual?: boolean;
}

/** A provider in AgentPlus's shared library (the key stays in the backend). */
export interface LibEntry {
  id: string;
  name: string;
  baseUrl: string;
  api: ApiKind;
  hasKey: boolean;
  keyHint: string | null;
  keyFp: string | null;
  models: string[];
}

export interface LibInput {
  id: string | null;
  name: string;
  baseUrl: string;
  api: ApiKind;
  apiKey: string | null;
  models: string[] | null;
  /** [agent, provider] to copy the key from when the library has none yet. */
  adoptFrom: [string, string] | null;
}

/** An env var or header of an MCP server; secrets come masked from the backend. */
export interface McpKv {
  key: string;
  value: string;
  secret: boolean;
}

/** "remote": HTTP or SSE, negotiated by the agent (OpenCode format). */
export type McpTransport = "stdio" | "http" | "sse" | "ws" | "remote";

/** One MCP server in one agent's global config. */
export interface McpServer {
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  cwd: string | null;
  url: string | null;
  env: McpKv[];
  headers: McpKv[];
  enabled: boolean;
  /** Turned off by AgentPlus: the definition is kept in its store, not the agent's config. */
  stashed: boolean;
  /** The agent's other fields (timeouts, tool filters…), secrets masked. */
  extra: Record<string, unknown>;
  /** Equal across agents = the same server (command, URL, env, headers). */
  sig: string;
}

/** Where an MCP copy reads its values from: an agent, or the MCP library. */
export type McpSource = AgentId | "library";

/**
 * A server to write (op `upsert_mcp`, or a library entry). Values may be the masked ones the
 * page showed: the backend restores them from `from`.
 */
export interface McpInput {
  name: string;
  /** Renames this server. */
  replaces?: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  cwd: string | null;
  url: string | null;
  env: { key: string; value: string }[];
  headers: { key: string; value: string }[];
  enabled: boolean;
  from?: [McpSource, string];
  /** Fields the page doesn't edit (from pasted text); opaque here. */
  extra?: Record<string, unknown>;
  extraFamily?: string;
}

/** An installed plugin (extension, bundle) of an agent. */
export interface PluginInfo {
  /** What the agent's config calls it (`name@marketplace`, an npm spec, a folder name). */
  id: string;
  name: string;
  description: string | null;
  version: string | null;
  /** Marketplace, registry or folder it came from. */
  source: string | null;
  enabled: boolean;
  /** Why it can't be switched here, if it can't. */
  locked: string | null;
}

/** How an agent comes to read a skills folder. */
export type SkillKind = "own" | "shared" | "compat" | "extra" | "builtin" | "off" | "library";

/** A skill brought into the library by an import. */
export interface SkillImported {
  name: string;
  description: string;
  result: SkillCopied;
}

/** What copying a skill did ("exists": another version is there, nothing was written). */
export type SkillCopied = "added" | "replaced" | "same" | "exists";

/** One skill folder (with a SKILL.md). */
export interface SkillCopy {
  /** Its path inside the folder it sits in ("pdf", "creative/ascii-art"). */
  id: string;
  name: string;
  description: string;
  dir: string;
  files: number;
  bytes: number;
  /** Equal = the same files. */
  sig: string;
  problem: string | null;
}

/** A skills folder and the agents that read it. */
export interface SkillRoot {
  path: string;
  kind: SkillKind;
  exists: boolean;
  owner: AgentId | null;
  readers: AgentId[];
  skills: SkillCopy[];
}

export interface AgentSkills {
  agent: AgentId;
  supported: boolean;
  /** Folder paths, highest priority first. */
  roots: string[];
  /** Skills its config switches off (names or ids). */
  disabled: string[];
  switchable: boolean;
}

export interface SkillsOverview {
  roots: SkillRoot[];
  agents: AgentSkills[];
}

/** What a connection test found: the server's name, its protocol and its tools. */
export interface McpProbe {
  server: string | null;
  protocol: string | null;
  tools: { name: string; description: string }[];
  ms: number;
}

/** Every agent's MCP servers, and the MCP library. */
export interface McpOverview {
  agents: AgentMcp[];
  library: McpServer[];
}

/** An agent's global MCP servers. */
export interface AgentMcp {
  agent: AgentId;
  supported: boolean;
  file: string | null;
  exists: boolean;
  servers: McpServer[];
  error: string | null;
}

export interface BackupEntry {
  id: string;
  stamp: string;
  agent: string;
  reason: string;
  /** `dir`: a whole folder (a skill). */
  files: { name: string; path: string | null; dir: boolean }[];
  bytes: number;
  restorable: boolean;
  /** Why it can't be rolled back automatically (original file gone, database backup…). */
  blocked: string | null;
  /** Blocked because the original file is gone. */
  blockedMissing: boolean;
}

export interface BackupDiffRow {
  /** " " unchanged, "-" only in the backup, "+" only in the current file, "…" folded lines. */
  kind: " " | "-" | "+" | "…";
  text: string;
  old: number | null;
  new: number | null;
}

export interface BackupFileDetail {
  name: string;
  path: string | null;
  /** A whole folder: compared as a whole, no diff. */
  dir: boolean;
  backupBytes: number;
  currentBytes: number | null;
  currentModified: string | null;
  same: boolean;
  binary: boolean;
  diff: BackupDiffRow[];
  added: number;
  removed: number;
  truncated: boolean;
}

export interface BackupDetail {
  id: string;
  dir: string;
  time: string | null;
  files: BackupFileDetail[];
}

export interface SyncStatus {
  folder: string | null;
  fileExists: boolean;
  exportedAt: string | null;
  machine: string | null;
  /** The sync file is encrypted. */
  fileEncrypted: boolean;
  /** A sync password is saved on this device. */
  hasPassword: boolean;
  /** Why the saved password can't be used. */
  passwordError: string | null;
  /** The saved password is protected by the OS (Windows DPAPI), not only by file permissions. */
  systemProtected: boolean;
  /** Exports carry the API keys (in plain text when there is no password). */
  includeKeys: boolean;
  /** The sync file in the folder is not encrypted and holds API keys. */
  filePlainKeys: boolean;
  options: SyncOptions;
  /** The sync file holds another device's export this device hasn't compared yet. */
  remotePending: boolean;
}

export interface SyncOptions {
  /** Sync when AgentPlus starts. */
  onStart: boolean;
  /** Sync after AgentPlus writes a config, the provider library or a rollback. */
  onChange: boolean;
  /** Sync records kept in the folder (1–100). */
  keep: number;
  /** What is exported and compared; at least one is on. */
  content: SyncContent;
}

export interface SyncContent {
  /** Every agent's providers and model lists. */
  providers: boolean;
  library: boolean;
  mcp: boolean;
  skills: boolean;
}

/** One earlier export kept in the sync folder. */
export interface SyncHistoryEntry {
  id: string;
  exportedAt: string | null;
  machine: string | null;
  encrypted: boolean;
  /** Exported by this device. */
  mine: boolean;
  /** The same export as the current sync file. */
  current: boolean;
}

export interface SyncAutoResult {
  outcome: "off" | "unchanged" | "exported" | "remotePending" | "locked" | "failed";
  message: string | null;
}

/** A provider library change proposed by the sync file (written directly, not through a draft). */
export interface SyncLibChange {
  /** Stable id of the change. */
  key: string;
  /** The library entry to update; null adds one. */
  id: string | null;
  name: string;
  baseUrl: string;
  api: ApiKind;
  /** Models to add. */
  models: string[];
  /** The sync file holds a key for it (the backend reads it). */
  keyFp: string | null;
}

/** An MCP library entry the sync file adds or replaces (written directly). */
export interface SyncMcpChange {
  /** Stable id of the change. */
  key: string;
  name: string;
  /** The entry as exported; opaque here (secrets by fingerprint, read in the backend). */
  server: unknown;
}

/** A skill-library skill the sync file adds or replaces (written directly). */
export interface SyncSkillChange {
  key: string;
  name: string;
  /** Fingerprint of all files, including for legacy snapshots (read in the backend). */
  sig: string;
}

export interface SyncSuggestion {
  /** The agent whose draft gets `ops`, or "library" for a `lib`, `mcp` or `skill` change. */
  agent: AgentId | "library";
  title: string;
  detail: string;
  ops: [string, Op][];
  lib: SyncLibChange | null;
  mcp: SyncMcpChange | null;
  skill: SyncSkillChange | null;
}

export interface DiffGroup {
  file: string;
  lines: { text: string; add: boolean }[];
}

export interface SessionRow {
  id: string;
  title: string;
  cwd: string;
  provider: string;
  model: string;
  kind: "user" | "automation" | "subagent" | "review" | "exec" | "agent";
  archived: boolean;
  updatedMs: number;
  size: number;
  rolloutPath: string;
  rolloutExists: boolean;
  hidden: string[];
}

export interface SessionList {
  sessions: SessionRow[];
  currentProvider: string;
  providers: [string, number][];
  /** Where sessions can be moved: "openai" plus every provider in config.toml. */
  targets: string[];
  codexRunning: boolean;
  writable: boolean;
  note: string | null;
  lastRepair: { stamp: string; target: string; count: number; undone: boolean } | null;
}

export interface HealthItem {
  key: string;
  title: string;
  status: "ok" | "warn" | "error" | "info";
  detail: string;
}

export interface CleanupPreview {
  tmpCount: number;
  tmpBytes: number;
  logsBytes: number;
  logsRows: number;
  logsOldRows: number;
  logsFreeBytes: number;
  walBytes: number;
  codexRunning: boolean;
}

/** A project folder opened in AgentPlus (per-project agent configs). */
export interface ProjectEntry {
  path: string;
  name: string;
  /** "opencode@<path>": the id to load / preview / apply its OpenCode config with. */
  agent: AgentId;
  lastOpened: string | null;
  exists: boolean;
  /** Its opencode.json(c), when it has one. */
  config: string | null;
  providers: number;
  git: boolean;
}

export const PROJECT_PREFIX = "opencode@";
/** Project configs load and apply like agents, under the id "opencode@<folder>". */
export const isProjectId = (id: string) => id.startsWith(PROJECT_PREFIX);

export interface ApplyResult {
  state: AgentState;
  files: string[];
  backupDir: string | null;
}

/** Steps of a restart, in the order they run ("port" and "patch" only with Codex UI injection). */
export type RestartStep = "stop" | "start" | "port" | "patch";
export type RestartStatus = "active" | "done" | "skip" | "warn";
/** Sent by the backend while a restart runs. `detail` is backend-rendered text. */
export type RestartProgress =
  | { kind: "plan"; steps: RestartStep[] }
  | { kind: "step"; step: RestartStep; status: RestartStatus; detail: string | null };

/** AgentPlus's diagnostic log (Settings → General). */
export interface LogInfo {
  enabled: boolean;
  /** Files older than this many days are removed. */
  days: number;
  files: number;
  bytes: number;
  dir: string;
}

/** A newer AgentPlus release on GitHub. `notes` is the release's Markdown text. */
export interface UpdateInfo {
  version: string;
  current: string;
  notes: string | null;
  date: string | null;
  /** The running version is older than the release's minimum: it must update to be used. */
  mandatory: boolean;
}

/** What an import link (agentplus:// or CC Switch's ccswitch://) asks to add. */
export interface ImportRequest {
  name: string;
  baseUrl: string;
  api: ApiKind;
  apiKey: string;
  /** Fingerprint of `apiKey` (as `Provider.keyFp`): finds a provider the user already has. */
  keyFp: string | null;
  models: string[];
  /** The agent the link was made for, when AgentPlus has it. */
  agent: AgentId | null;
  homepage: string | null;
  source: "agentplus" | "ccswitch";
}

/** A provider exported as an `agentplus://` import link. */
export interface ProviderExport {
  link: string;
  /** Whether the link carries the API key. */
  hasKey: boolean;
  /** Models in the link. */
  models: number;
}

/** What an MCP import link (`resource=mcp`) adds: servers for the add-MCP dialog. */
export interface McpLink {
  servers: McpInput[];
  /** The agents the link names. */
  agents: AgentId[];
  source: "agentplus" | "ccswitch";
}

/** An import link: a provider or MCP servers, or why it can't be imported. */
export interface ImportItem {
  request: ImportRequest | null;
  mcp: McpLink | null;
  error: string | null;
}

/** Whether ccswitch:// links open in AgentPlus (Windows only). */
export interface LinkHandler {
  supported: boolean;
  on: boolean;
  /** The program that opens them now, when it isn't AgentPlus. */
  other: string | null;
}

/** Sent by the backend while an update downloads and installs. */
export type UpdateProgress =
  | { kind: "download"; done: number; total: number | null }
  | { kind: "install" };

const real = {
  listAgents: () => invoke<AgentState[]>("list_agents"),
  getAgent: (agent: AgentId) => invoke<AgentState>("get_agent", { agent }),
  preview: (agent: AgentId, ops: Op[]) => invoke<DiffGroup[]>("preview", { agent, ops }),
  apply: (agent: AgentId, ops: Op[], environment: string) => invoke<ApplyResult>("apply", { agent, ops, environment }),
  testLatency: (url: string) => invoke<number>("test_latency", { url }),
  /** Restarts the agent, or starts it when it isn't running; resolves with a summary. */
  restart: (agent: AgentId, onProgress?: (p: RestartProgress) => void, plain?: boolean) => {
    const ch = new Channel<RestartProgress>();
    if (onProgress) ch.onmessage = onProgress;
    return invoke<string>("restart_agent", { agent, onProgress: ch, plain });
  },
  /** Stops the running restart at its next wait (it then rejects); an app already started keeps running. */
  cancelRestart: () => invoke<void>("cancel_restart"),
  /** Stops the web UI server the agent runs in the background (dsh web); resolves with a summary. */
  stopAgent: (agent: AgentId) => invoke<string>("stop_agent", { agent }),
  agentRunning: (agent: AgentId) => invoke<RunState>("agent_running", { agent }),
  openConfigDir: (agent: AgentId) => invoke<void>("open_config_dir", { agent }),
  /** Opens the agent's web UI in the browser; a note when the link can't sign the browser in. */
  openWebUi: (agent: AgentId) => invoke<string | null>("open_web_ui", { agent }),
  codexSessions: () => invoke<SessionList>("codex_sessions"),
  codexHealth: () => invoke<HealthItem[]>("codex_health"),
  codexCleanupPreview: (days: number) => invoke<CleanupPreview>("codex_cleanup_preview", { days }),
  codexCleanup: (tmp: boolean, logsDays: number | null, wal: boolean) => invoke<string>("codex_cleanup", { tmp, logsDays, wal }),
  codexRepair: (ids: string[], target: string) => invoke<string>("codex_repair", { ids, target }),
  codexUndoRepair: (stamp: string) => invoke<string>("codex_undo_repair", { stamp }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  fetchModels: (agent: AgentId, provider: string) => invoke<string[]>("fetch_models", { agent, provider }),
  fetchModelsUrl: (baseUrl: string, apiKey: string | null, api: ApiKind) => invoke<string[]>("fetch_models_url", { baseUrl, apiKey, api }),
  fetchModelsLib: (id: string) => invoke<string[]>("fetch_models_lib", { id }),
  gatewayModels: (routes: string[]) => invoke<string[]>("gateway_models", { routes }),
  /** Catalog data for these model ids (unknown ids are left out); `agent` may be an OpenCode project id. */
  guessModels: (agent: string, ids: string[]) => invoke<Record<string, ModelGuess>>("guess_models", { agent, ids }),
  /** The skills folders these agents read, with their skills. */
  skillsList: (agents: AgentId[]) => invoke<SkillsOverview>("skills_list", { agents }),
  /** Copies a skill folder into a skills folder (`replace`: overwrite another version, backed up). */
  skillsCopy: (from: string, to: string, replace: boolean) => invoke<SkillCopied>("skills_copy", { from, to, replace }),
  /** Imports skills (a folder, a .zip or a Git address) into the skill library. */
  skillsImport: (source: string, replace: string[]) => invoke<SkillImported[]>("skills_import", { source, replace }),
  /** Deletes a skill folder (backed up first). */
  skillsDelete: (dir: string) => invoke<void>("skills_delete", { dir }),
  skillsSetEnabled: (agent: AgentId, name: string, dir: string, on: boolean) => invoke<void>("skills_set_enabled", { agent, name, dir, on }),
  /** Global MCP servers of these agents, and the MCP library (secrets masked). */
  mcpList: (agents: AgentId[]) => invoke<McpOverview>("mcp_list", { agents }),
  mcpLibrarySave: (server: McpInput) => invoke<void>("mcp_library_save", { server }),
  mcpLibraryDelete: (name: string) => invoke<void>("mcp_library_delete", { name }),
  /** MCP servers in pasted text (a README snippet or any agent's config). */
  mcpParse: (text: string) => invoke<McpInput[]>("mcp_parse", { text }),
  /** Starts (stdio) or calls (HTTP / SSE) a server as `source` has it, and lists its tools. */
  mcpProbe: (source: McpSource, name: string) => invoke<McpProbe>("mcp_probe", { source, name }),
  listBackups: () => invoke<BackupEntry[]>("list_backups"),
  backupDetail: (id: string) => invoke<BackupDetail>("backup_detail", { id }),
  restoreBackup: (id: string) => invoke<string>("restore_backup", { id }),
  syncStatus: () => invoke<SyncStatus>("sync_status"),
  syncSetFolder: (path: string) => invoke<void>("sync_set_folder", { path }),
  syncExport: () => invoke<string>("sync_export"),
  /** Compares the sync file, or the sync record `snapshot`, with this device. */
  syncPreview: (snapshot?: string) => invoke<SyncSuggestion[]>("sync_preview", { snapshot: snapshot ?? null }),
  syncHistory: () => invoke<SyncHistoryEntry[]>("sync_history"),
  syncDeleteRecords: (ids: string[]) => invoke<string>("sync_delete_records", { ids }),
  syncSetOptions: (options: SyncOptions) => invoke<void>("sync_set_options", { options }),
  syncAuto: (trigger: "start") => invoke<SyncAutoResult>("sync_auto", { trigger }),
  /** null turns encryption off; `verify` only accepts a password that opens the current file. */
  syncSetPassword: (password: string | null, verify: boolean) => invoke<string>("sync_set_password", { password, verify }),
  syncGeneratePassword: () => invoke<string>("sync_generate_password"),
  /** Saves a generated key as a .txt file (save dialog); null when cancelled. */
  syncSaveKey: (key: string) => invoke<string | null>("sync_save_key", { key }),
  syncSetIncludeKeys: (on: boolean) => invoke<void>("sync_set_include_keys", { on }),
  syncAdoptLibrary: (changes: SyncLibChange[]) => invoke<string>("sync_adopt_library", { changes }),
  syncAdoptMcp: (changes: SyncMcpChange[]) => invoke<string>("sync_adopt_mcp", { changes }),
  syncAdoptSkills: (changes: SyncSkillChange[]) => invoke<string>("sync_adopt_skills", { changes }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  dismissFixedPrompt: () => invoke<void>("codex_dismiss_fixed_prompt"),
  listEnvs: () => invoke<EnvInfo[]>("list_envs"),
  setEnv: (id: string) => invoke<void>("set_env", { id }),
  libraryList: () => invoke<LibEntry[]>("library_list"),
  librarySave: (input: LibInput) => invoke<LibEntry>("library_save", { input }),
  libraryDelete: (id: string) => invoke<void>("library_delete", { id }),
  openDataDir: () => invoke<void>("open_data_dir"),
  logInfo: () => invoke<LogInfo>("log_info"),
  logSet: (enabled: boolean, days: number) => invoke<LogInfo>("log_set", { enabled, days }),
  logClear: () => invoke<LogInfo>("log_clear"),
  /** Writes the scrubbed log to one file (Downloads); resolves with its path. */
  logExport: () => invoke<string>("log_export"),
  openLogDir: () => invoke<void>("open_log_dir"),
  quitApp: () => invoke<void>("quit_app"),
  hideToTray: () => invoke<void>("hide_to_tray"),
  /** Whether the tray (macOS: menu bar) icon is the single-colour one. */
  trayMono: () => invoke<boolean>("tray_mono"),
  setTrayMono: (on: boolean) => invoke<boolean>("set_tray_mono", { on }),
  /** The theme the page shows, so the single-color tray icon is white on dark and black on light. */
  setTrayDark: (dark: boolean) => invoke<void>("set_tray_dark", { dark }),
  detectAgents: () => invoke<AgentDetect[]>("detect_agents"),
  testProvider: (agent: string, provider: string, model: string) => invoke<TestResult>("test_provider", { agent, provider, model }),
  /** `provider` is the model list's: a provider id, or `CATALOG` for Codex's shared catalog. */
  attributionTarget: (agent: string, provider: string, model: string) => invoke<AttributionTarget>("attribution_target", { agent, provider, model }),
  attributionSample: (agent: string, provider: string, model: string, prompt: string, fp: string, onLive?: (e: AttributionLive) => void) => {
    const ch = new Channel<AttributionLive>();
    if (onLive) ch.onmessage = onLive;
    return invoke<AttributionSample>("attribution_sample", { agent, provider, model, prompt, fp, onLive: ch });
  },
  /** Past results, newest first (entries as written by `attributionHistoryAdd`, plus `id` and `at`). */
  attributionHistory: () => invoke<unknown[]>("attribution_history"),
  attributionHistoryAdd: (entry: object) => invoke<unknown[]>("attribution_history_add", { entry }),
  /** Deletes these results, or all with null. */
  attributionHistoryDelete: (ids: string[] | null) => invoke<unknown[]>("attribution_history_delete", { ids }),
  /** The downloaded Dubias bank, or null before the first download. */
  attributionBankInfo: () => invoke<AttributionBankInfo | null>("attribution_bank_info"),
  /** The downloaded Dubias detector file. */
  attributionBankDetector: () => invoke<ArrayBuffer>("attribution_bank_detector"),
  /** Downloads Dubias's newest bank from GitHub; `updated` is false when the copy on disk already was it. */
  attributionBankDownload: (onProgress?: (p: AttributionBankProgress) => void) => {
    const ch = new Channel<AttributionBankProgress>();
    if (onProgress) ch.onmessage = onProgress;
    return invoke<{ info: AttributionBankInfo; updated: boolean }>("attribution_bank_download", { onProgress: ch });
  },
  /** The downloaded ModelTrace bank metadata, or null before any download. */
  attributionMtBankInfo: () => invoke<ModelTraceBankInfo | null>("attribution_mt_bank_info"),
  /** The downloaded ModelTrace `unified_bank.json` bytes. */
  attributionMtBankData: () => invoke<ArrayBuffer>("attribution_mt_bank_data"),
  /** Downloads ModelTrace's newest bank from GitHub. */
  attributionMtBankDownload: (onProgress?: (p: AttributionBankProgress) => void) => {
    const ch = new Channel<AttributionBankProgress>();
    if (onProgress) ch.onmessage = onProgress;
    return invoke<{ info: ModelTraceBankInfo; updated: boolean }>("attribution_mt_bank_download", { onProgress: ch });
  },
  /** Saved scheduled attribution tests, newest first. */
  attributionSchedules: () => invoke<unknown[]>("attribution_schedules"),
  attributionScheduleSave: (entry: object) => invoke<unknown[]>("attribution_schedule_save", { entry }),
  attributionScheduleDelete: (id: string) => invoke<unknown[]>("attribution_schedule_delete", { id }),
  officialStatus: () => invoke<OfficialFetch>("codex_official_status"),
  officialStart: () => invoke<OfficialFetch>("codex_official_start"),
  officialFinish: () => invoke<FetchedModel[]>("codex_official_finish"),
  /** With a ChatGPT sign-in: downloads the official list without restarting Codex. */
  officialAuto: () => invoke<FetchedModel[]>("codex_official_auto"),
  /** Codex's catalog from the model list built into the installed Codex. */
  codexBuiltinCatalog: () => invoke<FetchedModel[]>("codex_builtin_catalog"),
  /** Reads Codex's built-in list into a temporary file; the catalog is written by `codexBuiltinCommit`. */
  codexBuiltinPreview: () => invoke<FetchedModel[]>("codex_builtin_preview"),
  codexBuiltinCommit: () => invoke<FetchedModel[]>("codex_builtin_commit"),
  codexBuiltinDiscard: () => invoke<void>("codex_builtin_discard"),
  officialCancel: () => invoke<void>("codex_official_cancel"),
  wechatStatus: () => invoke<WechatStatus>("wechat_status"),
  wechatSetEnabled: (on: boolean) => invoke<WechatStatus>("wechat_set_enabled", { on }),
  /** Shows a sign-in QR code; poll `wechatStatus` for the result. */
  wechatLoginStart: () => invoke<WechatStatus>("wechat_login_start"),
  /** The number WeChat shows on the phone, when asked for. */
  wechatLoginVerify: (code: string) => invoke<void>("wechat_login_verify", { code }),
  wechatLoginCancel: () => invoke<void>("wechat_login_cancel"),
  /** Starts Codex for the running bridge (a message waiting for it is then sent). */
  wechatStartCodex: () => invoke<void>("wechat_start_codex"),
  wechatUnbind: () => invoke<WechatStatus>("wechat_unbind"),
  wechatSetDefaultCwd: (path: string | null) => invoke<WechatStatus>("wechat_set_default_cwd", { path }),
  wechatSetOptions: (options: WechatOptions) => invoke<WechatStatus>("wechat_set_options", { options }),
  /** Writes the kept WeChat activity to one text file; returns its path. */
  wechatLogExport: () => invoke<string>("wechat_log_export"),
  notifyStatus: () => invoke<NotifyStatus>("notify_status"),
  notifySetConfig: (config: NotifyConfig) => invoke<NotifyStatus>("notify_set_config", { config }),
  /** Sends a sample message through one channel, with the settings as typed. */
  notifyTest: (config: NotifyConfig, channel: NotifyChannel) => invoke<void>("notify_test", { config, channel }),
  notifyClearRecent: () => invoke<NotifyStatus>("notify_clear_recent"),
  /** Summarizes a sample reply with the summary settings as typed; returns the summary. */
  notifyTestSummary: (config: NotifyConfig) => invoke<string>("notify_test_summary", { config }),
  /** Token usage in [from, to) (Unix seconds), from agent logs and the gateway ledger; the logs
   *  are read again unless a scan at most `maxAge` seconds old exists. */
  usageReport: (from: number, to: number, bucket: "hour" | "day", maxAge = 0) => invoke<UsageReport>("usage_report", { from, to, bucket, maxAge }),
  usagePrices: () => invoke<UsagePrices>("usage_prices"),
  /** Sets a model's price; null goes back to the list price (or removes an added model). */
  usageSetPrice: (model: string, price: UsagePriceValue | null) => invoke<UsagePrices>("usage_set_price", { model, price }),
  /** Fetches prices from models.dev; returns how many models got one. */
  usageFetchPrices: () => invoke<number>("usage_fetch_prices"),
  gatewayStatus: () => invoke<GatewayStatus>("gateway_status"),
  gatewaySet: (enabled: boolean, port: number | null) => invoke<GatewayStatus>("gateway_set", { enabled, port }),
  gatewaySaveRoute: (route: GatewayRoute, oldId: string | null) => invoke<GatewayStatus>("gateway_save_route", { route, oldId }),
  gatewayDeleteRoute: (id: string) => invoke<GatewayStatus>("gateway_delete_route", { id }),
  gatewaySetBreaker: (breaker: GatewayBreaker) => invoke<GatewayStatus>("gateway_set_breaker", { breaker }),
  /** Time zone put in Codex's environment context; null stops rewriting it. */
  gatewaySetTimezone: (timezone: string | null) => invoke<GatewayStatus>("gateway_set_timezone", { timezone }),
  /** Un-pause one forward, or all with null. */
  gatewayResetBreaker: (id: string | null) => invoke<GatewayStatus>("gateway_reset_breaker", { id }),
  gatewayTest: (route: string, api: ApiKind, model: string) => invoke<TestResult>("gateway_test", { route, api, model }),
  setAgentDir: (agent: AgentId, path: string | null) => invoke<void>("set_agent_dir", { agent, path }),
  projectsList: () => invoke<ProjectEntry[]>("projects_list"),
  projectOpen: (path: string) => invoke<ProjectEntry>("project_open", { path }),
  projectForget: (path: string) => invoke<void>("project_forget", { path }),
  /** Native folder dialog; `purpose` sets its title. null when cancelled. */
  pickFolder: (start: string | null, purpose?: "sync" | "skill" | "wechat") => invoke<string | null>("pick_folder", { start, purpose: purpose ?? null }),
  /** Import links that came in since the last call (the backend keeps them until then). */
  takeImports: () => invoke<ImportItem[]>("take_imports"),
  parseImportLink: (link: string) => invoke<ImportItem>("parse_import_link", { link }),
  /** The clipboard's text, read by the backend: the webview would ask for permission first. */
  readClipboard: async () => (await invoke<string | null>("read_clipboard")) ?? navigator.clipboard.readText(),
  /** An applied provider (an agent's, or agent "library"'s) as an import link. */
  exportProvider: (agent: string, provider: string, withKey: boolean) => invoke<ProviderExport>("export_provider", { agent, provider, withKey }),
  /** Asks where to save an exported link; the message to show, or null when cancelled. */
  saveProviderExport: (name: string, link: string) => invoke<string | null>("save_provider_export", { name, link }),
  ccswitchLink: () => invoke<LinkHandler>("ccswitch_link_status"),
  setCcswitchLink: (on: boolean) => invoke<LinkHandler>("set_ccswitch_link", { on }),
  /** A newer release, or null when this is the latest. */
  updateCheck: () => invoke<UpdateInfo | null>("update_check"),
  /** Downloads, verifies and installs the update found by the last check; the app then restarts. */
  updateInstall: (onProgress: (p: UpdateProgress) => void) => {
    const ch = new Channel<UpdateProgress>();
    ch.onmessage = onProgress;
    return invoke<void>("update_install", { onProgress: ch });
  },
};

// Plain-browser demo (`bun run dev`, and the website's `bun run build:demo`): made-up data
// and the agent configs in src/demo/, so the UI runs without the Tauri backend. Never used
// inside the app, and left out of production builds (see `api` at the bottom).

/** Browser demo: a pause that stands in for real work. */
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
let demoCancel = false;
/** Browser demo: attribution samples sent so far. */
let demoAttrCalls = 0;
const DEMO_NOW = Date.now();
let demoAttrHistory: unknown[] = [
  {
    v: 2, id: "demo-h1", at: DEMO_NOW - 18 * 60_000, engine: "modeltrace",
    agent: "codex", provider: "relay", providerName: "Relay", model: "gpt-6-astra", candidate: "gpt-6-astra",
    api: "responses", url: "https://relay.example.com/v1/responses", forward: null, bank: "9dfc8ae9e6a162b5a7f27e088bf7db7e2ecca6ab",
    scheduleId: "demo-sch-1", scheduleName: "Codex Relay 巡检",
    requested: 3, requests: 3, requestsExact: true, valid: 3, cancelled: false,
    rows: [
      { index: 1, expectedCount: 318, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 4200, parsedNumbers: 318, minimumNumbers: 175 },
      { index: 2, expectedCount: 326, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 3900, parsedNumbers: 326, minimumNumbers: 180 },
      { index: 3, expectedCount: 312, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 4100, parsedNumbers: 312, minimumNumbers: 172 },
    ],
    scores: {
      own: { probability: 0.986, rank: 1 }, candidates: 23,
      top: [
        { model: "gpt-6-astra", displayName: "gpt-6-astra", probability: 0.986 },
        { model: "gpt-6.2-astra", displayName: "gpt-6.2-astra", probability: 0.009 },
        { model: "gpt-6-sol", displayName: "gpt-6-sol", probability: 0.002 },
      ],
      families: [{ family: "gpt", displayName: "GPT", probability: 0.997 }],
      unknown: 0.003,
      decision: { accepted: true, model: "gpt-6-astra", reason: null },
      verdict: "scored",
    },
  },
  {
    v: 2, id: "demo-h2", at: DEMO_NOW - 24 * 60_000, engine: "modeltrace",
    agent: "codex", provider: "openrouter", providerName: "OpenRouter", model: "gpt-6-sol", candidate: "gpt-6-sol",
    api: "responses", url: "https://openrouter.ai/api/v1/responses", forward: null, bank: "9dfc8ae9e6a162b5a7f27e088bf7db7e2ecca6ab",
    scheduleId: "demo-sch-1", scheduleName: "Codex Relay 巡检",
    requested: 3, requests: 3, requestsExact: true, valid: 3, cancelled: false,
    rows: [
      { index: 1, expectedCount: 320, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 3600, parsedNumbers: 320, minimumNumbers: 176 },
      { index: 2, expectedCount: 315, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 3800, parsedNumbers: 315, minimumNumbers: 174 },
      { index: 3, expectedCount: 330, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 3700, parsedNumbers: 330, minimumNumbers: 182 },
    ],
    scores: {
      own: { probability: 0.018, rank: 7 }, candidates: 23,
      top: [
        { model: "gpt-5.5", displayName: "gpt-5.5", probability: 0.942 },
        { model: "gpt-5.6-sol", displayName: "gpt-5.6-sol", probability: 0.031 },
        { model: "gpt-6-sol", displayName: "gpt-6-sol", probability: 0.018 },
      ],
      families: [{ family: "gpt", displayName: "GPT", probability: 0.994 }],
      unknown: 0.006,
      decision: { accepted: true, model: "gpt-5.5", reason: null },
      verdict: "scored",
    },
  },
  {
    v: 2, id: "demo-h3", at: DEMO_NOW - 45 * 60_000, engine: "modeltrace",
    agent: "codex", provider: "relay", providerName: "Relay", model: "gpt-6-sol", candidate: "gpt-6-sol",
    api: "responses", url: "https://relay.example.com/v1/responses", forward: null, bank: "9dfc8ae9e6a162b5a7f27e088bf7db7e2ecca6ab",
    requested: 3, requests: 3, requestsExact: true, valid: 3, cancelled: false,
    rows: [
      { index: 1, expectedCount: 310, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 4100, parsedNumbers: 310, minimumNumbers: 171 },
      { index: 2, expectedCount: 325, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 4300, parsedNumbers: 325, minimumNumbers: 179 },
      { index: 3, expectedCount: 319, status: "valid", kind: null, error: null, httpStatus: 200, requests: 1, ms: 4000, parsedNumbers: 319, minimumNumbers: 176 },
    ],
    scores: {
      own: { probability: 0.412, rank: 1 }, candidates: 23,
      top: [
        { model: "gpt-6-sol", displayName: "gpt-6-sol", probability: 0.412 },
        { model: "gpt-6.1-sol", displayName: "gpt-6.1-sol", probability: 0.368 },
        { model: "gpt-6.2-sol", displayName: "gpt-6.2-sol", probability: 0.140 },
      ],
      families: [{ family: "gpt", displayName: "GPT", probability: 0.960 }],
      unknown: 0.040,
      decision: { accepted: false, model: null, reason: "rivalTooClose" },
      verdict: "scored",
    },
  },
];
let demoAttrSchedules: unknown[] = [
  {
    v: 1, id: "demo-sch-1", name: "Codex Relay 巡检", enabled: true, model: "gpt-6-astra",
    targets: [
      { agent: "codex", provider: "relay", providerName: "Relay" },
      { agent: "codex", provider: "openrouter", providerName: "OpenRouter" },
    ],
    mode: "modeltrace", runs: 3, intervalMinutes: 60,
    createdAt: DEMO_NOW - 86_400_000, updatedAt: DEMO_NOW - 18 * 60_000,
    lastRunAt: DEMO_NOW - 18 * 60_000, nextRunAt: DEMO_NOW + 42 * 60_000,
    lastRun: {
      at: DEMO_NOW - 18 * 60_000, durationMs: 24_500,
      targets: [
        {
          agent: "codex", provider: "relay", providerName: "Relay", outcome: "complete",
          results: [{ engine: "modeltrace", outcome: "complete", kind: "match", ownProbability: 0.986, ownRank: 1, bestModel: "gpt-6-astra", bestProbability: 0.986, verdict: "scored", accepted: true, valid: 3, requested: 3 }],
        },
        {
          agent: "codex", provider: "openrouter", providerName: "OpenRouter", outcome: "complete",
          results: [{ engine: "modeltrace", outcome: "complete", kind: "mismatch", ownProbability: 0.018, ownRank: 7, bestModel: "gpt-5.5", bestProbability: 0.942, verdict: "scored", accepted: true, valid: 3, requested: 3 }],
        },
      ],
    },
  },
  {
    v: 1, id: "demo-sch-2", name: "Luna 监控", enabled: true, model: "gpt-6-luna",
    targets: [{ agent: "codex", provider: "relay", providerName: "Relay" }],
    mode: "modeltrace", runs: 3, intervalMinutes: 120,
    createdAt: DEMO_NOW - 3_600_000, updatedAt: DEMO_NOW - 3_600_000,
    lastRunAt: null, nextRunAt: DEMO_NOW + 95 * 60_000, lastRun: null,
  },
];

/** The demo agents, as running as the demo has started them. */
async function fixture(): Promise<AgentState[]> {
  return (await demoAgents()).map((a) => ({ ...a, running: demoRunning[a.id] ?? a.running }));
}

let demoEnv = "windows";
const demoSync: SyncStatus = { folder: null, fileExists: false, exportedAt: null, machine: null, fileEncrypted: false, hasPassword: false, passwordError: null, systemProtected: true, includeKeys: false, filePlainKeys: false,
  options: { onStart: true, onChange: false, keep: 10, content: { providers: true, library: true, mcp: true, skills: true } }, remotePending: false };
const demoHistory: SyncHistoryEntry[] = [
  { id: "20260927T021500.000Z_DEMO-PC.json", exportedAt: "2026-09-27T10:15:00+08:00", machine: "DEMO-PC", encrypted: true, mine: true, current: true },
  { id: "20260926T123000.000Z_LAPTOP.json", exportedAt: "2026-09-26T20:30:00+08:00", machine: "LAPTOP", encrypted: true, mine: false, current: false },
  { id: "20260925T010000.000Z_DEMO-PC.json", exportedAt: "2026-09-25T09:00:00+08:00", machine: "DEMO-PC", encrypted: false, mine: true, current: false },
];
const demoLog: LogInfo = { enabled: true, days: 7, files: 3, bytes: 184_320, dir: "~/.agentplus/logs" };
const demoLinks: LinkHandler = { supported: true, on: false, other: "CC Switch.exe" };
let demoTrayMono = false;
const demoOfficial: OfficialFetch = { active: false, startedAt: "15:20:01", backupDir: "C:\\Users\\me\\.agentplus\\backups\\20260923-152001\\codex", cacheReady: false, cacheModels: 0, cachePath: "~/.codex/models_cache.json", catalogPath: "~/.codex/models.json", chatgptLogin: true };
let demoOfficialAt = 0;

const DEMO_PRICES: UsagePrice[] = [
  { model: "claude-opus-5-5", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, origin: "builtin", hasDefault: false },
  { model: "claude-sonnet-5-5", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, origin: "builtin", hasDefault: false },
  { model: "gpt-5.1-codex", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0, origin: "builtin", hasDefault: false },
  { model: "gemini-2.5-pro", input: 1.25, output: 10, cacheRead: 0.31, cacheWrite: 0, origin: "modelsDev", hasDefault: false },
];
const demoPriceEdits: Record<string, UsagePriceValue | null> = {};
let demoModelsDevAt: number | null = null;

function demoPrices(): UsagePrices {
  const out = new Map(DEMO_PRICES.map((p) => [p.model, { ...p }]));
  for (const [model, v] of Object.entries(demoPriceEdits)) {
    const base = DEMO_PRICES.find((p) => p.model === model);
    if (v) out.set(model, { model, ...v, origin: "custom", hasDefault: !!base });
    else if (base) out.set(model, { ...base });
    else out.delete(model);
  }
  return { entries: [...out.values()].sort((a, b) => a.model.localeCompare(b.model)), modelsDevAt: demoModelsDevAt };
}

/** Made-up usage: a few agents and models, busier on weekdays and in the afternoon. */
function demoUsage(from: number, to: number, bucket: "hour" | "day"): UsageReport {
  const now = Math.floor(Date.now() / 1000);
  const start = Math.max(from, now - 120 * 86400);
  const step = bucket === "hour" ? 3600 : 86400;
  const kinds: [string, UsageSource, string, number][] = [
    ["claude", "official", "claude-opus-5-5", 1],
    ["claude", "gateway", "glm-5", 0.4],
    ["codex", "official", "gpt-5.1-codex", 0.8],
    ["codex", "thirdParty", "deepseek-v4", 0.3],
    ["gemini", "official", "gemini-2.5-pro", 0.15],
  ];
  const prices = demoPrices();
  const cells: UsageCell[] = [];
  const hourlyMap = new Map<string, UsageHourCell>();
  const prevMap = new Map<string, UsagePrevCell>();
  const paceMap = new Map<string, UsageMonthPaceCell>();
  const first = new Date(start * 1000);
  if (bucket === "day") first.setHours(0, 0, 0, 0);
  else first.setMinutes(0, 0, 0);
  const costOf = (model: string, input: number, output: number, cacheRead: number, cacheWrite: number) => {
    const p = prices.entries.find((x) => x.model === model);
    if (!p) return null;
    const write = p.cacheWrite || p.input;
    const inputCost = (input * p.input) / 1e6;
    const outputCost = (output * p.output) / 1e6;
    const cacheReadCost = (cacheRead * p.cacheRead) / 1e6;
    const cacheWriteCost = (cacheWrite * write) / 1e6;
    const cacheWriteExtra = (cacheWrite * Math.max(0, write - p.input)) / 1e6;
    const cacheSaved = (cacheRead * Math.max(0, p.input - p.cacheRead)) / 1e6 - cacheWriteExtra;
    return { cost: inputCost + outputCost + cacheReadCost + cacheWriteCost, inputCost, outputCost, cacheReadCost, cacheWriteCost, cacheWriteExtra, cacheSaved };
  };
  for (let t = Math.floor(first.getTime() / 1000), i = 0; t < Math.min(to, now); t += step, i++) {
    const d = new Date(t * 1000);
    const weekday = (d.getDay() + 6) % 7;
    const busy = (bucket === "hour" ? Math.max(0, Math.sin(((d.getHours() - 8) / 14) * Math.PI)) : d.getDay() % 6 ? 1 : 0.35) * (0.6 + 0.4 * Math.abs(Math.sin(i * 1.7)));
    for (const [agent, source, model, w] of kinds) {
      const requests = Math.round(busy * w * (bucket === "hour" ? 30 : 400));
      if (!requests) continue;
      const input = requests * 2400, output = requests * 900, cacheRead = requests * 42000, cacheWrite = source === "official" && agent === "claude" ? requests * 3000 : 0;
      const cb = costOf(model, input, output, cacheRead, cacheWrite);
      cells.push({
        t, agent, source, model, requests, input, output, cacheRead, cacheWrite,
        cost: cb?.cost ?? 0, inputCost: cb?.inputCost ?? 0, outputCost: cb?.outputCost ?? 0,
        cacheReadCost: cb?.cacheReadCost ?? 0, cacheWriteCost: cb?.cacheWriteCost ?? 0,
        cacheWriteExtra: cb?.cacheWriteExtra ?? 0, cacheSaved: cb?.cacheSaved ?? 0,
        unpriced: cb ? 0 : requests,
      });
      // Include hour 23 and Sunday to exercise heatmap edge cells too.
      const hours = bucket === "hour"
        ? [[d.getHours(), 1] as const]
        : [[10, 0.16], [11, 0.14], [14, 0.19], [15, 0.21], [16, 0.13], [21, 0.1], [23, 0.07]] as const;
      const totalTok = input + output + cacheRead + cacheWrite;
      for (const [hr, frac] of hours) {
        const hk = `${weekday}:${hr}:${agent}:${source}`;
        const h = hourlyMap.get(hk) ?? { weekday, hour: hr, agent, source, requests: 0, tokens: 0, cost: 0 };
        h.requests += Math.max(1, Math.round(requests * frac));
        h.tokens += Math.round(totalTok * frac);
        h.cost += (cb?.cost ?? 0) * frac;
        hourlyMap.set(hk, h);
      }
      if (from > 0) {
        const pk = `${agent}:${source}:${model}`;
        const pv = prevMap.get(pk) ?? { agent, source, model, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, cacheSaved: 0 };
        const scale = model === "claude-opus-5-5" ? 0.82 : model === "gpt-5.1-codex" ? 1.09 : 0.91;
        pv.requests += Math.round(requests * scale);
        pv.input += Math.round(input * scale);
        pv.output += Math.round(output * scale);
        pv.cacheRead += Math.round(cacheRead * scale);
        pv.cacheWrite += Math.round(cacheWrite * scale);
        pv.cost += (cb?.cost ?? 0) * scale;
        pv.cacheSaved += (cb?.cacheSaved ?? 0) * scale;
        prevMap.set(pk, pv);
      }
      const mk = `${agent}:${source}`;
      const mp = paceMap.get(mk) ?? { agent, source, mtdCost: 0, mtdTokens: 0, recent7dCost: 0, recent7dTokens: 0 };
      mp.mtdCost += (cb?.cost ?? 0) * 1.4;
      mp.mtdTokens += Math.round(totalTok * 1.4);
      mp.recent7dCost += cb?.cost ?? 0;
      mp.recent7dTokens += totalTok;
      paceMap.set(mk, mp);
    }
  }
  const sessions: UsageSessionGroup[] = [
    { agent: "claude", sourceMask: 1, count: 42 },
    { agent: "claude", sourceMask: 4, count: 14 },
    { agent: "codex", sourceMask: 1, count: 31 },
    { agent: "codex", sourceMask: 2, count: 9 },
    { agent: "gemini", sourceMask: 1, count: 6 },
  ];
  const topSessions: UsageTopSession[] = [
    { session: "sess-a7f2c910", title: l("Usage dashboard redesign & charts", "用量统计页改版与图表优化"), agent: "claude", sourceMask: 1, model: "claude-opus-5-5", requests: 184, tokens: 12_400_000, cost: 28.4, lastAt: now - 1800 },
    { session: "019d3e18-4b2a", title: l("Fix gateway failover breaker", "修复本地网关熔断与重试"), agent: "codex", sourceMask: 1, model: "gpt-5.1-codex", requests: 142, tokens: 8_920_000, cost: 16.9, lastAt: now - 7200 },
    { session: "sess-c41e88b1", title: l("Demo account & onboarding flow", "演示账户和演示流程"), agent: "claude", sourceMask: 1, model: "claude-opus-5-5", requests: 98, tokens: 6_300_000, cost: 14.2, lastAt: now - 25_000 },
    { session: "019d2a04-9c1f", title: l("Refactor MCP config sync", "重构 MCP 配置同步逻辑"), agent: "codex", sourceMask: 2, model: "deepseek-v4", requests: 121, tokens: 5_480_000, cost: 8.6, lastAt: now - 54_000 },
    { session: "sess-910b5e4d", title: l("Add custom date range picker", "自定义日期范围选择器"), agent: "claude", sourceMask: 4, model: "glm-5", requests: 87, tokens: 4_120_000, cost: 5.1, lastAt: now - 92_000 },
    { session: "chat-77d1f20c", title: l("Review dark theme contrast", "暗色模式对比度检查"), agent: "gemini", sourceMask: 1, model: "gemini-2.5-pro", requests: 44, tokens: 2_380_000, cost: 3.4, lastAt: now - 140_000 },
  ];
  const nowDate = new Date(now * 1000);
  const monthDaysTotal = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 0).getDate();
  const monthDaysElapsed = Math.max(1, nowDate.getDate() - 1 + nowDate.getHours() / 24);
  return {
    from, to, bucket, cells,
    hourly: [...hourlyMap.values()],
    sessions,
    topSessions,
    prev: [...prevMap.values()],
    hasPrevWindow: from > 0,
    prevShort: [],
    monthPace: [...paceMap.values()],
    monthDaysTotal,
    monthDaysElapsed,
    recent7dDays: 7,
    dedupedRequests: 312, dedupedTokens: 14_800_000, repeatedRequests: 41, ledgerSince: now - 20 * 86400, scannedAt: now,
    sources: [{ agent: "codex", files: 76, path: "~/.codex/sessions" }, { agent: "claude", files: 541, path: "~/.claude/projects" }, { agent: "gemini", files: 16, path: "~/.gemini/tmp" }],
    errors: [],
  };
}
const demoGateway: { enabled: boolean; port: number; routes: GatewayRoute[]; breaker: GatewayBreaker; timezone: string | null; cleared: string[] } = {
  enabled: false, port: 18650, routes: [], breaker: { enabled: true, threshold: 3, cooldownSecs: 60 }, timezone: null, cleared: [],
};
/** Demo: the second forward shows up paused by the breaker until it is reset. */
const demoBreaker = (r: GatewayRoute, i: number): GatewayBreakerView | null =>
  demoGateway.breaker.enabled && i === 1 && !demoGateway.cleared.includes(r.id)
    ? { state: "open", remainingSecs: 42, pausedSecs: 60, reason: l("HTTP 401 invalid or unauthorized key: invalid api key", "HTTP 401 密钥无效或未授权：invalid api key"), at: "15:41:52", fails: 0, trips: 1 }
    : null;
const demoGw = (): GatewayStatus => ({
  enabled: demoGateway.enabled, running: demoGateway.enabled, port: demoGateway.port, error: null,
  requests: demoGateway.enabled ? 12 : 0, failures: 1, active: 0,
  unifiedBase: `http://127.0.0.1:${demoGateway.port}/v1`,
  breaker: demoGateway.breaker,
  timezone: demoGateway.timezone,
  routes: demoGateway.routes.map((r, i) => {
    const e = demoLib.find((x) => x.id === r.library);
    return { ...r, models: e?.models ?? [], localBase: `http://127.0.0.1:${demoGateway.port}/${r.id}/v1`, upstreamName: e?.name ?? r.library, upstreamUrl: e?.baseUrl ?? null, upstreamMissing: false, breaker: demoBreaker(r, i) };
  }),
  log: demoGateway.enabled ? [
    { at: "15:42:10", route: "relay", method: "POST", path: "/relay/v1/responses", inbound: "responses", upstream: "chat", model: "glm-5", status: 200, ms: 3120, stream: true, converted: true, error: null, usage: [18230, 412], agent: "codex" },
    { at: "15:41:52", route: "relay", method: "POST", path: "/relay/v1/responses", inbound: "responses", upstream: "chat", model: "glm-5", status: 401, ms: 210, stream: true, converted: true, error: "invalid api key", usage: null, agent: "claude" },
  ] : [],
  now: Math.floor(Date.now() / 1000),
  series: demoGateway.enabled ? demoSeries() : [],
  keyFps: { codex: "fp-codex", claude: "fp-claude" },
  legacyFp: "fp-legacy",
  formerPorts: [],
});

/** Plausible traffic for the charts in browser demo mode (stable per minute). */
function demoSeries() {
  const now = Math.floor(Date.now() / 60000) * 60;
  const out = [];
  for (let k = 59; k >= 0; k--) {
    const t = now - k * 60;
    const r = (n: number) => { const x = Math.sin(t / 60 * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x); };
    if (r(1) < 0.18) continue;
    const requests = Math.round(2 + 6 * (1 + Math.sin(t / 900)) * r(2) + (k < 8 ? 6 : 0));
    const avg = 900 + 2600 * r(3);
    const failures = r(4) < 0.15 ? 1 + Math.floor(r(5) * 2) : 0;
    const inputTokens = Math.round(requests * (9000 + 14000 * r(7)));
    const outputTokens = Math.round(requests * (300 + 900 * r(8)));
    // Split between two agents, Codex taking the larger share.
    const share = 0.55 + 0.3 * r(10);
    const codexReq = Math.round(requests * share);
    const agents: Record<string, GatewayAgentUse> = {
      codex: { requests: codexReq, failures, inputTokens: Math.round(inputTokens * share), outputTokens: Math.round(outputTokens * share) },
    };
    if (requests > codexReq) {
      agents.claude = { requests: requests - codexReq, failures: 0, inputTokens: inputTokens - agents.codex.inputTokens, outputTokens: outputTokens - agents.codex.outputTokens };
    }
    out.push({
      t, requests, failures,
      msTotal: Math.round(avg * requests), msMax: Math.round(avg * (1.4 + r(6))),
      inputTokens, outputTokens,
      peakActive: 1 + Math.floor(r(9) * 3),
      agents,
    });
  }
  return out;
}

let demoProjects: ProjectEntry[] = [
  { path: "C:\\code\\shop", name: "shop", agent: "opencode@C:\\code\\shop" as AgentId, lastOpened: new Date(Date.now() - 3600e3).toISOString(), exists: true, config: "C:\\code\\shop\\opencode.json", providers: 1, git: true },
  { path: "C:\\code\\demo", name: "demo", agent: "opencode@C:\\code\\demo" as AgentId, lastOpened: new Date(Date.now() - 3 * 86400e3).toISOString(), exists: true, config: null, providers: 0, git: false },
];

/** Browser demo: a project is the OpenCode fixture with its custom providers inherited. */
const projectBase = (agent: string): DemoBase => (oc) => {
  const path = agent.slice(PROJECT_PREFIX.length);
  return {
    ...oc, id: agent as AgentId, name: path.split(/[\\/]/).pop() ?? path, version: null, running: false, restartable: false,
    configDir: path, files: [`${path}\\opencode.json`, "~/.local/share/opencode/auth.json"],
    providers: oc.providers.map((p) => (p.builtin ? p : { ...p, editable: false, apis: [...p.apis, l("Global", "全局")], models: p.models.filter((m) => m.visible).map((m) => ({ ...m, readonly: true, deletable: false })) })),
    notes: [l("The project config and the global one both apply; for the same key the project wins. API keys all go to ~/.local/share/opencode/auth.json, never into project files.", "项目配置和全局配置合并生效，同名的键以项目为准。API Key 统一存进 ~/.local/share/opencode/auth.json，不写进项目文件。")],
    settings: [
      { key: "model", group: l("Model", "模型"), label: l("Default model", "默认模型"), desc: l("provider/model; OpenCode selects it on start. Empty = inherit the global one (deepseek/deepseek-v4-pro)", "provider/model 格式，OpenCode 启动时默认选中它。留空＝继承全局（deepseek/deepseek-v4-pro）"), kind: "text", value: "", options: ["deepseek/deepseek-v4-pro"], hints: [] },
      { key: "enabled_providers", group: l("Providers", "供应商"), label: l("Only load these providers", "只加载这些供应商"), desc: l("None selected = no limit", "都不选＝不限制"), kind: "chips", value: [], options: oc.providers.map((p) => p.id), hints: [] },
      { key: "share", group: l("Behavior", "行为"), label: l("Session sharing", "会话分享"), desc: l("share: whether sessions can be shared as public links", "share：会话能否分享成公开链接"), kind: "select", value: "", options: ["", "manual", "auto", "disabled"], hints: [l("Inherit global (manual)", "继承全局（手动分享）"), l("Manual", "手动分享"), l("Automatic", "自动分享"), l("Disabled", "禁止分享")] },
      { key: "snapshot", group: l("Behavior", "行为"), label: l("Change snapshots", "改动快照"), desc: l("snapshot: record file changes so /undo can revert them", "snapshot：记录文件改动，支持 /undo 撤销"), kind: "select", value: "", options: ["", "true", "false"], hints: [l("Inherit global (on)", "继承全局（开）"), l("On", "开"), l("Off", "关")] },
      { key: "permission.bash", group: l("Permissions", "权限"), label: l("Run commands", "执行命令"), desc: l("permission.bash: running shell commands", "permission.bash：运行 shell 命令"), kind: "select", value: "ask", options: ["", "allow", "ask", "deny"], hints: [l("Inherit global (allow)", "继承全局（允许）"), l("Allow", "允许"), l("Ask every time", "每次询问"), l("Deny", "禁止")] },
      { key: "instructions", group: l("Instructions and files", "指令与文件"), label: l("Extra instruction files", "额外指令文件"), desc: l("instructions: one path or glob per line, merged with the global ones", "instructions：每行一个路径或 glob。和全局的合并"), kind: "list", value: ["CONTRIBUTING.md"], options: [], hints: [] },
    ],
  };
};

const demoWechat: WechatStatus = {
  enabled: true, bound: true, state: "running", error: null, botId: "a1b2c3@im.bot", userId: "o9x8y7@im.wechat", boundAt: 1791300000,
  defaultCwd: null, fallbackCwd: "C:\\Users\\me\\Documents\\AgentPlus", codexReady: true, login: null,
  sessions: [
    { no: 4, title: "Fix the updater", cwd: "C:\\Users\\me\\Documents\\AgentPlus\\updater", state: "running", queued: 1, current: true, model: "gpt-6.1-sol", effort: "xhigh", nextModel: "gpt-6-astra", nextEffort: null, mode: "auto" },
    { no: 2, title: "Blog post draft", cwd: "C:\\Users\\me\\Documents\\AgentPlus\\blog", state: "waiting", queued: 0, current: false, model: "gpt-6.1-sol", effort: "high", nextModel: null, nextEffort: null, mode: null },
  ],
  log: [],
  stats: { since: 1791429900000, lastIn: 1791429990000, lastOut: 1791430000000, received: 12, sent: 15, turnsDone: 6, turnsFailed: 1, approvals: 3, errors: 0,
    codexExe: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1002.7124.0_x64\\app\\resources\\codex.exe" },
  options: { relayProgress: false, notifyDesktop: true, defaultMode: "auto" },
};

/** The bridge's log, in the current language. */
const wechatLog = (): WechatStatus["log"] => [
  { at: 1791430000000, kind: "out", text: l("[#2 Blog post draft]\n⚠️ Wants to run: npm run build", "【#2 Blog post draft】\n⚠️ 要执行命令：npm run build") },
  { at: 1791429990000, kind: "in", text: l("Run the tests", "跑一下测试") },
  { at: 1791429900000, kind: "info", text: l("Connected to WeChat", "已连接微信") },
];
const wechat = (): WechatStatus => ({ ...demoWechat, log: demoWechat.bound ? wechatLog() : [] });

let notifyCleared = false;
const notifyRecent = (): NotifyStatus["recent"] => notifyCleared ? [] : [
  { atMs: Date.now() - 4 * 60_000, agent: "claude", project: "agentplus", title: l("Claude Code finished · agentplus", "Claude Code 已完成 · agentplus"), body: l("Took 6 min 12 s\nAll tests pass.", "用时 6 分 12 秒\n测试全部通过。"), sent: [{ channel: "bark", error: null }] },
  { atMs: Date.now() - 52 * 60_000, agent: "codex", project: "web", title: l("Codex finished · web", "Codex 已完成 · web"), body: l("Took 2 min 40 s", "用时 2 分 40 秒"), sent: [{ channel: "bark", error: l("Request failed: timed out", "请求失败：timed out") }] },
];
const notify = (): NotifyStatus => ({ ...demoNotify, recent: notifyRecent() });

const demoNotify: NotifyStatus = {
  config: {
    enabled: true, agents: ["codex", "claude", "opencode", "zcode"], channels: ["bark"], minSecs: 60, includeReply: true, summary: false, summaryAgent: "", summaryProvider: "", summaryModel: "",
    settings: { bark: { server: "", key: "Xk2demoKey", sound: "" }, ntfy: { server: "", topic: "", token: "" }, gotify: { server: "", token: "", priority: "" }, serverchan: { key: "" }, webhook: { url: "" } },
  },
  agents: [{ id: "codex", found: true }, { id: "claude", found: true }, { id: "opencode", found: false }, { id: "zcode", found: true }],
  recent: [],
  watching: true,
  sinceMs: Date.now() - 3 * 3600_000,
  lastMs: Date.now() - 4 * 60_000,
  hours: Array.from({ length: 40 }, (_, i) => {
    const t = Math.floor(Date.now() / 3600_000) * 3600 - i * 4 * 3600;
    const turns = (i * 7) % 5 + 1;
    return { t, turns, failed: i % 6 === 1 ? 1 : 0, agents: i % 3 ? { claude: turns } : { codex: turns - 1, zcode: 1 }, lastMs: t * 1000 + 1_800_000 };
  }).reverse(),
  nowMs: Date.now(),
};

const demo: typeof real = {
  listAgents: fixture,
  getAgent: async (agent) => (isProjectId(agent) ? demoAgent(agent, projectBase(agent)) : (await fixture()).find((a) => a.id === agent)!),
  preview: async (agent, ops) => demoPreview(agent, ops, isProjectId(agent) ? projectBase(agent) : undefined),
  apply: async (agent, ops) => {
    await sleep(300);
    const { state, files } = await demoWrite(agent, ops, isProjectId(agent) ? projectBase(agent) : undefined);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    return { state: { ...state, running: demoRunning[agent] ?? state.running }, files, backupDir: `~/.agentplus/backups/${stamp}/${agent}` };
  },
  testLatency: async () => 120 + Math.round(Math.random() * 300),
  restart: async (agent, onProgress, plain) => {
    const on = onProgress ?? (() => undefined);
    const inject = agent === "codex" && !plain;
    const steps: RestartStep[] = inject ? ["stop", "start", "port", "patch"] : ["stop", "start"];
    const running = (await fixture()).find((a) => a.id === agent)?.running ?? false;
    demoCancel = false;
    on({ kind: "plan", steps });
    for (const step of steps) {
      if (step === "stop" && !running) {
        on({ kind: "step", step, status: "skip", detail: null });
        continue;
      }
      on({ kind: "step", step, status: "active", detail: null });
      await sleep(700 + Math.random() * 900);
      if (demoCancel) throw new Error(l("(Demo) Cancelled", "（演示）已取消"));
      on({ kind: "step", step, status: "done", detail: null });
    }
    demoRunning[agent] = true;
    return running ? l("(Demo) Restarted", "（演示）已重启") : l("(Demo) Started", "（演示）已启动");
  },
  cancelRestart: async () => { demoCancel = true; },
  stopAgent: async (agent) => { demoRunning[agent] = false; return l("(Demo) Stopped", "（演示）已停止"); },
  agentRunning: async (agent) => {
    const running = (await fixture()).find((a) => a.id === agent)?.running ?? false;
    return { running, launch: running ? { byAgentplus: !!demoRunning[agent], debugPort: !!demoRunning[agent], uiInactive: agent === "codex" && !demoRunning[agent] } : null };
  },
  openConfigDir: async () => undefined,
  openWebUi: async () => null,
  codexSessions: async () => ({
    sessions: [
      { id: "demo-1", title: l("Fix the login page styles", "修复登录页样式"), cwd: "C:\\code\\demo", provider: "relay", model: "gpt-6-astra", kind: "user", archived: false, updatedMs: Date.now() - 3600e3, size: 2_400_000, rolloutPath: "", rolloutExists: true, hidden: [l("Belongs to \"relay\", now on \"openai\": may not show in the recent list and archive", "属于「relay」，当前是「openai」：最近列表和归档里可能看不到")] },
      { id: "demo-2", title: l("Hook up the payment callback", "接入支付回调"), cwd: "C:\\code\\shop", provider: "openai", model: "gpt-5.6-sol", kind: "user", archived: false, updatedMs: Date.now() - 86400e3, size: 640_000, rolloutPath: "", rolloutExists: true, hidden: [] },
      { id: "demo-3", title: l("Review: dependency upgrade", "审查：依赖升级"), cwd: "C:\\code\\shop", provider: "relay", model: "codex-auto-review", kind: "review", archived: false, updatedMs: Date.now() - 2 * 86400e3, size: 120_000, rolloutPath: "", rolloutExists: true, hidden: [l("Subagent / review / exec sessions stay out of the sidebar", "子代理 / 审查 / exec 会话不进侧边栏")] },
    ],
    currentProvider: "openai",
    providers: [["relay", 2], ["openai", 1]],
    targets: ["openai", "relay", "openrouter"],
    codexRunning: false,
    writable: true,
    note: null,
    lastRepair: null,
  }),
  codexHealth: async () => [
    { key: "schema", title: l("Database version", "数据库版本"), status: "ok", detail: l("state_5 v55, verified", "state_5 v55，已验证") },
    { key: "provider", title: l("Session providers", "会话供应商"), status: "warn", detail: l("188 on relay: after a switch they may not show in the recent list and archive", "relay 188 个，切换后在最近列表和归档里可能看不到") },
    { key: "tmp", title: l("Leftover temp files", "残留临时文件"), status: "warn", detail: l("4 files left by interrupted writes, 2.6 MB in all", "4 个中断写入留下的文件，共 2.6 MB") },
  ],
  codexCleanupPreview: async () => ({ tmpCount: 4, tmpBytes: 2_711_230, logsBytes: 141_946_880, logsRows: 59930, logsOldRows: 38757, logsFreeBytes: 32_911_360, walBytes: 9_109_512, codexRunning: false }),
  codexCleanup: async () => l("(Demo) Cleaned up", "（演示）已清理"),
  codexRepair: async () => l("(Demo) Repaired", "（演示）已修复"),
  codexUndoRepair: async () => l("(Demo) Undone", "（演示）已撤销"),
  revealPath: async () => undefined,
  fetchModels: async () => ["gpt-5.6-sol", "gpt-5.6-luna", "deepseek-v4-pro", "kimi-k3", "glm-5.3", "qwen3.8-max"],
  fetchModelsUrl: async () => ["deepseek-v4-pro", "kimi-k3", "glm-5.3"],
  fetchModelsLib: async () => ["glm-5", "glm-5.3", "kimi-k3"],
  notifyStatus: async () => notify(),
  notifySetConfig: async (config) => { demoNotify.config = config; demoNotify.watching = config.enabled && config.agents.length > 0 && config.channels.length > 0; return notify(); },
  notifyTest: async () => undefined,
  notifyClearRecent: async () => { notifyCleared = true; return notify(); },
  notifyTestSummary: async () => l("(Demo) Fixed the login cache bug; all 214 tests pass. The old cache switch in settings.json can go.", "（演示）修复了登录缓存问题，214 个测试全部通过；可删除 settings.json 里的旧缓存开关。"),
  wechatStatus: async () => wechat(),
  wechatSetEnabled: async (on) => { demoWechat.enabled = on; demoWechat.state = on ? "running" : "off"; return wechat(); },
  wechatLoginStart: async () => wechat(),
  wechatLoginVerify: async () => undefined,
  wechatLoginCancel: async () => undefined,
  wechatStartCodex: async () => { demoWechat.codexReady = true; },
  wechatUnbind: async () => { Object.assign(demoWechat, { bound: false, enabled: false, state: "off", botId: null, userId: null, sessions: [] }); return wechat(); },
  wechatSetDefaultCwd: async (path) => { demoWechat.defaultCwd = path; return wechat(); },
  wechatSetOptions: async (options) => { demoWechat.options = options; return wechat(); },
  wechatLogExport: async () => "C:\\Users\\me\\Downloads\\AgentPlus-wechat-demo.txt",
  gatewayModels: async () => ["glm-5", "glm-5.3", "kimi-k3"],
  guessModels: async (_agent, ids) =>
    Object.fromEntries(ids.filter((id) => /^(glm|kimi|deepseek|gpt|qwen)/i.test(id)).map((id) => [id, { context: 200000, extra: {}, matched: id.toLowerCase(), source: "builtin" as const }])),
  mcpList: async (agents) => ({ agents: agents.map((agent): AgentMcp => {
    const npx = (name: string, env: McpKv[] = []): McpServer => ({ name, transport: "stdio", command: "npx", args: ["-y", `@modelcontextprotocol/server-${name}`], cwd: null, url: null, env, headers: [], enabled: true, stashed: false, extra: {}, sig: `s-${name}` });
    const gh: McpServer = { name: "github", transport: "http", command: null, args: [], cwd: null, url: "https://api.githubcopilot.com/mcp/", env: [], headers: [{ key: "Authorization", value: "Bearer ••••9f2c", secret: true }], enabled: true, stashed: false, extra: {}, sig: "s-gh" };
    const servers: Record<string, McpServer[]> = {
      codex: [{ ...npx("filesystem"), extra: { startup_timeout_sec: 60 } }, { ...gh, headers: [], extra: { bearer_token_env_var: "GITHUB_TOKEN" }, sig: "s-gh2" }],
      claude: [npx("filesystem"), gh, { ...npx("memory"), enabled: false, stashed: true }],
      opencode: [{ ...npx("filesystem"), enabled: false, extra: { timeout: 10000 } }, { ...gh, transport: "remote" }],
      gemini: [{ ...npx("memory", [{ key: "MEMORY_FILE", value: "~/.gemini/memory.json", secret: false }]), sig: "s-memory2" }],
    };
    const supported = agent !== "pi";
    return { agent, supported, file: supported ? `~/.${agent}/config` : null, exists: agent in servers, servers: servers[agent] ?? [], error: null };
  }), library: [{ name: "memory", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"], cwd: null, url: null, env: [], headers: [], enabled: true, stashed: false, extra: {}, sig: "s-memory" }] }),
  skillsList: async (agents) => {
    const sk = (name: string, description: string, dir: string, sig = `s-${name}`, problem: string | null = null): SkillCopy => ({ id: name, name, description, dir: `${dir}/${name}`, files: 3, bytes: 12800, sig, problem });
    const roots: SkillRoot[] = [
      { path: "~/.codex/skills", kind: "own", exists: true, owner: "codex", readers: ["codex"], skills: [sk("frontend-design", "Distinctive, intentional visual design for new UI", "~/.codex/skills")] },
      { path: "~/.agents/skills", kind: "shared", exists: true, owner: null, readers: agents.filter((a) => a !== "claude"), skills: [sk("pdf", "Read, fill and merge PDF files", "~/.agents/skills"), sk("changelog", "", "~/.agents/skills", "s-c", l("(Demo) SKILL.md has no description", "（演示）SKILL.md 缺少 description"))] },
      { path: "~/.codex/skills/.system", kind: "builtin", exists: true, owner: null, readers: ["codex"], skills: [sk("skill-creator", "Create or update a skill", "~/.codex/skills/.system")] },
      { path: "~/.zcode/skills", kind: "own", exists: true, owner: "zcode", readers: ["zcode"], skills: [sk("frontend-design", "Frontend design (older copy)", "~/.zcode/skills", "s-old"), sk("shadcn", "Build UIs with shadcn/ui", "~/.zcode/skills")] },
    ];
    return { roots, agents: agents.map((agent) => ({ agent, supported: agent !== "pi", roots: roots.filter((r) => r.readers.includes(agent)).map((r) => r.path), disabled: agent === "zcode" ? ["frontend-design"] : [], switchable: true })) };
  },
  skillsCopy: async () => "added",
  skillsDelete: async () => undefined,
  skillsImport: async (_source, replace) => {
    await new Promise((r) => setTimeout(r, 700));
    return [
      { name: "pdf", description: "Read, fill and merge PDF files", result: "same" },
      { name: "xlsx", description: "Work with spreadsheets", result: "added" },
      { name: "docx", description: "Create and edit Word documents", result: replace.includes("docx") ? "replaced" : "exists" },
    ];
  },
  skillsSetEnabled: async () => undefined,
  mcpLibrarySave: async () => undefined,
  mcpLibraryDelete: async () => undefined,
  mcpProbe: async (_source, name) => {
    await new Promise((r) => setTimeout(r, 600));
    if (name === "github") throw new Error(l("(Demo) The server requires authorization (401 Unauthorized). Check the headers; servers that need an OAuth sign-in can't be tested here", "（演示）服务器要求授权（401 Unauthorized）。请检查请求头；需要 OAuth 登录的服务器无法在这里测试"));
    return { server: `${name} 1.0.0`, protocol: "2025-06-18", tools: [{ name: "read_file", description: "Read a file" }, { name: "write_file", description: "Write a file" }, { name: "list_directory", description: "" }], ms: 842 };
  },
  mcpParse: async (text) => {
    const v = JSON.parse(text) as { mcpServers?: Record<string, { command?: string; args?: string[]; url?: string }> };
    return Object.entries(v.mcpServers ?? {}).map(([name, d]): McpInput => ({ name, transport: d.url ? "http" : "stdio", command: d.command ?? null, args: d.args ?? [], cwd: null, url: d.url ?? null, env: [], headers: [], enabled: true }));
  },
  listBackups: async () => [
    { id: "20260923-140512/codex", stamp: "20260923-140512", agent: "codex", reason: l("Apply config", "应用配置"), files: [{ name: "config.toml", path: "C:\\Users\\me\\.codex\\config.toml", dir: false }], bytes: 10240, restorable: true, blocked: null, blockedMissing: false },
    { id: "20260923-131201/zcode", stamp: "20260923-131201", agent: "zcode", reason: l("Apply config", "应用配置"), files: [{ name: "provider_config.json", path: "C:\\Users\\me\\.zcode\\v2\\provider_config.json", dir: false }], bytes: 19329, restorable: true, blocked: null, blockedMissing: false },
  ],
  backupDetail: async (id) => ({
    id, dir: `~/.agentplus/backups/${id}`, time: "2026-09-23T14:05:12+08:00",
    files: [{
      name: id.endsWith("zcode") ? "provider_config.json" : "config.toml",
      path: id.endsWith("zcode") ? "C:\\Users\\me\\.zcode\\v2\\provider_config.json" : "C:\\Users\\me\\.codex\\config.toml",
      dir: false, backupBytes: 10240, currentBytes: 10388, currentModified: "2026-09-23 14:05:12", same: false, binary: false, added: 3, removed: 1, truncated: false,
      diff: [
        { kind: "…", text: l("12 unchanged lines", "12 行未变"), old: null, new: null },
        { kind: " ", text: "[model_providers.work]", old: 13, new: 13 },
        { kind: " ", text: "name = \"work\"", old: 14, new: 14 },
        { kind: "-", text: "base_url = \"https://api.example.com/v1\"", old: 15, new: null },
        { kind: "+", text: "base_url = \"http://127.0.0.1:18650/relay/v1\"", old: null, new: 15 },
        { kind: "+", text: "wire_api = \"responses\"", old: null, new: 16 },
        { kind: "+", text: "env_key = \"sk-a…9f2c\"", old: null, new: 17 },
        { kind: " ", text: "", old: 16, new: 18 },
        { kind: "…", text: l("40 unchanged lines", "40 行未变"), old: null, new: null },
      ],
    }],
  }),
  restoreBackup: async () => l("(Demo) Rolled back", "（演示）已回滚"),
  syncStatus: async () => ({ ...demoSync }),
  syncSetFolder: async (path) => { demoSync.folder = path; },
  syncHistory: async () => (demoSync.folder ? demoHistory.slice(0, demoSync.options.keep) : []),
  syncSetOptions: async (options) => { demoSync.options = options; },
  syncDeleteRecords: async (ids) => {
    for (const id of ids) demoHistory.splice(demoHistory.findIndex((h) => h.id === id), 1);
    return l(`(Demo) Deleted ${ids.length} sync record(s)`, `（演示）已删除 ${ids.length} 条同步记录`);
  },
  syncAuto: async () => ({ outcome: "off", message: null }),
  syncExport: async () => {
    const exportedAt = new Date().toISOString();
    Object.assign(demoSync, { fileExists: true, fileEncrypted: demoSync.hasPassword, filePlainKeys: !demoSync.hasPassword && demoSync.includeKeys, exportedAt, machine: "DEMO-PC" });
    for (const h of demoHistory) h.current = false;
    demoHistory.unshift({ id: `${exportedAt}.json`, exportedAt, machine: "DEMO-PC", encrypted: demoSync.hasPassword, mine: true, current: true });
    return l("(Demo) Exported", "（演示）已导出");
  },
  syncPreview: async () => {
    if (demoSync.fileEncrypted && !demoSync.hasPassword) throw new Error(l("(Demo) The sync file is encrypted: enter the sync password first", "（演示）同步文件已加密，请先填写同步密码"));
    return [
      { agent: "library", title: l("(Demo) Add \"Relay\" to the provider library", "（演示）供应商库添加「Relay」"), detail: l("https://relay.example.com/v1 · 3 models · with key", "https://relay.example.com/v1 · 3 个模型 · 含密钥"), ops: [], lib: { key: "lib:relay", id: null, name: "Relay", baseUrl: "https://relay.example.com/v1", api: "chat", models: ["glm-5.3"], keyFp: "0123456789" }, mcp: null, skill: null },
      { agent: "library", title: l("(Demo) Add \"github\" to the MCP library", "（演示）MCP 库添加「github」"), detail: "HTTP https://api.githubcopilot.com/mcp/", ops: [], lib: null, mcp: { key: "mcp:github", name: "github", server: {} }, skill: null },
      { agent: "library", title: l("(Demo) Add \"pdf\" to the skill library", "（演示）技能库添加「pdf」"), detail: l("Read, fill and merge PDF files · 4 files", "Read, fill and merge PDF files · 4 个文件"), ops: [], lib: null, mcp: null, skill: { key: "skill:pdf", name: "pdf", sig: "s-pdf" } },
    ];
  },
  syncSetPassword: async (password) => { Object.assign(demoSync, { hasPassword: password != null }); return l("(Demo) Saved", "（演示）已保存"); },
  syncSaveKey: async () => l("(Demo) Sync key saved to ~\\Documents\\AgentPlus-sync-key.txt", "（演示）同步密钥已保存到 ~\\Documents\\AgentPlus-sync-key.txt"),
  syncGeneratePassword: async () => "7K3M-QX9A-2PDV-H8WN-5TGE-R4CB-M1ZF-Y6JS",
  syncSetIncludeKeys: async (on) => { demoSync.includeKeys = on; },
  syncAdoptLibrary: async (changes) => l(`(Demo) Updated ${changes.length} item(s)`, `（演示）已更新 ${changes.length} 项`),
  syncAdoptMcp: async (changes) => l(`(Demo) Updated ${changes.length} item(s) in the MCP library`, `（演示）已更新 MCP 库里的 ${changes.length} 项`),
  syncAdoptSkills: async (changes) => l(`(Demo) Updated ${changes.length} skill(s) in the skill library`, `（演示）已更新技能库里的 ${changes.length} 个技能`),
  openPath: async () => undefined,
  openUrl: async (url) => { window.open(url, "_blank"); },
  dismissFixedPrompt: async () => undefined,
  listEnvs: async () => [
    { id: "windows", label: l("This PC · Windows", "本机 · Windows"), detail: "C:\\Users\\me", current: demoEnv === "windows" },
    { id: "wsl:Ubuntu", label: "WSL · Ubuntu", detail: l("Codex CLI config and sessions; the desktop apps stay on Windows", "Codex CLI 的配置与会话；桌面应用只在 Windows 上"), current: demoEnv === "wsl:Ubuntu" },
  ],
  setEnv: async (id) => { demoEnv = id; },
  libraryList: async () => demoLib,
  librarySave: async (input) => {
    const e: LibEntry = {
      id: input.id ?? input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + demoLib.length,
      name: input.name, baseUrl: input.baseUrl, api: input.api,
      hasKey: !!input.apiKey || !!input.adoptFrom || !!demoLib.find((x) => x.id === input.id)?.hasKey,
      keyHint: input.apiKey ? "••••" + input.apiKey.slice(-4) : "••••demo",
      keyFp: input.apiKey ? "fp-" + input.apiKey.slice(-6) : null,
      models: input.models ?? demoLib.find((x) => x.id === input.id)?.models ?? [],
    };
    setDemoLib([...demoLib.filter((x) => x.id !== e.id), e]);
    return e;
  },
  libraryDelete: async (id) => { setDemoLib(demoLib.filter((x) => x.id !== id)); },
  openDataDir: async () => undefined,
  takeImports: async () => [],
  parseImportLink: async (link) => {
    // Just enough of the backend's parser to try the dialog in the browser.
    const u = new URL(link.trim());
    const q = (k: string) => u.searchParams.get(k)?.trim() || null;
    const app = q("app");
    if (q("resource") === "mcp") {
      type Def = { command?: string; args?: string[]; url?: string; type?: McpTransport };
      const cfg = JSON.parse(atob(q("config") ?? "")) as { mcpServers: Record<string, Def> };
      const servers = Object.entries(cfg.mcpServers).map(([name, d]): McpInput => ({ name, transport: d.url ? d.type ?? "http" : "stdio", command: d.command ?? null, args: d.args ?? [], cwd: null, url: d.url ?? null, env: [], headers: [], enabled: true }));
      return { request: null, error: null, mcp: { servers, agents: (q("apps") ?? "").split(",").filter((a) => ["claude", "codex", "gemini", "opencode", "openclaw", "hermes"].includes(a)) as AgentId[], source: "ccswitch" } };
    }
    const endpoint = q("endpoint")?.split(",")[0].replace(/\/+$/, "");
    if (!/^(agentplus|ccswitch):$/i.test(u.protocol) || !endpoint) throw new Error(l("(Demo) This isn't an import link", "（演示）这不是导入链接"));
    const agent = (["claude", "codex", "gemini", "opencode", "openclaw", "hermes"].includes(app ?? "") ? app : null) as AgentId | null;
    const apiKey = q("apiKey") ?? "";
    const own = /^agentplus:$/i.test(u.protocol);
    return { mcp: null, error: null, request: {
      name: q("name") ?? new URL(endpoint).host, baseUrl: endpoint, apiKey, keyFp: apiKey ? "fp-" + apiKey.slice(-6) : null,
      api: (own ? (q("api") as ApiKind | null) : null) ?? (agent === "claude" ? "anthropic" : agent === "codex" ? "responses" : agent === "gemini" ? "gemini" : "chat"),
      models: [...new Set([...(own ? q("models")?.split(",") ?? [] : []), ...["model", "sonnetModel", "opusModel", "haikuModel"].map(q)].filter((m): m is string => !!m))],
      agent, homepage: q("homepage"), source: u.protocol.toLowerCase().startsWith("ccswitch") ? "ccswitch" : "agentplus",
    } };
  },
  readClipboard: () => navigator.clipboard.readText(),
  exportProvider: async (agent, provider, withKey) => {
    const e = demoLib.find((x) => x.id === provider);
    const p = agent === "library" ? undefined : (await demoAgent(agent as AgentId)).providers.find((x) => x.id === provider);
    const src = agent === "library" ? e && { ...e, app: null } : p && { ...p, models: p.models.filter((m) => m.visible).map((m) => m.id), app: agent };
    if (!src?.baseUrl) throw new Error(l("(Demo) Provider not found", "（演示）找不到供应商"));
    const q = new URLSearchParams({ resource: "provider", name: src.name, endpoint: src.baseUrl, api: src.api });
    if (src.app) q.set("app", src.app);
    if (withKey && src.hasKey) q.set("apiKey", "sk-demo");
    if (src.models.length) q.set("models", src.models.join(","));
    return { link: `agentplus://v1/import?${q}`, hasKey: withKey && src.hasKey, models: src.models.length };
  },
  saveProviderExport: async (name) => l(`(Demo) Provider exported to ~\\Documents\\AgentPlus-${name}.txt`, `（演示）供应商已导出到 ~\\Documents\\AgentPlus-${name}.txt`),
  ccswitchLink: async () => ({ ...demoLinks }),
  setCcswitchLink: async (on) => { Object.assign(demoLinks, { on, other: on ? null : "CC Switch.exe" }); return { ...demoLinks }; },
  logInfo: async () => ({ ...demoLog }),
  logSet: async (enabled, days) => { Object.assign(demoLog, { enabled, days }); return { ...demoLog }; },
  logClear: async () => { Object.assign(demoLog, { files: 0, bytes: 0 }); return { ...demoLog }; },
  logExport: async () => { await sleep(500); return "C:\\Users\\me\\Downloads\\AgentPlus-log-20260926-190512.txt"; },
  openLogDir: async () => undefined,
  quitApp: async () => undefined,
  hideToTray: async () => undefined,
  trayMono: async () => demoTrayMono,
  setTrayMono: async (on) => { demoTrayMono = on; return on; },
  setTrayDark: async () => undefined,
  detectAgents: async () => (await fixture()).map((a) => ({
    id: a.id, name: a.name, appFound: a.installed, version: a.version, running: a.running,
    defaultDir: a.configDir, customDir: null, configDir: a.configDir, configFound: true, enabled: a.installed, note: null,
  } as AgentDetect)).concat((["hermes", "gemini", "pi", "openclaw", "droid", "kilo", "codebuddy", "workbuddy", "workbuddy-ai", "qwen", "kimi", "dsh", "antigravity"] as AgentId[]).map((id, i) => ({
    id, name: id, appFound: i < 2, version: i < 2 ? "1.0.0" : null, running: false, defaultDir: `~/.${id}`, customDir: null,
    configDir: `~/.${id}`, configFound: i < 2, enabled: i < 2, note: null,
  })), [{
    id: "trae", name: "Trae", appFound: true, version: "3.5.78", running: false, defaultDir: "%APPDATA%\\Trae", customDir: null,
    configDir: "%APPDATA%\\Trae", configFound: true, enabled: false, manual: true,
    note: l("Trae keeps custom models in your cloud account, so AgentPlus can't write them. Add one by hand: Trae Settings → Models → Add model.", "Trae 的自定义模型登记在账号云端，AgentPlus 无法代为写入。手动添加：Trae 设置 → 模型 → 添加模型。"),
  }]),
  setAgentDir: async () => undefined,
  projectsList: async () => demoProjects,
  projectOpen: async (path) => {
    const p = path.trim().replace(/[\\/]+$/, "");
    const e: ProjectEntry = demoProjects.find((x) => x.path === p) ?? { path: p, name: p.split(/[\\/]/).pop() ?? p, agent: `${PROJECT_PREFIX}${p}` as AgentId, lastOpened: null, exists: true, config: null, providers: 0, git: false };
    const next = { ...e, lastOpened: new Date().toISOString() };
    demoProjects = [next, ...demoProjects.filter((x) => x.path !== p)];
    return next;
  },
  projectForget: async (path) => { demoProjects = demoProjects.filter((x) => x.path !== path); },
  pickFolder: async () => "C:\\code\\newapp",
  updateCheck: async () => {
    await sleep(800);
    return { version: "0.2.0", current: "0.1.0", notes: l("(Demo)\n- New: in-app updates\n- Assorted fixes", "（演示）\n- 新功能：应用内更新\n- 修复若干问题"), date: new Date().toISOString(), mandatory: false };
  },
  updateInstall: async (onProgress) => {
    const total = 9_400_000;
    for (let done = 0; done < total; done += 700_000) {
      onProgress({ kind: "download", done, total });
      await sleep(120);
    }
    onProgress({ kind: "install" });
    await sleep(1000);
    throw new Error(l("(Demo) Can't install from the browser preview", "（演示）浏览器预览里不能安装"));
  },
  officialStatus: async () => ({ ...demoOfficial, cacheReady: demoOfficial.active && Date.now() - demoOfficialAt > 4000, cacheModels: 9 }),
  officialStart: async () => { demoOfficial.active = true; demoOfficialAt = Date.now(); return { ...demoOfficial }; },
  officialFinish: async () => { demoOfficial.active = false; return ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5", "codex-auto-review"].map((slug, i) => ({ slug, name: slug.toUpperCase(), visible: i !== 5 })); },
  officialCancel: async () => { demoOfficial.active = false; },
  officialAuto: async () => { await sleep(900); return ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5", "codex-auto-review"].map((slug, i) => ({ slug, name: slug.toUpperCase(), visible: i !== 6 })); },
  codexBuiltinCatalog: async () => { await sleep(400); return ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5"].map((slug) => ({ slug, name: slug.toUpperCase(), visible: true })); },
  codexBuiltinPreview: async () => { await sleep(400); return ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5"].map((slug) => ({ slug, name: slug.toUpperCase(), visible: true })); },
  codexBuiltinCommit: async () => { await sleep(200); return ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.5"].map((slug) => ({ slug, name: slug.toUpperCase(), visible: true })); },
  codexBuiltinDiscard: async () => undefined,
  usageReport: async (from, to, bucket) => { await sleep(300); return demoUsage(from, to, bucket); },
  usagePrices: async () => demoPrices(),
  usageSetPrice: async (model, price) => {
    demoPriceEdits[model] = price;
    return demoPrices();
  },
  usageFetchPrices: async () => { await sleep(900); demoModelsDevAt = Math.floor(Date.now() / 1000); return 2841; },
  gatewayStatus: async () => demoGw(),
  gatewaySet: async (enabled, port) => { demoGateway.enabled = enabled; if (port) demoGateway.port = port; return demoGw(); },
  gatewaySaveRoute: async (route, oldId) => { demoGateway.routes = [...demoGateway.routes.filter((r) => r.id !== (oldId ?? route.id)), route]; return demoGw(); },
  gatewayDeleteRoute: async (id) => { demoGateway.routes = demoGateway.routes.filter((r) => r.id !== id); return demoGw(); },
  gatewaySetBreaker: async (b) => { demoGateway.breaker = b; return demoGw(); },
  gatewaySetTimezone: async (tz) => { demoGateway.timezone = tz?.trim() || null; return demoGw(); },
  gatewayResetBreaker: async (id) => { demoGateway.cleared.push(...(id === null ? demoGateway.routes.map((r) => r.id) : [id])); return demoGw(); },
  gatewayTest: async (route, apiKind, model) => {
    await sleep(600);
    return { ok: true, status: 200, ms: 980, model, url: `http://127.0.0.1:${demoGateway.port}/${route}/v1/${apiKind === "chat" ? "chat/completions" : apiKind === "anthropic" ? "messages" : "responses"}`, reply: "pong", error: null, usage: [12, 2] };
  },
  attributionTarget: async (agent, provider, model) => {
    await sleep(300);
    const shown = provider === "*" ? (await demo.getAgent(agent as AgentId)).currentProvider ?? "openai" : provider;
    return { agent, provider: shown, entry: null, model, api: "responses", url: "http://demo/v1/responses", hasKey: true, gateway: null, blocked: null, fp: "demo" };
  },
  // Answers drawn from the enrolled numbers of the candidate the model is compared as; every
  // third sample of a "luna" model fails, to show a partial result.
  attributionSample: async (_a, _p, model, prompt, _fp, onLive) => {
    onLive?.({ type: "request", n: 1 });
    await sleep(400);
    if (model.includes("luna") && ++demoAttrCalls % 3 === 2) {
      onLive?.({ type: "status", status: 504 });
      return { ok: false, text: null, kind: "http", error: "Gateway Timeout (HTTP 504)", status: 504, requests: 1, ms: 30_000, usage: null };
    }
    onLive?.({ type: "status", status: 200 });
    const { loadBank, matchCandidate } = await import("./attribution/bank");
    const bank = await loadBank();
    const id = matchCandidate(model, bank.models)?.candidate ?? bank.models[0].id;
    const counts = bank.models.find((m) => m.id === id)!.counts;
    const total = counts.reduce((a, b) => a + b, 0);
    const n = Number(/(\d+) 个 1 到 355/.exec(prompt)?.[1] ?? 300);
    const numbers = Array.from({ length: n }, () => {
      let pick = Math.random() * total, v = 0;
      while (pick >= counts[v]) pick -= counts[v++];
      return v + 1;
    });
    const text = numbers.join(", ");
    // Streamed in pieces, as a real answer arrives.
    for (let i = 0; i < text.length; i += 60) {
      onLive?.({ type: "text", text: text.slice(i, i + 60) });
      await sleep(25);
    }
    return { ok: true, text, kind: null, error: null, status: 200, requests: 1, ms: 8123, usage: [180, n * 2] };
  },
  attributionHistory: async () => demoAttrHistory,
  attributionHistoryAdd: async (entry) => {
    demoAttrHistory = [{ ...entry, id: String(Date.now()), at: Date.now() }, ...demoAttrHistory].slice(0, 200);
    return demoAttrHistory;
  },
  attributionHistoryDelete: async (ids) => {
    demoAttrHistory = ids ? demoAttrHistory.filter((e) => !ids.includes((e as { id: string }).id)) : [];
    return demoAttrHistory;
  },
  // The website demo has no backend to download with.
  attributionBankInfo: async () => null,
  attributionBankDetector: async () => new ArrayBuffer(0),
  attributionBankDownload: async () => { await sleep(600); throw new Error(l("Downloading a fingerprint bank needs the app", "下载指纹库需要在应用里进行")); },
  attributionMtBankInfo: async () => null,
  attributionMtBankData: async () => new ArrayBuffer(0),
  attributionMtBankDownload: async () => { await sleep(600); throw new Error(l("Downloading a fingerprint bank needs the app", "下载指纹库需要在应用里进行")); },
  attributionSchedules: async () => demoAttrSchedules,
  attributionScheduleSave: async (entry) => {
    const e = entry as { id?: string; createdAt?: number };
    const now = Date.now();
    const id = e.id && e.id.trim() ? e.id : `sch-${now.toString(16)}`;
    const next = { ...entry, id, createdAt: e.createdAt || now, updatedAt: now };
    const at = demoAttrSchedules.findIndex((x) => (x as { id: string }).id === id);
    demoAttrSchedules = at >= 0 ? demoAttrSchedules.map((x, i) => (i === at ? next : x)) : [next, ...demoAttrSchedules].slice(0, 50);
    return demoAttrSchedules;
  },
  attributionScheduleDelete: async (id) => {
    demoAttrSchedules = demoAttrSchedules.filter((x) => (x as { id: string }).id !== id);
    return demoAttrSchedules;
  },
  testProvider: async (_a, _p, model) => {
    await sleep(700);
    return model.includes("bad")
      ? { ok: false, status: 404, ms: 412, model, url: "http://demo/v1/responses", reply: null, error: l("Wrong address or API type, or no such model (HTTP 404): model not found", "地址或接口类型不对，或者没有这个模型（HTTP 404）：model not found"), usage: null }
      : { ok: true, status: 200, ms: 1234, model, url: "http://demo/v1/responses", reply: "pong", error: null, usage: [14, 3] };
  },
};

// Build-time constants: only dev and `--mode demo` builds keep the demo; the app's bundle drops it.
const DEMO = import.meta.env.DEV || import.meta.env.MODE === "demo";
export const api = inTauri || !DEMO ? real : demo;
