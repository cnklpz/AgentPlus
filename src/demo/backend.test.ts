// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { AgentState, Op } from "../api";
import { setLang } from "../i18n";
import { demoAgent, demoAgents, demoLib, demoPreview, demoWrite, diffFor, replay, slug } from "./backend";

const byId = async (id: string) => (await demoAgents()).find((a) => a.id === id)!;

describe("demo fixture", () => {
  afterEach(() => setLang("zh"));

  it("has the same agents and providers in both languages", async () => {
    await setLang("en");
    const en = await demoAgents();
    await setLang("zh");
    const zh = await demoAgents();
    expect(en.map((a) => a.id)).toEqual(["codex", "claude", "opencode", "gemini", "qwen"]);
    expect(zh.map((a) => [a.id, a.providers.map((p) => p.id)])).toEqual(en.map((a) => [a.id, a.providers.map((p) => p.id)]));
    // Labels come from the backend in each language.
    expect(en[0].settings[0].group).not.toBe(zh[0].settings[0].group);
  });

  it("holds no paths or keys from a real machine", async () => {
    const text = JSON.stringify(await demoAgents());
    expect(text).not.toMatch(/agentplus-test|AppData|\\\\Users\\\\/);
    expect(text).not.toMatch(/sk-demo/);
  });
});

describe("replay", () => {
  const base = async () => byId("claude");

  it("switches the current provider and the values that named the old one", async () => {
    const a = await base();
    const s = replay(a, [{ op: "set_current_provider", provider: "kimi" }]);
    expect(s.currentProvider).toBe("kimi");
    expect(JSON.stringify(s.current)).toContain("https://api.moonshot.cn/anthropic");
    expect(JSON.stringify(s.current)).not.toContain("https://api.deepseek.com/anthropic");
    expect(a.currentProvider).toBe("deepseek");
  });

  it("ignores a switch to a provider that doesn't exist", async () => {
    const a = await base();
    expect(replay(a, [{ op: "set_current_provider", provider: "nope" }]).currentProvider).toBe("deepseek");
  });

  it("adds a provider under a free id and masks its key", async () => {
    const a = await base();
    const op: Op = { op: "upsert_provider", provider: { id: null, name: "Kimi", baseUrl: "https://k2.example.com/v1", api: "anthropic", apiKey: "sk-secret-1234", models: ["k2"] } };
    const s = replay(a, [op]);
    const p = s.providers.find((x) => x.id === "kimi-2")!;
    expect(p).toMatchObject({ name: "Kimi", host: "k2.example.com/v1", hasKey: true, keyHint: "••••1234" });
    expect(p.models.map((m) => m.id)).toEqual(["k2"]);
    expect(JSON.stringify(s)).not.toContain("sk-secret");
  });

  it("copies a library entry with its key", async () => {
    const qwen = await byId("qwen");
    const s = replay(qwen, [{ op: "import_provider", fromAgent: "library", provider: "glm" }]);
    const lib = demoLib.find((e) => e.id === "glm")!;
    expect(s.providers.find((p) => p.id === "glm")).toMatchObject({ baseUrl: lib.baseUrl, keyHint: lib.keyHint, keyFp: lib.keyFp });
  });

  it("copies another agent's provider, and skips one it can't find", async () => {
    const all = await demoAgents();
    const qwen = all.find((a) => a.id === "qwen")!;
    const s = replay(qwen, [
      { op: "import_provider", fromAgent: "opencode", provider: "openrouter" },
      { op: "import_provider", fromAgent: "opencode", provider: "missing" },
    ], all);
    expect(s.providers.map((p) => p.id)).toEqual(["dashscope", "deepseek", "openrouter"]);
  });

  it("deleting the current provider moves current to the first one left", async () => {
    const s = replay(await base(), [{ op: "delete_provider", provider: "deepseek" }]);
    expect(s.providers.some((p) => p.id === "deepseek")).toBe(false);
    expect(s.currentProvider).toBe(s.providers[0].id);
  });

  it("changes models in a provider, or in the catalog when the provider has none of its own", async () => {
    const codex = await byId("codex");
    const s = replay(codex, [
      { op: "set_model_visible", provider: "codex-catalog", model: "gpt-6-luna", visible: false },
      { op: "delete_model", provider: "codex-catalog", model: "gpt-5.6-sol" },
    ]);
    expect(s.catalog!.find((m) => m.id === "gpt-6-luna")!.visible).toBe(false);
    expect(s.catalog!.some((m) => m.id === "gpt-5.6-sol")).toBe(false);
    const c = replay(await base(), [{ op: "upsert_model", provider: "kimi", model: { id: "kimi-k3", name: "K3", context: 256000 } }]);
    expect(c.providers.find((p) => p.id === "kimi")!.models.find((m) => m.id === "kimi-k3")).toMatchObject({ name: "K3", ctx: "256K" });
  });

  it("turns off the switches a setting excludes", () => {
    const a = { settings: [
      { key: "a", group: "", label: "", desc: "", kind: "bool", value: false, options: [], hints: [], excludes: ["b"] },
      { key: "b", group: "", label: "", desc: "", kind: "bool", value: true, options: [], hints: [] },
    ], providers: [], current: [] } as unknown as AgentState;
    const s = replay(a, [{ op: "set_setting", key: "a", value: true }]);
    expect(s.settings.map((x) => x.value)).toEqual([true, false]);
  });
});

