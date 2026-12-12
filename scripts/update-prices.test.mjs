import { describe, expect, it } from "vitest";
import { normalize, pricesFrom, refresh } from "./update-prices.mjs";

const NOW = Date.parse("2026-12-12");

const SOURCE = [
  "/// List prices.",
  "const BUILTIN: &[(&str, Price)] = &[",
  "    // Anthropic",
  '    ("claude-opus-5-5", p(4.0, 20.0, 0.2, 5.0)),',
  "    // OpenAI",
  '    ("gpt-5.2",p(1.75, 14.0, 0.175, 0.0)),',
  '    ("gpt-old", p(1.0, 2.0, 0.0, 0.0)),',
  "    // Google",
  '    ("gemini-3-pro", p(2.0, 12.0, 0.2, 0.0)),',
  "];",
  "",
].join("\n");

const model = (id, cost, extra = {}) => ({ id, cost, tool_call: true, release_date: "2026-10-01", modalities: { output: ["text"] }, ...extra });

const CATALOG = {
  openrouter: { models: { "anthropic/claude-opus-5-5": model("anthropic/claude-opus-5-5", { input: 9, output: 9 }) } },
  anthropic: { models: { "claude-opus-5-5": model("claude-opus-5-5", { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }) } },
  openai: {
    models: {
      "gpt-5.2": model("gpt-5.2", { input: 1.75, output: 14, cache_read: 0.175 }),
      "gpt-6.3-astra": model("gpt-6.3-astra", { input: 8, output: 40, cache_read: 0.4, cache_write: 10 }),
      "gpt-5.2-2026-01-01": model("gpt-5.2-2026-01-01", { input: 1.75, output: 14, cache_read: 0.175 }),
      "gpt-ancient": model("gpt-ancient", { input: 1, output: 2 }, { release_date: "2024-01-01" }),
      "gpt-tools-off": model("gpt-tools-off", { input: 1, output: 2 }, { tool_call: false }),
      "gpt-image-9": model("gpt-image-9", { input: 1, output: 2 }),
      "gpt-x-latest": model("gpt-x-latest", { input: 1, output: 2 }),
      "gpt-free": model("gpt-free", { input: 0, output: 0 }),
      "gpt-speech": model("gpt-speech", { input: 1, output: 2 }, { modalities: { output: ["audio"] } }),
    },
  },
  google: {
    models: {
      "gemini-4-neon": model("gemini-4-neon", { input: 3, output: 15, cache_read: 0.15 }, { release_date: "2026-11-01" }),
      "gemini-4-carbon": model("gemini-4-carbon", { input: 4, output: 20, cache_read: 0.2 }, { release_date: "2026-11-20" }),
      "gemini-3-pro-high": model("gemini-3-pro-high", { input: 2, output: 12, cache_read: 0.2 }),
      "gemini-3-pro-fast": model("gemini-3-pro-fast", { input: 4, output: 24, cache_read: 0.4 }),
    },
  },
};

describe("normalize", () => {
  it.each([
    ["anthropic/Claude-Opus-4[1m]", "claude-opus-4"],
    ["claude-sonnet-4-5-20250929", "claude-sonnet-4-5"],
    ["claude-sonnet-4-5@20250929", "claude-sonnet-4-5"],
    ["gpt-4o-2024-08-06", "gpt-4o"],
    ["gemini-4-neon", "gemini-4-neon"],
  ])("%s -> %s", (raw, want) => {
    expect(normalize(raw)).toBe(want);
  });
});

describe("pricesFrom", () => {
  it("prefers the vendor over resellers", () => {
    expect(pricesFrom(CATALOG).get("claude-opus-5-5")).toEqual([3, 15, 0.3, 3.75]);
  });
});

describe("refresh", () => {
  const r = refresh(SOURCE, CATALOG, NOW);
  const lines = r.text.split("\n");

  it("updates listed models and keeps unknown ones", () => {
    expect(lines).toContain('    ("claude-opus-5-5", p(3.0, 15.0, 0.3, 3.75)),');
    expect(lines).toContain('    ("gpt-5.2", p(1.75, 14.0, 0.175, 0.0)),');
    expect(lines).toContain('    ("gpt-old", p(1.0, 2.0, 0.0, 0.0)),');
    expect(r.updated).toEqual(["claude-opus-5-5: 4/20/0.2/5 -> 3/15/0.3/3.75"]);
    expect(r.unknown).toEqual(["gpt-old", "gemini-3-pro"]);
  });

  it("adds the vendors' recent chat models, newest first, under their section", () => {
    expect(r.added).toEqual(["gpt-6.3-astra: 8/40/0.4/10", "gemini-4-carbon: 4/20/0.2/0", "gemini-4-neon: 3/15/0.15/0", "gemini-3-pro-fast: 4/24/0.4/0"]);
    const at = (s) => lines.findIndex((l) => l.includes(s));
    expect(at("// OpenAI") + 1).toBe(at('"gpt-6.3-astra"'));
    expect(at("// Google") + 1).toBe(at('"gemini-4-carbon"'));
    expect(at('"gemini-4-carbon"')).toBeLessThan(at('"gemini-4-neon"'));
    // Already priced the same through a shorter id.
    expect(r.text).not.toContain("gemini-3-pro-high");
  });

  it("is stable once refreshed", () => {
    const again = refresh(r.text, CATALOG, NOW);
    expect(again.text).toBe(r.text);
    expect(again.added).toEqual([]);
  });

  it("keeps CRLF line ends", () => {
    const crlf = refresh(SOURCE.replace(/\n/g, "\r\n"), CATALOG, NOW).text;
    expect(crlf).toBe(r.text.replace(/\n/g, "\r\n"));
  });

  it("fails without the list", () => {
    expect(() => refresh("fn main() {}", CATALOG, NOW)).toThrow(/BUILTIN list not found/);
  });
});
