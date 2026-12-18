import { describe, expect, it } from "vitest";
import reference from "./fixtures/dubias-reference.json";
import { DUBIAS_ALIASES, DUBIAS_SOURCE, dubiasSpelling, matchDubias } from "./dubias";
import { dubiasEngine } from "./dubias-score";
import { familyTotals } from "./engines";
import { type RunReport, CancelToken, runAttribution } from "./run";
import type { Bank } from "./dubias/types";
import challengeBrowser from "./dubias/challenge-browser.js?raw";
import detectorCodec from "./dubias/detector-codec.ts?raw";
import fingerprintCore from "./dubias/fingerprint-core.js?raw";
import license from "./dubias/LICENSE-dubias.txt?raw";
import positional from "./dubias/positional.ts?raw";
import rerank from "./dubias/rerank.ts?raw";
import rerankWasm from "./dubias/rerank-wasm.ts?raw";
import sharedDetector from "./dubias/shared-detector.ts?raw";
import backend from "../../src-tauri/src/attribution_bank.rs?raw";

// Node's file API for the optional real-bank test, typed here (the project has no @types/node).
declare const process: { env: Record<string, string | undefined> };
const fs: { readFileSync(path: string, encoding?: "utf8"): string & Uint8Array; existsSync(path: string): boolean } = await import("node:" + "fs");

/** Git blob ids at `DUBIAS_SOURCE.commit`, as the backend's `SCORING_FILES` lists them. */
const COPIED: [string, string, string][] = [
  ["shared-detector.ts", sharedDetector, "33236f3df6ff517b5944f1adcc2c94824271e9ab"],
  ["positional.ts", positional, "5b548a8e95ab143638ba1e872fb10b599cabc99f"],
  ["rerank.ts", rerank, "8381324db9770d5209af113a07c8ee3349e9d5e0"],
  ["rerank-wasm.ts", rerankWasm, "029dd2f8f38c1456d2b7fec6d2770f878e82ed7b"],
  ["detector-codec.ts", detectorCodec, "1f112f3b0ef949ee7e76d979439af72e9960a074"],
  ["fingerprint-core.js", fingerprintCore, "14165081d6fb4f6bfffff82351601e2408298527"],
  ["challenge-browser.js", challengeBrowser, "1057a1aa57711b8163c31d37a7c7374d1d7df745"],
  ["LICENSE", license, "ce5be481b5259e4df7a182d6df0b2f21661f21a6"],
];

