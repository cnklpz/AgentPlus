// Refreshes the built-in price list (`BUILTIN` in src-tauri/src/usage/price.rs) from
// models.dev, so a fresh install prices usage before it has fetched models.dev itself.
// Runs as npm's `preversion` hook with --commit: a changed list is committed on its own as
// `chore(usage): refresh built-in prices` before the release commit.
//
//   node scripts/update-prices.mjs [--dry-run] [--commit]
//
// Listed models get the vendor's current price (or the first reseller's, as the app picks);
// models only the vendor itself lists (Anthropic, OpenAI, Google), released in the last
// year, are added. Models models.dev doesn't know keep their price. Set SKIP_PRICES=1 to
// release without refreshing (e.g. offline).
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const FILE = "src-tauri/src/usage/price.rs";
const URL = "https://models.dev/api.json";
const MESSAGE = "chore(usage): refresh built-in prices";
/// Same order as `VENDORS` in price.rs: a vendor's own listing beats resellers'.
const VENDORS = [
  "anthropic", "openai", "google", "deepseek", "moonshotai", "moonshotai-cn", "zhipuai", "zai", "xai", "mistral",
  "alibaba", "alibaba-cn", "minimax", "minimax-cn", "xiaomi", "meta", "cohere", "amazon-bedrock",
];
/// Vendors whose new models are added, by the comment heading their part of the list.
const SECTIONS = { anthropic: "Anthropic", openai: "OpenAI", google: "Google" };
/// Not chat models an agent calls, moving aliases (`-latest`), or variants priced elsewhere.
const SKIP = /preview|exp|live|tts|transcribe|embed|image|audio|realtime|search|computer-use|deep-research|latest|healthcare|@|:/;
const MAX_AGE_DAYS = 365;

/// Same as `normalize` in price.rs.
export function normalize(model) {
  let m = model.trim().toLowerCase();
  const slash = m.lastIndexOf("/");
  if (slash >= 0) m = m.slice(slash + 1);
  const br = m.indexOf("[");
  if (br >= 0) m = m.slice(0, br);
  m = m.replace(/-20\d\d-\d\d-\d\d$/, "");
  m = m.replace(/[@-]20\d{6}$/, "");
  return m.trim();
}

const num = (x) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
const priceOf = (cost) => [num(cost.input), num(cost.output), num(cost.cache_read), num(cost.cache_write)];

/// Prices per normalized model, picked like `parse_models_dev` in price.rs.
export function pricesFrom(catalog) {
  const rank = (id) => (VENDORS.includes(id) ? VENDORS.indexOf(id) : VENDORS.length);
  const ids = Object.keys(catalog).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  const out = new Map();
  for (const id of ids) {
    const models = catalog[id]?.models;
    if (!models || typeof models !== "object") continue;
    const vendor = rank(id) < VENDORS.length;
    for (const [mid, m] of Object.entries(models)) {
      if (!m?.cost || typeof m.cost !== "object") continue;
      const price = priceOf(m.cost);
      if (!vendor && price[0] === 0 && price[1] === 0) continue;
      const key = normalize(m.id ?? mid);
      if (key && !out.has(key)) out.set(key, price);
    }
  }
  return out;
}

/// Same as `Table::find` in price.rs.
function find(table, model) {
  if (table.has(model)) return table.get(model);
  let best = null;
  for (const k of table.keys()) {
    const rest = model.startsWith(k + "-") ? model.slice(k.length + 1) : null;
    if (rest && !/^\d/.test(rest) && (!best || k.length > best.length)) best = k;
  }
  return best ? table.get(best) : undefined;
}

const fmt = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const entryLine = (model, p) => `    ("${model}", p(${p.map(fmt).join(", ")})),`;
const ENTRY = /^\s*\("([^"]+)",\s*p\(([^)]*)\)\),\s*$/;

/// The new source and what changed.
export function refresh(source, catalog, now = Date.now()) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith("const BUILTIN: &[(&str, Price)] = &["));
  const end = start < 0 ? -1 : lines.findIndex((l, i) => i > start && l.trim() === "];");
  if (start < 0 || end < 0) throw new Error(`${FILE}: BUILTIN list not found`);
  const prices = pricesFrom(catalog);
  const table = new Map();
  const updated = [];
  const unknown = [];
  const body = lines.slice(start + 1, end).map((line) => {
    const m = ENTRY.exec(line);
    if (!m) return line;
    const [, model, args] = m;
    const old = args.split(",").map((x) => Number(x.trim()));
    const fresh = prices.get(model);
    const p = fresh && fresh[0] > 0 && fresh[1] > 0 ? fresh : old;
    if (!fresh) unknown.push(model);
    else if (p.some((x, i) => x !== old[i])) updated.push(`${model}: ${old.join("/")} -> ${p.join("/")}`);
    table.set(model, p);
    return entryLine(model, p);
  });
  const added = [];
  for (const [vendor, section] of Object.entries(SECTIONS)) {
    const fresh = [];
    for (const m of Object.values(catalog[vendor]?.models ?? {})) {
      const key = normalize(m?.id ?? "");
      const released = Date.parse(m?.release_date ?? "");
      if (!key || SKIP.test(key) || table.has(key) || !m.cost || m.tool_call !== true) continue;
      if (m.modalities?.output && m.modalities.output.join() !== "text") continue;
      if (!(now - released <= MAX_AGE_DAYS * 864e5)) continue;
      const p = priceOf(m.cost);
      if (p[0] === 0 || p[1] === 0) continue;
      // Already priced the same through a shorter id (`gemini-4-neon` for `gemini-4-neon-001`).
      const covered = find(table, key);
      if (covered && covered.every((x, i) => x === p[i])) continue;
      fresh.push({ key, p, released });
    }
    fresh.sort((a, b) => b.released - a.released || (a.key < b.key ? -1 : 1));
    const at = body.findIndex((l) => l.trim() === `// ${section}`);
    if (at < 0 || fresh.length === 0) continue;
    body.splice(at + 1, 0, ...fresh.map((f) => entryLine(f.key, f.p)));
    for (const f of fresh) {
      table.set(f.key, f.p);
      added.push(`${f.key}: ${f.p.join("/")}`);
    }
  }
  const text = [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join(eol);
  return { text, updated, added, unknown };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (process.env.SKIP_PRICES === "1") {
    console.log("prices: skipped (SKIP_PRICES=1)");
    return;
  }
  let catalog;
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    catalog = await res.json();
  } catch (e) {
    console.error(`prices: can't fetch ${URL}: ${e.message}\nSet SKIP_PRICES=1 to release without refreshing the built-in prices.`);
    process.exit(1);
  }
  const source = readFileSync(FILE, "utf8");
  const { text, updated, added, unknown } = refresh(source, catalog);
  for (const u of updated) console.log(`prices: updated ${u}`);
  for (const a of added) console.log(`prices: added ${a}`);
  if (unknown.length) console.log(`prices: not on models.dev, kept: ${unknown.join(", ")}`);
  if (text === source) {
    console.log("prices: built-in list is up to date");
    return;
  }
  if (args.has("--dry-run")) {
    console.log("prices: --dry-run, nothing written");
    return;
  }
  writeFileSync(FILE, text);
  console.log(`prices: wrote ${FILE}`);
  if (args.has("--commit")) {
    execFileSync("git", ["add", FILE], { stdio: "inherit" });
    execFileSync("git", ["commit", "-m", MESSAGE, "--", FILE], { stdio: "inherit" });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
