//! Codex (desktop + CLI share `~/.codex/config.toml`).
//! Model picker contents come from the catalog named by `model_catalog_json`;
//! each entry's `visibility` ("list" | "hide") decides whether it shows up.
//! Provider keys live in `~/.codex/.env` under the provider's `env_key`.

use super::msg;
use super::{Plan, Endpoint};
use crate::dotenv;
use crate::i18n::l;
use crate::model::*;
use crate::process::Install;
use crate::store;
use crate::util::*;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::PathBuf;
use toml_edit::{value, Array, DocumentMut, Item, Table, TableLike};

pub const ID: &str = "codex";
pub const NAME: &str = "Codex";
const EFFORTS: [&str; 7] = ["low", "medium", "high", "xhigh", "persistent", "ultra", "max"];

fn inject_file() -> &'static str {
    l("AgentPlus · Codex UI injection", "AgentPlus · Codex 界面注入")
}

/// A UI injection AgentPlus applies when it restarts the desktop app: the setting key,
/// the store flag, the (en, zh) diff lines for turning it on and off, and the injection
/// it can't be combined with (turned off when this one is turned on).
pub struct Injection {
    pub key: &'static str,
    flag: &'static str,
    on: (&'static str, &'static str),
    off: (&'static str, &'static str),
    excludes: Option<&'static str>,
}

/// Fast display, full model names, send after the quota runs out, hidden usage banners,
/// dropping the "GPT-" prefix under the official sign-in mix, smoother scrolling, startup on
/// network errors, and unlocking sign-in features.
pub const INJECTIONS: [Injection; 8] = [
    Injection {
        key: "fast_inject",
        flag: "fastInject",
        on: ("+ Enable Fast display injection (takes effect after restarting Codex via AgentPlus)", "+ 启用 Fast 显示注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable Fast display injection", "- 停用 Fast 显示注入"),
        excludes: None,
    },
    Injection {
        key: "full_names",
        flag: "fullModelNames",
        on: ("+ Enable full model name injection (takes effect after restarting Codex via AgentPlus)", "+ 启用完整模型名注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable full model name injection", "- 停用完整模型名注入"),
        excludes: Some("short_names"),
    },
    Injection {
        key: "quota_unlock",
        flag: "quotaUnlock",
        on: ("+ Enable send-after-quota injection (takes effect after restarting Codex via AgentPlus)", "+ 启用额度用完仍可发送注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable send-after-quota injection", "- 停用额度用完仍可发送注入"),
        excludes: None,
    },
    Injection {
        key: "hide_usage_banner",
        flag: "hideUsageBanner",
        on: ("+ Enable hide-usage-banner injection (takes effect after restarting Codex via AgentPlus)", "+ 启用隐藏用量提示横幅注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable hide-usage-banner injection", "- 停用隐藏用量提示横幅注入"),
        excludes: None,
    },
    Injection {
        key: "short_names",
        flag: "shortModelNames",
        on: ("+ Enable GPT- prefix dropping injection (takes effect after restarting Codex via AgentPlus)", "+ 启用省略 GPT- 前缀注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable GPT- prefix dropping injection", "- 停用省略 GPT- 前缀注入"),
        excludes: Some("full_names"),
    },
    Injection {
        key: "smooth_scroll",
        flag: "smoothScroll",
        on: ("+ Enable smoother scrolling injection (takes effect after restarting Codex via AgentPlus)", "+ 启用滚动优化注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable smoother scrolling injection", "- 停用滚动优化注入"),
        excludes: None,
    },
    Injection {
        key: "quick_start",
        flag: "quickStart",
        on: ("+ Enable startup-on-network-errors injection (takes effect after restarting Codex via AgentPlus)", "+ 启用启动网络异常优化注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable startup-on-network-errors injection", "- 停用启动网络异常优化注入"),
        excludes: None,
    },
    Injection {
        key: "local_plugins",
        flag: "localPlugins",
        on: ("+ Enable unlock-sign-in-features injection (takes effect after restarting Codex via AgentPlus)", "+ 启用解锁登录功能注入（通过 AgentPlus 重启 Codex 后生效）"),
        off: ("- Disable unlock-sign-in-features injection", "- 停用解锁登录功能注入"),
        excludes: None,
    },
];

/// Which injections are on, in `INJECTIONS` order.
fn injections_on(store: &Value) -> [bool; 8] {
    INJECTIONS.map(|i| store::get_flag(store, ID, i.flag))
}
/// Codex writes the catalog's Fast tier id ("priority") when Fast is picked in its menu.
const FAST_TIER: &str = "priority";

pub const MARKER: &str = "config.toml";
pub const WSL_SCRIPT: &str = "codex --version 2>/dev/null; pgrep -x codex >/dev/null && echo @running; true";
pub const WSL_MARKER: &str = ".codex";

/// `$CODEX_HOME` (Windows side only), else `~/.codex`.
pub fn default_dir() -> PathBuf {
    crate::env::agent_var("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".codex"))
}

/// The folder picked in AgentPlus, else the default.
pub fn codex_home() -> PathBuf {
    super::dir_override(ID).unwrap_or_else(default_dir)
}

/// The desktop app (MSIX package).
pub fn detect() -> Install {
    crate::process::detect_codex()
}

pub(crate) fn config_path() -> PathBuf {
    codex_home().join("config.toml")
}

fn env_path() -> PathBuf {
    codex_home().join(".env")
}

pub(crate) fn load_doc() -> Result<(DocumentMut, TextMeta)> {
    let (text, meta) = read_text(&config_path())?;
    let doc = text.parse::<DocumentMut>().map_err(|e| anyhow!(tr!("Couldn't parse config.toml: {e}", "config.toml 解析失败：{e}")))?;
    Ok((doc, meta))
}

/// The catalog file named by `model_catalog_json` (a Linux path in WSL mode, `~/…`).
pub(crate) fn catalog_path(doc: &DocumentMut) -> Option<PathBuf> {
    doc.get("model_catalog_json").and_then(|i| i.as_str()).map(crate::env::resolve_path)
}

fn str_list(item: Option<&Item>) -> Option<Vec<String>> {
    item.and_then(|i| i.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
}

fn desktop_bool(doc: &DocumentMut, key: &str, default: bool) -> bool {
    doc.get("desktop").and_then(|t| t.get(key)).and_then(|v| v.as_bool()).unwrap_or(default)
}

/// Codex's Reduce motion setting (Settings › General › Appearance).
const REDUCED_MOTION: &str = "reduced-motion-preference";
const MOTION_PREFS: [&str; 3] = ["system", "on", "off"];

/// An unknown value counts as the default, as in Codex.
fn reduced_motion(doc: &DocumentMut) -> &str {
    let v = doc.get("desktop").and_then(|t| t.get(REDUCED_MOTION)).and_then(|v| v.as_str()).unwrap_or_default();
    MOTION_PREFS.into_iter().find(|p| *p == v).unwrap_or(MOTION_PREFS[0])
}

fn efforts(doc: &DocumentMut) -> Vec<String> {
    str_list(doc.get("desktop").and_then(|t| t.get("enabled-reasoning-efforts")))
        .unwrap_or_else(|| vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()])
}

fn status_line(doc: &DocumentMut) -> Option<Vec<String>> {
    str_list(doc.get("tui").and_then(|t| t.get("status_line")))
}

fn service_tier(doc: &DocumentMut) -> String {
    doc.get("service_tier").and_then(|v| v.as_str()).unwrap_or("default").to_string()
}

fn is_fast_tier(t: &str) -> bool {
    t == FAST_TIER || t == "fast"
}

/// The model field for a catalog entry's speed modes (see `mfields::CODEX`): chips of tier ids.
const TIERS_FIELD: &str = "service_tiers";
/// Codex 26.1007+ shows Ultrafast for a tier with this id (or the name "Ultrafast").
const ULTRAFAST_TIER: &str = "ultrafast";

/// A `service_tiers` entry as a chip: Fast and Ultrafast the way Codex recognizes them
/// (by id, or by name), anything else by its id.
fn tier_chip(t: &Value) -> Option<String> {
    let id = t.get("id").and_then(|x| x.as_str()).unwrap_or_default();
    let name = t.get("name").and_then(|x| x.as_str()).unwrap_or_default().trim().to_lowercase();
    if is_fast_tier(id) || name == "fast" || name == "priority" {
        Some(FAST_TIER.into())
    } else if id == ULTRAFAST_TIER || name == ULTRAFAST_TIER {
        Some(ULTRAFAST_TIER.into())
    } else {
        (!id.is_empty()).then(|| id.to_string())
    }
}

/// Speed-mode chips of a catalog entry; None when it has only the standard speed. Older
/// catalogs mark Fast with `additional_speed_tiers: ["fast"]` instead.
fn read_tiers(entry: &Value) -> Option<Value> {
    let mut out: Vec<String> = vec![];
    let mut add = |c: String| {
        if !out.contains(&c) {
            out.push(c);
        }
    };
    match entry.get("service_tiers") {
        Some(Value::Array(a)) => a.iter().filter_map(tier_chip).for_each(&mut add),
        Some(t @ Value::Object(_)) => tier_chip(t).into_iter().for_each(&mut add),
        _ => {}
    }
    if entry.get("additional_speed_tiers").and_then(|x| x.as_array()).is_some_and(|a| a.iter().any(|x| x == "fast")) {
        add(FAST_TIER.into());
    }
    (!out.is_empty()).then(|| json!(out))
}

/// Makes the entry offer exactly the `want` speed modes (None = standard only). Kept tiers keep
/// their entry as it is; new ones get Codex's own label and description.
fn write_tiers(entry: &mut Value, want: Option<&Value>) -> Option<String> {
    let want: Vec<String> = want.and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let before = read_tiers(entry);
    let old: Vec<Value> = match entry.get("service_tiers") {
        Some(Value::Array(a)) => a.clone(),
        Some(t @ Value::Object(_)) => vec![t.clone()],
        _ => vec![],
    };
    let mut tiers: Vec<Value> = old.into_iter().filter(|t| tier_chip(t).is_some_and(|c| want.contains(&c))).collect();
    for c in &want {
        if !tiers.iter().any(|t| tier_chip(t).as_ref() == Some(c)) {
            let name = match c.as_str() {
                FAST_TIER => "Fast",
                ULTRAFAST_TIER => "Ultrafast",
                other => other,
            };
            // An empty description makes Codex show its own (translated) one.
            tiers.push(json!({ "id": c, "name": name, "description": "" }));
        }
    }
    entry["service_tiers"] = Value::Array(tiers);
    // The older marker for Fast follows it.
    let fast = want.iter().any(|c| c == FAST_TIER);
    if let Some(a) = entry.get_mut("additional_speed_tiers").and_then(|x| x.as_array_mut()) {
        let has = a.iter().any(|x| x == "fast");
        if fast && !has {
            a.push(json!("fast"));
        } else if !fast && has {
            a.retain(|x| x != "fast");
        }
    }
    let after = read_tiers(entry);
    (after != before).then(|| match &after {
        Some(v) => format!("service_tiers = {v}"),
        None => tr!("service_tiers: standard speed only", "service_tiers：只保留标准速度"),
    })
}

/// A catalog entry's model fields, speed modes included.
fn read_extra(entry: &Value) -> crate::mfields::Extra {
    let mut x = crate::mfields::read(entry, crate::mfields::CODEX);
    if let Some(t) = read_tiers(entry) {
        x.insert(TIERS_FIELD.into(), t);
    }
    x
}

/// Applies model fields to a catalog entry, speed modes included. One line per change.
fn write_extra(entry: &mut Value, extra: &crate::mfields::Extra) -> Result<Vec<String>> {
    let mut rest = extra.clone();
    let tiers = rest.remove(TIERS_FIELD);
    if let Some(t) = &tiers {
        crate::mfields::check(crate::mfields::CODEX, TIERS_FIELD, t)?;
    }
    let mut lines = crate::mfields::write(entry, crate::mfields::CODEX, &rest)?;
    if let Some(t) = tiers {
        lines.extend(write_tiers(entry, Some(&t).filter(|t| !t.is_null())));
    }
    Ok(lines)
}

/// The raw `model_provider` value in config.toml.
pub fn configured_provider(doc: &DocumentMut) -> String {
    doc.get("model_provider").and_then(|v| v.as_str()).unwrap_or("openai").to_string()
}

/// Fixed-id mode: `model_provider` stays `agentplus` and switching only rewrites
/// `[model_providers.agentplus]`, so sessions never change provider. The mode is
/// on exactly when config.toml points at it — no separate flag to drift.
pub const FIXED_ID: &str = "agentplus";

fn provider_item<'a>(doc: &'a DocumentMut, id: &str) -> Option<&'a Item> {
    doc.get("model_providers").and_then(|t| t.get(id))
}

fn provider_str(doc: &DocumentMut, id: &str, key: &str) -> Option<String> {
    provider_item(doc, id).and_then(|t| t.get(key)).and_then(|v| v.as_str()).map(String::from)
}

/// The protocol a provider speaks: "chat" for `wire_api = "chat"`, else Codex's default "responses".
fn wire_api(item: &Item) -> &'static str {
    if item.get("wire_api").and_then(|v| v.as_str()) == Some("chat") { "chat" } else { "responses" }
}

fn provider_mut<'a>(doc: &'a mut DocumentMut, id: &str) -> Result<&'a mut dyn TableLike> {
    doc.get_mut("model_providers")
        .and_then(|t| t.get_mut(id))
        .and_then(|t| t.as_table_like_mut())
        .ok_or_else(|| msg::no_provider(id))
}

fn not_a_table(name: &str) -> anyhow::Error {
    anyhow!(tr!("{name} in config.toml is not a table", "config.toml 里的 {name} 不是表"))
}

/// A top-level section (`[tui]`, `[desktop]`) to edit: an existing table or inline table as
/// it is, a new `[name]` table when missing. Anything else is an error (indexing would panic).
fn section_mut<'a>(doc: &'a mut DocumentMut, name: &str) -> Result<&'a mut dyn TableLike> {
    if doc.get(name).is_none() {
        doc.insert(name, Item::Table(Table::new()));
    }
    doc.get_mut(name).and_then(|i| i.as_table_like_mut()).ok_or_else(|| not_a_table(name))
}

/// `t[key] = item`: an existing key keeps its place and formatting (`insert` would reset it).
fn set_key(t: &mut dyn TableLike, key: &str, item: Item) {
    *t.entry(key).or_insert(Item::None) = item;
}

/// Sets `model_providers.<id>`, in the style the file already uses: a `[model_providers.x]`
/// table, or an entry of an inline `model_providers = { … }` (where a table item would be
/// silently dropped by toml_edit).
fn put_provider(doc: &mut DocumentMut, id: &str, item: Item) -> Result<()> {
    if doc.get("model_providers").is_none() {
        let mut t = Table::new();
        t.set_implicit(true);
        doc["model_providers"] = Item::Table(t);
    }
    match doc.get_mut("model_providers") {
        Some(Item::Table(t)) => {
            t.insert(id, match item {
                Item::Value(toml_edit::Value::InlineTable(it)) => Item::Table(it.into_table()),
                other => other,
            });
        }
        Some(Item::Value(toml_edit::Value::InlineTable(it))) => {
            let v = match item {
                Item::Table(t) => toml_edit::Value::InlineTable(t.into_inline_table()),
                Item::Value(v) => v,
                _ => return Err(anyhow!(tr!("The config of provider {id} is invalid", "供应商 {id} 的配置无效"))),
            };
            it.insert(id, v);
        }
        _ => return Err(not_a_table("model_providers")),
    }
    Ok(())
}

/// A provider field's value as it reads in config.toml, for diff lines.
fn field_text(item: &Item) -> String {
    let mut v = match item {
        Item::Value(v) => v.clone(),
        Item::Table(t) => {
            let mut it = t.clone().into_inline_table();
            it.fmt();
            toml_edit::Value::InlineTable(it)
        }
        other => return other.to_string().trim().to_string(),
    };
    v.decor_mut().clear();
    v.to_string()
}

fn provider_fields(item: Option<&Item>) -> Vec<(String, String)> {
    item.and_then(|i| i.as_table_like())
        .map(|t| t.iter().map(|(k, v)| (k.to_string(), field_text(v))).collect())
        .unwrap_or_default()
}

/// Diff lines for rewriting a provider table from `old` to `new` fields; true when anything differs.
fn push_field_diff(diff: &mut Diff, file: &str, id: &str, old: &[(String, String)], new: &[(String, String)]) -> bool {
    let mut changed = false;
    for (k, v) in new {
        match old.iter().find(|(ok, _)| ok == k) {
            Some((_, ov)) if ov == v => continue,
            Some((_, ov)) => diff.push(file, format!("[model_providers.{id}] {k} = {ov} → {v}"), true),
            None => diff.push(file, format!("[model_providers.{id}] + {k} = {v}"), true),
        }
        changed = true;
    }
    for (k, _) in old.iter().filter(|(k, _)| !new.iter().any(|(nk, _)| nk == k)) {
        diff.push(file, format!("[model_providers.{id}] - {k}"), false);
        changed = true;
    }
    changed
}

/// Copies `provider`'s table into `[model_providers.agentplus]` and points
/// `model_provider` at it. Returns whether config.toml changed.
fn mirror(doc: &mut DocumentMut, provider: &str, store: &mut Value, diff: &mut Diff, cfg_file: &str) -> Result<bool> {
    if provider == "openai" {
        return Err(anyhow!(l("The OpenAI official account can't use the fixed ID; switch to a custom provider first", "OpenAI 官方账号不能使用固定 ID，请先切换到自定义供应商")));
    }
    let mut table = provider_item(doc, provider).cloned().ok_or_else(|| msg::no_provider(provider))?;
    if let Some(t) = table.as_table_like_mut() {
        t.insert("name", value(format!("AgentPlus（{provider}）")));
    }
    let old = provider_item(doc, FIXED_ID);
    let fresh = old.is_none();
    let old = provider_fields(old);
    let new = provider_fields(Some(&table));
    let mut changed = false;
    let raw = configured_provider(doc);
    if raw != FIXED_ID {
        doc["model_provider"] = value(FIXED_ID);
        diff.push(cfg_file, format!("model_provider = \"{raw}\" → \"{FIXED_ID}\""), true);
        changed = true;
    }
    if fresh {
        diff.push(cfg_file, tr!("+ [model_providers.{FIXED_ID}] (copied from \"{provider}\")", "+ [model_providers.{FIXED_ID}]（复制自「{provider}」）"), true);
    }
    if push_field_diff(diff, cfg_file, FIXED_ID, &old, &new) {
        put_provider(doc, FIXED_ID, table)?;
        changed = true;
    }
    store::set_str(store, ID, "fixedSource", provider);
    Ok(changed)
}