describe("diffFor", () => {
  it("groups lines by file and never shows a key", async () => {
    const codex = await byId("codex");
    const groups = diffFor(codex, [
      { op: "set_current_provider", provider: "relay" },
      { op: "upsert_provider", provider: { id: null, name: "New", baseUrl: "https://new.example.com/v1", api: "responses", apiKey: "sk-new-secret-9876", models: [] } },
    ]);
    expect(groups.map((g) => g.file)).toEqual(["~/.codex/config.toml", "~/.codex/.env"]);
    expect(groups[0].lines[0]).toEqual({ text: 'model_provider = "openai" → "relay"', add: true });
    expect(JSON.stringify(groups)).not.toContain("sk-new-secret");
    expect(JSON.stringify(groups)).toContain("••••9876");
  });

  it("is empty for no ops and for an edit that changes nothing", async () => {
    const claude = await byId("claude");
    const p = claude.providers.find((x) => x.id === "kimi")!;
    expect(diffFor(claude, [])).toEqual([]);
    expect(diffFor(claude, [{ op: "upsert_provider", provider: { id: "kimi", name: p.name, baseUrl: p.baseUrl!, api: p.api, apiKey: null, models: [] } }])).toEqual([]);
  });
});

describe("demoWrite", () => {
  it("keeps what was written across reads and languages", async () => {
    const r = await demoWrite("gemini", [{ op: "set_setting", key: "nope", value: true }, { op: "upsert_provider", provider: { id: null, name: "Relay", baseUrl: "https://relay.example.com/v1", api: "gemini", apiKey: "sk-relay-0000", models: [] } }]);
    expect(r.files).toEqual(["~/.gemini/settings.json", "~/.gemini/.env"]);
    await setLang("en");
    expect((await demoAgent("gemini")).providers.map((p) => p.id)).toContain("relay");
    await setLang("zh");
    expect((await demoAgent("gemini")).providers.map((p) => p.id)).toContain("relay");
    // A preview of the same write again shows the provider as edited, not added.
    const again = await demoPreview("gemini", [{ op: "upsert_provider", provider: { id: "relay", name: "Relay 2", baseUrl: "https://relay.example.com/v1", api: "gemini", apiKey: null, models: [] } }]);
    expect(again[0].lines[0].text.startsWith("+")).toBe(false);
  });

  it("builds a project from OpenCode", async () => {
    const p = await demoAgent("opencode@C:\\code\\x" as AgentState["id"], (oc) => ({ ...oc, id: "opencode@C:\\code\\x" as AgentState["id"], providers: [] }));
    expect(p.providers).toEqual([]);
    await expect(demoAgent("nope" as AgentState["id"])).rejects.toThrow();
  });
});

describe("slug", () => {
  it("makes a free id from a name", () => {
    expect(slug("My Relay!", [])).toBe("my-relay");
    expect(slug("My Relay", ["my-relay", "my-relay-2"])).toBe("my-relay-3");
    expect(slug("中转", [])).toBe("provider");
  });
});
