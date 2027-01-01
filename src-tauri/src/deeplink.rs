//! Import links: `agentplus://v1/import?…`, and CC Switch's `ccswitch://v1/import?…` that relay
//! sites (Sub2API, New API…) put behind their "Import to CC Switch" buttons. Both take the same
//! query parameters, so a site that supports CC Switch only has to swap the scheme:
//! - `resource=provider` (the default): `app`, `name`, `endpoint`, `apiKey`, `model`…
//! - `resource=mcp`: `apps` (comma-separated) and `config`, base64 of `{"mcpServers": {…}}`.
//!
//! A link never changes anything by itself: it is parsed into an `ImportRequest` that fills
//! in the add-provider dialog (or an `McpLink` for the add-MCP dialog), and the user saves it
//! from there.
//!
//! Links arrive while the app starts (its command line), from a second launch (the
//! single-instance plugin hands over the command line) or, on macOS, as an "open URL" event.
//! They wait in an inbox until the page takes them, so one that comes in before the page has
//! loaded isn't lost.

use anyhow::{anyhow, bail, Result};
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

use crate::i18n::l;

/// Our own scheme (registered by the installer, see tauri.conf.json).
pub const SCHEME: &str = "agentplus";
/// CC Switch's scheme; AgentPlus only opens these when the user lets it (Settings).
pub const CCSWITCH: &str = "ccswitch";

/// Longer than any real link (a base64 config included); anything bigger is ignored.
const MAX_LINK: usize = 64 * 1024;

/// At most this many models per link. Our own links come from exports, which carry a
/// provider's whole list.
const MAX_MODELS: usize = 100;
const MAX_MODELS_OWN: usize = 1000;

/// What a link asks to add: the add-provider dialog starts out with this.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub name: String,
    pub base_url: String,
    /// responses | chat | anthropic | gemini
    pub api: String,
    pub api_key: String,
    /// Fingerprint of `api_key` (as `Provider.key_fp`): finds a provider the user already has.
    pub key_fp: Option<String>,
    pub models: Vec<String>,
    /// The AgentPlus agent the link was made for (CC Switch's `app`), when AgentPlus has it.
    pub agent: Option<String>,
    pub homepage: Option<String>,
    /// The link's scheme: "agentplus" or "ccswitch".
    pub source: String,
}

/// What an MCP link adds: its servers, for the agents in `apps`. They fill in the add-MCP
/// dialog, where the user picks the agents and saves.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpLink {
    pub servers: Vec<crate::mcp::McpInput>,
    /// The AgentPlus agents the link names (the others are left out).
    pub agents: Vec<String>,
    pub source: String,
}

/// A link: what it asks for (a provider or MCP servers), or why it can't be imported.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub request: Option<ImportRequest>,
    pub mcp: Option<McpLink>,
    pub error: Option<String>,
}

/// CC Switch's `apps` values for MCP, and the AgentPlus agent each stands for.
const MCP_APPS: [(&str, Option<&str>); 8] = [
    ("claude", Some("claude")),
    ("codex", Some("codex")),
    ("gemini", Some("gemini")),
    ("opencode", Some("opencode")),
    ("openclaw", Some("openclaw")),
    ("hermes", Some("hermes")),
    ("grokbuild", None),
    ("grok", None),
];

/// At most this many servers per link.
const MAX_SERVERS: usize = 50;

/// CC Switch's `app` values, and the AgentPlus agent and protocol each stands for.
/// Grok Build isn't an AgentPlus agent: its OpenAI-compatible address is still importable.
const APPS: [(&str, Option<&str>, &str); 7] = [
    ("claude", Some("claude"), "anthropic"),
    ("codex", Some("codex"), "responses"),
    ("gemini", Some("gemini"), "gemini"),
    ("opencode", Some("opencode"), "chat"),
    ("openclaw", Some("openclaw"), "chat"),
    ("hermes", Some("hermes"), "chat"),
    ("grokbuild", None, "chat"),
];

const APIS: [&str; 4] = ["responses", "chat", "anthropic", "gemini"];

/// Whether a command-line argument is an import link AgentPlus opens.
pub fn is_link(arg: &str) -> bool {
    let lower = arg.trim().to_ascii_lowercase();
    [SCHEME, CCSWITCH].iter().any(|s| lower.starts_with(&format!("{s}://")))
}

/// Checks that `link` is an import link; returns it parsed, with its scheme.
fn open(link: &str) -> Result<(url::Url, String)> {
    let link = link.trim();
    if link.len() > MAX_LINK {
        bail!("{}", l("This import link is too long", "导入链接太长"));
    }
    let url = url::Url::parse(link).map_err(|_| anyhow!(l("This is not an import link", "这不是导入链接")))?;
    let source = url.scheme().to_ascii_lowercase();
    // agentplus://v1/import and ccswitch://v1/import (CC Switch accepts nothing else).
    if ![SCHEME, CCSWITCH].contains(&source.as_str()) || url.host_str() != Some("v1") || url.path().trim_end_matches('/') != "/import" {
        bail!("{}", l("This is not an import link", "这不是导入链接"));
    }
    Ok((url, source))
}