/// Which user-defined provider is effectively active (resolves the fixed-id mirror).
fn current_provider(doc: &DocumentMut, store: &Value) -> String {
    let raw = configured_provider(doc);
    if raw != FIXED_ID {
        return raw;
    }
    if let Some(src) = store::get_str(store, ID, "fixedSource") {
        return src;
    }
    // Fall back to matching the mirror's base_url against the real providers.
    let mirror = provider_str(doc, FIXED_ID, "base_url");
    doc.get("model_providers")
        .and_then(|t| t.as_table_like())
        .and_then(|t| {
            t.iter()
                .find(|(k, v)| *k != FIXED_ID && v.get("base_url").and_then(|b| b.as_str()) == mirror.as_deref())
                .map(|(k, _)| k.to_string())
        })
        .unwrap_or(raw)
}

// ---------------------------------------------------------------- ~/.codex/.env

/// For writing: fails when the file exists but can't be read.
fn read_env_checked() -> Result<(Vec<String>, TextMeta)> {
    read_text_or_new(&env_path()).map(|(t, m)| (t.lines().map(String::from).collect(), m))
}

fn read_env() -> (Vec<String>, TextMeta) {
    read_env_checked().unwrap_or((vec![], TextMeta::NEW))
}

/// Whether dotenvy (Codex's .env loader) parses `name` as a key: a letter or `_` first, then
/// letters, digits, `_` or `.`. It skips any other line, `1_API_KEY=…` among them.
fn dotenvy_key(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
}

/// Codex skips ~/.codex/.env keys whose ASCII-uppercased name starts with `CODEX_`
/// (codex-rs/arg0 `load_dotenv`), and dotenvy those it can't parse, so such an env_key only
/// works from the process environment.
fn codex_ignores_in_file(name: &str) -> bool {
    name.to_ascii_uppercase().starts_with("CODEX_") || !dotenvy_key(name)
}

/// An env_key as Codex sees it, and whether it comes from ~/.codex/.env. Codex sets every
/// pair of that file into its environment in order, so the file beats the process
/// environment (an assignment there wins even when empty) and the last assignment of a key
/// wins — except for `CODEX_` names and ones dotenvy can't parse, which it never reads from
/// the file.
fn env_lookup(name: &str) -> Option<(String, bool)> {
    let file = if codex_ignores_in_file(name) {
        None
    } else {
        dotenv::get_last(&read_env().0.join("\n"), name)
    };
    match file {
        Some(v) => Some((v, true)),
        None => crate::env::agent_var(name).map(|v| (v, false)),
    }
}

/// Sets `name` to `val` so Codex (dotenvy) reads it back: the value is quoted when it needs
/// to be, and later duplicates of the key are dropped (they would win over the rewritten line).
fn set_env(lines: &mut Vec<String>, name: &str, val: &str) {
    *lines = dotenv::set_dotenvy(&lines.join("\n"), name, val).lines().map(String::from).collect();
}

/// A new key variable must not replace another provider's key or an unrelated .env entry.
/// Read the pending document and lines too, so allocations within one plan stay distinct.
fn new_env_key(doc: &DocumentMut, lines: &[String], id: &str) -> String {
    let mut used: std::collections::HashSet<String> = lines.iter().filter_map(|l| dotenv::line_key(l)).map(str::to_ascii_uppercase).collect();
    if let Some(providers) = doc.get("model_providers").and_then(|p| p.as_table_like()) {
        for (_, p) in providers.iter() {
            if let Some(k) = p.get("env_key").and_then(|v| v.as_str()) {
                used.insert(k.trim().to_ascii_uppercase());
            }
            if let Some(headers) = p.get("env_http_headers").and_then(|h| h.as_table_like()) {
                used.extend(headers.iter().filter_map(|(_, v)| v.as_str()).map(|k| k.trim().to_ascii_uppercase()));
            }
        }
    }
    // Only letters, digits and `_`; Codex skips CODEX_ variables and ones starting with a digit
    // (a provider named "1") in .env, so those get a prefix it will load.
    let base = crate::adapters::pimodels::dsh_key_ref(id);
    let base = if codex_ignores_in_file(&base) { format!("AGENTPLUS_{base}") } else { base };
    let mut name = base.clone();
    let mut suffix = 2;
    while used.contains(&name) || crate::env::agent_var(&name).is_some() {
        name = format!("{base}_{suffix}");
        suffix += 1;
    }
    name
}

/// The lower-case `host:port` of an address, for telling one party from another (two local
/// servers differ by port).
pub(crate) fn host_of_url(url: &str) -> Option<String> {
    let u = url::Url::parse(url.trim()).ok()?;
    Some(format!("{}:{}", u.host_str()?.to_ascii_lowercase(), u.port_or_known_default().unwrap_or(0)))
}

/// Whether a provider other than `id` (the fixed-id mirror aside: it copies one) at another
/// host than `base` reads variable `name`, as its `env_key` or in `env_http_headers`.
fn env_shared(doc: &DocumentMut, id: &str, name: &str, base: &str) -> bool {
    let Some(providers) = doc.get("model_providers").and_then(|p| p.as_table_like()) else { return false };
    let same = |v: &str| v.trim().eq_ignore_ascii_case(name.trim());
    let host = host_of_url(base);
    providers.iter().filter(|(k, _)| *k != id && *k != FIXED_ID).any(|(_, p)| {
        let reads = p.get("env_key").and_then(|v| v.as_str()).is_some_and(same)
            || p.get("env_http_headers").and_then(|h| h.as_table_like()).is_some_and(|h| h.iter().any(|(_, v)| v.as_str().is_some_and(same)));
        reads && p.get("base_url").and_then(|v| v.as_str()).and_then(host_of_url) != host
    })
}

/// Where the key comes from (an empty `KEY=` in .env is not a key).
fn key_status(name: &str) -> &'static str {
    match env_lookup(name) {
        Some((v, from_file)) if !v.is_empty() => {
            if from_file {
                l("set in ~/.codex/.env", "已在 ~/.codex/.env 配置")
            } else {
                l("set in system environment variables", "已在系统环境变量配置")
            }
        }
        _ => l("not found; requests will fail", "未找到，请求会失败"),
    }
}

// ---------------------------------------------------------------- ~/.codex/auth.json

#[derive(Debug, PartialEq, Clone, Copy, Default)]
enum SignIn {
    ChatGpt,
    ApiKey,
    #[default]
    None,
    /// Credentials kept in the OS keyring; AgentPlus can't tell.
    Unknown,
}

impl SignIn {
    /// Stable id for the UI (`AgentState::sign_in`).
    fn id(self) -> &'static str {
        match self {
            SignIn::ChatGpt => "chatgpt",
            SignIn::ApiKey => "apikey",
            SignIn::None => "none",
            SignIn::Unknown => "unknown",
        }
    }
}

/// What ~/.codex/auth.json says: how Codex is signed in, and the API key when it is signed in with one.
#[derive(Debug, Default)]
struct Auth {
    sign_in: SignIn,
    api_key: Option<String>,
}

/// How Codex is signed in, following its own rule: an explicit `auth_mode` wins,
/// otherwise a non-empty `OPENAI_API_KEY` means API-key mode.
fn read_auth(doc: &DocumentMut) -> Auth {
    let Ok((v, _)) = read_json(&codex_home().join("auth.json")) else {
        let store = doc.get("cli_auth_credentials_store").and_then(|v| v.as_str()).unwrap_or("file");
        return Auth { sign_in: if store == "file" { SignIn::None } else { SignIn::Unknown }, api_key: None };
    };
    auth_from(&v)
}

fn auth_from(v: &Value) -> Auth {
    let sign_in = sign_in_from(v);
    let api_key = v.get("OPENAI_API_KEY").and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|_| sign_in == SignIn::ApiKey);
    Auth { sign_in, api_key }
}

/// Signed in with a ChatGPT account (what Codex needs to download the official model list).
pub(crate) fn chatgpt_signed_in() -> bool {
    read_json(&codex_home().join("auth.json")).is_ok_and(|(v, _)| sign_in_from(&v) == SignIn::ChatGpt)
}

fn sign_in_from(v: &Value) -> SignIn {
    let key = v.get("OPENAI_API_KEY").and_then(|x| x.as_str()).is_some_and(|x| !x.trim().is_empty());
    let tokens = v.get("tokens").and_then(|t| t.get("refresh_token").or_else(|| t.get("access_token"))).and_then(|x| x.as_str()).is_some_and(|x| !x.is_empty());
    match v.get("auth_mode").and_then(|x| x.as_str()) {
        Some("chatgpt") | Some("chatgptAuthTokens") if tokens => SignIn::ChatGpt,
        Some("apikey") | Some("apiKey") if key => SignIn::ApiKey,
        Some(_) => SignIn::None,
        None if key => SignIn::ApiKey,
        None if tokens => SignIn::ChatGpt,
        None => SignIn::None,
    }
}

// ---------------------------------------------------------------- where a provider's key is

/// Where Codex takes a provider's key from, in its own order: `env_key` (which then has to be
/// set), `experimental_bearer_token`, and, for a provider with `requires_openai_auth`, its
/// sign-in in auth.json. AgentPlus keeps keys the first way (in ~/.codex/.env); the others
/// come from hand edits or other tools.
#[derive(Debug, PartialEq)]
enum KeySource {
    /// `env_key`, set in ~/.codex/.env (`from_file`) or in the environment.
    Env { from_file: bool },
    /// `env_key` names a variable that is set nowhere: Codex's requests fail.
    EnvMissing(String),
    /// `experimental_bearer_token` in config.toml.
    Bearer,
    /// `Authorization = "Bearer …"` in the provider's `http_headers`.
    Header,
    /// Some other credential header (`x-api-key`, one taken from the environment…).
    OtherHeader,
    /// `OPENAI_API_KEY` of auth.json: Codex is signed in with an API key, and the provider
    /// (the current one: the file holds one key) has `requires_openai_auth`.
    SignIn,
    /// `requires_openai_auth` under a ChatGPT sign-in, and no key: Codex sends the account's token.
    ChatGptToken,
    /// `requires_openai_auth` with the sign-in in the OS keyring: can't tell.
    Keyring,
    None,
}

/// A provider's key: where Codex takes it from, and the key when AgentPlus can read it.
#[derive(Debug)]
struct KeyInfo {
    source: KeySource,
    key: Option<String>,
}

/// Header names that carry credentials.
fn credential_header(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "authorization" || n.contains("key") || n.contains("token")
}

/// The token of an `Authorization = "Bearer …"` entry in `http_headers`.
fn header_bearer(item: &Item) -> Option<String> {
    let h = item.get("http_headers")?.as_table_like()?;
    h.iter().find_map(|(k, v)| {
        let v = v.as_str()?.trim();
        let token = v.get(..7).filter(|p| k.eq_ignore_ascii_case("authorization") && p.eq_ignore_ascii_case("bearer "))?;
        Some(v[token.len()..].trim().to_string()).filter(|t| !t.is_empty())
    })
}

/// Where provider `id`'s key comes from; `current` when Codex is using it now.
fn key_info(doc: &DocumentMut, id: &str, current: bool, auth: &Auth) -> KeyInfo {
    let none = |source| KeyInfo { source, key: None };
    let Some(item) = provider_item(doc, id) else { return none(KeySource::None) };
    let get = |k: &str| item.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty()).map(String::from);
    if let Some(name) = get("env_key") {
        return match env_lookup(&name) {
            Some((v, from_file)) if !v.trim().is_empty() => KeyInfo { source: KeySource::Env { from_file }, key: Some(v) },
            _ => none(KeySource::EnvMissing(name)),
        };
    }
    if let Some(k) = get("experimental_bearer_token") {
        return KeyInfo { source: KeySource::Bearer, key: Some(k) };
    }
    if let Some(k) = header_bearer(item) {
        return KeyInfo { source: KeySource::Header, key: Some(k) };
    }
    let headers = ["http_headers", "env_http_headers"]
        .iter()
        .any(|h| item.get(h).and_then(|t| t.as_table_like()).is_some_and(|t| t.iter().any(|(k, _)| credential_header(k))));
    if headers {
        return none(KeySource::OtherHeader);
    }
    if !current || !item.get("requires_openai_auth").and_then(|v| v.as_bool()).unwrap_or(false) {
        return none(KeySource::None);
    }
    match auth.sign_in {
        SignIn::ApiKey => KeyInfo { source: KeySource::SignIn, key: auth.api_key.clone() },
        SignIn::ChatGpt => none(KeySource::ChatGptToken),
        SignIn::Unknown => none(KeySource::Keyring),
        SignIn::None => none(KeySource::None),
    }
}

/// The API key row of a provider's details.
fn key_text(source: &KeySource, env_key: Option<&str>) -> String {
    match source {
        KeySource::Env { .. } | KeySource::EnvMissing(_) => {
            let k = env_key.unwrap_or_default();
            tr!("Environment variable {k} · {}", "环境变量 {k} · {}", key_status(k))
        }
        KeySource::Bearer => l("experimental_bearer_token in config.toml (not where AgentPlus keeps keys)", "config.toml 的 experimental_bearer_token（不是 AgentPlus 存放密钥的位置）").into(),
        KeySource::Header => l("Authorization header in config.toml (http_headers; not where AgentPlus keeps keys)", "config.toml 的 Authorization 请求头（http_headers，不是 AgentPlus 存放密钥的位置）").into(),
        KeySource::OtherHeader => l("Custom request headers in config.toml", "config.toml 里的自定义请求头").into(),
        KeySource::SignIn => l("The API key Codex is signed in with (~/.codex/auth.json)", "Codex 登录用的 API Key（~/.codex/auth.json）").into(),
        KeySource::ChatGptToken => l("None of its own · Codex sends the ChatGPT sign-in token", "没有自己的密钥 · Codex 会发送 ChatGPT 登录凭据").into(),
        KeySource::Keyring => l("Codex's sign-in (kept in the system keyring)", "Codex 的登录凭据（在系统钥匙串里）").into(),
        KeySource::None => l("env_key not set", "未设置 env_key").into(),
    }
}

/// Where a key AgentPlus moves to ~/.codex/.env came from, for the diff.
fn moved_from(source: &KeySource) -> &'static str {
    match source {
        KeySource::Bearer => l("from experimental_bearer_token in config.toml", "来自 config.toml 的 experimental_bearer_token"),
        KeySource::Header => l("from the Authorization header in config.toml", "来自 config.toml 的 Authorization 请求头"),
        KeySource::Env { .. } => l("moved from a variable name Codex can't read in ~/.codex/.env", "移自 ~/.codex/.env 里 Codex 读不到的变量名"),
        _ => l("copied from Codex's API key sign-in (~/.codex/auth.json, left as it is)", "复制自 Codex 的 API Key 登录（~/.codex/auth.json 保持不变）"),
    }
}

/// A server on this machine (a local model server), which usually needs no key.
fn is_local(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_matches(['[', ']']).to_ascii_lowercase()))
        .is_some_and(|h| h == "localhost" || h.ends_with(".localhost") || h == "::1" || h == "0.0.0.0" || h.starts_with("127."))
}

/// What in config.toml differs from how AgentPlus writes it, or keeps the official sign-in mix
/// from working: keys kept elsewhere than ~/.codex/.env (editing the provider moves them),
/// missing keys, and a sign-in that doesn't fit the mix.
fn issues(doc: &DocumentMut, providers: &[Provider], cur: &str, auth: &Auth) -> Vec<Issue> {
    let (mut elsewhere, mut missing) = (vec![], vec![]);
    // The provider whose only key is the sign-in's (it loses it when Codex signs out).
    let mut key_in_sign_in = None;
    for p in providers.iter().filter(|p| !p.builtin && p.compatible) {
        let info = key_info(doc, &p.id, p.id == cur, auth);
        let (id, name) = (Some(p.id.as_str()), &p.name);
        match info.source {
            // Moving the key is an edit of the provider, which needs its address.
            KeySource::Bearer | KeySource::Header | KeySource::SignIn if info.key.is_some() && p.base_url.is_some() => {
                let text = match info.source {
                    KeySource::Bearer => tr!("\"{name}\"'s API key is written in config.toml (experimental_bearer_token); AgentPlus keeps keys in ~/.codex/.env.", "「{name}」的密钥直接写在 config.toml 里（experimental_bearer_token），AgentPlus 把密钥放在 ~/.codex/.env。"),
                    KeySource::Header => tr!("\"{name}\"'s API key is written in config.toml (the Authorization header in http_headers); AgentPlus keeps keys in ~/.codex/.env.", "「{name}」的密钥直接写在 config.toml 里（http_headers 的 Authorization），AgentPlus 把密钥放在 ~/.codex/.env。"),
                    _ => {
                        key_in_sign_in = Some(p.id.as_str());
                        tr!("\"{name}\" uses the API key Codex is signed in with (~/.codex/auth.json): it's gone once you sign out, and goes to whichever provider you switch to. AgentPlus keeps keys in ~/.codex/.env.", "「{name}」用的是 Codex 登录时填的 API Key（~/.codex/auth.json）：退出登录就没了，切换供应商后还会发给别的供应商。AgentPlus 把密钥放在 ~/.codex/.env。")
                    }
                };
                elsewhere.push(Issue::new("key-elsewhere", id, text));
            }
            KeySource::EnvMissing(var) => missing.push(Issue::new("key-missing", id, tr!("\"{name}\" has no API key: environment variable {var} isn't set anywhere, so its requests fail.", "「{name}」没有密钥：环境变量 {var} 哪里都没有设置，请求会失败。"))),
            KeySource::ChatGptToken => missing.push(Issue::new("key-missing", id, tr!("\"{name}\" has no API key of its own, so Codex sends your ChatGPT sign-in token to it. Add its key.", "「{name}」没有自己的密钥，Codex 会把你的 ChatGPT 登录凭据发给它。请补充它的密钥。"))),
            KeySource::None if !p.base_url.as_deref().is_some_and(is_local) => missing.push(Issue::new("key-missing", id, tr!("\"{name}\" has no API key of its own; requests to it will likely fail.", "「{name}」没有自己的密钥，请求多半会失败。"))),
            _ => {}
        }
    }
    let mut sign_in = vec![];
    if let Some(p) = providers.iter().find(|p| p.id == cur && p.official_auth) {
        let name = &p.name;
        match auth.sign_in {
            SignIn::ApiKey => {
                let mut text = tr!(
                    "Codex is signed in with an API key, so the official sign-in mix of \"{name}\" doesn't take effect and account features stay locked. Sign out in Codex, then sign in with a ChatGPT account. Don't need the mix? Turn it off.",
                    "Codex 现在是 API Key 登录，「{name}」的官方登录混用不会生效，账号功能也不会解锁：请先在 Codex 里退出登录，再用 ChatGPT 账号登录。用不到混用就把它关掉。"
                );
                if key_in_sign_in == Some(p.id.as_str()) {
                    text.push_str(&tr!(" Sync its key first, or \"{name}\" has no key once you sign out.", "退出前先同步它的密钥，否则退出登录后「{name}」就没有密钥了。"));
                }
                sign_in.push(Issue::new("api-key-sign-in", Some(&p.id), text));
            }
            SignIn::None => sign_in.push(Issue::new("not-signed-in", Some(&p.id), l(
                "The current provider uses the official sign-in mix, but Codex isn't signed in with a ChatGPT account yet. Sign in in Codex so requests can go to the relay.",
                "当前供应商开启了官方登录混用，但 Codex 还没有登录 ChatGPT 账号：在 Codex 里登录后，对话才会发往中转站。",
            ))),
            _ => {}
        }
    }
    elsewhere.into_iter().chain(sign_in).chain(missing).collect()
}

