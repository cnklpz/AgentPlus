// The ModelTrace fingerprint bank (data/unified_bank.json, see NOTICE.md): bundled at a pinned
// commit and updatable from GitHub on request. Loading, validation, and which model ids it covers.
import { api } from "../api";
import { AttributionError, DIMENSION, loadEngine } from "./core";

/** Where the bundled bank comes from. `sha256` is of the upstream blob (LF line ends). */
export const BANK_SOURCE = {
  repository: "https://github.com/xqy2006/ModelTrace",
  commit: "9dfc8ae9e6a162b5a7f27e088bf7db7e2ecca6ab",
  committedAt: "2026-12-23T08:09:47Z",
  path: "data/unified_bank.json",
  sha256: "8d5484b9e67df606d9bf00e59525be43c03386760176a13c42d92d37f723334a",
  blob: "895838cab3a7ff64a443e1cb40c891abe3f9a4d9",
} as const;

/** The bank format the copied core reads (`v6_portable.schema`). */
export const PORTABLE_SCHEMA = "absolute_dominance_v6.portable.1";

/** Parts of `v6_portable` the core decodes; their insides are the core's own business. */
const PORTABLE_PARTS = ["hazard", "ar_b0", "ar_a0", "rv_coefs", "rv_shared", "psi_splines", "pvs", "vmfs", "kr_mm", "ref_et", "sref_b4", "theta_1", "theta_3"] as const;

export interface BankModel {
  id: string;
  display_name: string;
  family?: string;
  family_name?: string;
  counts: number[];
}

export interface Bank {
  models: BankModel[];
  v6_portable: { schema: string; M: number; present_sources: string[] } & Record<string, unknown>;
}

type Json = Record<string, unknown>;

const bad = (path: string): never => { throw new AttributionError("bankInvalid", path); };
const obj = (v: unknown, path: string): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : bad(path));
const finite = (v: unknown, path: string): number => (typeof v === "number" && Number.isFinite(v) ? v : bad(path));
const text = (v: unknown, path: string): string => (typeof v === "string" && v.length > 0 ? v : bad(path));

function vector(v: unknown, length: number, path: string): number[] {
  if (!Array.isArray(v) || v.length !== length) bad(path);
  (v as unknown[]).forEach((x, i) => finite(x, `${path}[${i}]`));
  return v as number[];
}

/**
 * Checks what the wrapper relies on: candidates with 355 counts each, and a v6 portable bank
 * of the known format whose sources are exactly those candidates, with a finite positive
 * temperature for 1, 2 and 3 answers. Anything missing or malformed throws `bankInvalid`
 * with the path; nothing is filled in with a default.
 */
export function validateBank(raw: unknown): Bank {
  const root = obj(raw, "(root)");
  if (!Array.isArray(root.models) || root.models.length < 2) bad("models");
  const models = root.models as unknown[];
  const ids = new Set<string>();
  models.forEach((m, i) => {
    const model = obj(m, `models[${i}]`);
    const id = text(model.id, `models[${i}].id`);
    if (ids.has(id)) bad(`models[${i}].id`);
    ids.add(id);
    text(model.display_name, `models[${i}].display_name`);
    vector(model.counts, DIMENSION, `models[${i}].counts`);
  });
  const p = obj(root.v6_portable, "v6_portable");
  if (p.schema !== PORTABLE_SCHEMA) bad("v6_portable.schema");
  if (p.M !== models.length) bad("v6_portable.M");
  // The core looks every candidate up in `present_sources` by id: one missing would score as NaN.
  const sources = p.present_sources;
  if (!Array.isArray(sources) || sources.length !== models.length || new Set(sources).size !== sources.length || sources.some((s) => !ids.has(s as string))) {
    bad("v6_portable.present_sources");
  }
  for (const key of ["tau_1", "tau_2", "tau_3"]) {
    if (finite(p[key], `v6_portable.${key}`) <= 0) bad(`v6_portable.${key}`);
  }
  for (const key of PORTABLE_PARTS) if (p[key] === undefined || p[key] === null) bad(`v6_portable.${key}`);
  return root as unknown as Bank;
}