/// A query parameter, trimmed; None when missing or blank.
fn param(url: &url::Url, k: &str) -> Option<String> {
    url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Parses an import link of either kind.
pub fn parse_link(link: &str) -> Result<ImportItem> {
    let (url, source) = open(link)?;
    match param(&url, "resource").as_deref().unwrap_or("provider") {
        "provider" => Ok(ImportItem { request: Some(provider(&url, source)?), ..Default::default() }),
        "mcp" => Ok(ImportItem { mcp: Some(mcp(&url, source)?), ..Default::default() }),
        other => bail!("{}", tr!("AgentPlus imports providers and MCP servers; this link carries a {other}", "AgentPlus 只导入供应商和 MCP 服务器，这个链接导入的是 {other}")),
    }
}

/// Parses a provider import link.
#[cfg(test)]
pub fn parse(link: &str) -> Result<ImportRequest> {
    parse_link(link)?.request.ok_or_else(|| anyhow!("not a provider link"))
}

/// `resource=mcp`: the servers of `config` for the agents in `apps`.
fn mcp(url: &url::Url, source: String) -> Result<McpLink> {
    let q = |k: &str| param(url, k);
    let mut agents: Vec<String> = vec![];
    for a in q("apps").or_else(|| q("app")).unwrap_or_default().split(',').map(|a| a.trim().to_ascii_lowercase()).filter(|a| !a.is_empty()) {
        let id = match MCP_APPS.iter().find(|x| x.0 == a) {
            Some(x) => x.1.map(String::from),
            // Our own links may name any AgentPlus agent.
            None => (source == SCHEME && crate::adapters::ALL.contains(&a.as_str())).then_some(a),
        };
        if let Some(id) = id.filter(|id| !agents.contains(id)) {
            agents.push(id);
        }
    }
    let bad = || anyhow!(l("The link's MCP config can't be read", "读不了链接里的 MCP 配置"));
    let text = decode_base64(&q("config").ok_or_else(|| anyhow!(l("The link has no MCP config", "链接里没有 MCP 配置")))?).ok_or_else(bad)?;
    let v: Value = serde_json::from_str(&text).map_err(|_| bad())?;
    if !v.get("mcpServers").and_then(Value::as_object).is_some_and(|m| !m.is_empty()) {
        return Err(bad());
    }
    let servers = crate::mcp::parse::parse(&text)?;
    if servers.len() > MAX_SERVERS {
        bail!("{}", tr!("The link carries more than {MAX_SERVERS} MCP servers", "链接里的 MCP 服务器超过 {MAX_SERVERS} 个"));
    }
    for s in &servers {
        let name_ok = !s.name.trim().is_empty() && s.name.len() <= 64 && !s.name.chars().any(char::is_control);
        let target_ok = if s.transport == "stdio" {
            s.command.as_deref().is_some_and(|c| !c.trim().is_empty())
        } else {
            s.url.as_deref().and_then(|u| url::Url::parse(u).ok()).is_some_and(|u| matches!(u.scheme(), "http" | "https" | "ws" | "wss"))
        };
        if !name_ok || !target_ok {
            let name: String = s.name.chars().filter(|c| !c.is_control()).take(64).collect();
            bail!("{}", tr!("The link's MCP server \"{name}\" is incomplete", "链接里的 MCP 服务器「{name}」不完整"));
        }
    }
    Ok(McpLink { servers, agents, source })
}

/// `resource=provider`.
fn provider(url: &url::Url, source: String) -> Result<ImportRequest> {
    let q = |k: &str| param(url, k);

    let app = q("app").map(|a| a.to_ascii_lowercase());
    let known = app.as_deref().and_then(|a| APPS.iter().find(|x| x.0 == a));
    // Our own links may name any AgentPlus agent.
    let agent = match known {
        Some(x) => x.1.map(str::to_string),
        None => app.clone().filter(|a| source == SCHEME && crate::adapters::ALL.contains(&a.as_str())),
    };
    let mut api = known.map(|x| x.2).unwrap_or("chat").to_string();
    if let Some(a) = q("api").filter(|_| source == SCHEME) {
        if !APIS.contains(&a.as_str()) {
            bail!("{}", tr!("Unknown API type {a}", "未知接口类型 {a}"));
        }
        api = a;
    }

    // Values in the URL win over the ones in `config`, as in CC Switch.
    let from_config = match q("config") {
        Some(c) => config_values(&c, q("configFormat").as_deref().unwrap_or("json"))?,
        None => Found::default(),
    };
    if q("configUrl").is_some() && q("endpoint").is_none() && from_config.base_url.is_none() {
        bail!("{}", l("Links that load their settings from a URL aren't supported", "不支持从网址加载配置的链接"));
    }
    // Several endpoints (comma-separated): the first one is the provider's address.
    let endpoint = q("endpoint").and_then(|e| e.split(',').map(str::trim).find(|s| !s.is_empty()).map(str::to_string)).or(from_config.base_url);
    let Some(endpoint) = endpoint else {
        bail!("{}", l("The link has no endpoint address", "链接里没有接口地址"));
    };
    let base_url = endpoint.trim_end_matches('/').to_string();
    let parsed = url::Url::parse(&base_url).ok().filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some());
    let Some(parsed) = parsed else {
        bail!("{}", tr!("The link's endpoint isn't an http(s) address: {base_url}", "链接里的接口地址不是 http(s) 地址：{base_url}"));
    };

    let name = q("name").or_else(|| parsed.host_str().map(str::to_string)).unwrap_or_default();
    let name: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
    let api_key = q("apiKey").or(from_config.api_key).unwrap_or_default();
    if api_key.len() > 4096 || api_key.chars().any(char::is_whitespace) {
        bail!("{}", l("The link's API key isn't valid", "链接里的 API Key 无效"));
    }

    let max_models = if source == SCHEME { MAX_MODELS_OWN } else { MAX_MODELS };
    let mut models: Vec<String> = vec![];
    let listed: Vec<String> = q("models").filter(|_| source == SCHEME).map(|m| m.split(',').map(str::to_string).collect()).unwrap_or_default();
    let named = ["model", "sonnetModel", "opusModel", "haikuModel"].iter().filter_map(|k| q(k));
    for m in listed.into_iter().chain(named).chain(from_config.models) {
        let m = m.trim();
        if !m.is_empty() && m.len() <= 200 && !m.chars().any(char::is_control) && !models.iter().any(|x| x == m) && models.len() < max_models {
            models.push(m.to_string());
        }
    }
    let homepage = q("homepage").filter(|h| h.starts_with("https://") || h.starts_with("http://"));
    let key_fp = (!api_key.is_empty()).then(|| crate::model::key_fingerprint(&api_key));
    Ok(ImportRequest { name, base_url, api, api_key, key_fp, models, agent, homepage, source })
}