// ---------------------------------------------------------------- read

/// The providers in config.toml; `cur` is the one Codex uses now (see `current_provider`).
fn providers(doc: &DocumentMut, cur: &str, auth: &Auth) -> Vec<Provider> {
    let mut out = vec![Provider::builtin(
        "openai",
        l("OpenAI official", "OpenAI 官方"),
        l("ChatGPT account sign-in", "ChatGPT 账号登录"),
        "responses",
        api_label("responses"),
        vec![
            Kv::text(lbl::auth(), l("ChatGPT account sign-in (~/.codex/auth.json)", "ChatGPT 账号登录（~/.codex/auth.json）")),
            Kv::text("Fast", l("Shown natively by Codex when signed in with an account", "账号登录时 Codex 原生显示")),
            Kv::mono(lbl::config_id(), l("openai (built-in)", "openai（内置）")),
        ],
    )];
    if let Some(t) = doc.get("model_providers").and_then(|i| i.as_table_like()) {
        for (id, item) in t.iter() {
            if id == FIXED_ID {
                continue; // managed mirror, not shown as its own card
            }
            let get = |k: &str| item.get(k).and_then(|v| v.as_str()).map(String::from);
            let wire = get("wire_api").unwrap_or_else(|| "responses".into());
            let base = get("base_url");
            let api = wire_api(item);
            let chat = api == "chat";
            let env_key = get("env_key");
            let official_auth = item.get("requires_openai_auth").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut details = vec![
                Kv::mono(lbl::config_id(), format!("[model_providers.{id}]")),
                Kv::mono("wire_api", format!("\"{wire}\"")),
            ];
            if official_auth {
                details.push(Kv::text(l("Official sign-in mix", "官方登录混用"), l("On · Codex stays signed in with ChatGPT; requests go to this provider with its own API key", "已开启 · Codex 用 ChatGPT 账号登录，对话请求发往此供应商并使用它的密钥")));
            }
            let key = key_info(doc, id, id == cur, auth);
            details.push(Kv::text(lbl::api_key(), key_text(&key.source, env_key.as_deref())));
            details.push(Kv::text("Fast", l("Hidden by Codex by default (can be shown via injection in \"Other settings\")", "Codex 默认隐藏（可在「其他设置」注入显示）")));
            out.push(Provider {
                details,
                id: id.to_string(),
                name: get("name").unwrap_or_else(|| id.to_string()),
                host: base.as_deref().map(host_of).unwrap_or_default(),
                base_url: base,
                apis: vec![api_label(api).into()],
                enabled: true,
                compatible: !chat,
                reason: if chat { Some(l("Codex no longer supports the Chat API", "Codex 已不支持 Chat 接口").into()) } else { None },
                editable: true,
                api: api.into(),
                has_key: key.key.is_some() || matches!(key.source, KeySource::OtherHeader | KeySource::Keyring),
                official_auth,
                ..Default::default()
            });
        }
    }
    out
}

fn load_catalog(doc: &DocumentMut) -> Option<(PathBuf, Value, TextMeta)> {
    let p = catalog_path(doc)?;
    let (v, meta) = read_json(&p).ok()?;
    Some((p, v, meta))
}

/// Store key: catalog models Codex itself hides (`visibility: hide` when AgentPlus wrote the
/// catalog from Codex's list), so a new list doesn't tick them by default.
pub(crate) const CODEX_HIDDEN: &str = "codexHidden";

fn custom_models(store: &Value) -> Vec<String> {
    crate::util::str_list(crate::store::agent_get(store, ID, "customModels")).unwrap_or_default()
}

fn set_custom_models(store: &mut Value, list: &[String]) {
    store::set_value(store, ID, "customModels", Value::from(list.to_vec()));
}

/// Per-provider model lists (visible slugs), kept by AgentPlus. Codex has a single
/// catalog; switching provider swaps the stored list into it.
fn provider_models(store: &Value) -> serde_json::Map<String, Value> {
    crate::store::get_obj(store, ID, "providerModels")
}

fn stored_list(store: &Value, provider: &str) -> Option<Vec<String>> {
    crate::util::str_list(provider_models(store).get(provider))
}

/// Returns true when the stored list changed.
fn set_stored_list(store: &mut Value, provider: &str, list: &[String]) -> bool {
    if stored_list(store, provider).as_deref() == Some(list) {
        return false;
    }
    let mut all = provider_models(store);
    all.insert(provider.to_string(), Value::from(list.to_vec()));
    store::set_value(store, ID, "providerModels", Value::Object(all));
    true
}

/// Drops a provider's stored list (one left behind by a deleted provider of the same id).
/// Returns true when there was one.
fn clear_stored_list(store: &mut Value, provider: &str) -> bool {
    let mut all = provider_models(store);
    if all.remove(provider).is_none() {
        return false;
    }
    store::set_value(store, ID, "providerModels", Value::Object(all));
    true
}

