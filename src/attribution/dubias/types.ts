// Trimmed copy of Dubias shared/types.ts (see ../NOTICE.md): only the types the copied
// scoring files import, with the same names and fields. The upstream file also declares the
// request and progress types of its own sampler, which AgentPlus doesn't use.

export interface BankModel {
  id: string;
  display_name: string;
  family: string;
  family_name: string;
  response_count: number;
}

/** The part of `data/unified_bank.json` scoring reads; AgentPlus stores only this. */
export interface Bank {
  schema: string;
  built_at: string;
  models: BankModel[];
}

export interface Analysis {
  model_version?: { base_sha256: string };
  prediction: string;
  prediction_name: string;
  probability: number | null;
  evidence: { insufficient: boolean; label: string; reason: string; threshold: number | null; method: string };
  used_outputs: number;
  results: { model: string; display_name: string; family: string; family_name: string; probability: number | null; score: number }[];
  diagnostics: { index: number; parsed_numbers: number; minimum_numbers: number; accepted: boolean }[];
  family_prediction_name: string;
  ranking_score?: number;
  decision?: string;
  sequence?: { autocorrelation: number; small_step_share: number; model_like: boolean } | null;
  [key: string]: unknown;
}

export interface Output {
  text: string;
  expected_count: number;
}
