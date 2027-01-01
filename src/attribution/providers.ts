// Selectable provider targets for attribution tests: current agent's saved providers,
// shared provider library entries, and other agents' configured providers.
import type { AgentState, LibEntry, Provider } from "../api";
import { CATALOG, type Draft, keys } from "../draft";

export type ProviderGroup = "current" | "library" | "other";

export interface AttributionProviderOption {
  /** Unique key `${agent}:${provider}`. */
  key: string;
  agent: string;
  agentName: string;
  provider: string;
  name: string;
  api: string;
  baseUrl: string | null;
  models: string[];
  pending: boolean;
  /** The agent uses one provider at a time and can be switched to this one. */
  switchable: boolean;
  group: ProviderGroup;
}

export const providerKey = (agent: string, provider: string): string => `${agent}:${provider}`;

const switchable = (a: AgentState, p: Provider): boolean => a.mode === "single" && !a.readonly && p.compatible;

export interface BuildProviderOptionsInput {
  currentAgent: string;
  /** The provider that opened the dialog (`"*"` for Codex's shared catalog). */
  currentProvider: string;
  agents: AgentState[];
  library: LibEntry[];
  drafts: Record<string, Draft>;
  libraryLabel: string;
}

export interface BuiltProviderOptions {
  options: AttributionProviderOption[];
  initialKey: string;
}

/**
 * Builds the list of testable providers across the current agent, provider library, and
 * other agents, along with the initial selected key matching where the dialog was opened.
 */
export function buildProviderOptions(input: BuildProviderOptionsInput): BuiltProviderOptions {
  const { currentAgent, currentProvider, agents, library, drafts, libraryLabel } = input;
  const curState = agents.find((a) => a.id === currentAgent);
  const resolvedProvider =
    currentProvider === CATALOG && curState?.currentProvider
      ? curState.currentProvider
      : currentProvider;
  const initialKey = providerKey(currentAgent, resolvedProvider);

  const isPending = (agentId: string, pid: string, isCatalogOrigin: boolean): boolean => {
    const d = drafts[agentId];
    if (!d) return false;
    return !!(d[keys.upsertProvider(pid)] || d[keys.deleteProvider(pid)] || (isCatalogOrigin && d[keys.cur()]));
  };

  const options: AttributionProviderOption[] = [];
  const seen = new Set<string>();
  const push = (o: AttributionProviderOption) => {
    if (seen.has(o.key)) return;
    seen.add(o.key);
    options.push(o);
  };

  // 1. Current agent's saved providers.
  if (curState) {
    const d = drafts[curState.id] ?? {};
    for (const p of curState.providers) {
      if (d[keys.deleteProvider(p.id)]) continue;
      const key = providerKey(curState.id, p.id);
      // Skip built-in providers with no URL unless they are the initial provider.
      if (!p.baseUrl && key !== initialKey) continue;
      push({
        key,
        agent: curState.id,
        agentName: curState.name,
        provider: p.id,
        name: p.name,
        api: p.api ?? "",
        baseUrl: p.baseUrl,
        models: p.models.map((m) => m.id),
        pending: isPending(curState.id, p.id, currentProvider === CATALOG && p.id === resolvedProvider),
        switchable: switchable(curState, p),
        group: "current",
      });
    }
    // If opened from catalog (`*`) and no currentProvider existed in providers, keep `*` so the dialog resolves it.
    if (!seen.has(initialKey)) {
      push({
        key: initialKey,
        agent: curState.id,
        agentName: curState.name,
        provider: resolvedProvider,
        name: resolvedProvider === CATALOG ? curState.name : resolvedProvider,
        api: "",
        baseUrl: null,
        models: (curState.catalog ?? []).map((m) => m.id),
        pending: isPending(curState.id, resolvedProvider, currentProvider === CATALOG),
        switchable: false,
        group: "current",
      });
    }
  }

  // 2. Shared provider library entries (`agent = "library"`).
  for (const e of library) {
    push({
      key: providerKey("library", e.id),
      agent: "library",
      agentName: libraryLabel,
      provider: e.id,
      name: e.name,
      api: e.api,
      baseUrl: e.baseUrl,
      models: e.models,
      pending: false,
      switchable: false,
      group: "library",
    });
  }

  // 3. Other agents' configured providers with a base URL.
  for (const a of agents) {
    if (a.id === currentAgent) continue;
    const d = drafts[a.id] ?? {};
    for (const p of a.providers) {
      if (d[keys.deleteProvider(p.id)] || !p.baseUrl) continue;
      push({
        key: providerKey(a.id, p.id),
        agent: a.id,
        agentName: a.name,
        provider: p.id,
        name: p.name,
        api: p.api ?? "",
        baseUrl: p.baseUrl,
        models: p.models.map((m) => m.id),
        pending: isPending(a.id, p.id, false),
        switchable: switchable(a, p),
        group: "other",
      });
    }
  }

  // Ensure initialKey is present even if `agents` didn't contain `currentAgent` (e.g. library or project).
  if (!seen.has(initialKey)) {
    push({
      key: initialKey,
      agent: currentAgent,
      agentName: currentAgent === "library" ? libraryLabel : currentAgent,
      provider: resolvedProvider,
      name: resolvedProvider,
      api: "",
      baseUrl: null,
      models: [],
      pending: false,
      switchable: false,
      group: currentAgent === "library" ? "library" : "current",
    });
  }

  return { options, initialKey };
}

/** Collects deduplicated model suggestions from selected providers, catalog, and fingerprint banks. */
export function collectModelSuggestions(
  currentModel: string,
  selected: readonly AttributionProviderOption[],
  catalogModels: readonly string[],
  bankModels: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  add(currentModel);
  for (const p of selected) for (const m of p.models) add(m);
  for (const m of catalogModels) add(m);
  for (const m of bankModels) add(m);
  return out;
}
