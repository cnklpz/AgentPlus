import { describe, expect, it } from "vitest";
import type { AgentState, ApiKind, LibEntry } from "../api";
import { buildProviderOptions, collectModelSuggestions } from "./providers";
import {
  MAX_INTERVAL_MIN,
  MIN_INTERVAL_MIN,
  SCHEDULE_VERSION,
  clampInterval,
  computeNextRun,
  parseSchedules,
  startupNextRun,
} from "./schedule";

describe("schedule helpers", () => {
  it("clamps intervals and computes startup nextRunAt without immediate storms", () => {
    expect(clampInterval(1)).toBe(MIN_INTERVAL_MIN);
    expect(clampInterval(999_999)).toBe(MAX_INTERVAL_MIN);
    expect(clampInterval(Number.NaN)).toBe(60);
    expect(computeNextRun(30, 1_000_000)).toBe(1_000_000 + 30 * 60_000);

    const now = 5_000_000;
    expect(startupNextRun({ enabled: false, nextRunAt: now + 60_000 }, now)).toBeNull();
    expect(startupNextRun({ enabled: true, nextRunAt: now + 120_000 }, now)).toBe(now + 120_000);
    expect(startupNextRun({ enabled: true, nextRunAt: now - 10_000 }, now, 30_000)).toBe(now + 30_000);
    expect(startupNextRun({ enabled: true, nextRunAt: null }, now, 30_000)).toBe(now + 30_000);
  });

  it("parses only valid schedules, newest updatedAt first", () => {
    const valid = {
      v: SCHEDULE_VERSION,
      id: "sch-1",
      name: "Hourly check",
      enabled: true,
      model: "gpt-6.3-astra",
      targets: [{ agent: "codex", provider: "relay", providerName: "Relay" }],
      mode: "modeltrace",
      runs: 3,
      intervalMinutes: 60,
      createdAt: 1000,
      updatedAt: 2000,
      lastRunAt: null,
      nextRunAt: 3000,
      lastRun: null,
    };
    const newer = { ...valid, id: "sch-2", updatedAt: 5000 };
    const got = parseSchedules([valid, "bad", null, { ...valid, v: 99 }, { ...valid, runs: 5 }, newer]);
    expect(got.map((x) => x.id)).toEqual(["sch-2", "sch-1"]);
  });
});

describe("buildProviderOptions", () => {
  const agent = (id: string, name: string, currentProvider: string | null, providers: AgentState["providers"]): AgentState => ({
    id: id as AgentState["id"],
    name,
    mode: "single",
    installed: true,
    version: null,
    running: false,
    restartable: false,
    readonly: false,
    accountOnly: false,
    configDir: "",
    files: [],
    currentProvider,
    providers,
    catalog: null,
    catalogFile: null,
    settings: [],
    notes: [],
    issues: [],
    modelFields: [],
    baseUrlFixed: false,
    fixedPrompt: false,
    launch: null,
    webUi: false,
    plugins: [],
  } as unknown as AgentState);

  const prov = (id: string, name: string, baseUrl: string | null, api: ApiKind = "responses"): AgentState["providers"][number] => ({
    id,
    name,
    baseUrl,
    api,
    host: "",
    apis: [api],
    hasKey: true,
    keyHint: null,
    keyFp: null,
    enabled: true,
    builtin: !baseUrl,
    editable: !!baseUrl,
    compatible: true,
    convertible: false,
    reason: null,
    details: [],
    officialAuth: false,
    probeUrl: baseUrl,
    models: [{ id: "gpt-6.3-astra", visible: true, readonly: false, tags: [], ctx: null, name: null, context: null, deletable: true }],
  });

  it("resolves Codex catalog to currentProvider and groups current, library, and other providers", () => {
    const agents = [
      agent("codex", "Codex", "relay-a", [prov("openai", "OpenAI", null), prov("relay-a", "Relay A", "https://a.example/v1"), prov("relay-b", "Relay B", "https://b.example/v1")]),
      agent("claude", "Claude Code", "relay-c", [prov("relay-c", "Relay C", "https://c.example/v1", "anthropic")]),
    ];
    const library: LibEntry[] = [
      { id: "lib-1", name: "Lib Relay", baseUrl: "https://lib.example/v1", api: "chat", hasKey: true, keyHint: null, keyFp: null, models: ["claude-opus-4-7"] },
    ];
    const { options, initialKey } = buildProviderOptions({
      currentAgent: "codex",
      currentProvider: "*",
      agents,
      library,
      drafts: {},
      libraryLabel: "Library",
    });

    expect(initialKey).toBe("codex:relay-a");
    // Built-in openai without baseUrl is skipped when not initialKey.
    expect(options.map((o) => [o.key, o.group])).toEqual([
      ["codex:relay-a", "current"],
      ["codex:relay-b", "current"],
      ["library:lib-1", "library"],
      ["claude:relay-c", "other"],
    ]);

    const models = collectModelSuggestions("gpt-6.3-astra", options, [], ["claude-opus-4-7", "gpt-6.2-sol"]);
    expect(models).toEqual(["gpt-6.3-astra", "claude-opus-4-7", "gpt-6.2-sol"]);
  });

  it("keeps built-in openai when it is the active catalog provider", () => {
    const agents = [agent("codex", "Codex", "openai", [prov("openai", "OpenAI", null), prov("relay-a", "Relay A", "https://a.example/v1")])];
    const { options, initialKey } = buildProviderOptions({
      currentAgent: "codex",
      currentProvider: "*",
      agents,
      library: [],
      drafts: {},
      libraryLabel: "Library",
    });
    expect(initialKey).toBe("codex:openai");
    expect(options.map((o) => o.key)).toEqual(["codex:openai", "codex:relay-a"]);
  });
});