fn visible_slugs(v: &Value) -> Vec<String> {
    v.get("models")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter(|m| m.get("visibility").and_then(|x| x.as_str()) != Some("hide"))
                .filter_map(|m| m.get("slug").and_then(|s| s.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

/// Adds a user model to the catalog, cloning an existing entry so Codex gets every field.
fn add_custom_model(v: &mut Value, store: &mut Value, id: &str, name: Option<&str>, context: Option<u64>) -> Result<String> {
    let models = v.get_mut("models").and_then(|x| x.as_array_mut()).ok_or_else(|| anyhow!(l("The model catalog has an unexpected format", "模型目录格式不对")))?;
    let mut entry = models.iter().find(|m| m.is_object()).cloned().ok_or_else(|| anyhow!(l("The model catalog is empty; no entry to copy from", "模型目录是空的，没有可参照的条目")))?;
    let prio = models.iter().filter_map(|x| x.get("priority").and_then(|p| p.as_i64())).max().unwrap_or(0) + 1;
    let name = name.map(str::trim).filter(|n| !n.is_empty()).unwrap_or(id).to_string();
    entry["slug"] = Value::from(id);
    entry["display_name"] = Value::from(name.as_str());
    entry["description"] = Value::from("自定义模型（AgentPlus 添加）");
    entry["visibility"] = Value::from("list");
    entry["priority"] = Value::from(prio);
    // Speed modes are the upstream's to support: a new model offers none until picked.
    entry["service_tiers"] = json!([]);
    if let Some(a) = entry.get_mut("additional_speed_tiers").and_then(|x| x.as_array_mut()) {
        a.retain(|x| x != "fast");
    }
    for k in ["availability_nux", "upgrade"] {
        if entry.get(k).is_some() {
            entry[k] = Value::Null;
        }
    }
    if let Some(c) = context {
        entry["context_window"] = Value::from(c);
    }
    models.push(entry);
    let mut custom = custom_models(store);
    custom.push(id.to_string());
    set_custom_models(store, &custom);
    let ctx = context.map(|c| tr!(", context {}", "，上下文 {}", fmt_ctx(c))).unwrap_or_default();
    Ok(tr!("+ {id} ({name}{ctx})", "+ {id}（{name}{ctx}）"))
}

/// Makes exactly `list` visible in the catalog (adding unknown slugs as custom models).
fn apply_list(v: &mut Value, store: &mut Value, list: &[String], diff: &mut Diff, cat_file: &str, who: &str) -> Result<bool> {
    let (mut shown, mut hidden) = (0, 0);
    if let Some(models) = v.get_mut("models").and_then(|x| x.as_array_mut()) {
        for m in models.iter_mut() {
            let Some(slug) = m.get("slug").and_then(|s| s.as_str()).map(String::from) else { continue };
            let want = if list.contains(&slug) { "list" } else { "hide" };
            if m.get("visibility").and_then(|x| x.as_str()).unwrap_or("list") != want {
                m["visibility"] = Value::from(want);
                if want == "list" { shown += 1 } else { hidden += 1 }
            }
        }
    }
    let mut added = vec![];
    for id in list {
        if catalog_entry(v, id).is_none() {
            // The copied entry carries another model's context and input kinds: use what is known about this one.
            let g = crate::modelinfo::guess(ID, id);
            added.push(add_custom_model(v, store, id, None, g.as_ref().and_then(|g| g.context))?);
            if let (Some(g), Some(entry)) = (&g, catalog_entry(v, id)) {
                added.extend(write_extra(entry, &g.extra)?.into_iter().map(|l| format!("{id}  {l}")));
            }
        }
    }
    if shown + hidden + added.len() == 0 {
        return Ok(false);
    }
    diff.push(cat_file, trn!(list.len(), "Model list replaced with \"{who}\"'s {n} model ({shown} shown, {hidden} hidden)", "Model list replaced with \"{who}\"'s {n} models ({shown} shown, {hidden} hidden)", "模型列表换成「{who}」的 {n} 个模型（显示 {shown} 个，隐藏 {hidden} 个）"), true);
    for a in added {
        diff.push(cat_file, a, true);
    }
    Ok(true)
}

fn catalog_models(v: &Value, custom: &[String], codex_hidden: &[String]) -> Vec<Model> {
    let empty = vec![];
    let list = v.get("models").and_then(|m| m.as_array()).unwrap_or(&empty);
    list.iter()
        .filter_map(|m| {
            let id = m.get("slug")?.as_str()?.to_string();
            // Speed modes are a model field (`service_tiers`): the UI tags them from it.
            let is_custom = custom.contains(&id);
            let mut tags = vec![];
            if is_custom {
                tags.push(Tag::new("custom", l("Custom", "自定义")));
            } else if codex_hidden.contains(&id) {
                tags.push(Tag::new("codex-hidden", l("Hidden by Codex", "Codex 默认隐藏")));
            }
            let context = m.get("context_window").and_then(|x| x.as_u64());
            Some(Model {
                visible: m.get("visibility").and_then(|x| x.as_str()) != Some("hide"),
                readonly: false,
                tags,
                ctx: context.map(fmt_ctx),
                name: m.get("display_name").and_then(|x| x.as_str()).map(String::from),
                context,
                deletable: is_custom,
                extra: read_extra(m),
                id,
            })
        })
        .collect()
}

pub fn state(inst: &Install) -> AgentState {
    let mut st = super::new_state(ID, NAME, inst, "single", &codex_home(), vec![display_path(&config_path())]);
    let (doc, _) = match load_doc() {
        Ok(d) => d,
        Err(e) => {
            st.fail(e);
            return st;
        }
    };
    let store = store::load();
    let cur = current_provider(&doc, &store);
    let raw = configured_provider(&doc);
    let fixed = raw == FIXED_ID;
    let auth = read_auth(&doc);
    st.providers = providers(&doc, &cur, &auth);
    st.issues = issues(&doc, &st.providers, &cur, &auth);
    st.sign_in = Some(auth.sign_in.id().into());
    st.current_provider = Some(cur.clone());
    // Not on the fixed id yet, but could be (a custom provider is active).
    st.fixed_pending = !fixed && raw != "openai";
    // Fixed id is the default: offer it as a pending change until the user declines once.
    st.fixed_prompt = st.fixed_pending && !store::get_flag(&store, ID, "fixedPromptDismissed");
    if let Some((p, v, _)) = load_catalog(&doc) {
        st.files.push(display_path(&p));
        st.catalog_file = Some(display_path(&p));
        let codex_hidden = crate::util::str_list(crate::store::agent_get(&store, ID, CODEX_HIDDEN)).unwrap_or_default();
        st.catalog = Some(catalog_models(&v, &custom_models(&store), &codex_hidden));
        // Each provider's own list: the live catalog for the current one, the stored list for others.
        let live = visible_slugs(&v);
        for p in st.providers.iter_mut() {
            let list = if p.id == cur { Some(live.clone()) } else { stored_list(&store, &p.id) };
            p.models = list
                .unwrap_or_default()
                .into_iter()
                .map(|id| Model { id, visible: true, readonly: true, ..Default::default() })
                .collect();
        }
    } else {
        st.notes.push(l("config.toml has no model_catalog_json, so Codex fetches the model list online and it can't be edited here.", "config.toml 没有设置 model_catalog_json，模型列表由 Codex 在线获取，暂不能编辑。").into());
    }

    let [inject, full_names, quota, hide_banner, short_names, smooth, quick, local_plugins] = injections_on(&store);
    let tier = service_tier(&doc);
    let sl = status_line(&doc);
    let effs = efforts(&doc);
    st.settings = vec![
        bool_setting("fixed_id", l("Provider switching", "供应商切换"), l("Fixed provider ID (recommended)", "固定供应商 ID（推荐开启）"),
            l("When on, model_provider stays agentplus and switching providers only changes its base URL and API key, so sessions don't disappear from Codex's recent list and archive after a switch. Turning it on copies the current provider over; turning it off points model_provider back at the current provider.",
              "开启后 model_provider 固定为 agentplus，切换供应商只改它的地址和密钥，会话不会因为切换而从 Codex 的最近列表和归档里消失。开启时会把当前供应商复制过去；关闭时 model_provider 改回当前供应商。"), fixed),
        bool_setting("fast_inject", "Fast", l("Show Fast in Codex", "在 Codex 中显示 Fast"),
            l("Codex only shows Fast when signed in with a ChatGPT account and hides it for custom providers. When on, restarting Codex through AgentPlus launches it with a debug port and lifts this restriction when the UI loads. Fast still shows only for models with Fast among their speed modes.",
              "Codex 只在 ChatGPT 账号登录时显示 Fast，用自定义供应商会被隐藏。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，并在界面加载时去掉这条限制。Fast 仍然只对速度模式里有 Fast 的模型显示。"), inject),
        bool_setting("fast_default", "Fast", l("Use Fast by default", "默认使用 Fast"),
            l("Writes service_tier = \"priority\" (the same value Codex writes when you pick Fast). The provider must support the priority tier.",
              "写入 service_tier = \"priority\"（与 Codex 自己切换 Fast 时写入的值相同）。供应商需要支持 priority 档位。"), is_fast_tier(&tier)),
        bool_setting("fast_cli", "Fast", l("Show fast-mode in the Codex CLI status line", "Codex CLI 状态栏显示 fast-mode"),
            l("The CLI shares its config with the desktop app; appends fast-mode to [tui].status_line.", "CLI 与桌面版共用配置，在 [tui].status_line 里追加 fast-mode。"), sl.as_ref().map(|x| x.iter().any(|x| x == "fast-mode")).unwrap_or(false)),
        chips_setting("efforts", l("Reasoning effort", "推理强度"), l("Reasoning efforts offered in the picker", "选择器里可选的推理强度"),
            l("Checked levels appear in the Codex desktop reasoning effort menu ([desktop] enabled-reasoning-efforts). Levels a model doesn't support are not shown.",
              "勾选的档位会出现在 Codex 桌面版的推理强度菜单里（[desktop] enabled-reasoning-efforts）。模型不支持的档位不会显示。"), effs.clone(), &EFFORTS)
            .with_hints(&[
                l("Fastest replies, light reasoning", "回复最快，推理较浅"),
                l("Balances speed and depth; good for everyday tasks", "速度和深度平衡，适合日常任务"),
                l("Deeper reasoning for complex problems", "推理更深，适合复杂问题"),
                l("Deeper reasoning than high", "比 high 更深的推理"),
                l("Persistent mode: after the request, keeps doing useful follow-up work until nothing is left", "持久模式：做完请求后继续主动做后续有用的工作，直到没有可做的"),
                l("Maximum reasoning, automatically splitting tasks across subagents (some models)", "最高推理，并自动把任务拆给子代理（部分模型支持）"),
                l("Maximum reasoning depth for the hardest problems", "最高推理深度，适合最难的问题"),
            ]),
        bool_setting("full_names", l("Interface", "界面"), l("Show full model names", "显示完整模型名"),
            l("Codex shows full model names only when signed in with a ChatGPT account; with custom providers it drops the \"GPT-\" prefix (GPT-6 Sol shows as 6 Sol). When on, restarting Codex through AgentPlus launches it with a debug port and turns this shortening off when the UI loads.",
              "Codex 只在 ChatGPT 账号登录时显示完整模型名，用自定义供应商会去掉「GPT-」前缀（GPT-6 Sol 显示成 6 Sol）。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，并在界面加载时关掉这个缩写。"), full_names)
            .excluding(&["short_names"]),
        bool_setting("quota_unlock", l("Official sign-in mix", "官方登录混用"), l("Keep sending after the ChatGPT quota runs out", "ChatGPT 额度用完后仍可发送"),
            l("Signed in with a ChatGPT account, Codex disables the send button once the account's quota runs out, even with the official sign-in mix on and requests actually going to the relay. When on, restarting Codex through AgentPlus launches it with a debug port and lifts this restriction when the UI loads (hide the usage banner with the next option).",
              "用 ChatGPT 账号登录时，账号额度用完后 Codex 会禁用发送按钮，即使开启了官方登录混用、请求其实发往中转站。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，并在界面加载时去掉这条限制（额度提示横幅用下一项隐藏）。"), quota),
        bool_setting("hide_usage_banner", l("Official sign-in mix", "官方登录混用"), l("Hide usage banners", "隐藏用量提示横幅"),
            l("Signed in with a ChatGPT account, Codex shows that account's usage banners above the composer (\"You're out of Codex and Work usage\", running-low warnings, upgrade and reset-usage buttons), which have nothing to do with the relay's quota. When on, restarting Codex through AgentPlus launches it with a debug port and removes these banners when the UI loads.",
              "用 ChatGPT 账号登录时，输入框上方会显示这个账号的额度横幅（「Codex 和工作使用额度已用完」、即将用完的提醒、升级和重置使用量按钮），与中转站的额度无关。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，并在界面加载时去掉这些横幅。"), hide_banner),
        bool_setting("short_names", l("Official sign-in mix", "官方登录混用"), l("Drop the GPT- prefix from model names", "模型名省略 GPT- 前缀"),
            l("Signed in with a ChatGPT account, Codex shows full model names (GPT-6 Sol), while with custom providers it drops the \"GPT-\" prefix (6 Sol). When on, restarting Codex through AgentPlus launches it with a debug port and shortens names the same way under the official sign-in mix.",
              "用 ChatGPT 账号登录时 Codex 显示完整模型名（GPT-6 Sol），用自定义供应商则会去掉「GPT-」前缀（6 Sol）。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，在官方登录混用下也像自定义供应商那样省略前缀。"), short_names)
            .excluding(&["full_names"]),
        bool_setting("smooth_scroll", l("Interface", "界面"), l("Smoother scrolling", "滚动优化"),
            l("Codex gives buttons, checkboxes, menu items and other controls their own compositor layers (hundreds in a long thread), which makes scrolling stutter. When on, restarting Codex through AgentPlus launches it with a debug port and drops these layers when the UI loads. For fewer animations, also turn on Reduce motion below; this option then stops the pulsing loading bars, placeholders and dots too.",
              "Codex 给按钮、复选框、菜单项等控件都单独申请了合成层（长对话里有几百个），滚动会卡顿。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，并在界面加载时去掉这些图层。想再少一些动画，再打开下面的「减少动态效果」，此项还会一并停掉加载条、占位块和提示点的闪烁。"), smooth),
        bool_setting("quick_start", l("Network", "网络"), l("Startup on network errors", "启动网络异常优化"),
            l("Before showing anything, Codex fetches its feature flags from ab.chatgpt.com and waits up to 30 seconds for them. When that address is blocked and the connection just hangs, Codex stays on the loading screen that long. When on, restarting Codex through AgentPlus launches it with a debug port and gives up after 3 seconds, starting with the cached or default flags (a working network answers in well under a second).",
              "Codex 显示界面前要先从 ab.chatgpt.com 拉取功能开关，最多等 30 秒。这个地址被墙、连接一直挂着时，Codex 会在加载画面停这么久。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，3 秒拉不到就放弃，先用缓存或默认的开关进入界面（网络正常时不到一秒就能拉到）。"), quick),
        bool_setting("local_plugins", l("Plugins", "插件"), l("Unlock sign-in features", "解锁登录功能"),
            l("Some Codex features only open up when signed in with a ChatGPT account. For now this unlocks the plugin directory: since 26.1212 the plugins page lists the official directory from ChatGPT's servers, which only a ChatGPT sign-in gets, so with custom providers only installed plugins show. Codex still keeps a local copy of the official directory, which can be older than the online one. When on, restarting Codex through AgentPlus launches it with a debug port and lists that copy instead, also when signed in with ChatGPT. Plugins that connect to an app (Canva, Figma…) may still need a ChatGPT sign-in to work.",
              "Codex 有些功能只对 ChatGPT 账号登录开放，目前解锁的是插件目录：从 26.1212 起，插件页列出的官方目录来自 ChatGPT 服务器，只有 ChatGPT 账号登录才能拿到，用自定义供应商时只显示已安装的插件。Codex 本地仍保留一份官方目录，可能比在线目录旧。开启后，通过 AgentPlus 重启 Codex 时会带调试端口启动，改为列出这份本地目录（用 ChatGPT 账号登录时也一样）。需要连接应用的插件（Canva、Figma 等）可能仍要 ChatGPT 账号登录才能用。"), local_plugins),
        select_setting("reduced_motion", l("Interface", "界面"), l("Reduce motion", "减少动态效果"),
            l("[desktop] reduced-motion-preference, the same as Reduce motion in Codex's Settings › General › Appearance. On stops the spinners and loading shimmers, which otherwise make Codex redraw every frame while tasks run; System follows the Windows animation effects setting.",
              "[desktop] reduced-motion-preference，与 Codex「设置 → 常规 → 外观」里的「减少动态效果」相同。开启后停掉转圈图标和加载闪光，否则任务运行时 Codex 每一帧都要重绘；跟随系统则按 Windows 的动画效果设置。"),
            reduced_motion(&doc), &MOTION_PREFS)
            .with_hints(&[l("System", "跟随系统"), l("On", "开启"), l("Off", "关闭")]),
        bool_setting("ctx_usage", l("Interface", "界面"), l("Show context usage", "显示上下文用量"), "[desktop] show-context-window-usage", desktop_bool(&doc, "show-context-window-usage", true)),
        bool_setting("plain", l("Interface", "界面"), l("Plain text composer", "纯文本输入框"), "[desktop] composerPlainTextMode", desktop_bool(&doc, "composerPlainTextMode", false)),
    ];

    let prov = st.providers.iter().find(|p| p.id == cur);
    let custom = prov.map(|p| !p.builtin).unwrap_or(false);
    let mixed = prov.is_some_and(|p| p.official_auth);
    // A sign-in that doesn't fit the mix is reported in `issues`.
    let signed = mixed.then_some(auth.sign_in);
    st.current_model = doc.get("model").and_then(|v| v.as_str()).map(str::trim).filter(|m| !m.is_empty()).map(String::from);
    st.current = vec![
        Kv::mono("model_provider", format!("\"{raw}\"")),
        Kv::text(
            l("Fixed ID", "固定 ID"),
            if fixed {
                tr!("On · points at \"{cur}\"", "已开启 · 指向「{cur}」")
            } else if st.fixed_prompt {
                l("Pre-enabled · written on provider switch", "预开启 · 切换供应商时写入").to_string()
            } else {
                l("Off", "未开启").to_string()
            },
        ),
        Kv::mono("base_url", prov.and_then(|p| p.base_url.clone()).unwrap_or_else(|| l("ChatGPT account", "ChatGPT 账号").into())),
        Kv::text(
            l("Official sign-in mix", "官方登录混用"),
            match signed {
                None => l("Off", "未开启"),
                Some(SignIn::ChatGpt) => l("On · signed in with ChatGPT", "已开启 · ChatGPT 已登录"),
                Some(SignIn::ApiKey) => l("On · but signed in with an API key", "已开启 · 但当前是 API Key 登录"),
                Some(SignIn::None) => l("On · not signed in with ChatGPT", "已开启 · ChatGPT 未登录"),
                Some(SignIn::Unknown) => l("On · credentials are in the system keyring", "已开启 · 登录凭据在系统钥匙串"),
            },
        ),
        Kv::mono("model", doc.get("model").and_then(|v| v.as_str()).unwrap_or("-").to_string()),
        Kv::mono("service_tier", format!("\"{tier}\"")),
        Kv::text(l("Fast option", "Fast 选项"), if inject { l("Injected (takes effect when launched via AgentPlus)", "注入显示（经 AgentPlus 启动时生效）") } else if custom { l("Hidden by Codex", "被 Codex 隐藏") } else { l("Visible with the official account", "官方账号可见") }),
        Kv::mono(l("Model catalog", "模型目录"), match &st.catalog {
            Some(c) => tr!("{}/{} visible", "{}/{} 可见", c.iter().filter(|m| m.visible).count(), c.len()),
            None => l("Fetched online", "在线获取").into(),
        }),
        Kv::mono(l("Reasoning effort", "推理强度"), effs.join(" ")),
    ];
    st
}

/// Base URL + key of a provider, for fetching its model list.
pub fn provider_endpoint(id: &str) -> Result<Endpoint> {
    let (doc, _) = load_doc()?;
    let base = provider_str(&doc, id, "base_url").ok_or_else(|| anyhow!(tr!("Provider {id} has no base_url", "供应商 {id} 没有 base_url")))?;
    // The key wherever Codex takes it from (the fixed-id mirror counts as the current provider too).
    let current = id == configured_provider(&doc) || id == current_provider(&doc, &store::load());
    let key = key_info(&doc, id, current, &read_auth(&doc)).key;
    let api = provider_item(&doc, id).map(wire_api).unwrap_or("responses");
    Ok((base, key, api.into()))
}

/// The provider Codex sends its requests with, as saved in config.toml: (the entry it reads,
/// the provider AgentPlus shows as current). They differ in fixed-id mode, where Codex reads
/// the `agentplus` mirror of the current provider.
pub fn active_provider() -> Result<(String, String)> {
    let (doc, _) = load_doc()?;
    Ok((configured_provider(&doc), current_provider(&doc, &store::load())))
}

// ---------------------------------------------------------------- write

/// Official sign-in mix: `requires_openai_auth = true` keeps Codex on the ChatGPT sign-in
/// (account features stay unlocked) while the provider's own key (`env_key`, which Codex
/// prefers over the ChatGPT token) authenticates the requests to its `base_url`.
/// Returns true when the table changed.
fn set_official_auth(doc: &mut DocumentMut, id: &str, on: bool) -> Result<bool> {
    // Codex treats a provider named exactly "OpenAI" as its own backend (server-side compaction etc.), which relays don't support.
    if on && provider_str(doc, id, "name").as_deref() == Some("OpenAI") {
        return Err(anyhow!(l("With official sign-in mix on, the provider can't be named OpenAI (Codex treats that name as its own backend); pick another name", "开启官方登录混用时，供应商名称不能是 OpenAI（Codex 会把它当成官方后端），请换个名称")));
    }
    let t = provider_mut(doc, id)?;
    let old = t.get("requires_openai_auth").and_then(|v| v.as_bool()).unwrap_or(false);
    if old == on {
        return Ok(false);
    }
    if on {
        t.insert("requires_openai_auth", value(true));
    } else {
        t.remove("requires_openai_auth");
    }
    Ok(true)
}

/// Removes a key written into config.toml (`experimental_bearer_token`, a bearer
/// `Authorization` header) once ~/.codex/.env holds the provider's key. True when anything went.
fn drop_inline_key(doc: &mut DocumentMut, id: &str, diff: &mut Diff, file: &str) -> Result<bool> {
    let t = provider_mut(doc, id)?;
    let mut changed = false;
    if t.remove("experimental_bearer_token").is_some() {
        diff.push(file, format!("[model_providers.{id}] - experimental_bearer_token"), false);
        changed = true;
    }
    let mut emptied = false;
    if let Some(h) = t.get_mut("http_headers").and_then(|h| h.as_table_like_mut()) {
        let bearer: Vec<String> = h
            .iter()
            .filter(|(k, v)| k.eq_ignore_ascii_case("authorization") && v.as_str().is_some_and(|v| v.trim().to_ascii_lowercase().starts_with("bearer ")))
            .map(|(k, _)| k.to_string())
            .collect();
        for k in &bearer {
            h.remove(k);
            diff.push(file, format!("[model_providers.{id}] - http_headers.{k}"), false);
            changed = true;
        }
        emptied = !bearer.is_empty() && h.is_empty();
    }
    if emptied {
        t.remove("http_headers");
    }
    Ok(changed)
}

/// Applies `ops` in memory, records the diff, and writes files unless `dry_run`.
pub fn plan(ops: &[Op], dry_run: bool) -> Result<Plan> {
    if crate::official::active() {
        return Err(anyhow!(l("Fetching the official model list; config.toml is in a temporary state. Finish or cancel the fetch in \"Model list\" first", "正在获取官方模型列表，config.toml 是临时状态；先在「模型列表」里完成或取消获取")));
    }
    let (mut doc, meta) = load_doc()?;
    let cfg_file = display_path(&config_path());
    let env_file = display_path(&env_path());
    let mut catalog = load_catalog(&doc);
    let cat_file = catalog.as_ref().map(|(p, _, _)| display_path(p)).unwrap_or_default();
    let mut store = store::load();
    // Only a key change writes .env: an unreadable one (UTF-16, GBK…) blocks just that.
    let env_read = read_env_checked();
    let (mut env_lines, env_meta) = env_read.as_ref().map(|(l, m)| (l.clone(), *m)).unwrap_or((vec![], TextMeta::NEW));
    let mut diff = Diff::default();
    let (mut cfg_dirty, mut cat_dirty, mut store_dirty, mut env_dirty) = (false, false, false, false);
    // A pending toggle of the fixed id applies to this batch; otherwise follow config.
    let fixed = ops
        .iter()
        .find_map(|o| match o {
            Op::SetSetting { key, value } if key == "fixed_id" => value.as_bool(),
            _ => None,
        })
        .unwrap_or_else(|| configured_provider(&doc) == FIXED_ID);
    // Provider edits first, then switches, so later ops see the result.
    let rank = |o: &Op| match o {
        Op::UpsertProvider { .. } => 0,
        Op::SetCurrentProvider { .. } => 1,
        Op::DeleteProvider { .. } => 2,
        _ => 3,
    };
    let mut ordered: Vec<&Op> = ops.iter().collect();
    ordered.sort_by_key(|o| rank(o));
    let before = current_provider(&doc, &store);
    let auth = read_auth(&doc);
    let mut switched: Option<String> = None;

    for op in ordered {
        match op {
            Op::UpsertProvider { provider: p } => {
                if p.api != "responses" {
                    return Err(anyhow!(l("Codex only supports the Responses API", "Codex 只支持 Responses 接口")));
                }
                if p.name.trim().is_empty() || p.base_url.trim().is_empty() {
                    return Err(msg::name_and_url_required());
                }
                let id = match &p.id {
                    Some(id) => {
                        provider_item(&doc, id).ok_or_else(|| msg::no_provider(id))?;
                        id.clone()
                    }
                    None => unique_id(&slug(&p.name), |c| c == "openai" || c == FIXED_ID || provider_item(&doc, c).is_some()),
                };
                let is_new = p.id.is_none();
                let own_env = provider_str(&doc, &id, "env_key").filter(|k| !k.trim().is_empty());
                // A variable dotenvy can't parse (`1_API_KEY`, which older releases gave a provider
                // named "1") is never read from ~/.codex/.env: its key moves to a readable one.
                let unreadable = own_env.as_deref().map(str::trim).filter(|k| !dotenvy_key(k));
                // A key Codex takes from somewhere else (hand edits, other tools) moves to ~/.codex/.env.
                let moved = if is_new {
                    None
                } else if let Some(k) = unreadable.and_then(|k| dotenv::get_last(&env_lines.join("
"), k)).filter(|v| !v.trim().is_empty()) {
                    Some((k, KeySource::Env { from_file: true }))
                } else {
                    let found = key_info(&doc, &id, id == before, &auth);
                    match found.source {
                        KeySource::Bearer | KeySource::Header | KeySource::SignIn => found.key.map(|k| (k, found.source)),
                        _ => None,
                    }
                };
                let typed = p.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
                let key_coming = typed.is_some() || moved.is_some();
                // A variable another provider reads too gets no new key: that provider would send
                // it to its own address. This one moves to a variable of its own instead.
                let env_key = match own_env.clone() {
                    Some(k) if !(key_coming && (unreadable.is_some() || env_shared(&doc, &id, &k, &p.base_url))) => k,
                    _ => new_env_key(&doc, &env_lines, &id),
                };
                if is_new {
                    let mut t = Table::new();
                    t.insert("name", value(p.name.trim()));
                    t.insert("base_url", value(p.base_url.trim()));
                    t.insert("wire_api", value("responses"));
                    // As for an edit (below): an env_key only with a key for it, or with the official
                    // sign-in mix. A keyless local server would fail on an unset variable.
                    if key_coming || p.official_auth == Some(true) {
                        t.insert("env_key", value(env_key.as_str()));
                    }
                    put_provider(&mut doc, &id, Item::Table(t))?;
                    diff.push(&cfg_file, format!("+ [model_providers.{id}] name = \"{}\", base_url = \"{}\"", p.name.trim(), p.base_url.trim()), true);
                    cfg_dirty = true;
                    // Its own model list, swapped into the catalog when Codex switches to it.
                    let list = clean_ids(&p.models);
                    if list.is_empty() || catalog.is_none() {
                        store_dirty |= clear_stored_list(&mut store, &id);
                    } else if set_stored_list(&mut store, &id, &list) {
                        diff.push(l("AgentPlus · per-provider model lists", "AgentPlus · 各供应商的模型列表"), tr!("\"{id}\" model list: {} (takes effect when you switch to it)", "「{id}」的模型列表：{} 个（切换到它时生效）", list.len()), true);
                        store_dirty = true;
                    }
                } else {
                    for (k, v) in [("name", p.name.trim()), ("base_url", p.base_url.trim())] {
                        let old = provider_str(&doc, &id, k).unwrap_or_default();
                        if old != v {
                            set_key(provider_mut(&mut doc, &id)?, k, value(v));
                            diff.push(&cfg_file, format!("[model_providers.{id}] {k} = \"{v}\""), true);
                            cfg_dirty = true;
                        }
                    }
                    // Codex fails on an env_key that isn't set rather than use the provider's other
                    // credentials (headers, its sign-in) or none (a local server), so it is only added
                    // with a key to put in .env. Except with the official sign-in mix: without an
                    // env_key Codex would send the ChatGPT sign-in token to this provider, and a
                    // failing request is the safe outcome.
                    let mixed = p.official_auth.unwrap_or_else(|| provider_item(&doc, &id).and_then(|t| t.get("requires_openai_auth")).and_then(|v| v.as_bool()).unwrap_or(false));
                    if (key_coming || mixed) && own_env.as_deref() != Some(env_key.as_str()) {
                        set_key(provider_mut(&mut doc, &id)?, "env_key", value(env_key.as_str()));
                        diff.push(&cfg_file, format!("[model_providers.{id}] env_key = \"{env_key}\""), true);
                        cfg_dirty = true;
                    }
                }
                if let Some(on) = p.official_auth {
                    if set_official_auth(&mut doc, &id, on)? {
                        cfg_dirty = true;
                        if on {
                            diff.push(&cfg_file, tr!("[model_providers.{id}] requires_openai_auth = true (official sign-in mix: keep the ChatGPT sign-in, send requests to this provider)", "[model_providers.{id}] requires_openai_auth = true（官方登录混用：保留 ChatGPT 登录，请求发往此供应商）"), true);
                        } else {
                            diff.push(&cfg_file, tr!("[model_providers.{id}] - requires_openai_auth (official sign-in mix off)", "[model_providers.{id}] - requires_openai_auth（关闭官方登录混用）"), false);
                        }
                    }
                }
                if let Some((k, from)) = typed.map(|k| (k, None)).or(moved.as_ref().map(|(k, src)| (k.as_str(), Some(src)))) {
                    if codex_ignores_in_file(&env_key) {
                        return Err(anyhow!(tr!("Codex ignores ~/.codex/.env variables starting with CODEX_: rename env_key, or set {env_key} as a system environment variable", "Codex 不读取 ~/.codex/.env 里以 CODEX_ 开头的变量：请把 env_key 改成别的名字，或在系统环境变量里设置 {env_key}")));
                    }
                    set_env(&mut env_lines, &env_key, k);
                    let line = match from {
                        Some(src) => {
                            let (masked, from) = (mask_key(k), moved_from(src));
                            tr!("{env_key} = {masked} ({from})", "{env_key} = {masked}（{from}）")
                        }
                        None => format!("{env_key} = {}", mask_key(k)),
                    };
                    diff.push(&env_file, line, true);
                    env_dirty = true;
                    // The key in .env takes over from one written into config.toml, which would stay behind in plain text.
                    if !is_new {
                        cfg_dirty |= drop_inline_key(&mut doc, &id, &mut diff, &cfg_file)?;
                    }
                }
                // Keep the fixed-id mirror in sync with the provider it copies.
                if configured_provider(&doc) == FIXED_ID && current_provider(&doc, &store) == id {
                    cfg_dirty |= mirror(&mut doc, &id, &mut store, &mut diff, &cfg_file)?;
                    store_dirty = true;
                }
            }
            Op::DeleteProvider { provider } => {
                let raw = configured_provider(&doc);
                let src = store::get_str(&store, ID, "fixedSource");
                if &raw == provider || (raw == FIXED_ID && src.as_deref() == Some(provider.as_str())) {
                    return Err(msg::in_use(provider));
                }
                let removed = doc
                    .get_mut("model_providers")
                    .and_then(|t| t.as_table_like_mut())
                    .and_then(|t| t.remove(provider))
                    .is_some();
                if removed {
                    diff.push(&cfg_file, tr!("- [model_providers.{provider}] (API key in ~/.codex/.env is kept)", "- [model_providers.{provider}]（~/.codex/.env 里的密钥保留）"), false);
                    cfg_dirty = true;
                }
            }
            Op::SetCurrentProvider { provider } => {
                // With the official sign-in mix and no key of its own (a config other tools
                // left), Codex would send this provider its sign-in: the ChatGPT token, or the API
                // key in auth.json, which belongs to the provider in use now. Not switched to.
                let mixed_without_key = provider_item(&doc, provider).is_some_and(|t| {
                    let set = |k: &str| t.get(k).and_then(|v| v.as_str()).is_some_and(|v| !v.trim().is_empty());
                    t.get("requires_openai_auth").and_then(|v| v.as_bool()).unwrap_or(false) && !set("env_key") && !set("experimental_bearer_token")
                });
                if provider != "openai" && provider != &before && mixed_without_key {
                    let name = provider_str(&doc, provider, "name").unwrap_or_else(|| provider.clone());
                    return Err(anyhow!(tr!(
                        "\"{name}\" uses the official sign-in mix but has no API key of its own, so Codex would send it your sign-in (the ChatGPT token, or the API key Codex is signed in with). Add its key first (edit the provider)",
                        "「{name}」开启了官方登录混用却没有自己的密钥，切换后 Codex 会把你的登录凭据（ChatGPT 凭据，或登录用的 API Key）发给它。请先编辑供应商补充它的密钥"
                    )));
                }
                // The provider being left runs on the API key Codex is signed in with (set up by
                // another tool): that key is its only one, and switching back would be refused
                // above. It moves to ~/.codex/.env first, as editing the provider would do.
                if provider != &before && before != "openai" {
                    let leaving = key_info(&doc, &before, true, &auth);
                    if let (KeySource::SignIn, Some(k)) = (&leaving.source, leaving.key.as_deref().filter(|k| !k.is_empty())) {
                        let env_key = new_env_key(&doc, &env_lines, &before);
                        set_env(&mut env_lines, &env_key, k);
                        set_key(provider_mut(&mut doc, &before)?, "env_key", value(env_key.as_str()));
                        diff.push(&cfg_file, format!("[model_providers.{before}] env_key = \"{env_key}\""), true);
                        let (masked, from) = (mask_key(k), moved_from(&leaving.source));
                        diff.push(&env_file, tr!("{env_key} = {masked} ({from})", "{env_key} = {masked}（{from}）"), true);
                        cfg_dirty = true;
                        env_dirty = true;
                    }
                }
                // Keep the old provider's list, then bring in the new one's.
                if let Some((_, v, _)) = catalog.as_mut() {
                    if provider != &before {
                        if set_stored_list(&mut store, &before, &visible_slugs(v)) {
                            store_dirty = true;
                        }
                        if let Some(list) = stored_list(&store, provider) {
                            if apply_list(v, &mut store, &list, &mut diff, &cat_file, provider)? {
                                cat_dirty = true;
                                store_dirty = true;
                            }
                        }
                    }
                }
                if provider != "openai" && provider_item(&doc, provider).is_none() {
                    return Err(msg::no_provider(provider));
                }
                switched = Some(provider.clone());
                let raw = configured_provider(&doc);
                if provider == "openai" || !fixed {
                    if &raw != provider {
                        doc["model_provider"] = value(provider.as_str());
                        diff.push(&cfg_file, format!("model_provider = \"{raw}\" → \"{provider}\""), true);
                        cfg_dirty = true;
                    }
                } else {
                    cfg_dirty |= mirror(&mut doc, provider, &mut store, &mut diff, &cfg_file)?;
                    store_dirty = true;
                }
            }
            Op::SetModelVisible { model, visible, .. } => {
                let v = catalog_mut(&mut catalog)?;
                let entry = catalog_entry(v, model).ok_or_else(|| anyhow!(tr!("{model} is not in the model catalog", "模型目录里没有 {model}")))?;
                let want = if *visible { "list" } else { "hide" };
                let old = entry.get("visibility").and_then(|s| s.as_str()).unwrap_or("list").to_string();
                if old != want {
                    entry["visibility"] = Value::from(want);
                    diff.push(&cat_file, format!("{model}  visibility \"{old}\" → \"{want}\""), *visible);
                    cat_dirty = true;
                }
            }
            Op::UpsertModel { model: m, .. } => {
                let v = catalog_mut(&mut catalog)?;
                let id = m.id.trim().to_string();
                if id.is_empty() {
                    return Err(msg::model_id_required());
                }
                if let Some(entry) = catalog_entry(v, &id) {
                    if let Some(n) = m.name.as_deref().filter(|n| !n.trim().is_empty()) {
                        if entry.get("display_name").and_then(|x| x.as_str()) != Some(n.trim()) {
                            entry["display_name"] = Value::from(n.trim());
                            diff.push(&cat_file, format!("{id}  display_name = \"{}\"", n.trim()), true);
                            cat_dirty = true;
                        }
                    }
                    if let Some(c) = m.context {
                        if entry.get("context_window").and_then(|x| x.as_u64()) != Some(c) {
                            entry["context_window"] = Value::from(c);
                            diff.push(&cat_file, format!("{id}  context_window = {c}"), true);
                            cat_dirty = true;
                        }
                    }
                } else {
                    for (k, x) in &m.extra {
                        crate::mfields::check(crate::mfields::CODEX, k, x)?;
                    }
                    let line = add_custom_model(v, &mut store, &id, m.name.as_deref(), m.context)?;
                    diff.push(&cat_file, line, true);
                    cat_dirty = true;
                    store_dirty = true;
                }
                if let Some(entry) = catalog_entry(v, &id) {
                    for l in write_extra(entry, &m.extra)? {
                        diff.push(&cat_file, format!("{id}  {l}"), true);
                        cat_dirty = true;
                    }
                }
            }
            Op::DeleteModel { model, .. } => {
                let mut custom = custom_models(&store);
                if !custom.contains(model) {
                    return Err(anyhow!(tr!("{model} is a built-in Codex model; it can be hidden but not deleted", "{model} 是 Codex 自带的模型，只能隐藏不能删除")));
                }
                let v = catalog_mut(&mut catalog)?;
                if let Some(models) = v.get_mut("models").and_then(|x| x.as_array_mut()) {
                    models.retain(|m| m.get("slug").and_then(|s| s.as_str()) != Some(model));
                }
                custom.retain(|m| m != model);
                set_custom_models(&mut store, &custom);
                diff.push(&cat_file, format!("- {model}"), false);
                cat_dirty = true;
                store_dirty = true;
            }
            Op::SetSetting { key, value: v } => match key.as_str() {
                "fixed_id" => {
                    let on = v.as_bool().unwrap_or(false);
                    let raw = configured_provider(&doc);
                    let cur = current_provider(&doc, &store);
                    if on && raw != FIXED_ID {
                        cfg_dirty |= mirror(&mut doc, &cur, &mut store, &mut diff, &cfg_file)?;
                        store_dirty = true;
                    } else if !on && raw == FIXED_ID {
                        doc["model_provider"] = value(cur.as_str());
                        diff.push(&cfg_file, tr!("model_provider = \"{FIXED_ID}\" → \"{cur}\" (fixed ID off)", "model_provider = \"{FIXED_ID}\" → \"{cur}\"（关闭固定 ID）"), false);
                        cfg_dirty = true;
                    }
                }
                "fast_default" => {
                    let on = v.as_bool().unwrap_or(false);
                    let old = service_tier(&doc);
                    let new = if on { FAST_TIER } else { "default" };
                    if is_fast_tier(&old) != on {
                        doc["service_tier"] = value(new);
                        diff.push(&cfg_file, format!("service_tier = \"{old}\" → \"{new}\""), on);
                        cfg_dirty = true;
                    }
                }
                "fast_cli" => {
                    let on = v.as_bool().unwrap_or(false);
                    let mut list = status_line(&doc).unwrap_or_else(|| {
                        ["model-with-reasoning", "context-remaining", "current-dir"].iter().map(|s| s.to_string()).collect()
                    });
                    let has = list.iter().any(|x| x == "fast-mode");
                    if has != on {
                        if on { list.push("fast-mode".into()) } else { list.retain(|x| x != "fast-mode") }
                        set_key(section_mut(&mut doc, "tui")?, "status_line", value(list.iter().collect::<Array>()));
                        diff.push(&cfg_file, format!("[tui] status_line {} \"fast-mode\"", if on { "+" } else { "-" }), on);
                        cfg_dirty = true;
                    }
                }
                "efforts" => {
                    let want: Vec<String> = crate::util::str_list(Some(v)).unwrap_or_default();
                    let old = efforts(&doc);
                    let ordered: Vec<&str> = EFFORTS.iter().copied().filter(|e| want.iter().any(|w| w == e)).collect();
                    for e in EFFORTS {
                        let (w, o) = (want.iter().any(|x| x == e), old.iter().any(|x| x == e));
                        if w != o {
                            diff.push(&cfg_file, format!("[desktop] enabled-reasoning-efforts {} \"{e}\"", if w { "+" } else { "-" }), w);
                        }
                    }
                    if ordered.len() != old.len() || !ordered.iter().all(|e| old.iter().any(|o| o == e)) {
                        set_key(section_mut(&mut doc, "desktop")?, "enabled-reasoning-efforts", value(ordered.into_iter().collect::<Array>()));
                        cfg_dirty = true;
                    }
                }
                "reduced_motion" => {
                    let want = v.as_str().unwrap_or_default();
                    if !MOTION_PREFS.contains(&want) {
                        bail!("{}", tr!("Unknown Reduce motion value: {want}", "未知的「减少动态效果」取值：{want}"));
                    }
                    let old = reduced_motion(&doc);
                    if old != want {
                        diff.push(&cfg_file, format!("[desktop] {REDUCED_MOTION} = \"{old}\" → \"{want}\""), want != "off");
                        set_key(section_mut(&mut doc, "desktop")?, REDUCED_MOTION, value(want));
                        cfg_dirty = true;
                    }
                }
                "ctx_usage" | "plain" => {
                    let k = if key == "ctx_usage" { "show-context-window-usage" } else { "composerPlainTextMode" };
                    let on = v.as_bool().unwrap_or(false);
                    if desktop_bool(&doc, k, key == "ctx_usage") != on {
                        set_key(section_mut(&mut doc, "desktop")?, k, value(on));
                        diff.push(&cfg_file, format!("[desktop] {k} = {on}"), on);
                        cfg_dirty = true;
                    }
                }
                other => {
                    let inj = INJECTIONS.iter().find(|i| i.key == other).ok_or_else(|| msg::unknown_setting(other))?;
                    let on = v.as_bool().unwrap_or(false);
                    // Turning one on turns off the injection it can't be combined with.
                    let partner = inj.excludes.filter(|_| on).and_then(|k| INJECTIONS.iter().find(|i| i.key == k));
                    for (inj, on) in partner.map(|p| (p, false)).into_iter().chain([(inj, on)]) {
                        if store::get_flag(&store, ID, inj.flag) != on {
                            store::set_flag(&mut store, ID, inj.flag, on);
                            let (en, zh) = if on { inj.on } else { inj.off };
                            diff.push(inject_file(), l(en, zh), on);
                            store_dirty = true;
                        }
                    }
                }
            },
            Op::SetProviderModels { provider, models } => {
                let list = clean_ids(models);
                let cur = switched.clone().unwrap_or_else(|| before.clone());
                if provider == &cur {
                    // The active provider's list *is* the catalog.
                    let v = catalog_mut(&mut catalog)?;
                    if apply_list(v, &mut store, &list, &mut diff, &cat_file, provider)? {
                        cat_dirty = true;
                        store_dirty = true;
                    }
                } else if set_stored_list(&mut store, provider, &list) {
                    diff.push(l("AgentPlus · per-provider model lists", "AgentPlus · 各供应商的模型列表"), tr!("\"{provider}\" model list: {} (takes effect when you switch to it)", "「{provider}」的模型列表：{} 个（切换到它时生效）", list.len()), true);
                    store_dirty = true;
                }
            }
            Op::SetProviderEnabled { .. } => return Err(anyhow!(l("Codex can only use one provider at a time", "Codex 同时只能使用一个供应商"))),
            Op::SetModelRoles { .. } => return Err(msg::no_model_roles()),
            Op::ImportProvider { .. } => unreachable!("resolved in adapters::plan"),
            Op::UpsertMcp { .. } | Op::DeleteMcp { .. } | Op::SetMcpEnabled { .. } | Op::SetPluginEnabled { .. } => unreachable!("planned in mcp::write or plugins"),
        }
    }

    // The active provider's stored list always mirrors the catalog.
    if let Some((_, v, _)) = catalog.as_ref() {
        let cur = switched.unwrap_or(before);
        if set_stored_list(&mut store, &cur, &visible_slugs(v)) {
            store_dirty = true;
        }
    }

    if env_dirty {
        env_read?;
    }

    let mut written = vec![];
    let mut backup_dir = None;
    if !dry_run {
        let mut targets = vec![];
        if cfg_dirty {
            targets.push(config_path());
        }
        if cat_dirty {
            targets.push(catalog.as_ref().unwrap().0.clone());
        }
        if env_dirty {
            targets.push(env_path());
        }
        if !targets.is_empty() {
            backup_dir = Some(backup(ID, &targets)?);
        }
        // Persist the replacement key before config.toml starts referring to it or loses
        // its inline key. A failed .env write must leave the original config usable.
        if env_dirty {
            write_text_atomic(&env_path(), &env_lines.join("\n"), env_meta)?;
            written.push(env_path());
        }
        if cfg_dirty {
            write_text_atomic(&config_path(), &doc.to_string(), meta)?;
            written.push(config_path());
        }
        if cat_dirty {
            let (p, v, m) = catalog.as_ref().unwrap();
            write_json(p, v, *m)?;
            written.push(p.clone());
        }
        if store_dirty {
            store::save(&store)?;
        }
    }
    Ok((diff, written, backup_dir))
}

fn catalog_mut(c: &mut Option<(PathBuf, Value, TextMeta)>) -> Result<&mut Value> {
    c.as_mut().map(|(_, v, _)| v).ok_or_else(|| anyhow!(l("No editable model catalog", "没有可编辑的模型目录")))
}

fn catalog_entry<'a>(v: &'a mut Value, slug: &str) -> Option<&'a mut Value> {
    v.get_mut("models")
        .and_then(|m| m.as_array_mut())
        .and_then(|a| a.iter_mut().find(|m| m.get("slug").and_then(|s| s.as_str()) == Some(slug)))
}

/// The user declined the prefilled "turn on fixed id" change; stop offering it.
pub fn dismiss_fixed_prompt() -> Result<()> {
    let mut s = store::load();
    store::set_flag(&mut s, ID, "fixedPromptDismissed", true);
    store::save(&s)
}

/// UI patches to apply when AgentPlus restarts Codex.
pub fn ui_patches() -> crate::cdp::Patches {
    let [fast, full_names, quota, usage_banner, short_names, smooth_scroll, quick_start, local_plugins] = injections_on(&store::load());
    crate::cdp::Patches { fast, full_names, quota, usage_banner, short_names, smooth_scroll, quick_start, local_plugins, version: None }
}

/// The Fast injection only lifts the sign-in check: Codex's speed menu is Standard plus the
/// speed modes the current model's catalog entry lists in `service_tiers`, so a model without
/// Fast there still shows no Fast. A model AgentPlus added has none until it is picked under
/// the model's speed modes. Returns a note for the restart result when that is the case.
pub fn fast_hint() -> Option<String> {
    if !ui_patches().fast {
        return None;
    }
    let (doc, _) = load_doc().ok()?;
    let (_, catalog, _) = load_catalog(&doc)?;
    fast_hint_for(&doc, &catalog)
}

fn fast_hint_for(doc: &DocumentMut, catalog: &Value) -> Option<String> {
    let model = doc.get("model").and_then(|v| v.as_str())?;
    let entry = catalog.get("models")?.as_array()?.iter().find(|m| m.get("slug").and_then(|s| s.as_str()) == Some(model))?;
    let fast = read_tiers(entry).is_some_and(|t| t.as_array().is_some_and(|a| a.iter().any(|x| x == FAST_TIER)));
    (!fast).then(|| {
        tr!(
            "; the current model {model} has no Fast speed mode in the model list, so Codex shows no Fast for it (edit the model and turn on Fast under Speed modes)",
            "；当前模型 {model} 在模型列表里没有 Fast 速度模式，Codex 不会为它显示 Fast（编辑这个模型，在「速度模式」里勾上 Fast）"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Value of an env_key as Codex reads it (see `env_lookup`); None when unset or empty.
    fn env_value(name: &str) -> Option<String> {
        env_lookup(name).map(|(v, _)| v).filter(|v| !v.is_empty())
    }

    #[test]
    fn listed_custom_models_are_filled_in_from_the_catalog() {
        let _h = crate::util::TestHome::new("codex-seed");
        crate::modelinfo::test_cache_acme();
        let mut v = json!({ "models": [{ "slug": "gpt-x", "display_name": "GPT X", "context_window": 1050000, "input_modalities": ["text", "image"], "visibility": "list", "priority": 1 }] });
        let mut store = json!({});
        let mut diff = Diff::default();
        assert!(apply_list(&mut v, &mut store, &["acme-vision-9".into(), "mystery-x".into()], &mut diff, "models.json", "relay").unwrap());
        let e = catalog_entry(&mut v, "acme-vision-9").unwrap();
        assert_eq!((&e["context_window"], &e["input_modalities"]), (&json!(64000), &json!(["text", "image"])));
        assert_eq!(catalog_entry(&mut v, "mystery-x").unwrap()["context_window"], 1050000, "nothing known: the copied entry's values stay");
        assert_eq!(custom_models(&store), ["acme-vision-9", "mystery-x"]);
    }

    #[test]
    fn catalog_tags_custom_and_codex_hidden_models() {
        let v = json!({ "models": [{ "slug": "a" }, { "slug": "day", "visibility": "hide" }, { "slug": "mine" }] });
        let tags = catalog_models(&v, &["mine".into()], &["day".into(), "mine".into()])
            .into_iter()
            .map(|m| (m.id, m.tags.into_iter().map(|t| t.id).collect::<Vec<_>>()))
            .collect::<Vec<_>>();
        assert_eq!(tags, [("a".into(), vec![]), ("day".into(), vec!["codex-hidden".to_string()]), ("mine".into(), vec!["custom".to_string()])]);
    }

    #[test]
    fn fast_hint_names_a_current_model_without_fast() {
        let doc = |model: &str| format!("model = \"{model}\"\n").parse::<DocumentMut>().unwrap();
        let catalog = json!({ "models": [
            { "slug": "gpt-x", "service_tiers": [{ "id": "priority", "name": "Fast", "description": "" }] },
            { "slug": "old-x", "service_tiers": [], "additional_speed_tiers": ["fast"] },
            { "slug": "mine", "service_tiers": [] },
            { "slug": "ultra", "service_tiers": [{ "id": "ultrafast", "name": "Ultrafast", "description": "" }] },
        ] });
        assert_eq!(fast_hint_for(&doc("gpt-x"), &catalog), None);
        assert_eq!(fast_hint_for(&doc("old-x"), &catalog), None, "the older marker counts");
        let hint = fast_hint_for(&doc("mine"), &catalog).unwrap();
        assert!(hint.contains("mine") && hint.contains("速度模式"), "{hint}");
        assert!(fast_hint_for(&doc("ultra"), &catalog).is_some(), "Ultrafast alone isn't Fast");
        // Nothing to say without a model, or for one the catalog doesn't have.
        assert_eq!(fast_hint_for(&DocumentMut::new(), &catalog), None);
        assert_eq!(fast_hint_for(&doc("elsewhere"), &catalog), None);
    }

    #[test]
    fn speed_modes_read_from_ids_names_and_the_older_marker() {
        let tiers = |e: Value| read_extra(&e).get(TIERS_FIELD).cloned();
        assert_eq!(tiers(json!({ "service_tiers": [{ "id": "priority", "name": "Fast", "description": "2x" }] })), Some(json!(["priority"])));
        assert_eq!(tiers(json!({ "service_tiers": [{ "id": "x1", "name": " Ultrafast " }, { "id": "flex", "name": "Flex" }] })), Some(json!(["ultrafast", "flex"])));
        assert_eq!(tiers(json!({ "service_tiers": { "id": "fast", "name": "" } })), Some(json!(["priority"])));
        assert_eq!(tiers(json!({ "service_tiers": [], "additional_speed_tiers": ["fast"] })), Some(json!(["priority"])));
        assert_eq!(tiers(json!({ "service_tiers": [] })), None, "standard only = unset");
    }

    #[test]
    fn speed_modes_write_keeps_known_tiers_and_the_older_marker() {
        let fast = json!({ "id": "priority", "name": "Fast", "description": "2x speed, increased usage" });
        let mut e = json!({ "slug": "m", "service_tiers": [fast.clone(), { "id": "flex", "name": "Flex" }], "additional_speed_tiers": ["fast"] });
        let ex = |v: Value| [(TIERS_FIELD.to_string(), v)].into_iter().collect::<crate::mfields::Extra>();

        let lines = write_extra(&mut e, &ex(json!(["priority", "ultrafast"]))).unwrap();
        assert_eq!(e["service_tiers"], json!([fast, { "id": "ultrafast", "name": "Ultrafast", "description": "" }]), "Fast keeps its entry, flex is dropped");
        assert_eq!(lines, ["service_tiers = [\"priority\",\"ultrafast\"]"]);
        assert!(write_extra(&mut e, &ex(json!(["priority", "ultrafast"]))).unwrap().is_empty(), "no change, no line");

        write_extra(&mut e, &ex(json!(["ultrafast"]))).unwrap();
        assert_eq!(e["additional_speed_tiers"], json!([]), "the older Fast marker follows");
        write_extra(&mut e, &ex(json!(["priority", "ultrafast"]))).unwrap();
        assert_eq!(e["additional_speed_tiers"], json!(["fast"]));

        let lines = write_extra(&mut e, &ex(Value::Null)).unwrap();
        assert_eq!((&e["service_tiers"], &e["additional_speed_tiers"]), (&json!([]), &json!([])));
        assert_eq!(lines.len(), 1);
        assert!(read_extra(&e).is_empty());

        assert!(write_extra(&mut e, &ex(json!("ultrafast"))).is_err(), "chips are a list");
        assert_eq!(e["service_tiers"], json!([]));
    }

    #[test]
    fn a_custom_model_starts_without_speed_modes() {
        let mut v = json!({ "models": [{ "slug": "gpt-x", "service_tiers": [{ "id": "priority", "name": "Fast", "description": "" }], "additional_speed_tiers": ["fast"] }] });
        add_custom_model(&mut v, &mut json!({}), "mine", None, None).unwrap();
        let e = catalog_entry(&mut v, "mine").unwrap();
        assert_eq!((&e["service_tiers"], &e["additional_speed_tiers"]), (&json!([]), &json!([])));
        assert_eq!(read_tiers(catalog_entry(&mut v, "gpt-x").unwrap()), Some(json!(["priority"])), "the copied entry is untouched");
    }

    #[test]
    fn official_auth_toggles_requires_openai_auth() {
        let mut doc = "[model_providers.relay]
name = \"relay\"
base_url = \"https://r.example.com/v1\"
wire_api = \"responses\"
env_key = \"RELAY_API_KEY\"
".parse::<DocumentMut>().unwrap();
        assert!(set_official_auth(&mut doc, "relay", true).unwrap());
        assert!(!set_official_auth(&mut doc, "relay", true).unwrap());
        let text = doc.to_string();
        assert!(text.contains("requires_openai_auth = true"));
        assert!(text.contains("env_key = \"RELAY_API_KEY\""), "the relay key must stay on env_key");
        assert!(providers(&doc, "", &Auth::default()).iter().any(|p| p.id == "relay" && p.official_auth));
        assert!(set_official_auth(&mut doc, "relay", false).unwrap());
        assert!(!doc.to_string().contains("requires_openai_auth"));
        assert!(set_official_auth(&mut doc, "missing", true).is_err());
    }

    #[test]
    fn mirror_diff_lists_only_the_fields_that_change() {
        let src = "model_provider = \"agentplus\"
[model_providers.klpz]
name = \"klpz\"
base_url = \"http://a:8080\"
wire_api = \"responses\"
env_key = \"KEY\"
requires_openai_auth = true

[model_providers.agentplus]
name = \"AgentPlus（klpz）\"
base_url = \"http://a:8080\"
wire_api = \"responses\"
env_key = \"KEY\"
requires_openai_auth = true
stale = 1

[model_providers.work]
name = \"work\"
base_url = \"http://b:8080\"
wire_api = \"responses\"
env_key = \"KEY\"
requires_openai_auth = true
http_headers = { X = \"1\" }
";
        let mut doc = src.parse::<DocumentMut>().unwrap();
        let mut store = json!({});
        let mut diff = Diff::default();
        assert!(mirror(&mut doc, "work", &mut store, &mut diff, "c").unwrap());
        let lines: Vec<_> = diff.groups[0].lines.iter().map(|l| (l.text.as_str(), l.add)).collect();
        assert_eq!(lines, [
            ("[model_providers.agentplus] name = \"AgentPlus（klpz）\" → \"AgentPlus（work）\"", true),
            ("[model_providers.agentplus] base_url = \"http://a:8080\" → \"http://b:8080\"", true),
            ("[model_providers.agentplus] + http_headers = { X = \"1\" }", true),
            ("[model_providers.agentplus] - stale", false),
        ]);
        assert_eq!(provider_str(&doc, FIXED_ID, "base_url").as_deref(), Some("http://b:8080"));
        assert_eq!(store::get_str(&store, ID, "fixedSource").as_deref(), Some("work"));
        // Mirroring the same provider again changes nothing and says nothing.
        let text = doc.to_string();
        let mut diff = Diff::default();
        assert!(!mirror(&mut doc, "work", &mut store, &mut diff, "c").unwrap());
        assert!(diff.groups.is_empty());
        assert_eq!(doc.to_string(), text);
        // First mirror: points model_provider at it and lists every copied field.
        let mut doc = "model_provider = \"work\"\n[model_providers.work]\nname = \"work\"\nbase_url = \"http://b\"\n".parse::<DocumentMut>().unwrap();
        let mut diff = Diff::default();
        assert!(mirror(&mut doc, "work", &mut store, &mut diff, "c").unwrap());
        let lines: Vec<_> = diff.groups[0].lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(lines, [
            "model_provider = \"work\" → \"agentplus\"",
            "+ [model_providers.agentplus]（复制自「work」）",
            "[model_providers.agentplus] + name = \"AgentPlus（work）\"",
            "[model_providers.agentplus] + base_url = \"http://b\"",
        ]);
    }

    #[test]
    fn put_provider_keeps_the_file_style() {
        let table = || {
            let mut t = Table::new();
            t.insert("name", value("N"));
            t.insert("base_url", value("https://n/v1"));
            Item::Table(t)
        };
        // Inline `model_providers = { … }`: toml_edit would drop a table item here.
        let mut doc = "model_provider = \"a\"\nmodel_providers = { a = { name = \"A\", base_url = \"https://a/v1\" } }\n".parse::<DocumentMut>().unwrap();
        put_provider(&mut doc, "new.one", table()).unwrap();
        let text = doc.to_string();
        assert!(text.contains("\"new.one\" = { name = \"N\", base_url = \"https://n/v1\" }"), "{text}");
        assert_eq!(provider_str(&doc.to_string().parse().unwrap(), "new.one", "base_url").as_deref(), Some("https://n/v1"));
        // Regular tables, and a missing section, get a [model_providers.x] table.
        for src in ["[model_providers.a]\nname = \"A\"\n", "model = \"m\"\n"] {
            let mut doc = src.parse::<DocumentMut>().unwrap();
            put_provider(&mut doc, "n", table()).unwrap();
            let text = doc.to_string();
            assert!(text.contains("[model_providers.n]\nname = \"N\""), "{text}");
            assert!(!text.contains("[model_providers]\n"), "no empty parent header: {text}");
        }
        // Copying an inline entry into a table section turns it into a table.
        let mut doc = "[model_providers.a]\nname = \"A\"\n".parse::<DocumentMut>().unwrap();
        let inline = "x = { name = \"I\" }".parse::<DocumentMut>().unwrap()["x"].clone();
        put_provider(&mut doc, "b", inline).unwrap();
        assert!(doc.to_string().contains("[model_providers.b]\nname = \"I\""));
        // Anything else is refused.
        let mut doc = "model_providers = 3\n".parse::<DocumentMut>().unwrap();
        assert!(put_provider(&mut doc, "n", table()).is_err());
        assert_eq!(doc.to_string(), "model_providers = 3\n");
    }

    fn setting(key: &str, on: bool) -> Op {
        Op::SetSetting { key: key.into(), value: json!(on) }
    }

    fn diff_lines(d: &Diff) -> Vec<(String, String)> {
        d.groups.iter().flat_map(|g| g.lines.iter().map(|l| (g.file.clone(), l.text.clone()))).collect()
    }

    /// A temp home with ~/.codex/config.toml (and .env when given).
    fn codex_home_with(tag: &str, config: &str, env: Option<&str>) -> crate::util::TestHome {
        let h = crate::util::TestHome::new(tag);
        let dir = h.0.join(".codex");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.toml"), config).unwrap();
        if let Some(e) = env {
            std::fs::write(dir.join(".env"), e).unwrap();
        }
        h
    }

    #[test]
    fn section_edits_keep_style_and_refuse_scalars() {
        let src = "model = \"m\"\n\n[desktop]\n# effort levels\nenabled-reasoning-efforts = [\"low\"]\ncomposerPlainTextMode = false\n";
        let mut doc = src.parse::<DocumentMut>().unwrap();
        set_key(section_mut(&mut doc, "desktop").unwrap(), "enabled-reasoning-efforts", value(["high"].into_iter().collect::<Array>()));
        assert_eq!(doc.to_string(), src.replace("[\"low\"]", "[\"high\"]"), "the key keeps its place and comment");
        // A missing section becomes a [tui] table, not an inline `tui = { … }`.
        set_key(section_mut(&mut doc, "tui").unwrap(), "status_line", value(["fast-mode"].into_iter().collect::<Array>()));
        assert!(doc.to_string().ends_with("\n[tui]\nstatus_line = [\"fast-mode\"]\n"), "{doc}");
        // An inline section stays inline.
        let mut doc = "desktop = { composerPlainTextMode = false }\n".parse::<DocumentMut>().unwrap();
        set_key(section_mut(&mut doc, "desktop").unwrap(), "composerPlainTextMode", value(true));
        assert_eq!(doc.to_string(), "desktop = { composerPlainTextMode = true }\n");
        // A scalar is an error, not a panic, and the document is left alone.
        let mut doc = "tui = 1\n".parse::<DocumentMut>().unwrap();
        assert_eq!(section_mut(&mut doc, "tui").err().unwrap().to_string(), "config.toml 里的 tui 不是表");
        assert_eq!(doc.to_string(), "tui = 1\n");
    }

    #[test]
    fn scalar_section_fails_the_plan_instead_of_panicking() {
        let _h = codex_home_with("codex-scalar", "tui = 1\ndesktop = \"x\"\n", None);
        assert!(plan(&[setting("fast_cli", true)], true).is_err());
        assert!(plan(&[setting("plain", true)], true).is_err());
    }

    #[test]
    fn chat_wire_providers_report_the_chat_api() {
        let cfg = "[model_providers.old]\nname = \"Old\"\nbase_url = \"https://o/v1\"\nwire_api = \"chat\"\n\n[model_providers.new]\nname = \"New\"\nbase_url = \"https://n/v1\"\n";
        let _h = codex_home_with("codex-wire", cfg, None);
        let doc = cfg.parse::<DocumentMut>().unwrap();
        let apis: Vec<_> = providers(&doc, "", &Auth::default()).into_iter().map(|p| (p.id, p.api, p.compatible)).collect();
        assert_eq!(apis[1..], [("old".into(), "chat".into(), false), ("new".into(), "responses".into(), true)]);
        assert_eq!(provider_endpoint("old").unwrap().2, "chat");
        assert_eq!(provider_endpoint("new").unwrap().2, "responses");
    }

    #[test]
    fn key_status_agrees_with_env_value() {
        let _h = codex_home_with("codex-keys", "", Some("# SET=commented\nEMPTY=\nSET=sk-1\nSET=sk-2 # note\nLATE=sk-x\nLATE=\n"));
        crate::env::set_test_vars(&[("EMPTY", "sk-env"), ("LATE", "sk-env"), ("SET", "sk-env"), ("ENVONLY", "sk-e")]);
        // Codex sets every .env pair in order: the last assignment wins, over the environment too.
        assert_eq!(env_value("SET").as_deref(), Some("sk-2"), "the last assignment counts, without its comment");
        assert_eq!(key_status("SET"), "已在 ~/.codex/.env 配置");
        // An empty assignment in .env shadows the environment, and Codex then has no key.
        assert_eq!(env_value("EMPTY"), None);
        assert_eq!(key_status("EMPTY"), "未找到，请求会失败");
        assert_eq!(env_value("LATE"), None, "a later empty assignment wins over an earlier key");
        assert_eq!(key_status("LATE"), "未找到，请求会失败");
        assert_eq!(env_value("ENVONLY").as_deref(), Some("sk-e"));
        assert_eq!(key_status("ENVONLY"), "已在系统环境变量配置");
        assert_eq!(key_status("NONE"), "未找到，请求会失败");
    }

    #[test]
    fn set_env_leaves_one_readable_line() {
        let text = |lines: &[String]| lines.join("\n");
        let mut lines: Vec<String> = ["# K=old", "K=sk-1", "A=1", "export K=sk-2", ""].map(String::from).to_vec();
        set_env(&mut lines, "K", "sk-new");
        assert_eq!(text(&lines), "# K=old\nK=sk-new\nA=1", "later duplicates are dropped");
        assert_eq!(dotenv::get_last(&text(&lines), "K").as_deref(), Some("sk-new"));
        let mut lines = vec!["A=1".to_string()];
        set_env(&mut lines, "K", "a #b");
        assert_eq!(text(&lines), "A=1\nK=\"a #b\"");
        assert_eq!(dotenv::get_last(&text(&lines), "K").as_deref(), Some("a #b"), "a value that needs quotes reads back");
        let mut lines = vec![];
        set_env(&mut lines, "K", "v");
        assert_eq!(lines, ["K=v"]);
    }

    #[test]
    fn key_edit_rewrites_a_duplicated_env_key() {
        let cfg = "model_provider = \"relay\"\n\n[model_providers.relay]\nname = \"relay\"\nbase_url = \"https://r/v1\"\nenv_key = \"RELAY_API_KEY\"\n";
        let _h = codex_home_with("codex-dupkey", cfg, Some("RELAY_API_KEY=sk-old\nA=1\nRELAY_API_KEY=sk-older\n"));
        assert_eq!(env_value("RELAY_API_KEY").as_deref(), Some("sk-older"));
        let input = ProviderInput {
            id: Some("relay".into()),
            name: "relay".into(),
            base_url: "https://r/v1".into(),
            api: "responses".into(),
            api_key: Some("sk-new".into()),
            models: vec![],
            key_from_library: None, key_from_sync: None,
            official_auth: Some(false),
        };
        plan(&[Op::UpsertProvider { provider: input }], false).unwrap();
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), "RELAY_API_KEY=sk-new\nA=1\n");
        assert_eq!(env_value("RELAY_API_KEY").as_deref(), Some("sk-new"));
    }

    #[test]
    fn a_new_provider_keeps_its_model_list() {
        let cfg = "model_catalog_json = \"~/.codex/models.json\"\n";
        let h = codex_home_with("codex-newlist", cfg, None);
        let catalog = json!({ "models": [{ "slug": "gpt-x", "display_name": "GPT X", "visibility": "list", "priority": 1 }] });
        std::fs::write(h.0.join(".codex").join("models.json"), catalog.to_string()).unwrap();
        let input = |name: &str, models: &[&str]| ProviderInput {
            id: None,
            name: name.into(),
            base_url: "https://r/v1".into(),
            api: "responses".into(),
            api_key: None,
            models: models.iter().map(|m| m.to_string()).collect(),
            key_from_library: None, key_from_sync: None,
            official_auth: None,
        };
        plan(&[Op::UpsertProvider { provider: input("relay", &[" gpt-x ", "", "acme-9", "gpt-x"]) }], false).unwrap();
        assert_eq!(stored_list(&store::load(), "relay").unwrap(), ["gpt-x", "acme-9"]);
        let st = state(&Install::default());
        let relay = st.providers.iter().find(|p| p.id == "relay").unwrap();
        assert_eq!(relay.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-x", "acme-9"]);

        // A list left behind by a deleted provider of the same id doesn't carry over.
        let mut root = store::load();
        set_stored_list(&mut root, "other", &["stale".into()]);
        store::save(&root).unwrap();
        plan(&[Op::UpsertProvider { provider: input("other", &[]) }], false).unwrap();
        assert_eq!(stored_list(&store::load(), "other"), None);
    }

    #[test]
    fn state_reports_the_configured_model() {
        let _h = codex_home_with("codex-model", "model = \"gpt-x\"\n", None);
        assert_eq!(state(&Install::default()).current_model.as_deref(), Some("gpt-x"));
        for cfg in ["model = \"\"\n", ""] {
            std::fs::write(config_path(), cfg).unwrap();
            let st = state(&Install::default());
            assert_eq!(st.current_model, None, "{cfg:?}");
            if cfg.is_empty() {
                assert!(st.current.iter().any(|r| r.k == "model" && r.v == "-"), "the display row keeps its placeholder");
            }
        }
    }

    fn relay_input(id: Option<&str>, name: &str, key: &str) -> ProviderInput {
        ProviderInput {
            id: id.map(String::from),
            name: name.into(),
            base_url: "https://r/v1".into(),
            api: "responses".into(),
            api_key: Some(key.into()),
            models: vec![],
            key_from_library: None, key_from_sync: None,
            official_auth: None,
        }
    }

    #[test]
    fn codex_prefixed_keys_are_not_read_from_env_file() {
        let _h = codex_home_with("codex-prefix", "", Some("CODEX_X=sk\ncodex_y=sk\n"));
        crate::env::set_test_vars(&[]);
        for name in ["CODEX_X", "codex_y"] {
            assert_eq!(env_value(name), None, "{name}: Codex skips it in .env");
            assert_eq!(key_status(name), "未找到，请求会失败");
        }
        crate::env::set_test_vars(&[("CODEX_X", "sk-e"), ("codex_y", "sk-e")]);
        for name in ["CODEX_X", "codex_y"] {
            assert_eq!(env_value(name).as_deref(), Some("sk-e"));
            assert_eq!(key_status(name), "已在系统环境变量配置");
        }
        crate::env::set_test_vars(&[]);
    }

    #[test]
    fn new_codex_named_provider_gets_a_readable_env_key() {
        let _h = codex_home_with("codex-prefix-new", "", None);
        plan(&[Op::UpsertProvider { provider: relay_input(None, "Codex Relay", "sk-$new") }], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "codex-relay", "env_key").as_deref(), Some("AGENTPLUS_CODEX_RELAY_API_KEY"));
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), "AGENTPLUS_CODEX_RELAY_API_KEY=\"sk-\\$new\"\n", "a `$` is escaped for dotenvy");
        assert_eq!(env_value("AGENTPLUS_CODEX_RELAY_API_KEY").as_deref(), Some("sk-$new"));
    }

    #[test]
    fn dotenvy_key_matches_what_codex_parses() {
        for ok in ["A", "_1", "RELAY_API_KEY", "a.b", "x9"] {
            assert!(dotenvy_key(ok), "{ok}");
        }
        for bad in ["", "1_API_KEY", "9", "MY-RELAY", "A B", "密钥", ".A"] {
            assert!(!dotenvy_key(bad), "{bad}");
        }
    }

    #[test]
    fn digit_named_provider_gets_a_readable_env_key() {
        let _h = codex_home_with("codex-digit-new", "", None);
        plan(&[Op::UpsertProvider { provider: relay_input(None, "1", "sk-one") }], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "1", "env_key").as_deref(), Some("AGENTPLUS_1_API_KEY"));
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), "AGENTPLUS_1_API_KEY=sk-one\n");
        assert_eq!(env_value("AGENTPLUS_1_API_KEY").as_deref(), Some("sk-one"));
    }

    #[test]
    fn unreadable_env_key_moves_to_a_readable_one_on_edit() {
        let cfg = "[model_providers.1]\nname = \"1\"\nbase_url = \"https://r/v1\"\nenv_key = \"1_API_KEY\"\n";
        let _h = codex_home_with("codex-digit-edit", cfg, Some("1_API_KEY=sk-old\n"));
        crate::env::set_test_vars(&[]);
        assert_eq!(env_value("1_API_KEY"), None, "dotenvy skips the line");
        assert_eq!(key_status("1_API_KEY"), "未找到，请求会失败");
        // An edit without a new key keeps the old one, under a name Codex reads.
        let mut input = relay_input(Some("1"), "1", "");
        input.api_key = None;
        plan(&[Op::UpsertProvider { provider: input }], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "1", "env_key").as_deref(), Some("AGENTPLUS_1_API_KEY"));
        assert_eq!(env_value("AGENTPLUS_1_API_KEY").as_deref(), Some("sk-old"));
        // A typed key goes to the readable name too.
        std::fs::write(config_path(), cfg).unwrap();
        std::fs::write(env_path(), "1_API_KEY=sk-old\n").unwrap();
        plan(&[Op::UpsertProvider { provider: relay_input(Some("1"), "1", "sk-new") }], false).unwrap();
        assert_eq!(provider_str(&load_doc().unwrap().0, "1", "env_key").as_deref(), Some("AGENTPLUS_1_API_KEY"));
        assert_eq!(env_value("AGENTPLUS_1_API_KEY").as_deref(), Some("sk-new"));
    }

    #[test]
    fn key_edit_refuses_a_codex_prefixed_env_key() {
        let cfg = "[model_providers.relay]\nname = \"relay\"\nbase_url = \"https://r/v1\"\nenv_key = \"CODEX_X\"\n";
        let _h = codex_home_with("codex-prefix-edit", cfg, Some("A=1\n"));
        assert!(plan(&[Op::UpsertProvider { provider: relay_input(Some("relay"), "relay", "sk-new") }], true).is_err());
        assert!(plan(&[Op::UpsertProvider { provider: relay_input(Some("relay"), "relay", "sk-new") }], false).is_err());
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), "A=1\n");
    }

    #[test]
    fn key_only_edit_leaves_config_toml_alone() {
        let cfg = "model_provider = \"relay\"\n\n[model_providers.relay]\nname = \"relay\"\nbase_url = \"https://r/v1\"\nenv_key = \"RELAY_API_KEY\"\n";
        let h = codex_home_with("codex-keyonly", cfg, None);
        let input = |key: Option<&str>| ProviderInput {
            id: Some("relay".into()),
            name: "relay".into(),
            base_url: "https://r/v1".into(),
            api: "responses".into(),
            api_key: key.map(String::from),
            models: vec![],
            key_from_library: None, key_from_sync: None,
            official_auth: Some(false),
        };
        let (diff, written, _) = plan(&[Op::UpsertProvider { provider: input(Some("sk-new")) }], false).unwrap();
        assert_eq!(written, [h.0.join(".codex").join(".env")]);
        assert_eq!(diff_lines(&diff), [("~/.codex/.env".to_string(), format!("RELAY_API_KEY = {}", mask_key("sk-new")))]);
        assert_eq!(std::fs::read_to_string(config_path()).unwrap(), cfg);
        // Nothing to change at all: nothing is written.
        let (diff, written, backup) = plan(&[Op::UpsertProvider { provider: input(None) }], false).unwrap();
        assert!(diff.groups.is_empty() && written.is_empty() && backup.is_none());
        // A real field change still rewrites config.toml.
        let (_, written, _) = plan(&[Op::UpsertProvider { provider: ProviderInput { base_url: "https://r2/v1".into(), ..input(None) } }], false).unwrap();
        assert_eq!(written, [config_path()]);
        assert!(std::fs::read_to_string(config_path()).unwrap().contains("base_url = \"https://r2/v1\""));
    }

    #[test]
    fn reduced_motion_writes_codex_preference() {
        let _h = codex_home_with("codex-motion", "[desktop]\n# motion\nreduced-motion-preference = \"off\"\n", None);
        let pick = |v: &str| Op::SetSetting { key: "reduced_motion".into(), value: json!(v) };
        let (diff, _, _) = plan(&[pick("on")], false).unwrap();
        assert_eq!(diff_lines(&diff)[0].1, "[desktop] reduced-motion-preference = \"off\" → \"on\"");
        assert_eq!(std::fs::read_to_string(config_path()).unwrap(), "[desktop]\n# motion\nreduced-motion-preference = \"on\"\n");
        // Unchanged: no diff.
        assert!(plan(&[pick("on")], false).unwrap().0.groups.is_empty());
        assert!(plan(&[pick("sometimes")], false).is_err());
        // Missing or unknown reads as the default.
        for src in ["", "[desktop]\nreduced-motion-preference = \"maybe\"\n", "[desktop]\nreduced-motion-preference = 1\n"] {
            assert_eq!(reduced_motion(&src.parse().unwrap()), "system");
        }
    }

    #[test]
    fn injection_settings_toggle_their_store_flags() {
        let _h = codex_home_with("codex-inject", "", None);
        // The first four (short names is exclusive with full names; smooth scrolling follows).
        for (i, inj) in INJECTIONS[..4].iter().enumerate() {
            let (diff, _, _) = plan(&[setting(inj.key, true)], false).unwrap();
            assert_eq!(diff_lines(&diff), [("AgentPlus · Codex 界面注入".to_string(), inj.on.1.to_string())]);
            let mut want = [false; 8];
            want[..=i].fill(true);
            assert_eq!(injections_on(&store::load()), want);
            // Already on: no change.
            assert!(plan(&[setting(inj.key, true)], false).unwrap().0.groups.is_empty());
        }
        let p = ui_patches();
        assert!(p.fast && p.full_names && p.quota && p.usage_banner && !p.short_names && !p.smooth_scroll);
        // Short names turn full names off, and the other way round.
        let file = "AgentPlus · Codex 界面注入".to_string();
        let (diff, _, _) = plan(&[setting("short_names", true)], false).unwrap();
        assert_eq!(diff_lines(&diff), [(file.clone(), "- 停用完整模型名注入".to_string()), (file.clone(), INJECTIONS[4].on.1.to_string())]);
        assert_eq!(injections_on(&store::load()), [true, false, true, true, true, false, false, false]);
        let (diff, _, _) = plan(&[setting("full_names", true)], false).unwrap();
        assert_eq!(diff_lines(&diff), [(file.clone(), "- 停用省略 GPT- 前缀注入".to_string()), (file, INJECTIONS[1].on.1.to_string())]);
        assert_eq!(injections_on(&store::load()), [true, true, true, true, false, false, false, false]);
        // Smoother scrolling goes with either name patch.
        let (diff, _, _) = plan(&[setting("smooth_scroll", true)], false).unwrap();
        assert_eq!(diff_lines(&diff), [("AgentPlus · Codex 界面注入".to_string(), INJECTIONS[5].on.1.to_string())]);
        assert_eq!(injections_on(&store::load()), [true, true, true, true, false, true, false, false]);
        assert!(ui_patches().smooth_scroll);
        // Startup on network errors and unlocking sign-in features go with everything else.
        for (i, key) in [(6, "quick_start"), (7, "local_plugins")] {
            let (diff, _, _) = plan(&[setting(key, true)], false).unwrap();
            assert_eq!(diff_lines(&diff), [("AgentPlus · Codex 界面注入".to_string(), INJECTIONS[i].on.1.to_string())]);
        }
        assert_eq!(injections_on(&store::load()), [true, true, true, true, false, true, true, true]);
        let p = ui_patches();
        assert!(p.quick_start && p.local_plugins && p.smooth_scroll);
        // Turning one off leaves the other alone.
        assert!(plan(&[setting("short_names", false)], false).unwrap().0.groups.is_empty());
        assert!(ui_patches().full_names);
        let (diff, _, _) = plan(&[setting("quota_unlock", false)], false).unwrap();
        assert_eq!(diff_lines(&diff)[0].1, "- 停用额度用完仍可发送注入");
        assert!(!ui_patches().quota);
        assert!(plan(&[setting("nope", true)], true).is_err());
    }

    #[test]
    fn official_auth_rejects_the_openai_name() {
        let mut doc = "[model_providers.x]
name = \"OpenAI\"
base_url = \"https://r.example.com/v1\"
".parse::<DocumentMut>().unwrap();
        assert!(set_official_auth(&mut doc, "x", true).is_err());
        assert!(!set_official_auth(&mut doc, "x", false).unwrap());
    }

    #[test]
    fn reads_sign_in_mode() {
        let tokens = json!({ "id_token": "i", "access_token": "a", "refresh_token": "r" });
        assert_eq!(sign_in_from(&json!({ "auth_mode": "chatgpt", "OPENAI_API_KEY": null, "tokens": tokens })), SignIn::ChatGpt);
        assert_eq!(sign_in_from(&json!({ "OPENAI_API_KEY": null, "tokens": tokens })), SignIn::ChatGpt);
        assert_eq!(sign_in_from(&json!({ "OPENAI_API_KEY": "sk-x", "tokens": tokens })), SignIn::ApiKey);
        assert_eq!(sign_in_from(&json!({ "auth_mode": "apikey", "OPENAI_API_KEY": "sk-x" })), SignIn::ApiKey);
        assert_eq!(sign_in_from(&json!({ "auth_mode": "chatgpt", "OPENAI_API_KEY": null })), SignIn::None);
        assert_eq!(sign_in_from(&json!({})), SignIn::None);
    }

    /// Codex's config as other tools leave it: a key in each place Codex reads one from.
    const ELSEWHERE: &str = "model_provider = \"cur\"