/** Parses and validates the bank file's text. */
export function parseBank(raw: string): Bank {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AttributionError("bankInvalid", "JSON");
  }
  return validateBank(json);
}

let loading: Promise<Bank> | null = null;

/** The bundled bank, loaded (a separate chunk) and validated once, with the scoring core. */
export function loadBank(): Promise<Bank> {
  loading ??= Promise.all([
    import("./unified_bank.json?raw").catch(() => { throw new AttributionError("bankMissing"); }),
    loadEngine(),
  ])
    .then(([m]) => parseBank(m.default))
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

/** Loaded ModelTrace bank: either downloaded from GitHub or the bundled baseline. */
export interface ModelTraceData {
  bank: Bank;
  source: "builtin" | "github";
  commit: string;
  committedAt: string;
  downloadedAt?: number;
  checkedAt?: number;
}

let loadingMt: Promise<ModelTraceData> | null = null;

/**
 * Loads ModelTrace: prefers a newer bank downloaded from GitHub (via `attribution_bank.rs`),
 * falling back to the bundled bank. Pass `fresh = true` after downloading an update.
 */
export function loadModelTrace(fresh = false): Promise<ModelTraceData> {
  if (fresh || !loadingMt) {
    loadingMt = readModelTrace().catch((e: unknown) => {
      loadingMt = null;
      throw e;
    });
  }
  return loadingMt;
}

async function readModelTrace(): Promise<ModelTraceData> {
  const info = await api.attributionMtBankInfo().catch(() => null);
  const useDownloaded = !!info && (!info.committedAt || info.committedAt >= BANK_SOURCE.committedAt);
  if (useDownloaded) {
    const [bytes] = await Promise.all([api.attributionMtBankData(), loadEngine()]);
    const text = new TextDecoder().decode(bytes);
    return {
      bank: parseBank(text),
      source: "github",
      commit: info.commit,
      committedAt: info.committedAt,
      downloadedAt: info.downloadedAt,
      checkedAt: info.checkedAt,
    };
  }
  const bank = await loadBank();
  return {
    bank,
    source: "builtin",
    commit: BANK_SOURCE.commit,
    committedAt: BANK_SOURCE.committedAt,
  };
}

// ---------------------------------------------------------------- which models are supported

/**
 * Ids that name a candidate under another name, each with its source. Only these; a model
 * is never matched by a loose rule such as "contains gpt" or a dropped version suffix.
 */
export const ALIASES: Readonly<Record<string, string>> = {
  // Anthropic's alias for the dated snapshot ("Claude Haiku 4.5", Anthropic models overview).
  "claude-haiku-4-5": "claude-haiku-4-5-20251001",
};

/** Routers (OpenRouter, OpenCode) put the vendor before its own id: `openai/gpt-5.5`. The rest
 *  must then be a candidate of that vendor's family, exactly or through `ALIASES`. */
export const VENDOR_PREFIXES: Readonly<Record<string, string>> = { "openai/": "gpt", "anthropic/": "claude" };

export interface Match {
  /** The bank candidate the model is compared as. The request always keeps the model's own id. */
  candidate: string;
  /** `normalized`: the same id in the bank's spelling (Dubias only, see `matchDubias`). */
  via: "exact" | "alias" | "prefix" | "normalized";
}

/** The candidate a model id is attributed as, or null when the bank doesn't cover it. */
export function matchCandidate(modelId: string, models: readonly Pick<BankModel, "id" | "family">[]): Match | null {
  const byId = new Map(models.map((m) => [m.id, m]));
  if (byId.has(modelId)) return { candidate: modelId, via: "exact" };
  const alias = ALIASES[modelId];
  if (alias && byId.has(alias)) return { candidate: alias, via: "alias" };
  for (const [prefix, family] of Object.entries(VENDOR_PREFIXES)) {
    if (!modelId.startsWith(prefix)) continue;
    const rest = modelId.slice(prefix.length);
    const id = byId.has(rest) ? rest : ALIASES[rest];
    const m = id ? byId.get(id) : undefined;
    if (m && m.family === family) return { candidate: m.id, via: "prefix" };
  }
  return null;
}