/** Git's id of a text file as committed (LF line ends). */
async function blobId(text: string): Promise<string> {
  const body = new TextEncoder().encode(text.replace(/\r\n/g, "\n"));
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("copied Dubias code", () => {
  it("is the upstream files at the pinned commit, byte for byte (ignoring CRLF from checkout)", async () => {
    for (const [name, text, blob] of COPIED) expect([name, await blobId(text)]).toEqual([name, blob]);
  });

  it("is the code the backend checks a download against", () => {
    for (const [name, , blob] of COPIED.filter(([n]) => n !== "LICENSE")) expect(backend).toContain(`("${name}", "${blob}")`);
    expect(reference.commit).toBe(DUBIAS_SOURCE.commit);
  });
});

describe("matchDubias", () => {
  const models = ["gpt-6.3-astra", "gpt-6-astra", "claude-opus-5.5", "claude-haiku-4.5", "claude-sonnet-5", "deepseek-v4-pro"].map((id) => ({ id }));

  it("matches the id, an alias, Claude's dash spelling, and each after a vendor prefix", () => {
    expect(matchDubias("gpt-6.3-astra", models)).toEqual({ candidate: "gpt-6.3-astra", via: "exact" });
    expect(matchDubias("GPT-6.3-Astra", models)).toEqual({ candidate: "gpt-6.3-astra", via: "exact" });
    expect(matchDubias("openai/gpt-6.3-astra", models)).toEqual({ candidate: "gpt-6.3-astra", via: "prefix" });
    expect(matchDubias("gpt-6.1-sol", models)).toEqual({ candidate: "gpt-6-astra", via: "alias" });
    expect(matchDubias("claude-opus-5-5", models)).toEqual({ candidate: "claude-opus-5.5", via: "normalized" });
    expect(matchDubias("claude-haiku-4-5-20251001", models)).toEqual({ candidate: "claude-haiku-4.5", via: "normalized" });
    expect(matchDubias("anthropic/claude-opus-5-5", models)).toEqual({ candidate: "claude-opus-5.5", via: "normalized" });
    expect(matchDubias("deepseek/deepseek-v4-pro", models)).toEqual({ candidate: "deepseek-v4-pro", via: "prefix" });
  });

  it("matches nothing looser", () => {
    for (const id of ["gpt-6.3-astra-high", "gpt-6.3", "gpt-6.4-astra", "a/b/gpt-6.3-astra", "/gpt-6.3-astra", "claude-opus-5-5-thinking", "claude-sonnet-5-0", ""]) {
      expect([id, matchDubias(id, models)]).toEqual([id, null]);
    }
    expect(Object.values(DUBIAS_ALIASES).every((id) => models.some((m) => m.id === id))).toBe(true);
  });

  it("spells only Claude ids the Dubias way", () => {
    expect(dubiasSpelling("claude-fable-5-2")).toBe("claude-fable-5.2");
    expect(dubiasSpelling("claude-opus-5")).toBe("claude-opus-5");
    expect(dubiasSpelling("gemini-4-neon")).toBe("gemini-4-neon");
    expect(dubiasSpelling("glm-5-3")).toBe("glm-5-3");
  });
});

describe("familyTotals", () => {
  it("sums by family, and gives none for a ranking without probabilities", () => {
    const r = (model: string, family: string, probability: number | null) => ({ model, displayName: model, family, familyName: family.toUpperCase(), probability });
    expect(familyTotals([r("a", "gpt", 0.5), r("b", "claude", 0.2), r("c", "gpt", 0.3)])).toEqual([
      { family: "gpt", displayName: "GPT", probability: 0.8 }, { family: "claude", displayName: "CLAUDE", probability: 0.2 },
    ]);
    expect(familyTotals([r("a", "gpt", null)])).toEqual([]);
  });
});

// Against a real downloaded bank: DUBIAS_DATA=<dir with unified_bank.json and shared_detector.bin>.
const dataDir = process.env.DUBIAS_DATA;
const haveData = !!dataDir && fs.existsSync(`${dataDir}/shared_detector.bin`);

describe.skipIf(!haveData)("scoring against the real bank", () => {
  const load = () => {
    const full = JSON.parse(fs.readFileSync(`${dataDir}/unified_bank.json`, "utf8"));
    // What the backend keeps of it.
    const bank: Bank = {
      schema: full.schema, built_at: full.built_at,
      models: full.models.map((m: Bank["models"][number]) => ({ id: m.id, display_name: m.display_name, family: m.family, family_name: m.family_name, response_count: m.response_count })),
    };
    return { bank, engine: dubiasEngine(bank, new Uint8Array(fs.readFileSync(`${dataDir}/shared_detector.bin`))) };
  };

  it("gives the original code's results", () => {
    const { bank, engine } = load();
    expect(bank.built_at).toBe(reference.builtAt);
    for (const c of reference.cases) {
      const a = engine.analyze(c.outputs.map((o) => ({ text: o.text, expectedCount: o.expected_count })));
      const verdict = { scored: "scored", partial: "partial", not_model: "notModel" }[c.decision];
      expect([c.name, a.verdict, a.usedOutputs]).toEqual([c.name, verdict, c.usedOutputs]);
      expect(a.results.slice(0, 10).map((x) => x.model)).toEqual(c.results.map((x) => x.model));
      // The fixture is made with Bun (JavaScriptCore); Math.exp may differ in the last bit from V8's.
      a.results.slice(0, 10).forEach((x, i) => {
        const want = c.results[i].probability;
        if (want === null) expect(x.probability).toBeNull();
        else expect(x.probability).toBeCloseTo(want, 12);
      });
    }
  });

  it("runs a test with its own challenges", async () => {
    const { engine } = load();
    const c = reference.cases[0];
    const prompts: string[] = [];
    let i = 0;
    const r: RunReport = await runAttribution({
      runs: 3, engine, token: new CancelToken(),
      sample: async (x) => {
        prompts.push(x.prompt);
        // Answers of the requested model, cut to the count each prompt asks for.
        const text = c.outputs[i++].text.match(/\d+/g)!.slice(0, x.expectedCount).join(", ");
        return { ok: true, text, kind: null, error: null, status: 200, requests: 1, ms: 1, usage: null };
      },
    });
    expect(prompts.every((p) => /\b(29\d|3[0-3]\d)\b/.test(p))).toBe(true);
    expect([r.valid, r.analysis!.verdict, r.analysis!.results[0].model]).toEqual([3, "scored", "gpt-6.3-astra"]);
  });
});