/// What a link's `config` says (CC Switch's own config format for the app).
#[derive(Default)]
struct Found {
    base_url: Option<String>,
    api_key: Option<String>,
    models: Vec<String>,
}

const URL_KEYS: [&str; 3] = ["ANTHROPIC_BASE_URL", "GOOGLE_GEMINI_BASE_URL", "OPENAI_BASE_URL"];
const KEY_KEYS: [&str; 4] = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY"];
const MODEL_KEYS: [&str; 5] = ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "GEMINI_MODEL"];

/// `config`: base64 of JSON (Claude / Gemini: `{"env": {…}}`; Codex: `{"auth": {…}, "config": "<toml>"}`)
/// or of Codex's TOML.
fn config_values(b64: &str, format: &str) -> Result<Found> {
    let bad = || anyhow!(l("The link's config can't be read", "读不了链接里的配置"));
    let text = decode_base64(b64).ok_or_else(bad)?;
    let mut f = Found::default();
    if format.eq_ignore_ascii_case("toml") {
        toml_values(&text, &mut f);
        return Ok(f);
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| bad())?;
    let str_at = |obj: Option<&Value>, k: &str| obj.and_then(|o| o.get(k)).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let env = v.get("env");
    f.base_url = URL_KEYS.iter().find_map(|k| str_at(env, k));
    f.api_key = KEY_KEYS.iter().find_map(|k| str_at(env, k).or_else(|| str_at(v.get("auth"), k)));
    f.models = MODEL_KEYS.iter().filter_map(|k| str_at(env, k)).collect();
    if let Some(toml) = v.get("config").and_then(Value::as_str) {
        toml_values(toml, &mut f);
    }
    Ok(f)
}

/// Codex's config.toml: the active provider's `base_url` (or any provider's) and `model`.
fn toml_values(text: &str, f: &mut Found) {
    let Ok(doc) = text.parse::<toml_edit::DocumentMut>() else { return };
    let providers = doc.get("model_providers").and_then(|p| p.as_table_like());
    let active = doc.get("model_provider").and_then(|p| p.as_str());
    let url_of = |id: &str| providers.and_then(|p| p.get(id)).and_then(|t| t.get("base_url")).and_then(|u| u.as_str()).map(str::to_string);
    let url = active.and_then(url_of).or_else(|| providers.and_then(|p| p.iter().find_map(|(id, _)| url_of(id))));
    if f.base_url.is_none() {
        f.base_url = url;
    }
    if let Some(m) = doc.get("model").and_then(|m| m.as_str()) {
        f.models.push(m.to_string());
    }
}

/// Standard or URL-safe base64, padded or not; a `+` that became a space in the URL is put back.
fn decode_base64(s: &str) -> Option<String> {
    use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
    let s = s.trim().replace(' ', "+");
    let bytes = [STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD].iter().find_map(|e| e.decode(&s).ok())?;
    String::from_utf8(bytes).ok()
}

// ---------------------------------------------------------------- Export

/// A provider as an import link, for another AgentPlus (the export dialog copies or saves it).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderExport {
    pub link: String,
    /// Whether the link carries the API key.
    pub has_key: bool,
    /// Models in the link.
    pub models: usize,
}

/// What an exported link says.
struct Exported<'a> {
    name: &'a str,
    base_url: &'a str,
    api: &'a str,
    key: Option<&'a str>,
    models: &'a [String],
    agent: Option<&'a str>,
}

/// Builds the link and reads it back, so nothing is exported that the importer would refuse or
/// read differently.
fn build_link(e: &Exported) -> Result<ProviderExport> {
    if !APIS.contains(&e.api) {
        let api = e.api;
        bail!("{}", tr!("Providers using the {api} API can't be exported", "使用 {api} 接口的供应商不能导出"));
    }
    let mut url = url::Url::parse(&format!("{SCHEME}://v1/import"))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("resource", "provider").append_pair("name", e.name).append_pair("endpoint", e.base_url).append_pair("api", e.api);
        if let Some(a) = e.agent {
            q.append_pair("app", a);
        }
        if let Some(k) = e.key {
            q.append_pair("apiKey", k);
        }
    }
    // `models` is comma-separated: an id with a comma in it can't be carried. The list stops
    // where the link would get too long to import.
    let encoded = |m: &str| url::form_urlencoded::byte_serialize(m.as_bytes()).map(str::len).sum::<usize>() + "%2C".len();
    let mut room = MAX_LINK.saturating_sub(url.as_str().len() + "&models=".len());
    let mut models: Vec<&str> = vec![];
    for m in e.models.iter().map(|m| m.trim()).filter(|m| !m.is_empty() && !m.contains(',')).take(MAX_MODELS_OWN) {
        let Some(left) = room.checked_sub(encoded(m)) else { break };
        room = left;
        models.push(m);
    }
    if !models.is_empty() {
        url.query_pairs_mut().append_pair("models", &models.join(","));
    }
    let link = url.to_string();
    let back = parse_link(&link)?.request.ok_or_else(|| anyhow!(l("This provider can't be exported", "这个供应商不能导出")))?;
    if back.base_url != e.base_url.trim().trim_end_matches('/') || back.api_key != e.key.unwrap_or_default() {
        bail!("{}", l("This provider's address or key can't be carried by an import link", "这个供应商的地址或密钥无法写进导入链接"));
    }
    Ok(ProviderExport { link, has_key: e.key.is_some(), models: back.models.len() })
}

