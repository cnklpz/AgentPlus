// Dubias (https://github.com/Ikaleio/dubias): the fingerprint bank the user downloads from
// GitHub (the backend fetches and checks it, see attribution_bank.rs) and scores with Dubias's
// own code, copied verbatim into ./dubias (see NOTICE.md). The scoring code is a separate
// chunk (a WebAssembly kernel among it), loaded with the data.
import { type AttributionBankInfo, api } from "../api";
import type { Match } from "./bank";
import { AttributionError } from "./core";
import type { Engine } from "./engines";
import type { BankModel } from "./dubias/types";

/** Where the copied scoring code comes from. The backend's `SCORING_FILES` names the same files. */
export const DUBIAS_SOURCE = {
  repository: "https://github.com/Ikaleio/dubias",
  commit: "99c77bca4a9e07c9d17b9f3e44fd0c274e3356b7",
} as const;

/** The downloaded bank, ready to score. */
export interface DubiasData {
  info: AttributionBankInfo;
  models: BankModel[];
  engine: Engine;
}

let loading: Promise<DubiasData | null> | null = null;

/**
 * The downloaded bank, or null before the first download; read once, again with `fresh`
 * (after a download). Throws `bankInvalid` when the files on disk are damaged or don't
 * belong together.
 */
export function loadDubias(fresh = false): Promise<DubiasData | null> {
  if (fresh || !loading) {
    loading = read().catch((e: unknown) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

async function read(): Promise<DubiasData | null> {
  const info = await api.attributionBankInfo();
  if (!info) return null;
  const [bytes, m] = await Promise.all([
    api.attributionBankDetector(),
    import("./dubias-score").catch(() => { throw new AttributionError("bankMissing", "dubias-score"); }),
  ]);
  return { info, models: info.bank.models, engine: m.dubiasEngine(info.bank, new Uint8Array(bytes)) };
}

// ---------------------------------------------------------------- which models are supported

/** Dubias's own merges: models it scores as one identity (data changelog, 2026-10-08). */
export const DUBIAS_ALIASES: Readonly<Record<string, string>> = {
  "gpt-6.1-sol": "gpt-6-astra",
};

/**
 * Dubias spells Claude versions with a dot and without a snapshot date (`claude-opus-5.5`,
 * `claude-haiku-4.5`); Anthropic's ids use a dash (`claude-opus-5-5`, `claude-haiku-4-5-20251001`).
 */
export function dubiasSpelling(id: string): string {
  if (!id.startsWith("claude-")) return id;
  return id.replace(/-\d{8}$/, "").replace(/-(\d+)-(\d+)$/, "-$1.$2");
}

/**
 * The candidate a model id is scored as, or null when the bank doesn't cover it. Matched:
 * the id itself, a Dubias alias, Claude's dash spelling, each also after a router's vendor
 * prefix (`openai/gpt-6.3-astra`). Case is ignored; nothing looser (no dropped suffixes).
 */
export function matchDubias(modelId: string, models: readonly Pick<BankModel, "id">[]): Match | null {
  const ids = new Set(models.map((m) => m.id));
  const tryId = (id: string, prefixed: boolean): Match | null => {
    if (ids.has(id)) return { candidate: id, via: prefixed ? "prefix" : "exact" };
    const alias = DUBIAS_ALIASES[id];
    if (alias && ids.has(alias)) return { candidate: alias, via: "alias" };
    const spelled = dubiasSpelling(id);
    if (spelled !== id && ids.has(spelled)) return { candidate: spelled, via: "normalized" };
    return null;
  };
  const id = modelId.trim().toLowerCase();
  const slash = id.indexOf("/");
  return tryId(id, false) ?? (slash > 0 && slash === id.lastIndexOf("/") ? tryId(id.slice(slash + 1), true) : null);
}
