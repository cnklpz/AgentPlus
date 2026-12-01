// The browser demo's stand-in for the backend's agent configs (`bun run dev` outside Tauri, and
// the website build, `bun run build:demo`). Agents start from `fixture.<lang>.json`, which the
// real adapters produced from hand-written data (src-tauri/src/demo_fixture.rs); writes are
// kept as a log of ops per agent and replayed over the fixture, so they survive a language
// switch and nothing is ever written anywhere.
import type { AgentId, AgentState, ApiKind, DiffGroup, LibEntry, Model, Op, PluginInfo, Provider, ProviderInput } from "../api";
import { getLang } from "../i18n";

/** Text in the UI language, like the backend's `l(en, zh)`. */
export const l = (en: string, zh: string) => (getLang() === "en" ? en : zh);

const FIXTURES = {
  en: () => import("./fixture.en.json"),
  zh: () => import("./fixture.zh.json"),
};

/** Plugins for the demo agents (a fresh home has none installed). */
const PLUGINS: Partial<Record<AgentId, PluginInfo[]>> = {
  codex: [
    { id: "browser@openai-bundled", name: "Browser", description: "Browse and test web pages in an in-app browser", version: "26.1128.2140", source: "openai-bundled", enabled: true, locked: null },
    { id: "documents@openai-primary-runtime", name: "Documents", description: "Create and edit Word documents", version: "1.4.0", source: "openai-primary-runtime", enabled: true, locked: null },
    { id: "latex@openai-bundled", name: "LaTeX", description: "Compile LaTeX to PDF", version: "26.1128.2140", source: "openai-bundled", enabled: false, locked: null },
  ],
  opencode: [
    { id: "opencode-mystatus", name: "opencode-mystatus", description: null, version: null, source: "npm", enabled: true, locked: null },
  ],
};