/// Exports an applied provider (an agent's, or a library entry's under `library::FROM`).
pub fn export(agent: &str, provider: &str, with_key: bool) -> Result<ProviderExport> {
    let (base_url, key, api) = crate::adapters::provider_endpoint(agent, provider)?;
    let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    // This PC's gateway, known by its key or its address: of no use anywhere else.
    if key.as_deref().is_some_and(crate::gateway::keys::is_gateway_key) || is_gateway_url(&base_url, &crate::gateway::server::load_config()) {
        bail!("{}", l("This provider goes through the local gateway on this device. Export the original one from the Providers page", "这个供应商走的是本机网关，换台设备用不了。请在「供应商」页导出原始供应商"));
    }
    let library = agent == crate::library::FROM;
    let (name, models) = if library {
        let e = crate::library::endpoint(provider)?;
        (e.name, e.models)
    } else {
        let st = crate::adapters::state(agent)?;
        let p = st.providers.into_iter().find(|p| p.id == provider).ok_or_else(|| crate::adapters::msg::no_provider(provider))?;
        (p.name, p.models.into_iter().filter(|m| m.visible).map(|m| m.id).collect())
    };
    let app = (!library).then(|| crate::adapters::base_agent(agent));
    build_link(&Exported { name: &name, base_url: &base_url, api: &api, key: key.as_deref().filter(|_| with_key), models: &models, agent: app })
}

/// Whether an address is this PC's gateway, at its port or one it used before.
fn is_gateway_url(url: &str, c: &crate::gateway::server::Config) -> bool {
    let Ok(u) = url::Url::parse(url) else { return false };
    let port = u.port_or_known_default();
    matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) && port.is_some_and(|p| p == c.port || c.former_ports.contains(&p))
}

/// Saves an exported link into a text file the user picks. None when cancelled.
pub fn save_export(owner: isize, name: &str, link: &str) -> Result<Option<String>> {
    // Only ever writes a link the importer takes.
    parse_link(link)?;
    let Some(path) = crate::dialog::save_txt(owner, l("Export provider", "导出供应商"), &export_file_name(name))? else {
        return Ok(None);
    };
    // Private like the store: it may hold the key.
    crate::util::write_private_atomic(&path, format!("{link}\n").as_bytes())?;
    Ok(Some(tr!("Provider exported to {}", "供应商已导出到 {}", crate::util::display_path(&path))))
}

/// "AgentPlus-<name>.txt", without characters file names can't have.
fn export_file_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '-' } else { c }).take(60).collect();
    let clean = clean.trim().trim_matches('.');
    format!("AgentPlus-{}.txt", if clean.is_empty() { "provider" } else { clean })
}

// ---------------------------------------------------------------- Inbox

static INBOX: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Keeps a link for the page (which takes it once it has loaded).
pub fn queue(link: &str) {
    let link = link.trim();
    let scheme = link.split("://").next().unwrap_or_default().to_ascii_lowercase();
    crate::applog::info("import", format!("{scheme} link received"));
    if let Ok(mut inbox) = INBOX.lock() {
        // macOS may report the link that started the app twice (its launch and the open event).
        if inbox.last().map(String::as_str) != Some(link) {
            inbox.push(link.to_string());
        }
    }
}

/// A link came in while the app runs: keep it, tell the page, and bring the window up.
pub fn receive(app: &AppHandle, link: &str) {
    if !is_link(link) {
        return;
    }
    queue(link);
    let _ = app.emit("import-link", ());
    crate::tray::show_main(app);
}

/// A second launch's command line, handed over: its import links.
pub fn receive_args<S: AsRef<str>>(app: &AppHandle, args: impl IntoIterator<Item = S>) {
    for a in args.into_iter().skip(1) {
        receive(app, a.as_ref());
    }
}

/// The links waiting, each parsed now (errors in the current UI language).
pub fn take() -> Vec<ImportItem> {
    let links = INBOX.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default();
    links
        .iter()
        .map(|link| parse_link(link).unwrap_or_else(|e| ImportItem { error: Some(format!("{e:#}")), ..Default::default() }))
        .collect()
}

// ---------------------------------------------------------------- Opening ccswitch:// links

/// Whether `ccswitch://` links open in AgentPlus (Windows only: elsewhere the system decides).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LinkHandler {
    pub supported: bool,
    pub on: bool,
    /// The program that opens them now, when it isn't AgentPlus (e.g. "CC Switch.exe").
    pub other: Option<String>,
}

#[cfg(windows)]
mod win {
    use super::LinkHandler;
    use anyhow::Result;
    use winreg::enums::*;
    use winreg::RegKey;

