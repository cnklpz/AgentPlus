// Regenerates src/attribution/fixtures/dubias-reference.json: reference answers from Dubias's
// own data, scored by the ORIGINAL Dubias code (as its SDK's `analyzeOutputs` calls it, relaxed mode), so
// AgentPlus's wrapper around the copied code is checked against it.
//
//   bun scripts/dubias-fixtures.ts <path to a Dubias checkout>
//
// The checkout must be at the commit `DUBIAS_SOURCE` names (src/attribution/dubias.ts), with
// the data files present (they are plain git blobs, about 60 MB). The fixture records the
// bank build it was made with; the test runs only against a downloaded bank of that build:
//
//   DUBIAS_DATA=<checkout>/data bun run test dubias
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Read, not imported: dubias.ts pulls in the app's API layer.
const COMMIT = /commit: "([0-9a-f]{40})"/.exec(readFileSync(join(import.meta.dirname, "..", "src", "attribution", "dubias.ts"), "utf8"))![1];
const root = process.argv[2];
if (!root) {
  console.error("usage: bun scripts/dubias-fixtures.ts <Dubias checkout>");
  process.exit(1);
}
const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== COMMIT) {
  console.error(`Dubias checkout is at ${head}, expected ${COMMIT}`);
  process.exit(1);
}
const load = (path: string) => import(pathToFileURL(join(root, path)).href);
const { analyzeSharedOutputs } = await load("shared/shared-detector.ts");
const { parseNumbers } = await load("shared/fingerprint-core.js");
const { decodeDetector } = await load("shared/detector-codec.ts");

/** The SDK's `analyzeOutputs` (sdk/ts/src/analysis.ts) in relaxed mode, without its workspace
 *  imports: numbers past the requested count are cut, a short answer counts as missing. */
function analyzeOutputs(outputs: Answer[], bank: unknown, detector: unknown) {
  const prepared = outputs.map(({ text, expected_count }) => {
    const numbers: number[] = parseNumbers(text);
    if (numbers.length > expected_count) text = numbers.slice(0, expected_count).join(", ");
    if (numbers.length < Math.max(80, Math.ceil(expected_count * 0.55))) text = "";
    return { text, expected_count };
  });
  return analyzeSharedOutputs(prepared, bank, detector, { allowPartial: true });
}
const bank = JSON.parse(readFileSync(join(root, "data", "unified_bank.json"), "utf8"));
const detector = decodeDetector(new Uint8Array(readFileSync(join(root, "data", "shared_detector.bin"))));
const rows = readFileSync(join(root, "data", "unified_reference.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

type Answer = { text: string; expected_count: number };
const answers = (id: string): Answer[] =>
  rows.filter((r) => r.model.id === id).flatMap((r) => r.samples).filter((s) => s.text && s.expected_count)
    .map((s) => ({ text: s.text, expected_count: s.expected_count }));
const pick = (id: string, ...at: number[]) => at.map((i) => answers(id)[i]);

const cases: { name: string; outputs: Answer[] }[] = [
  { name: "three answers of one model", outputs: pick("gpt-6.3-astra", 0, 1, 2) },
  { name: "three answers of different models", outputs: [...pick("gpt-6.3-astra", 5), ...pick("claude-opus-5.5", 1), ...pick("deepseek-v4-pro", 2)] },
  { name: "two answers", outputs: pick("gpt-6.2-sol", 3, 4) },
  { name: "one answer", outputs: pick("claude-sonnet-5.5", 7) },
  {
    name: "sorted numbers",
    outputs: pick("gpt-6.3-astra", 6, 7, 8).map((o) => ({ ...o, text: o.text.match(/\d+/g)!.map(Number).sort((a, b) => a - b).join(", ") })),
  },
];

const fixture = {
  commit: head,
  builtAt: bank.built_at,
  cases: cases.map((c) => {
    const a = analyzeOutputs(c.outputs, bank, detector);
    return {
      name: c.name,
      outputs: c.outputs,
      decision: a.decision ?? "scored",
      usedOutputs: a.used_outputs,
      results: a.results.slice(0, 10).map((r: { model: string; probability: number | null }) => ({ model: r.model, probability: r.probability ?? null })),
    };
  }),
};
const out = join(import.meta.dirname, "..", "src", "attribution", "fixtures", "dubias-reference.json");
writeFileSync(out, JSON.stringify(fixture, null, 1) + "\n");
console.log(`wrote ${out}: ${fixture.cases.map((c) => `${c.name} → ${c.decision} ${c.results[0]?.model ?? "-"}`).join("; ")}`);
