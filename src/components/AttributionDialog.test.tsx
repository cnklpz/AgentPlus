import { describe, expect, it } from "vitest";
import type { Bank, Match, ModelTraceData } from "../attribution/bank";
import type { DubiasData } from "../attribution/dubias";
import type { EngineId } from "../attribution/engines";
import { t } from "../i18n";
import { type DubiasState, type ModelTraceState, bankProblem } from "./AttributionDialog";

const mt: ModelTraceData = { bank: { models: [] } as unknown as Bank, source: "builtin", commit: "9dfc8ae", committedAt: "2026-12-23T08:09:47Z" };
const db = { info: {}, models: [], engine: {} } as unknown as DubiasData;
const m = (candidate: string): Match => ({ candidate, via: "exact" });
const matches = (modeltrace: Match | null, dubias: Match | null): Record<EngineId, Match | null> => ({ modeltrace, dubias });
const problem = (used: EngineId[], dubias: DubiasState, mtm: Match | null, dbm: Match | null, bank: ModelTraceState = mt) =>
  bankProblem(used, bank, dubias, matches(mtm, dbm), "gpt-6.3-astra");

describe("bankProblem", () => {
  it("is nothing when every chosen bank covers the model, or while one still loads", () => {
    expect(problem(["modeltrace"], null, m("x"), null)).toBeNull();
    expect(problem(["dubias"], db, null, m("x"))).toBeNull();
    expect(problem(["modeltrace", "dubias"], db, m("x"), m("x"))).toBeNull();
    expect(problem(["modeltrace"], undefined, null, null, null)).toBeNull();
    expect(problem(["dubias"], undefined, null, null)).toBeNull();
  });

  it("offers the download when ModelTrace lacks the model and Dubias's isn't there", () => {
    expect(problem(["modeltrace"], null, null, null)).toEqual([
      t("attributionDialog.unsupportedModelTrace", { model: "gpt-6.3-astra" }), t("attributionDialog.hintDownload"),
    ]);
    expect(problem(["dubias"], null, m("x"), null)).toEqual([t("attributionDialog.notDownloadedBlock"), t("attributionDialog.hintDownload")]);
  });

  it("points to the bank that has the model, and says so after a download when neither does", () => {
    expect(problem(["modeltrace"], db, null, m("x"))).toEqual([t("attributionDialog.unsupportedModelTrace", { model: "gpt-6.3-astra" }), t("attributionDialog.hintUseDubias")]);
    expect(problem(["dubias"], db, m("x"), null)).toEqual([t("attributionDialog.unsupportedDubias", { model: "gpt-6.3-astra" }), t("attributionDialog.hintUseModelTrace")]);
    expect(problem(["modeltrace"], db, null, null)).toEqual([t("attributionDialog.unsupportedModelTrace", { model: "gpt-6.3-astra" }), t("attributionDialog.hintUpdate")]);
    expect(problem(["modeltrace", "dubias"], db, m("x"), null)).toEqual([t("attributionDialog.unsupportedDubias", { model: "gpt-6.3-astra" }), t("attributionDialog.hintUseModelTrace")]);
  });

  it("reports a bank that couldn't be read", () => {
    expect(problem(["modeltrace"], null, null, null, { error: "broken" })).toEqual(["broken", t("attributionDialog.hintRedownload")]);
    expect(problem(["dubias"], { error: "damaged" }, null, null)).toEqual(["damaged", t("attributionDialog.hintRedownload")]);
  });
});