    const KEY: &str = r"Software\Classes\ccswitch";
    const CMD: &str = r"shell\open\command";
    const ICON: &str = "DefaultIcon";
    /// Values AgentPlus leaves on the key while it opens the links: what opened them before
    /// ("" = nothing in the user's registry), so turning it off hands them back.
    const PREV_CMD: &str = "AgentPlusPreviousCommand";
    const PREV_ICON: &str = "AgentPlusPreviousIcon";

    fn exe() -> Result<std::path::PathBuf> {
        Ok(std::env::current_exe()?)
    }

    fn command(exe: &std::path::Path) -> String {
        format!("\"{}\" \"%1\"", exe.display())
    }

    /// The program a `shell\open\command` value runs.
    pub(super) fn program(cmd: &str) -> String {
        let cmd = cmd.trim();
        match cmd.strip_prefix('"') {
            Some(rest) => rest.split('"').next().unwrap_or_default().to_string(),
            None => cmd.split_whitespace().next().unwrap_or_default().to_string(),
        }
    }

    fn file_name(path: &str) -> String {
        std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
    }

    fn read(hive: winreg::HKEY, sub: &str) -> Option<String> {
        RegKey::predef(hive).open_subkey(format!(r"{KEY}\{sub}")).ok()?.get_value::<String, _>("").ok()
    }

    /// What runs for a `ccswitch://` link: the user's registration wins over the machine's.
    fn current() -> Option<String> {
        read(HKEY_CURRENT_USER, CMD).or_else(|| read(HKEY_LOCAL_MACHINE, CMD))
    }

    fn is_ours(cmd: &str) -> bool {
        exe().map(|e| program(cmd).eq_ignore_ascii_case(&e.to_string_lossy())).unwrap_or(false)
    }

    pub fn status() -> LinkHandler {
        let cmd = current();
        let on = cmd.as_deref().is_some_and(is_ours);
        let other = if on { None } else { cmd.map(|c| file_name(&program(&c))).filter(|n| !n.is_empty()) };
        LinkHandler { supported: true, on, other }
    }

    pub fn set(on: bool) -> Result<()> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if on {
            let exe = exe()?;
            let (key, _) = hkcu.create_subkey(KEY)?;
            // The first takeover's backup stays: taking over again must not back up AgentPlus itself.
            if key.get_value::<String, _>(PREV_CMD).is_err() {
                key.set_value(PREV_CMD, &read(HKEY_CURRENT_USER, CMD).unwrap_or_default())?;
                key.set_value(PREV_ICON, &read(HKEY_CURRENT_USER, ICON).unwrap_or_default())?;
            }
            if key.get_value::<String, _>("").is_err() {
                key.set_value("", &"URL:ccswitch")?;
            }
            key.set_value("URL Protocol", &"")?;
            hkcu.create_subkey(format!(r"{KEY}\{ICON}"))?.0.set_value("", &format!("{},0", exe.display()))?;
            hkcu.create_subkey(format!(r"{KEY}\{CMD}"))?.0.set_value("", &command(&exe))?;
            return Ok(());
        }
        let Ok(key) = hkcu.open_subkey_with_flags(KEY, KEY_ALL_ACCESS) else { return Ok(()) };
        match key.get_value::<String, _>(PREV_CMD) {
            // Nothing was registered for the user before: remove the whole key (a machine-wide
            // registration, if any, takes over again).
            Ok(prev) if prev.is_empty() => hkcu.delete_subkey_all(KEY)?,
            Ok(prev) => {
                hkcu.create_subkey(format!(r"{KEY}\{CMD}"))?.0.set_value("", &prev)?;
                let icon: String = key.get_value(PREV_ICON).unwrap_or_default();
                if !icon.is_empty() {
                    hkcu.create_subkey(format!(r"{KEY}\{ICON}"))?.0.set_value("", &icon)?;
                }
                let _ = key.delete_value(PREV_CMD);
                let _ = key.delete_value(PREV_ICON);
            }
            // No backup: only undo a registration that is AgentPlus's.
            Err(_) => {
                if read(HKEY_CURRENT_USER, CMD).as_deref().is_some_and(is_ours) {
                    hkcu.delete_subkey_all(KEY)?;
                }
            }
        }
        Ok(())
    }

    /// At start: AgentPlus took the links over, and has since moved (an update to another
    /// folder, a portable copy): point them at this copy. If another program took them back
    /// since (its own registration), it keeps them.
    pub fn refresh() {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey(KEY) else { return };
        if key.get_value::<String, _>(PREV_CMD).is_err() {
            return;
        }
        let (Some(cmd), Ok(exe)) = (read(HKEY_CURRENT_USER, CMD), exe()) else { return };
        let ran = program(&cmd);
        let same_app = file_name(&ran).eq_ignore_ascii_case(&file_name(&exe.to_string_lossy()));
        if same_app && !ran.eq_ignore_ascii_case(&exe.to_string_lossy()) {
            let _ = set(true);
        }
    }
}

pub fn ccswitch_status() -> LinkHandler {
    #[cfg(windows)]
    return win::status();
    #[cfg(not(windows))]
    LinkHandler { supported: false, on: false, other: None }
}

pub fn set_ccswitch(on: bool) -> Result<LinkHandler> {
    #[cfg(windows)]
    {
        win::set(on)?;
        crate::applog::info("import", format!("ccswitch links {}", if on { "taken over" } else { "handed back" }));
        Ok(win::status())
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        bail!("{}", l("Only available on Windows", "仅 Windows 可用"))
    }
}