/** Provider library entries the demo starts with (keys are made up; fingerprints match the fixture's). */
export let demoLib: LibEntry[] = [
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", api: "chat", hasKey: true, keyHint: "••••a7c1", keyFp: "c826357c58", models: ["deepseek-v4-pro", "deepseek-v4-flash"] },
  { id: "kimi", name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", api: "chat", hasKey: true, keyHint: "••••55e0", keyFp: "2837e8ebe7", models: ["kimi-k3", "kimi-k3-turbo"] },
  { id: "glm", name: "GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "chat", hasKey: true, keyHint: "••••3e17", keyFp: "1ff67d5ecf", models: ["glm-5.3", "glm-5-air"] },
  { id: "relay", name: "Relay", baseUrl: "https://relay.example.com/v1", api: "responses", hasKey: true, keyHint: "••••91c2", keyFp: "bf1cb6683a", models: ["gpt-6-sol", "claude-sonnet-5-5"] },
];
export const setDemoLib = (lib: LibEntry[]) => { demoLib = lib; };

/** Ops written so far, per agent, in order. */
const written: Record<string, Op[]> = {};
/** Agents started from the demo count as running. */
export const demoRunning: Record<string, boolean> = {};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

async function fixture(): Promise<AgentState[]> {
  const raw = (await FIXTURES[getLang()]()).default as unknown as AgentState[];
  return clone(raw).map((a) => ({ ...a, plugins: a.plugins ?? PLUGINS[a.id] ?? null }));
}

/** Every demo agent, with what has been written to it. */
export async function demoAgents(): Promise<AgentState[]> {
  const list = await fixture();
  // Copies between agents read the source as the fixture has it: good enough for a demo.
  return list.map((a) => replay(a, written[a.id] ?? [], list));
}

/** Builds an agent the fixture doesn't have (an OpenCode project) from the fixture's OpenCode. */
export type DemoBase = (opencode: AgentState) => AgentState;

/** One agent, and the others (the sources of copies). */
async function load(agent: AgentId, base?: DemoBase): Promise<[AgentState, AgentState[]]> {
  const list = await fixture();
  const a = list.find((x) => x.id === agent) ?? base?.(list.find((x) => x.id === "opencode")!);
  if (!a) throw new Error(l(`Unknown agent: ${agent}`, `未知 Agent ${agent}`));
  return [replay(a, written[agent] ?? [], list), list];
}

export async function demoAgent(agent: AgentId, base?: DemoBase): Promise<AgentState> {
  return (await load(agent, base))[0];
}

/** Records the ops as written; returns the new state and the files they touch. */
export async function demoWrite(agent: AgentId, ops: Op[], base?: DemoBase): Promise<{ state: AgentState; files: string[] }> {
  const [before, others] = await load(agent, base);
  const files = [...new Set(diffFor(before, ops, others).map((g) => g.file).filter((f) => f.startsWith("~") || /^[A-Z]:\\/.test(f)))];
  written[agent] = [...(written[agent] ?? []), ...ops];
  return { state: await demoAgent(agent, base), files };
}

/** What `ops` would change, grouped by file, in the backend's diff style. */
export async function demoPreview(agent: AgentId, ops: Op[], base?: DemoBase): Promise<DiffGroup[]> {
  const [a, others] = await load(agent, base);
  return diffFor(a, ops, others);
}

// ---------- applying ops ----------

const API_LABEL: Record<ApiKind, string> = { responses: "Responses", chat: "Chat", anthropic: "Anthropic", gemini: "Gemini" };

export function slug(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "provider";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

const hostOf = (url: string) => url.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
const maskKey = (k: string) => (k.length < 8 ? "••••" : `••••${k.slice(-4)}`);
const model = (id: string): Model => ({ id, visible: true, readonly: false, tags: [], ctx: null, name: null, context: null, deletable: true, extra: {} });

/** Where a provider came from when an op copies it: another agent's, or a library entry. */
type Source = { name: string; baseUrl: string; api: ApiKind; models: string[]; keyHint: string | null; keyFp: string | null };

function source(fromAgent: string, provider: string, others: AgentState[]): Source | null {
  if (fromAgent === "library") {
    const e = demoLib.find((x) => x.id === provider);
    return e ? { name: e.name, baseUrl: e.baseUrl, api: e.api, models: e.models, keyHint: e.keyHint, keyFp: e.keyFp } : null;
  }
  const p = others.find((a) => a.id === fromAgent)?.providers.find((x) => x.id === provider);
  return p?.baseUrl ? { name: p.name, baseUrl: p.baseUrl, api: p.api, models: p.models.map((m) => m.id), keyHint: p.keyHint, keyFp: p.keyFp } : null;
}

/** A provider written from an input (new, or replacing one with the same id). */
function providerFrom(a: AgentState, input: ProviderInput, id: string, keyHint: string | null, keyFp: string | null): Provider {
  const old = a.providers.find((p) => p.id === id);
  const models = input.models.length ? input.models.map((m) => old?.models.find((x) => x.id === m) ?? model(m)) : old?.models ?? [];
  const baseUrl = input.baseUrl.trim();
  // An edit keeps the rows the backend wrote, with the new address and key in them.
  const details = old
    ? old.details.map((d) => ({ ...d, v: old.baseUrl ? d.v.split(old.baseUrl).join(baseUrl) : d.v })).map((d) => (keyHint && old.keyHint ? { ...d, v: d.v.split(old.keyHint).join(keyHint) } : d))
    : [{ k: l("Base URL", "地址"), v: baseUrl, mono: true }, { k: l("API key", "密钥"), v: keyHint ?? "-", mono: false }];
  return {
    id, name: input.name.trim(), baseUrl, probeUrl: old?.probeUrl ?? null, host: hostOf(baseUrl),
    apis: old && old.api === input.api ? old.apis : [API_LABEL[input.api]], builtin: false, enabled: old?.enabled ?? true,
    compatible: old?.compatible ?? true, reason: old?.reason ?? null, models, details,
    editable: true, api: input.api, hasKey: !!keyHint || !!old?.hasKey, keyFp: keyFp ?? old?.keyFp ?? null, keyHint: keyHint ?? old?.keyHint ?? null,
    officialAuth: input.officialAuth ?? old?.officialAuth ?? false,
  };
}

/** `ops` applied to a copy of `a`. Values shown in `current` follow the current provider. */
export function replay(a: AgentState, ops: Op[], others: AgentState[] = []): AgentState {
  const s = clone(a);
  const prov = (id: string) => s.providers.find((p) => p.id === id);
  const upsert = (p: Provider) => {
    const i = s.providers.findIndex((x) => x.id === p.id);
    if (i < 0) s.providers.push(p);
    else s.providers[i] = p;
  };
  const modelsOf = (pid: string): Model[] | undefined => prov(pid)?.models ?? (s.catalog ?? undefined);
  for (const op of ops) {
    switch (op.op) {
      case "set_current_provider": {
        const from = s.currentProvider ? prov(s.currentProvider) : undefined;
        const to = prov(op.provider);
        if (!to) break;
        s.current = s.current.map((kv) => ({ ...kv, v: swapValue(kv.v, from, to) }));
        s.currentProvider = to.id;
        break;
      }
      case "set_provider_enabled": {
        const p = prov(op.provider);
        if (p) p.enabled = op.enabled;
        break;
      }
      case "set_model_visible": {
        const m = modelsOf(op.provider)?.find((x) => x.id === op.model);
        if (m) m.visible = op.visible;
        break;
      }
      case "set_setting": {
        const st = s.settings.find((x) => x.key === op.key);
        if (st) st.value = op.value;
        for (const k of st?.excludes ?? []) {
          const other = s.settings.find((x) => x.key === k);
          if (other && op.value === true) other.value = false;
        }
        break;
      }
      case "upsert_provider": {
        const p = op.provider;
        const id = p.id ?? slug(p.name, s.providers.map((x) => x.id));
        const lib = p.keyFromLibrary ? demoLib.find((e) => e.id === p.keyFromLibrary) : undefined;
        upsert(providerFrom(s, p, id, p.apiKey ? maskKey(p.apiKey) : lib?.keyHint ?? null, p.apiKey ? null : lib?.keyFp ?? null));
        break;
      }
      case "import_provider": {
        const src = source(op.fromAgent, op.provider, others);
        if (!src) break;
        const name = op.name ?? src.name;
        const input: ProviderInput = { id: null, name, baseUrl: src.baseUrl, api: op.api ?? src.api, apiKey: null, models: src.models };
        upsert(providerFrom(s, input, slug(name, s.providers.map((x) => x.id)), src.keyHint, src.keyFp));
        break;
      }
      case "delete_provider":
        s.providers = s.providers.filter((p) => p.id !== op.provider);
        if (s.currentProvider === op.provider) s.currentProvider = s.providers[0]?.id ?? null;
        break;
      case "upsert_model": {
        const list = modelsOf(op.provider);
        if (!list) break;
        const m = list.find((x) => x.id === op.model.id);
        const next: Model = { ...(m ?? model(op.model.id)), name: op.model.name, context: op.model.context, ctx: op.model.context ? ctxLabel(op.model.context) : null };
        if (m) list[list.indexOf(m)] = next;
        else list.push(next);
        break;
      }
      case "delete_model": {
        const p = prov(op.provider);
        if (p) p.models = p.models.filter((m) => m.id !== op.model);
        else if (s.catalog) s.catalog = s.catalog.filter((m) => m.id !== op.model);
        break;
      }
      case "set_provider_models": {
        const p = prov(op.provider);
        if (p) p.models = op.models.map((id) => p.models.find((m) => m.id === id) ?? { ...model(id), readonly: true, deletable: false });
        break;
      }
      case "set_plugin_enabled": {
        const pl = s.plugins?.find((x) => x.id === op.plugin);
        if (pl) pl.enabled = op.enabled;
        break;
      }
      default:
        break;
    }
  }
  return s;
}

/** A `current` value naming the old provider (id, name or address) names the new one instead. */
function swapValue(v: string, from: Provider | undefined, to: Provider): string {
  if (!from) return v;
  const pairs: [string | null, string | null][] = [[from.baseUrl, to.baseUrl], [from.name, to.name], [`"${from.id}"`, `"${to.id}"`], [from.id, to.id]];
  for (const [a, b] of pairs) if (a && b && v.includes(a)) return v.split(a).join(b);
  return v;
}

const ctxLabel = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`);

// ---------- previews ----------

/** What a provider write can change. */
const sameProvider = (a: Provider, b: Provider) =>
  a.name === b.name && a.baseUrl === b.baseUrl && a.api === b.api && a.keyHint === b.keyHint && a.officialAuth === b.officialAuth &&
  a.models.map((m) => m.id).join(" ") === b.models.map((m) => m.id).join(" ");

/** The config file, key file and the way each agent names a provider's keys. */
interface Layout {
  cfg: string;
  keys: string;
  section: (id: string) => string;
  current: (from: string | null, to: string) => string;
}

function layout(a: AgentState): Layout {
  const cfg = a.files[0] ?? `${a.configDir}/config`;
  switch (a.id) {
    case "codex":
      return { cfg, keys: "~/.codex/.env", section: (id) => `[model_providers.${id}]`, current: (f, t) => `model_provider = "${f ?? ""}" → "${t}"` };
    case "claude":
      return { cfg, keys: cfg, section: (id) => l(`profile "${id}"`, `档案「${id}」`), current: (_f, t) => `env.ANTHROPIC_BASE_URL → ${t}` };
    case "opencode":
      return { cfg, keys: "~/.local/share/opencode/auth.json", section: (id) => `provider.${id}`, current: (_f, t) => `model = "${t}/…"` };
    default:
      return { cfg, keys: a.files[1] ?? cfg, section: (id) => `modelProviders.${id}`, current: (_f, t) => `model.provider = "${t}"` };
  }
}

const fmt = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : String(v));

export function diffFor(a: AgentState, ops: Op[], others: AgentState[] = []): DiffGroup[] {
  const out: DiffGroup[] = [];
  const push = (file: string, text: string, add: boolean) => {
    let g = out.find((x) => x.file === file);
    if (!g) out.push((g = { file, lines: [] }));
    g.lines.push({ text, add });
  };
  const L = layout(a);
  let s = a;
  for (const op of ops) {
    const name = (id: string) => s.providers.find((p) => p.id === id)?.name ?? id;
    switch (op.op) {
      case "set_current_provider":
        push(L.cfg, L.current(s.currentProvider, a.id === "claude" ? s.providers.find((p) => p.id === op.provider)?.baseUrl ?? l("official sign-in", "官方登录") : op.provider), true);
        break;
      case "set_provider_enabled":
        push(L.cfg, l(`${L.section(op.provider)} ${op.enabled ? "enabled" : "disabled"}`, `${L.section(op.provider)} ${op.enabled ? "启用" : "停用"}`), op.enabled);
        break;
      case "set_model_visible":
        push(a.catalogFile ?? L.cfg, l(`${op.model}  ${op.visible ? "shown" : "hidden"}`, `${op.model}  ${op.visible ? "显示" : "隐藏"}`), op.visible);
        break;
      case "set_setting": {
        const st = s.settings.find((x) => x.key === op.key);
        push(st?.group === "AgentPlus" ? l("AgentPlus · settings", "AgentPlus · 设置") : L.cfg, `${op.key} = ${st ? `${fmt(st.value)} → ` : ""}${fmt(op.value)}`, true);
        break;
      }
      case "upsert_provider":
      case "import_provider": {
        const after = replay(s, [op], others);
        const p = after.providers.find((x) => !s.providers.some((o) => o.id === x.id && sameProvider(o, x)));
        if (!p) break;
        const isNew = !s.providers.some((o) => o.id === p.id);
        const sec = L.section(p.id);
        if (isNew) push(L.cfg, `+ ${sec} name = "${p.name}", base_url = "${p.baseUrl}"`, true);
        else push(L.cfg, `${sec} base_url = "${p.baseUrl}"`, true);
        if (a.id === "codex") push(L.cfg, `${sec} wire_api = "${p.api}"`, true);
        if (p.models.length && a.id !== "codex") push(L.cfg, l(`${sec} models: ${p.models.map((m) => m.id).join(", ")}`, `${sec} 模型：${p.models.map((m) => m.id).join("、")}`), true);
        if (p.keyHint) push(L.keys, `${p.id.toUpperCase().replace(/-/g, "_")}_API_KEY = ${p.keyHint}`, true);
        break;
      }
      case "delete_provider":
        push(L.cfg, `- ${L.section(op.provider)} (${name(op.provider)})`, false);
        break;
      case "upsert_model":
        push(a.catalogFile ?? L.cfg, `+ ${op.model.id}${op.model.context ? `  context = ${op.model.context}` : ""}`, true);
        break;
      case "delete_model":
        push(a.catalogFile ?? L.cfg, `- ${op.model}`, false);
        break;
      case "set_provider_models":
        push(l("AgentPlus · per-provider model lists", "AgentPlus · 各供应商的模型列表"), l(`"${op.provider}" model list: ${op.models.length}`, `「${op.provider}」的模型列表：${op.models.length} 个`), true);
        break;
      case "set_model_roles":
        for (const [role, m] of Object.entries(op.roles)) push(L.cfg, `${L.section(op.provider)} ${role} = "${m}"`, true);
        break;
      case "set_plugin_enabled":
        push(L.cfg, `plugins.${op.plugin} = ${op.enabled}`, op.enabled);
        break;
      case "upsert_mcp":
        push(L.cfg, `+ mcp.${op.server.name}`, true);
        break;
      case "delete_mcp":
        push(L.cfg, `- mcp.${op.name}`, false);
        break;
      case "set_mcp_enabled":
        push(L.cfg, `mcp.${op.name}.enabled = ${op.enabled}`, op.enabled);
        break;
    }
    s = replay(s, [op], others);
  }
  return out;
}