[model_providers.cur]
name = \"Cur\"
base_url = \"https://cur.example.com/v1\"
wire_api = \"responses\"
requires_openai_auth = true

[model_providers.other]
name = \"Other\"
base_url = \"https://other.example.com/v1\"
requires_openai_auth = true

[model_providers.file]
name = \"File\"
base_url = \"https://file.example.com/v1\"
env_key = \"FILE_KEY\"

[model_providers.sys]
name = \"Sys\"
base_url = \"https://sys.example.com/v1\"
env_key = \"SYS_KEY\"

[model_providers.gone]
name = \"Gone\"
base_url = \"https://gone.example.com/v1\"
env_key = \"GONE_KEY\"
experimental_bearer_token = \"sk-unused\"

[model_providers.bearer]
name = \"Bearer\"
base_url = \"https://bearer.example.com/v1\"
experimental_bearer_token = \"sk-bearer\"

[model_providers.header]
name = \"Header\"
base_url = \"https://header.example.com/v1\"
http_headers = { authorization = \"bearer sk-header\", X-Trace = \"1\" }

[model_providers.xkey]
name = \"XKey\"
base_url = \"https://xkey.example.com/v1\"
http_headers = { x-api-key = \"k\" }

[model_providers.local]
name = \"Local\"
base_url = \"http://127.0.0.1:1234/v1\"
";

    fn api_key_auth() -> Auth {
        auth_from(&json!({ "auth_mode": "apikey", "OPENAI_API_KEY": " sk-signin " }))
    }

    /// An edit of provider `id` that keeps its name and address.
    fn keep(id: &str, key: Option<&str>, official_auth: Option<bool>) -> Op {
        let doc = load_doc().unwrap().0;
        Op::UpsertProvider {
            provider: ProviderInput {
                id: Some(id.into()),
                name: provider_str(&doc, id, "name").unwrap(),
                base_url: provider_str(&doc, id, "base_url").unwrap(),
                api: "responses".into(),
                api_key: key.map(String::from),
                models: vec![],
                key_from_library: None,
                key_from_sync: None,
                official_auth,
            },
        }
    }

    #[test]
    fn key_sources_follow_codex_order() {
        let _h = codex_home_with("codex-keysrc", ELSEWHERE, Some("FILE_KEY=sk-file\n"));
        crate::env::set_test_vars(&[("SYS_KEY", "sk-sys")]);
        let doc = ELSEWHERE.parse::<DocumentMut>().unwrap();
        let auth = api_key_auth();
        let src = |id: &str, current: bool, auth: &Auth| {
            let i = key_info(&doc, id, current, auth);
            (i.source, i.key)
        };
        assert_eq!(src("file", false, &auth), (KeySource::Env { from_file: true }, Some("sk-file".into())));
        assert_eq!(src("sys", false, &auth), (KeySource::Env { from_file: false }, Some("sk-sys".into())));
        // env_key wins even when it isn't set: Codex fails rather than fall back to the token.
        assert_eq!(src("gone", false, &auth), (KeySource::EnvMissing("GONE_KEY".into()), None));
        assert_eq!(src("bearer", false, &auth), (KeySource::Bearer, Some("sk-bearer".into())));
        assert_eq!(src("header", false, &auth), (KeySource::Header, Some("sk-header".into())));
        assert_eq!(src("xkey", false, &auth), (KeySource::OtherHeader, None));
        // The sign-in's key only counts for the provider Codex is using now.
        assert_eq!(src("cur", true, &auth), (KeySource::SignIn, Some("sk-signin".into())));
        assert_eq!(src("other", false, &auth), (KeySource::None, None));
        let tokens = json!({ "tokens": { "access_token": "a", "refresh_token": "r" } });
        assert_eq!(src("cur", true, &auth_from(&tokens)), (KeySource::ChatGptToken, None));
        assert_eq!(src("cur", true, &Auth { sign_in: SignIn::Unknown, api_key: None }), (KeySource::Keyring, None));
        assert_eq!(src("cur", true, &Auth::default()), (KeySource::None, None));
        assert_eq!(src("local", false, &auth), (KeySource::None, None));
        assert_eq!(src("missing", true, &auth), (KeySource::None, None));
        // What the cards say: a key read from anywhere counts, a missing one doesn't.
        let has: Vec<_> = providers(&doc, "cur", &auth).into_iter().filter(|p| p.has_key).map(|p| p.id).collect();
        assert_eq!(has, ["openai", "cur", "file", "sys", "bearer", "header", "xkey"]);
    }

    #[test]
    fn issues_list_keys_kept_elsewhere_and_missing() {
        let _h = codex_home_with("codex-issues", ELSEWHERE, Some("FILE_KEY=sk-file\n"));
        crate::env::set_test_vars(&[("SYS_KEY", "sk-sys")]);
        let doc = ELSEWHERE.parse::<DocumentMut>().unwrap();
        let auth = api_key_auth();
        let list = issues(&doc, &providers(&doc, "cur", &auth), "cur", &auth);
        let kinds: Vec<_> = list.iter().map(|i| (i.kind.as_str(), i.provider.as_deref().unwrap_or_default())).collect();
        // Keys to move first, then the sign-in, then keys to add; a local server needs none.
        assert_eq!(kinds, [
            ("key-elsewhere", "cur"),
            ("key-elsewhere", "bearer"),
            ("key-elsewhere", "header"),
            ("api-key-sign-in", "cur"),
            ("key-missing", "other"),
            ("key-missing", "gone"),
        ]);
        // Signing out would take the current provider's only key with it.
        assert!(list[3].text.contains("退出前先同步它的密钥"), "{}", list[3].text);
        assert!(list[5].text.contains("GONE_KEY"));
        // Signed in with ChatGPT: the mix works, but the relay gets the account token.
        let chatgpt = auth_from(&json!({ "tokens": { "access_token": "a" } }));
        let list = issues(&doc, &providers(&doc, "cur", &chatgpt), "cur", &chatgpt);
        let cur: Vec<_> = list.iter().filter(|i| i.provider.as_deref() == Some("cur")).collect();
        assert_eq!(cur.len(), 1);
        assert_eq!(cur[0].kind, "key-missing");
        assert!(cur[0].text.contains("ChatGPT 登录凭据"), "{}", cur[0].text);
        // Not signed in at all.
        let list = issues(&doc, &providers(&doc, "cur", &Auth::default()), "cur", &Auth::default());
        assert!(list.iter().any(|i| i.kind == "not-signed-in"));
        assert!(!list.iter().any(|i| i.kind == "api-key-sign-in"));
    }

    #[test]
    fn moving_keys_with_colliding_provider_ids_keeps_both_credentials() {
        let cfg = "[model_providers.foo-bar]\nname = \"First\"\nbase_url = \"https://first.example/v1\"\nexperimental_bearer_token = \"sk-first\"\n\n[model_providers.foo_bar]\nname = \"Second\"\nbase_url = \"https://second.example/v1\"\nhttp_headers = { Authorization = \"Bearer sk-second\" }\n";
        for ids in [["foo-bar", "foo_bar"], ["foo_bar", "foo-bar"]] {
            let _h = codex_home_with("codex-key-collision", cfg, None);
            let ops = ids.map(|id| keep(id, None, None));
            plan(&ops, true).unwrap();
            assert_eq!(std::fs::read_to_string(config_path()).unwrap(), cfg);
            assert!(!env_path().exists(), "preview must not move keys");
            plan(&ops, false).unwrap();
            let doc = load_doc().unwrap().0;
            assert_ne!(provider_str(&doc, "foo-bar", "env_key"), provider_str(&doc, "foo_bar", "env_key"));
            assert_eq!(provider_endpoint("foo-bar").unwrap().1.as_deref(), Some("sk-first"));
            assert_eq!(provider_endpoint("foo_bar").unwrap().1.as_deref(), Some("sk-second"));
            assert!(plan(&ops, false).unwrap().0.groups.is_empty(), "repeating the migration is a no-op");
        }
    }

    #[test]
    fn moving_a_key_preserves_occupied_variables_and_references() {
        let cfg = format!("{ELSEWHERE}\n[model_providers.reserved]\nenv_key = \"BEARER_API_KEY_4\"\nenv_http_headers = {{ Authorization = \"BEARER_API_KEY_5\" }}\n");
        let env = "export bearer_api_key=sk-unrelated\nBEARER_API_KEY_2=\n";
        let _h = codex_home_with("codex-key-reserved", &cfg, Some(env));
        crate::env::set_test_vars(&[("BEARER_API_KEY_3", "sk-inherited")]);
        plan(&[keep("bearer", None, None)], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "bearer", "env_key").as_deref(), Some("BEARER_API_KEY_6"));
        assert_eq!(provider_endpoint("bearer").unwrap().1.as_deref(), Some("sk-bearer"));
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), format!("{env}BEARER_API_KEY_6=sk-bearer\n"));
        assert_eq!(env_value("BEARER_API_KEY_3").as_deref(), Some("sk-inherited"));
        assert_eq!(provider_str(&doc, "reserved", "env_key").as_deref(), Some("BEARER_API_KEY_4"));
        assert_eq!(provider_item(&doc, "reserved").unwrap()["env_http_headers"]["Authorization"].as_str(), Some("BEARER_API_KEY_5"));
    }

    #[cfg(windows)]
    #[test]
    fn a_failed_env_write_keeps_the_original_inline_credentials() {
        use std::os::windows::fs::OpenOptionsExt;
        let _h = codex_home_with("codex-key-write-failure", ELSEWHERE, Some("UNRELATED=1\n"));
        let ops = [keep("bearer", None, None), keep("header", None, None)];
        // An editor can allow reads (including the backup) while denying replacement.
        let locked = std::fs::OpenOptions::new().read(true).share_mode(1).open(env_path()).unwrap();
        let result = plan(&ops, false);
        drop(locked);
        assert!(result.err().expect("the locked .env must reject replacement").to_string().contains(".env"));
        assert_eq!(std::fs::read_to_string(config_path()).unwrap(), ELSEWHERE);
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), "UNRELATED=1\n");
        assert_eq!(provider_endpoint("bearer").unwrap().1.as_deref(), Some("sk-bearer"));
        assert_eq!(provider_endpoint("header").unwrap().1.as_deref(), Some("sk-header"));
        // Retrying after the lock is released migrates both keys without changing them.
        plan(&ops, false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "bearer", "experimental_bearer_token"), None);
        assert_eq!(header_bearer(provider_item(&doc, "header").unwrap()), None);
        assert_eq!(provider_endpoint("bearer").unwrap().1.as_deref(), Some("sk-bearer"));
        assert_eq!(provider_endpoint("header").unwrap().1.as_deref(), Some("sk-header"));
    }

    #[test]
    fn editing_moves_a_key_from_config_toml_into_env() {
        let h = codex_home_with("codex-move", ELSEWHERE, Some("A=1\n"));
        let (diff, _, backup) = plan(&[keep("bearer", None, None)], false).unwrap();
        assert!(backup.is_some());
        assert_eq!(diff_lines(&diff), [
            ("~/.codex/config.toml".to_string(), "[model_providers.bearer] env_key = \"BEARER_API_KEY\"".to_string()),
            ("~/.codex/config.toml".to_string(), "[model_providers.bearer] - experimental_bearer_token".to_string()),
            ("~/.codex/.env".to_string(), format!("BEARER_API_KEY = {}（来自 config.toml 的 experimental_bearer_token）", mask_key("sk-bearer"))),
        ]);
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "bearer", "experimental_bearer_token"), None);
        assert_eq!(key_info(&doc, "bearer", false, &Auth::default()).source, KeySource::Env { from_file: true });
        assert_eq!(env_value("BEARER_API_KEY").as_deref(), Some("sk-bearer"));

        // Only the bearer header goes; other headers stay. A typed key wins over the old one.
        plan(&[keep("header", Some("sk-typed"), None)], false).unwrap();
        let doc = load_doc().unwrap().0;
        let headers = provider_item(&doc, "header").unwrap().get("http_headers").unwrap().as_table_like().unwrap();
        assert_eq!(headers.iter().map(|(k, _)| k.to_string()).collect::<Vec<_>>(), ["X-Trace"]);
        assert_eq!(env_value("HEADER_API_KEY").as_deref(), Some("sk-typed"));
        // A provider whose key is already in .env is left alone.
        assert!(plan(&[keep("bearer", None, None)], false).unwrap().0.groups.is_empty());
        // An env_key that isn't set isn't filled from a token Codex never used.
        assert!(plan(&[keep("gone", None, None)], false).unwrap().0.groups.is_empty());
        assert_eq!(std::fs::read_to_string(h.0.join(".codex").join(".env")).unwrap(), "A=1\nBEARER_API_KEY=sk-bearer\nHEADER_API_KEY=sk-typed\n");
    }

    /// Two providers reading one variable: a key typed for one must not reach the other's address.
    #[test]
    fn a_key_for_a_shared_variable_gets_a_variable_of_its_own() {
        let cfg = "[model_providers.a]\nname = \"A\"\nbase_url = \"https://a.example/v1\"\nenv_key = \"RELAY_KEY\"\n\n[model_providers.b]\nname = \"B\"\nbase_url = \"https://b.example/v1\"\nenv_key = \"relay_key\"\n";
        let _h = codex_home_with("codex-shared-env", cfg, Some("RELAY_KEY=sk-a\n"));
        plan(&[keep("b", Some("sk-b"), None)], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "b", "env_key").as_deref(), Some("B_API_KEY"));
        assert_eq!(provider_endpoint("a").unwrap().1.as_deref(), Some("sk-a"), "a keeps its key");
        assert_eq!(provider_endpoint("b").unwrap().1.as_deref(), Some("sk-b"));
        // A variable of its own is written in place.
        plan(&[keep("b", Some("sk-b2"), None)], false).unwrap();
        assert_eq!(provider_str(&load_doc().unwrap().0, "b", "env_key").as_deref(), Some("B_API_KEY"));
        assert_eq!(provider_endpoint("b").unwrap().1.as_deref(), Some("sk-b2"));
        assert_eq!(provider_endpoint("a").unwrap().1.as_deref(), Some("sk-a"));
    }

    /// Providers of one relay (same host) sharing a variable keep sharing it.
    #[test]
    fn a_variable_shared_at_one_host_stays_shared() {
        let cfg = "[model_providers.a]\nname = \"A\"\nbase_url = \"https://r.example/v1\"\nenv_key = \"RELAY_KEY\"\n\n[model_providers.b]\nname = \"B\"\nbase_url = \"https://r.example/beta/v1\"\nenv_key = \"RELAY_KEY\"\n";
        let _h = codex_home_with("codex-shared-host", cfg, Some("RELAY_KEY=sk-old\n"));
        plan(&[keep("b", Some("sk-new"), None)], false).unwrap();
        assert_eq!(provider_str(&load_doc().unwrap().0, "b", "env_key").as_deref(), Some("RELAY_KEY"));
        assert_eq!(provider_endpoint("a").unwrap().1.as_deref(), Some("sk-new"));
    }

    /// Switching to a mixed provider without a key would hand it the ChatGPT token: refused.
    #[test]
    fn no_switch_to_a_provider_that_would_get_the_chatgpt_token() {
        let h = codex_home_with("codex-switch-token", ELSEWHERE, None);
        std::fs::write(h.0.join(".codex").join("auth.json"), json!({ "tokens": { "access_token": "a", "refresh_token": "r" } }).to_string()).unwrap();
        let err = plan(&[Op::SetCurrentProvider { provider: "other".into() }], true).err().expect("refused").to_string();
        assert!(err.contains("登录凭据"), "{err}");
        // Signed in with an API key (the current provider's): refused too, as when not signed in.
        std::fs::write(h.0.join(".codex").join("auth.json"), json!({ "OPENAI_API_KEY": "sk-cur" }).to_string()).unwrap();
        assert!(plan(&[Op::SetCurrentProvider { provider: "other".into() }], true).is_err());
        std::fs::remove_file(h.0.join(".codex").join("auth.json")).unwrap();
        assert!(plan(&[Op::SetCurrentProvider { provider: "other".into() }], true).is_err());
        // The provider in use already: nothing changes, nothing refused.
        assert!(plan(&[Op::SetCurrentProvider { provider: "cur".into() }], true).is_ok());
        // With its key added in the same apply, it's fine.
        assert!(plan(&[keep("other", Some("sk-other"), None), Op::SetCurrentProvider { provider: "other".into() }], true).is_ok());
        // Providers with a key of their own switch as before.
        assert!(plan(&[Op::SetCurrentProvider { provider: "bearer".into() }], true).is_ok());
    }

    #[test]
    fn a_new_provider_gets_an_env_key_only_with_a_key_or_the_mix() {
        let _h = codex_home_with("codex-new-no-key", "", None);
        let add = |name: &str, key: Option<&str>, mix: Option<bool>| Op::UpsertProvider {
            provider: ProviderInput { id: None, name: name.into(), base_url: "http://127.0.0.1:11434/v1".into(), api: "responses".into(), api_key: key.map(String::from), models: vec![], key_from_library: None, key_from_sync: None, official_auth: mix },
        };
        plan(&[add("Local", None, None), add("Keyed", Some("sk-k"), None), add("Mixed", None, Some(true))], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "local", "env_key"), None, "a keyless local server works without one");
        assert_eq!(provider_str(&doc, "keyed", "env_key").as_deref(), Some("KEYED_API_KEY"));
        assert!(provider_str(&doc, "mixed", "env_key").is_some(), "the mix would send the ChatGPT token instead");
    }

    #[test]
    fn editing_without_a_key_adds_no_env_key() {
        let _h = codex_home_with("codex-no-env-key", ELSEWHERE, None);
        let renamed = |id: &str, mix: Option<bool>| {
            let mut op = keep(id, None, mix);
            if let Op::UpsertProvider { provider } = &mut op {
                provider.name = format!("{id} renamed");
            }
            plan(&[op], false).unwrap();
            let doc = load_doc().unwrap().0;
            assert_eq!(provider_str(&doc, id, "name").as_deref(), Some(format!("{id} renamed").as_str()));
            provider_str(&doc, id, "env_key")
        };
        // A custom credential header, a local server: an unset env_key would take over and fail every request.
        assert_eq!(renamed("xkey", None), None);
        assert_eq!(renamed("local", None), None);
        // With the official sign-in mix Codex would send the ChatGPT token to the provider
        // instead: an env_key (failing until its key is added) is the safe side.
        assert_eq!(renamed("other", None).as_deref(), Some("OTHER_API_KEY"));
        assert_eq!(renamed("xkey", Some(true)).as_deref(), Some("XKEY_API_KEY"));
        let doc = load_doc().unwrap().0;
        assert_eq!(key_info(&doc, "xkey", true, &auth_from(&json!({ "tokens": { "access_token": "a" } }))).source, KeySource::EnvMissing("XKEY_API_KEY".into()));
        // A key typed in goes to .env as usual.
        plan(&[keep("local", Some("sk-local"), None)], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "local", "env_key").as_deref(), Some("LOCAL_API_KEY"));
        assert_eq!(provider_endpoint("local").unwrap().1.as_deref(), Some("sk-local"));
    }

    #[test]
    fn a_bearer_only_header_table_is_dropped() {
        let cfg = "[model_providers.h]\nname = \"H\"\nbase_url = \"https://h/v1\"\n\n[model_providers.h.http_headers]\nAuthorization = \"Bearer sk-h\"\n";
        let mut doc = cfg.parse::<DocumentMut>().unwrap();
        let mut diff = Diff::default();
        assert!(drop_inline_key(&mut doc, "h", &mut diff, "c").unwrap());
        assert_eq!(diff_lines(&diff), [("c".to_string(), "[model_providers.h] - http_headers.Authorization".to_string())]);
        assert!(provider_item(&doc, "h").unwrap().get("http_headers").is_none(), "{doc}");
        assert!(!drop_inline_key(&mut doc, "h", &mut Diff::default(), "c").unwrap(), "nothing left to drop");
    }

    #[test]
    fn a_sign_in_key_is_copied_and_the_sign_in_kept() {
        let cfg = "model_provider = \"cur\"\n\n[model_providers.cur]\nname = \"Cur\"\nbase_url = \"https://cur.example.com/v1\"\nwire_api = \"responses\"\nrequires_openai_auth = true\n";
        let h = codex_home_with("codex-signin", cfg, None);
        let auth_file = h.0.join(".codex").join("auth.json");
        let auth = json!({ "OPENAI_API_KEY": "sk-signin" });
        std::fs::write(&auth_file, auth.to_string()).unwrap();
        let st = state(&Install::default());
        assert_eq!(st.sign_in.as_deref(), Some("apikey"));
        assert_eq!(st.issues.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(), ["key-elsewhere", "api-key-sign-in"]);
        assert!(st.providers.iter().any(|p| p.id == "cur" && p.has_key));
        assert_eq!(provider_endpoint("cur").unwrap().1.as_deref(), Some("sk-signin"), "fetching models uses the sign-in's key");
        // Syncing is an edit that changes nothing else: the key moves, the mix and the sign-in stay.
        plan(&[keep("cur", None, None)], false).unwrap();
        assert_eq!(env_value("CUR_API_KEY").as_deref(), Some("sk-signin"));
        assert!(std::fs::read_to_string(config_path()).unwrap().contains("requires_openai_auth = true"));
        assert_eq!(read_json(&auth_file).unwrap().0, auth);
        let st = state(&Install::default());
        assert_eq!(st.issues.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(), ["api-key-sign-in"]);
        assert!(!st.issues[0].text.contains("退出前先同步"), "the key is safe now: {}", st.issues[0].text);
        // Turning the mix off leaves nothing to report; the provider runs on its key in .env.
        plan(&[keep("cur", None, Some(false))], false).unwrap();
        let st = state(&Install::default());
        assert!(st.issues.is_empty(), "{:?}", st.issues);
        assert_eq!(provider_endpoint("cur").unwrap().1.as_deref(), Some("sk-signin"));
    }

    #[test]
    fn switching_away_moves_a_sign_in_key_so_switching_back_works() {
        let cfg = "model_provider = \"cur\"\n\n[model_providers.cur]\nname = \"Cur\"\nbase_url = \"https://cur.example.com/v1\"\nrequires_openai_auth = true\n\n[model_providers.b]\nname = \"B\"\nbase_url = \"https://b.example.com/v1\"\nenv_key = \"B_KEY\"\n";
        let h = codex_home_with("codex-switch-back", cfg, Some("B_KEY=sk-b\n"));
        let auth_file = h.0.join(".codex").join("auth.json");
        let auth = json!({ "auth_mode": "apikey", "OPENAI_API_KEY": "sk-signin" });
        std::fs::write(&auth_file, auth.to_string()).unwrap();
        plan(&[Op::SetCurrentProvider { provider: "b".into() }], false).unwrap();
        let doc = load_doc().unwrap().0;
        assert_eq!(provider_str(&doc, "cur", "env_key").as_deref(), Some("CUR_API_KEY"));
        assert_eq!(env_value("CUR_API_KEY").as_deref(), Some("sk-signin"));
        assert_eq!(read_json(&auth_file).unwrap().0, auth, "the sign-in is left as it is");
        // Back again: it has a key of its own now.
        plan(&[Op::SetCurrentProvider { provider: "cur".into() }], false).unwrap();
        assert_eq!(provider_endpoint("cur").unwrap().1.as_deref(), Some("sk-signin"));
        // Switching between providers with keys of their own moves nothing more.
        let before = std::fs::read_to_string(env_path()).unwrap();
        plan(&[Op::SetCurrentProvider { provider: "b".into() }], false).unwrap();
        assert_eq!(std::fs::read_to_string(env_path()).unwrap(), before);
    }

    #[test]
    fn turning_the_mix_off_keeps_a_sign_in_key() {
        let cfg = "model_provider = \"cur\"\n\n[model_providers.cur]\nname = \"Cur\"\nbase_url = \"https://cur.example.com/v1\"\nrequires_openai_auth = true\n";
        let h = codex_home_with("codex-mix-off", cfg, None);
        std::fs::write(h.0.join(".codex").join("auth.json"), json!({ "auth_mode": "apikey", "OPENAI_API_KEY": "sk-signin" }).to_string()).unwrap();
        // Read before the switch goes off: the key the provider ran on moves to .env.
        plan(&[keep("cur", None, Some(false))], false).unwrap();
        assert_eq!(env_value("CUR_API_KEY").as_deref(), Some("sk-signin"));
        assert!(!std::fs::read_to_string(config_path()).unwrap().contains("requires_openai_auth"));
    }

    #[test]
    fn local_servers_need_no_key() {
        for (url, local) in [
            ("http://localhost:11434/v1", true),
            ("http://127.0.0.1:1234", true),
            ("http://[::1]:8080/v1", true),
            ("http://app.localhost/v1", true),
            ("https://api.example.com/v1", false),
            ("not a url", false),
        ] {
            assert_eq!(is_local(url), local, "{url}");
        }
    }

    #[test]
    fn sign_in_ids_are_stable() {
        let ids = [SignIn::ChatGpt, SignIn::ApiKey, SignIn::None, SignIn::Unknown].map(SignIn::id);
        assert_eq!(ids, ["chatgpt", "apikey", "none", "unknown"]);
        assert_eq!(api_key_auth().api_key.as_deref(), Some("sk-signin"), "trimmed");
        assert_eq!(auth_from(&json!({ "auth_mode": "chatgpt", "OPENAI_API_KEY": "sk-x", "tokens": { "access_token": "a" } })).api_key, None, "only an API key sign-in has one");
    }
}