/// At start: keep the `ccswitch://` takeover pointing at this copy of AgentPlus.
#[cfg(windows)]
pub fn refresh_ccswitch() {
    win::refresh();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(s: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(s)
    }

    /// Sub2API's link for an Anthropic key (see its frontend/src/utils/ccswitchImport.ts).
    #[test]
    fn sub2api_claude() {
        let link = format!(
            "ccswitch://v1/import?resource=provider&app=claude&name=My+Relay&homepage=https%3A%2F%2Frelay.example.com&endpoint=https%3A%2F%2Frelay.example.com&apiKey=sk-abc123&configFormat=json&usageEnabled=true&usageScript={}&usageAutoInterval=30",
            b64("({ request: {} })")
        );
        let r = parse(&link).unwrap();
        assert_eq!(r.name, "My Relay");
        assert_eq!(r.base_url, "https://relay.example.com");
        assert_eq!((r.api.as_str(), r.agent.as_deref()), ("anthropic", Some("claude")));
        assert_eq!(r.api_key, "sk-abc123");
        assert_eq!(r.key_fp, Some(crate::model::key_fingerprint("sk-abc123")), "finds a provider with the same key");
        assert_eq!(r.homepage.as_deref(), Some("https://relay.example.com"));
        assert_eq!(r.source, "ccswitch");
        assert!(r.models.is_empty());
    }

    #[test]
    fn codex_and_other_apps() {
        let r = parse("ccswitch://v1/import?resource=provider&app=codex&model=gpt-5.5&name=R&endpoint=https://r.example.com/v1/&apiKey=k").unwrap();
        assert_eq!((r.api.as_str(), r.agent.as_deref(), r.base_url.as_str()), ("responses", Some("codex"), "https://r.example.com/v1"));
        assert_eq!(r.models, ["gpt-5.5"]);
        let g = parse("ccswitch://v1/import?resource=provider&app=gemini&name=G&endpoint=https://g.example.com&apiKey=k").unwrap();
        assert_eq!((g.api.as_str(), g.agent.as_deref()), ("gemini", Some("gemini")));
        let x = parse("ccswitch://v1/import?resource=provider&app=grokbuild&name=X&endpoint=https://x.example.com/v1&apiKey=k&model=grok-4.5").unwrap();
        assert_eq!((x.api.as_str(), x.agent), ("chat", None));
        // An app CC Switch may add later: still importable, as an OpenAI-compatible address.
        let n = parse("ccswitch://v1/import?resource=provider&app=newthing&name=N&endpoint=https://n.example.com&apiKey=k").unwrap();
        assert_eq!((n.api.as_str(), n.agent), ("chat", None));
    }

    /// New API's link: several models for Claude's roles, `enabled=true`.
    #[test]
    fn claude_roles_and_several_endpoints() {
        let r = parse("ccswitch://v1/import?resource=provider&app=claude&name=N&endpoint=https://a.example.com/,https://b.example.com&apiKey=k&model=claude-sonnet-5&haikuModel=claude-haiku-4-5&sonnetModel=claude-sonnet-5&opusModel=claude-opus-5-5&enabled=true").unwrap();
        assert_eq!(r.base_url, "https://a.example.com");
        assert_eq!(r.models, ["claude-sonnet-5", "claude-opus-5-5", "claude-haiku-4-5"]);
    }

    #[test]
    fn own_scheme_extras() {
        let r = parse("AgentPlus://v1/import?name=Mine&endpoint=https://m.example.com/v1&apiKey=k&api=chat&models=a,b,,a&app=kimi").unwrap();
        assert_eq!((r.source.as_str(), r.api.as_str(), r.agent.as_deref()), ("agentplus", "chat", Some("kimi")));
        assert_eq!(r.models, ["a", "b"]);
        // CC Switch links can't name agents or protocols AgentPlus has and CC Switch doesn't.
        let c = parse("ccswitch://v1/import?resource=provider&name=C&endpoint=https://c.example.com&app=kimi&api=anthropic").unwrap();
        assert_eq!((c.api.as_str(), c.agent), ("chat", None));
        assert!(parse("agentplus://v1/import?name=M&endpoint=https://m.example.com&api=grpc").is_err());
    }

    #[test]
    fn config_fills_what_the_url_leaves_out() {
        let claude = b64(r#"{"env":{"ANTHROPIC_BASE_URL":"https://cfg.example.com","ANTHROPIC_AUTH_TOKEN":"sk-cfg","ANTHROPIC_MODEL":"m1"}}"#);
        let r = parse(&format!("ccswitch://v1/import?resource=provider&app=claude&name=C&config={claude}")).unwrap();
        assert_eq!((r.base_url.as_str(), r.api_key.as_str(), r.models.as_slice()), ("https://cfg.example.com", "sk-cfg", &["m1".to_string()][..]));
        // The URL's own values win.
        let r = parse(&format!("ccswitch://v1/import?resource=provider&app=claude&name=C&endpoint=https://url.example.com&apiKey=sk-url&config={claude}")).unwrap();
        assert_eq!((r.base_url.as_str(), r.api_key.as_str()), ("https://url.example.com", "sk-url"));
        // Codex: auth + TOML in JSON, URL-safe base64 without padding.
        let codex = r#"{"auth":{"OPENAI_API_KEY":"sk-x"},"config":"model_provider = \"custom\"\nmodel = \"gpt-5.5\"\n[model_providers.custom]\nbase_url = \"https://cx.example.com/v1\"\n"}"#;
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(codex);
        let r = parse(&format!("ccswitch://v1/import?resource=provider&app=codex&name=X&config={enc}")).unwrap();
        assert_eq!((r.base_url.as_str(), r.api_key.as_str(), r.models.as_slice()), ("https://cx.example.com/v1", "sk-x", &["gpt-5.5".to_string()][..]));
        let toml = b64("[model_providers.a]\nbase_url = \"https://t.example.com/v1\"\n");
        let r = parse(&format!("ccswitch://v1/import?resource=provider&app=codex&name=T&apiKey=k&config={toml}&configFormat=toml")).unwrap();
        assert_eq!(r.base_url, "https://t.example.com/v1");
    }

    /// CC Switch's documented example, and a batch with a remote server.
    #[test]
    fn mcp_links() {
        let item = parse_link("ccswitch://v1/import?resource=mcp&apps=claude,codex,gemini&config=eyJtY3BTZXJ2ZXJzIjp7Im1jcC1mZXRjaCI6eyJjb21tYW5kIjoidXZ4IiwiYXJncyI6WyJtY3Atc2VydmVyLWZldGNoIl19fX0%3D").unwrap();
        let m = item.mcp.unwrap();
        assert!(item.request.is_none());
        assert_eq!(m.agents, ["claude", "codex", "gemini"]);
        assert_eq!((m.servers[0].name.as_str(), m.servers[0].command.as_deref(), m.servers[0].args.as_slice()), ("mcp-fetch", Some("uvx"), &["mcp-server-fetch".to_string()][..]));
        let cfg = b64(r#"{"mcpServers":{"a":{"command":"npx","args":["-y","a"],"env":{"T":"x"}},"b":{"type":"http","url":"https://h/mcp","headers":{"Authorization":"Bearer k"}}}}"#);
        // Unknown apps are left out; our own links may name any agent.
        let m = parse_link(&format!("ccswitch://v1/import?resource=mcp&apps=grok,kimi,hermes&config={cfg}")).unwrap().mcp.unwrap();
        assert_eq!(m.agents, ["hermes"]);
        assert_eq!(m.servers.iter().map(|s| s.transport.as_str()).collect::<Vec<_>>(), ["stdio", "http"]);
        let m = parse_link(&format!("agentplus://v1/import?resource=mcp&apps=kimi&config={cfg}")).unwrap().mcp.unwrap();
        assert_eq!(m.agents, ["kimi"]);
        let err = |l: &str| format!("{:#}", parse_link(l).unwrap_err());
        assert_eq!(err("ccswitch://v1/import?resource=mcp&apps=claude"), "链接里没有 MCP 配置");
        assert_eq!(err(&format!("ccswitch://v1/import?resource=mcp&apps=claude&config={}", b64(r#"{"command":"x"}"#))), "读不了链接里的 MCP 配置");
        assert_eq!(err(&format!("ccswitch://v1/import?resource=mcp&apps=claude&config={}", b64(r#"{"mcpServers":{"x":{"type":"http","url":"file:///etc"}}}"#))), "链接里的 MCP 服务器「x」不完整");
    }

    fn exported<'a>(base_url: &'a str, key: Option<&'a str>, models: &'a [String]) -> Exported<'a> {
        Exported { name: "我的 Relay & Co", base_url, api: "responses", key, models, agent: Some("codex") }
    }

    #[test]
    fn exported_links_import_as_they_were() {
        let models: Vec<String> = ["gpt-5.5", "org/m:free", "a,b", "模型"].map(String::from).to_vec();
        let x = build_link(&exported("https://r.example.com/v1/?a=1&b=2", Some("sk-a+b/c=&#%"), &models)).unwrap();
        let r = parse(&x.link).unwrap();
        assert_eq!((r.name.as_str(), r.base_url.as_str()), ("我的 Relay & Co", "https://r.example.com/v1/?a=1&b=2"));
        assert_eq!((r.api.as_str(), r.api_key.as_str(), r.agent.as_deref()), ("responses", "sk-a+b/c=&#%", Some("codex")));
        // An id with a comma would come back as two models: left out.
        assert_eq!(r.models, ["gpt-5.5", "org/m:free", "模型"]);
        assert_eq!((x.has_key, x.models), (true, 3));
        let x = build_link(&exported("https://r.example.com/v1/", None, &[])).unwrap();
        assert!(!x.has_key && !x.link.contains("apiKey") && !x.link.contains("models"));
        assert_eq!(parse(&x.link).unwrap().base_url, "https://r.example.com/v1");
    }

    #[test]
    fn a_long_model_list_still_fits_an_exported_link() {
        let many: Vec<String> = (0..300).map(|i| format!("model-{i}")).collect();
        assert_eq!(build_link(&exported("https://r.example.com", None, &many)).unwrap().models, 300);
        let huge: Vec<String> = (0..900).map(|i| format!("{}{i}", "模".repeat(30))).collect();
        let x = build_link(&exported("https://r.example.com", Some("k"), &huge)).unwrap();
        assert!(x.link.len() <= MAX_LINK && x.models > 100 && x.models < 900, "{} {}", x.link.len(), x.models);
    }

    #[test]
    fn refuses_to_export_what_cant_be_imported() {
        assert!(build_link(&exported("https://a.example.com,https://b.example.com", None, &[])).is_err());
        assert!(build_link(&exported("file:///etc", None, &[])).is_err());
        assert!(build_link(&exported("https://a.example.com", Some("a b"), &[])).is_err());
        assert!(build_link(&Exported { api: "bedrock-converse", ..exported("https://a.example.com", None, &[]) }).is_err());
    }

    #[test]
    fn exports_library_and_agent_providers() {
        let _h = crate::util::TestHome::new("deeplink-export");
        let save = |name: &str, key: &str| {
            crate::library::save(crate::library::LibInput { id: None, name: name.into(), base_url: "https://r.example.com/v1".into(), api: "chat".into(), api_key: Some(key.into()), models: Some(vec!["m".into()]), adopt_from: None }).unwrap().id
        };
        let id = save("Relay", "sk-lib");
        let r = parse(&export(crate::library::FROM, &id, true).unwrap().link).unwrap();
        assert_eq!((r.name.as_str(), r.api_key.as_str(), r.api.as_str(), r.agent, r.models), ("Relay", "sk-lib", "chat", None, vec!["m".to_string()]));
        assert!(!export(crate::library::FROM, &id, false).unwrap().link.contains("sk-lib"));
        // The gateway's own key never leaves this PC.
        let gw = save("Gateway", &crate::gateway::keys::for_agent("claude").unwrap());
        assert!(export(crate::library::FROM, &gw, true).is_err());
        assert!(export(crate::library::FROM, &gw, false).is_err());
        assert!(export(crate::library::FROM, "gone", true).is_err());
        let c = crate::gateway::server::Config { port: 18650, former_ports: vec![18651], ..Default::default() };
        for (url, gw) in [("http://127.0.0.1:18650/v1", true), ("http://localhost:18651/r/v1", true), ("http://127.0.0.1:11434/v1", false), ("https://r.example.com:18650/v1", false)] {
            assert_eq!(is_gateway_url(url, &c), gw, "{url}");
        }

        let p = crate::model::ProviderInput { id: None, name: "Mine".into(), base_url: "https://a.example.com".into(), api: "anthropic".into(), api_key: Some("sk-agent".into()), models: vec![], key_from_library: None, key_from_sync: None, official_auth: None };
        crate::adapters::plan("claude", &[crate::model::Op::UpsertProvider { provider: p }], false).unwrap();
        let r = parse(&export("claude", "mine", true).unwrap().link).unwrap();
        assert_eq!((r.name.as_str(), r.api_key.as_str(), r.api.as_str(), r.agent.as_deref()), ("Mine", "sk-agent", "anthropic", Some("claude")));
        // Claude Code's entries are kept without /v1; the link carries what other agents need.
        assert_eq!(r.base_url, "https://a.example.com/v1");
    }

    #[test]
    fn export_file_names_are_valid() {
        assert_eq!(export_file_name("Relay A"), "AgentPlus-Relay A.txt");
        assert_eq!(export_file_name(r#"a/b\c:"d""#), "AgentPlus-a-b-c--d-.txt");
        assert_eq!(export_file_name(" .. "), "AgentPlus-provider.txt");
    }

    #[test]
    fn rejects_what_it_cant_import() {
        let err = |l: &str| format!("{:#}", parse(l).unwrap_err());
        assert_eq!(err("https://example.com/v1/import"), "这不是导入链接");
        assert_eq!(err("ccswitch://v2/import?name=a"), "这不是导入链接");
        assert_eq!(err("ccswitch://v1/import?resource=prompt&app=claude&name=a"), "AgentPlus 只导入供应商和 MCP 服务器，这个链接导入的是 prompt");
        assert_eq!(err("ccswitch://v1/import?resource=provider&app=claude&name=a&apiKey=k"), "链接里没有接口地址");
        assert_eq!(err("ccswitch://v1/import?resource=provider&app=claude&name=a&configUrl=https://x.example.com/c.json"), "不支持从网址加载配置的链接");
        assert!(err("ccswitch://v1/import?resource=provider&app=claude&name=a&endpoint=file:///etc/passwd").starts_with("链接里的接口地址不是 http(s) 地址"));
        assert_eq!(err("ccswitch://v1/import?resource=provider&app=claude&name=a&endpoint=https://e.example.com&apiKey=a%20b"), "链接里的 API Key 无效");
        assert_eq!(err("ccswitch://v1/import?resource=provider&app=claude&name=a&endpoint=https://e.example.com&config=%%%"), "读不了链接里的配置");
    }

    #[test]
    fn name_falls_back_to_host_and_is_cleaned() {
        let r = parse("ccswitch://v1/import?resource=provider&app=claude&endpoint=https://relay.example.com:8443/api").unwrap();
        assert_eq!(r.name, "relay.example.com");
        let r = parse("ccswitch://v1/import?resource=provider&app=claude&name=a%0Ab&endpoint=https://r.example.com&homepage=javascript:alert(1)").unwrap();
        assert_eq!((r.name.as_str(), r.homepage), ("ab", None));
    }

    #[test]
    fn spots_links_on_a_command_line() {
        assert!(is_link("agentplus://v1/import?x"));
        assert!(is_link(" CCSwitch://v1/import"));
        assert!(!is_link("--minimized"));
        assert!(!is_link("https://example.com"));
    }

    #[cfg(windows)]
    #[test]
    fn program_of_a_command() {
        assert_eq!(win::program(r#""C:\Program Files\CC Switch\cc-switch.exe" "%1""#), r"C:\Program Files\CC Switch\cc-switch.exe");
        assert_eq!(win::program(r"C:\a\b.exe %1"), r"C:\a\b.exe");
    }
}
