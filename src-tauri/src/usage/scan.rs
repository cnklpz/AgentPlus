//! Reads token usage out of the agents' own session logs. Each file's records are cached
//! (in memory and in `~/.agentplus/usage/scan-cache.json`) by size and mtime, so only new
//! or grown files are parsed again.

use super::{Rec, SourceInfo};
use crate::adapters::{antigravity, claude, codex, gemini, hermes, zcode};
use crate::util::home;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Codex,
    Claude,
    Gemini,
    OpenCode,
    ZCode,
    Hermes,
    Antigravity,
}

impl Kind {
    fn agent(self) -> &'static str {
        match self {
            Kind::Codex => codex::ID,
            Kind::Claude => claude::ID,
            Kind::Gemini => gemini::ID,
            Kind::OpenCode => crate::adapters::opencode::ID,
            Kind::ZCode => zcode::ID,
            Kind::Hermes => hermes::ID,
            Kind::Antigravity => antigravity::ID,
        }
    }
}

/// Bump when parsing changes, so cached records are read again.
const CACHE_VERSION: u32 = 4;
const MAX_ERRORS: usize = 5;

#[derive(Serialize, Deserialize, Clone)]
struct Cached {
    len: u64,
    mtime: u64,
    recs: Vec<Rec>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    titles: Titles,
}

#[derive(Serialize, Deserialize, Default)]
struct CacheFile {
    version: u32,
    /// Hash of a fixed value: record keys are only comparable under the same hasher.
    probe: u64,
    files: HashMap<String, Cached>,
}

static CACHE: Mutex<Option<CacheFile>> = Mutex::new(None);
static LAST_SAVE: Mutex<Option<std::time::Instant>> = Mutex::new(None);

pub fn key_of(parts: &[&str]) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    parts.hash(&mut h);
    h.finish().max(1)
}

fn probe() -> u64 {
    key_of(&["agentplus-usage-probe"])
}

fn cache_path() -> PathBuf {
    super::ledger::dir().join("scan-cache.json")
}

fn load_cache() -> CacheFile {
    let fresh = CacheFile { version: CACHE_VERSION, probe: probe(), files: HashMap::new() };
    let Ok(text) = fs::read(cache_path()) else { return fresh };
    match serde_json::from_slice::<CacheFile>(&text) {
        Ok(c) if c.version == CACHE_VERSION && c.probe == fresh.probe => c,
        _ => fresh,
    }
}

fn save_cache(c: &CacheFile) {
    let p = cache_path();
    let r = (|| -> anyhow::Result<()> {
        fs::create_dir_all(p.parent().unwrap())?;
        let tmp = p.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec(c)?)?;
        fs::rename(&tmp, &p)?;
        Ok(())
    })();
    if let Err(e) = r {
        crate::applog::warn("usage", format!("scan cache write failed: {e:#}"));
    }
}

pub struct Scanned {
    /// Records per agent, in file order.
    pub agents: Vec<(String, Vec<Rec>)>,
    /// Best-effort `(agent, session_id) -> title` collected from logs and session databases.
    pub titles: HashMap<(String, String), String>,
    pub sources: Vec<SourceInfo>,
    pub errors: Vec<String>,
    /// When the scan ran (Unix seconds).
    pub at: i64,
}

/// Which files in a folder are logs.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Pick {
    Jsonl,
    /// `chats/*.json` (Gemini CLI).
    Chat,
    /// `conversations/*.db` and their `-wal` (Antigravity: a database per conversation).
    ConvDb,
}

impl Pick {
    fn keep(self, p: &Path) -> bool {
        match self {
            Pick::Jsonl => ext_is(p, "jsonl"),
            Pick::Chat => ext_is(p, "json") && p.parent().and_then(Path::file_name).is_some_and(|n| n == "chats"),
            Pick::ConvDb => {
                let name = p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
                (name.ends_with(".db") || name.ends_with(".db-wal")) && p.parent().and_then(Path::file_name).is_some_and(|n| n == "conversations")
            }
        }
    }

    /// `find` tests for (at least) the same files; `keep` then has the last word.
    fn find_test(self) -> &'static str {
        match self {
            Pick::Jsonl => "-name '*.jsonl'",
            Pick::Chat => "-path '*/chats/*.json'",
            Pick::ConvDb => "-path '*/conversations/*.db*'",
        }
    }
}

/// Where one kind of log lives.
struct Roots {
    /// Shown on the page.
    display: PathBuf,
    /// Folders searched (all the way down) for logs.
    dirs: Vec<(PathBuf, Pick)>,
    /// Databases: each counts with its `-wal`.
    dbs: Vec<PathBuf>,
}

fn roots(kind: Kind) -> Roots {
    let dirs = |d: Vec<PathBuf>, pick: Pick| Roots { display: d[0].clone(), dirs: d.into_iter().map(|d| (d, pick)).collect(), dbs: vec![] };
    let db = |p: PathBuf| Roots { display: p.clone(), dirs: vec![], dbs: vec![p] };
    match kind {
        Kind::Codex => {
            let h = codex::codex_home();
            dirs(vec![h.join("sessions"), h.join("archived_sessions")], Pick::Jsonl)
        }
        Kind::Claude => {
            let mut r = vec![claude::dir().join("projects")];
            let alt = home().join(".config").join("claude").join("projects");
            if !r.contains(&alt) {
                r.push(alt);
            }
            dirs(r, Pick::Jsonl)
        }
        Kind::Gemini => dirs(vec![gemini::dir().join("tmp")], Pick::Chat),
        Kind::OpenCode => db(home().join(".local").join("share").join("opencode").join("opencode.db")),
        // The desktop app's folder is ~/.zcode/v2; its agent keeps usage in ~/.zcode/cli.
        Kind::ZCode => {
            let d = zcode::dir();
            db(d.parent().unwrap_or(&d).join("cli").join("db").join("db.sqlite"))
        }
        Kind::Hermes => db(hermes::dir().join("state.db")),
        Kind::Antigravity => dirs(antigravity::conversation_dirs(), Pick::ConvDb),
    }
}

fn wal_of(p: &Path) -> PathBuf {
    PathBuf::from(format!("{}-wal", p.display()))
}

/// Folds each listed `-wal` into its database's entry (size added, newer mtime), since the
/// database changes when its WAL does; a WAL without its database is dropped.
fn merge_wals(files: &mut Vec<(PathBuf, Stat)>) {
    let wal_main = |p: &Path| p.to_str().and_then(|s| s.strip_suffix("-wal")).map(PathBuf::from);
    let wals: HashMap<PathBuf, Stat> = files.iter().filter_map(|(p, st)| Some((wal_main(p)?, *st))).collect();
    if wals.is_empty() {
        return;
    }
    files.retain(|(p, _)| wal_main(p).is_none());
    for (p, (len, t)) in files.iter_mut() {
        if let Some((wl, wt)) = wals.get(p) {
            *len += wl;
            *t = (*t).max(*wt);
        }
    }
}

/// Size and mtime (µs) of a file.
type Stat = (u64, u64);

/// One kind's logs: the files with their stats, sorted (Codex and Gemini names start with the
/// date), and the folders and files they were looked for in.
struct Found {
    kind: Kind,
    display: PathBuf,
    files: Vec<(PathBuf, Stat)>,
    /// Cache keys under these (folders end in a separator) belong to this scan.
    scope: Vec<String>,
}

/// Every kind's files. On the WSL share, asking about each folder and file is a round trip
/// to the VM (seconds for a few hundred logs), so one `find` inside the distro lists them all;
/// elsewhere, or when that fails, the folders are walked.
fn discover(kinds: &[Kind]) -> Vec<Found> {
    let all: Vec<(Kind, Roots)> = kinds.iter().map(|&k| (k, roots(k))).collect();
    // Every folder and database, numbered, with the distro and Linux path of those in WSL.
    let mut wanted: Vec<(PathBuf, Option<Pick>)> = vec![];
    for (_, r) in &all {
        wanted.extend(r.dirs.iter().map(|(d, p)| (d.clone(), Some(*p))));
        wanted.extend(r.dbs.iter().flat_map(|d| [d.clone(), wal_of(d)]).map(|d| (d, None)));
    }
    let mut listed: HashMap<usize, Vec<(PathBuf, Stat)>> = HashMap::new();
    let mut by_distro: HashMap<String, Vec<(usize, String)>> = HashMap::new();
    for (i, (p, _)) in wanted.iter().enumerate() {
        if let Some((distro, unix)) = crate::env::wsl_path(&p.to_string_lossy()) {
            by_distro.entry(distro).or_default().push((i, unix));
        }
    }
    for (distro, items) in &by_distro {
        let script = find_script(&items.iter().map(|(i, unix)| (*i, unix.as_str(), wanted[*i].1)).collect::<Vec<_>>());
        let Some(out) = crate::env::wsl_sh_in(distro, &script) else { continue };
        let Some(parsed) = parse_listing(&out) else { continue };
        for (i, unix) in items {
            let base = &wanted[*i].0;
            let entries = parsed.get(i).map(Vec::as_slice).unwrap_or_default();
            let files = entries
                .iter()
                .filter_map(|(path, st)| {
                    let rel = path.strip_prefix(unix.as_str())?;
                    let p = rel.split('/').filter(|s| !s.is_empty()).fold(base.clone(), |p, part| p.join(part));
                    Some((p, *st))
                })
                .collect();
            listed.insert(*i, files);
        }
    }
    let mut next = 0;
    let mut take = |p: &Path, pick: Option<Pick>| -> Vec<(PathBuf, Stat)> {
        let i = next;
        next += 1;
        if let Some(v) = listed.remove(&i) {
            return v.into_iter().filter(|(f, _)| pick.is_none_or(|k| k.keep(f))).collect();
        }
        match pick {
            Some(k) => {
                let mut out = vec![];
                walk(p, &mut out, &|f| k.keep(f));
                out.into_iter().filter_map(|f| file_stat(&f).map(|st| (f, st))).collect()
            }
            None => file_stat(p).map(|st| vec![(p.to_path_buf(), st)]).unwrap_or_default(),
        }
    };
    let sep = std::path::MAIN_SEPARATOR;
    all.into_iter()
        .map(|(kind, r)| {
            let mut files: Vec<(PathBuf, Stat)> = r.dirs.iter().flat_map(|(d, p)| take(d, Some(*p))).collect();
            merge_wals(&mut files);
            for db in &r.dbs {
                let main = take(db, None);
                let wal = take(&wal_of(db), None);
                if let Some((p, (len, t))) = main.into_iter().next() {
                    // The database changes when its WAL does.
                    let (wl, wt) = wal.first().map_or((0, 0), |(_, s)| *s);
                    files.push((p, (len + wl, t.max(wt))));
                }
            }
            files.sort_by(|a, b| a.0.cmp(&b.0));
            let folder = |d: &Path| {
                let s = d.display().to_string();
                if s.ends_with(['\\', '/']) { s } else { format!("{s}{sep}") }
            };
            let scope = r.dirs.iter().map(|(d, _)| folder(d)).chain(r.dbs.iter().map(|d| d.display().to_string())).collect();
            Found { kind, display: r.display, files, scope }
        })
        .collect()
}

/// A shell word holding `s` as is.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// One `find` per folder or file, each after a `@<index>` line, then `@end`. A `find`
/// without `-printf` (BusyBox) makes it fail at once, and the caller walks instead.
fn find_script(items: &[(usize, &str, Option<Pick>)]) -> String {
    let mut s = String::from("find / -maxdepth 0 -printf '' >/dev/null 2>&1 || exit 3\n");
    for (i, unix, pick) in items {
        let q = sh_quote(unix);
        let what = match pick {
            Some(p) => format!("{q} -type f {}", p.find_test()),
            None => format!("{q} -maxdepth 0 -type f"),
        };
        s.push_str(&format!("echo @{i}; find {what} -printf '%s\\t%T@\\t%p\\n' 2>/dev/null\n"));
    }
    s.push_str("echo @end\n");
    s
}

/// `find_script`'s output: the files listed under each index (Linux path, size, mtime µs);
/// None unless it ran to the end.
fn parse_listing(out: &str) -> Option<HashMap<usize, Vec<(String, Stat)>>> {
    let mut map: HashMap<usize, Vec<(String, Stat)>> = HashMap::new();
    let mut cur: Option<usize> = None;
    let mut ended = false;
    for line in out.lines() {
        if let Some(tag) = line.strip_prefix('@') {
            if tag == "end" {
                ended = true;
                break;
            }
            cur = tag.parse().ok();
            if let Some(i) = cur {
                map.entry(i).or_default();
            }
            continue;
        }
        let (Some(i), mut parts) = (cur, line.splitn(3, '\t')) else { continue };
        let (Some(size), Some(time), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let (Ok(size), Ok(time)) = (size.parse::<u64>(), time.parse::<f64>()) else { continue };
        map.entry(i).or_default().push((path.to_string(), (size, (time * 1e6) as u64)));
    }
    ended.then_some(map)
}

fn ext_is(p: &Path, ext: &str) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>, keep: &dyn Fn(&Path) -> bool) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            walk(&p, out, keep);
        } else if ft.is_file() && keep(&p) {
            out.push(p);
        }
    }
}

fn file_stat(p: &Path) -> Option<Stat> {
    let m = fs::metadata(p).ok().filter(|m| m.is_file())?;
    Some((m.len(), m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_micros() as u64))
}

/// Session id → (rank, title): see `T_SUB`…`T_CUSTOM`.
type Titles = HashMap<String, (u8, String)>;
type ParseOut = (Vec<Rec>, Titles);

/// How good a session title is. A subagent's first prompt, filed under its parent session,
/// only stands in when the parent has nothing better.
const T_SUB: u8 = 0;
/// The session's first prompt.
const T_PROMPT: u8 = 1;
/// A summary the agent wrote.
const T_SUMMARY: u8 = 2;
/// A title the agent generated or keeps in its database.
const T_TITLE: u8 = 3;
/// A title the user set.
const T_CUSTOM: u8 = 4;

/// Keeps the better title: a higher rank wins; at the same rank a later summary or title
/// replaces an earlier one, while the first prompt stays the first.
fn note_title<K: Eq + std::hash::Hash>(map: &mut HashMap<K, (u8, String)>, key: K, rank: u8, title: String) {
    match map.get_mut(&key) {
        Some(cur) if rank > cur.0 || (rank == cur.0 && rank >= T_SUMMARY) => *cur = (rank, title),
        Some(_) => {}
        None => {
            map.insert(key, (rank, title));
        }
    }
}

/// First readable line of a session title or user prompt, skipping internal XML wrapper tags.
fn clean_title(raw: &str) -> Option<String> {
    let line = raw
        .lines()
        .map(str::trim)
        .find(|l| {
            !l.is_empty()
                && !l.starts_with("<local-command-")
                && !l.starts_with("<command-")
                && !l.starts_with("<system-")
                && !l.starts_with("<environment_context")
                && !l.starts_with("<user_instructions")
                && !l.starts_with("<INSTRUCTIONS")
        })?;
    let collapsed: String = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = collapsed.chars().take(80).collect();
    (!clipped.is_empty()).then_some(clipped)
}

/// Extracts readable text from a string or content-block array (`[{type:"text", text:"..."}]`).
fn content_text(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) => clean_title(s),
        serde_json::Value::Array(items) => items.iter().find_map(|it| {
            if let Some(s) = it.as_str() {
                return clean_title(s);
            }
            let kind = it.get("type").and_then(|x| x.as_str()).unwrap_or("text");
            if matches!(kind, "text" | "input_text") {
                it.get("text").and_then(|x| x.as_str()).and_then(clean_title)
            } else {
                None
            }
        }),
        _ => None,
    }
}

fn parse(kind: Kind, p: &Path) -> anyhow::Result<ParseOut> {
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    match kind {
        Kind::Codex => Ok(codex_lines_titled(lines(p)?, codex_file_session(stem))),
        Kind::Claude => Ok(claude_lines_titled(lines(p)?, stem)),
        Kind::Gemini => Ok(gemini_chat_titled(&fs::read_to_string(p)?)),
        Kind::OpenCode => opencode_db(p),
        Kind::ZCode => zcode_db(p),
        Kind::Hermes => hermes_db(p),
        Kind::Antigravity => antigravity_db(p),
    }
}

/// Lines of a file, skipping any that are not UTF-8.
fn lines(p: &Path) -> anyhow::Result<impl Iterator<Item = String>> {
    let f = fs::File::open(p)?;
    Ok(BufReader::with_capacity(1 << 16, f).split(b'\n').map_while(Result::ok).filter_map(|b| String::from_utf8(b).ok()))
}

/// The thread id in `rollout-<time>-<id>[_<segment>]`.
fn codex_file_session(stem: &str) -> String {
    let s = stem.split('_').next().unwrap_or(stem);
    // The id is the last 5 groups of the UUID.
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() >= 5 { parts[parts.len() - 5..].join("-") } else { s.to_string() }
}

fn ts(s: Option<&str>) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s?).ok().map(|d| d.timestamp())
}

// ---------------------------------------------------------------- Codex

#[derive(Deserialize)]
struct CxLine {
    timestamp: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    payload: CxPayload,
}

#[derive(Deserialize, Default)]
struct CxPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
    id: Option<String>,
    /// The root session of a subagent thread (`id` is the thread's own).
    session_id: Option<String>,
    model_provider: Option<String>,
    model: Option<String>,
    message: Option<String>,
    info: Option<CxInfo>,
}

#[derive(Deserialize)]
struct CxInfo {
    total_token_usage: Option<CxUsage>,
    last_token_usage: Option<CxUsage>,
}

#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(default)]
struct CxUsage {
    input_tokens: u64,
    cached_input_tokens: u64,
    cache_write_input_tokens: u64,
    output_tokens: u64,
    total_tokens: u64,
}

impl CxUsage {
    fn minus(self, o: CxUsage) -> CxUsage {
        CxUsage {
            input_tokens: self.input_tokens.saturating_sub(o.input_tokens),
            cached_input_tokens: self.cached_input_tokens.saturating_sub(o.cached_input_tokens),
            cache_write_input_tokens: self.cache_write_input_tokens.saturating_sub(o.cache_write_input_tokens),
            output_tokens: self.output_tokens.saturating_sub(o.output_tokens),
            total_tokens: self.total_tokens.saturating_sub(o.total_tokens),
        }
    }
}

/// Codex writes a `token_count` event after each model call: the running total and the
/// call's own usage (`last_token_usage`). An event repeating the previous total is a
/// re-report, not a call. Input counts include cached tokens; output includes reasoning.
fn codex_lines_titled(lines: impl Iterator<Item = String>, file_session: String) -> ParseOut {
    let mut out = vec![];
    let (mut session, mut provider, mut model) = (None::<String>, None::<String>, None::<String>);
    let mut root = String::new();
    let mut title: Option<String> = None;
    let mut prev = CxUsage::default();
    for line in lines {
        if !(line.contains("\"token_count\"")
            || line.contains("\"session_meta\"")
            || line.contains("\"turn_context\"")
            || (title.is_none() && line.contains("\"user_message\"")))
        {
            continue;
        }
        let Ok(l) = serde_json::from_str::<CxLine>(&line) else { continue };
        match l.kind.as_str() {
            "session_meta" => {
                // A fork copies its parent's items after its own meta: keep the first.
                if session.is_none() {
                    root = l.payload.session_id.filter(|r| Some(r) != l.payload.id.as_ref()).unwrap_or_default();
                    session = l.payload.id;
                    provider = l.payload.model_provider;
                }
            }
            "turn_context" => {
                if let Some(m) = l.payload.model.filter(|m| !m.is_empty()) {
                    model = Some(m);
                }
            }
            "event_msg" if l.payload.kind.as_deref() == Some("user_message") => {
                if title.is_none() {
                    title = l.payload.message.as_deref().and_then(clean_title);
                }
            }
            "event_msg" if l.payload.kind.as_deref() == Some("token_count") => {
                let Some(info) = l.payload.info else { continue };
                let Some(total) = info.total_token_usage else { continue };
                if total == prev {
                    continue;
                }
                // A running total that drops was reset (the call itself still counts).
                let reset = total.total_tokens < prev.total_tokens;
                let last = info.last_token_usage.unwrap_or_else(|| if reset { total } else { total.minus(prev) });
                prev = total;
                let Some(t) = ts(l.timestamp.as_deref()) else { continue };
                let cached = last.cached_input_tokens.min(last.input_tokens);
                let write = last.cache_write_input_tokens.min(last.input_tokens - cached);
                let stamp = l.timestamp.unwrap_or_default();
                out.push(Rec {
                    t,
                    model: model.clone().unwrap_or_else(|| "unknown".into()),
                    session: session.clone().unwrap_or_else(|| file_session.clone()),
                    alt_session: root.clone(),
                    input: last.input_tokens - cached - write,
                    output: last.output_tokens,
                    cache_read: cached,
                    cache_write: write,
                    official: provider.as_deref().unwrap_or("openai") == "openai",
                    key: key_of(&[&stamp, &total.total_tokens.to_string(), &last.total_tokens.to_string()]),
                    calls: 1,
                });
            }
            _ => {}
        }
    }
    let mut titles = Titles::new();
    if let Some(t) = title {
        // A subagent thread's prompt is its task, not the conversation's.
        let (sid, rank) = if !root.is_empty() { (root, T_SUB) } else { (session.unwrap_or(file_session), T_PROMPT) };
        if !sid.is_empty() {
            titles.insert(sid, (rank, t));
        }
    }
    (out, titles)
}

#[cfg(test)]
fn codex_lines(lines: impl Iterator<Item = String>, file_session: String) -> Vec<Rec> {
    codex_lines_titled(lines, file_session).0
}

// ---------------------------------------------------------------- Claude Code

#[derive(Deserialize)]
struct ClLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    /// A subagent's line (in its own file, or in the parent's in older releases).
    #[serde(rename = "isSidechain", default)]
    is_sidechain: bool,
    #[serde(rename = "customTitle")]
    custom_title: Option<String>,
    #[serde(rename = "aiTitle")]
    ai_title: Option<String>,
    summary: Option<String>,
    message: Option<ClMsg>,
}

#[derive(Deserialize)]
struct ClMsg {
    id: Option<String>,
    model: Option<String>,
    usage: Option<ClUsage>,
    content: Option<serde_json::Value>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ClUsage {
    input_tokens: u64,
    output_tokens: u64,
    cache_creation_input_tokens: u64,
    cache_read_input_tokens: u64,
}

/// Claude Code writes one line per content block of a reply, each carrying the reply's
/// usage: lines with the same message and request id are one call (the largest counts win).
/// Title priority per session: custom-title > ai-title > summary > first real user prompt.
fn claude_lines_titled(lines: impl Iterator<Item = String>, file_session: &str) -> ParseOut {
    let mut out: Vec<Rec> = vec![];
    let mut at: HashMap<u64, usize> = HashMap::new();
    let mut picked = Titles::new();
    let mut note = |sid: &str, rank: u8, title: String| {
        if !sid.is_empty() {
            note_title(&mut picked, sid.to_string(), rank, title);
        }
    };
    // Sessions that already have a title from a prompt: their later user lines (tool results
    // too, often large) are not parsed.
    let mut prompted: std::collections::HashSet<String> = Default::default();
    for line in lines {
        let is_usage = line.contains("\"usage\"") && line.contains("\"assistant\"");
        let is_title = line.contains("\"custom-title\"") || line.contains("\"ai-title\"") || line.contains("\"summary\"");
        let is_user = !is_usage
            && !is_title
            && (line.contains("\"type\":\"user\"") || line.contains("\"type\": \"user\""))
            && !json_str_field(&line, "sessionId").or(Some(file_session)).is_some_and(|sid| prompted.contains(sid));
        if !is_usage && !is_title && !is_user {
            continue;
        }
        let Ok(l) = serde_json::from_str::<ClLine>(&line) else { continue };
        let sid = l.session_id.as_deref().unwrap_or(file_session);
        match l.kind.as_deref() {
            Some("custom-title") => {
                if let Some(t) = l.custom_title.as_deref().and_then(clean_title) {
                    note(sid, T_CUSTOM, t);
                }
                continue;
            }
            Some("ai-title") => {
                if let Some(t) = l.ai_title.as_deref().and_then(clean_title) {
                    note(sid, T_TITLE, t);
                }
                continue;
            }
            Some("summary") => {
                if let Some(t) = l.summary.as_deref().and_then(clean_title) {
                    note(sid, T_SUMMARY, t);
                }
                continue;
            }
            Some("user") => {
                if let Some(t) = l.message.and_then(|m| m.content).and_then(|c| content_text(&c)) {
                    note(sid, if l.is_sidechain { T_SUB } else { T_PROMPT }, t);
                    if !l.is_sidechain {
                        prompted.insert(sid.to_string());
                    }
                }
                continue;
            }
            Some("assistant") => {}
            _ => continue,
        }
        let Some(m) = l.message else { continue };
        let Some(u) = m.usage else { continue };
        let model = m.model.unwrap_or_default();
        if model.is_empty() || model == "<synthetic>" {
            continue;
        }
        if u.input_tokens + u.output_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens == 0 {
            continue;
        }
        let Some(t) = ts(l.timestamp.as_deref()) else { continue };
        let key = match (&m.id, &l.request_id) {
            (Some(id), req) => key_of(&[id, req.as_deref().unwrap_or("")]),
            (None, _) => 0,
        };
        let rec = Rec {
            t,
            official: model.starts_with("claude-"),
            model,
            session: sid.to_string(),
            alt_session: String::new(),
            input: u.input_tokens,
            output: u.output_tokens,
            cache_read: u.cache_read_input_tokens,
            cache_write: u.cache_creation_input_tokens,
            key,
            calls: 1,
        };
        if key != 0 {
            if let Some(&i) = at.get(&key) {
                let r = &mut out[i];
                r.input = r.input.max(rec.input);
                r.output = r.output.max(rec.output);
                r.cache_read = r.cache_read.max(rec.cache_read);
                r.cache_write = r.cache_write.max(rec.cache_write);
                continue;
            }
            at.insert(key, out.len());
        }
        out.push(rec);
    }
    (out, picked)
}

/// The value of a top-level `"key":"value"` string in a JSON line, found without parsing it
/// (None when absent or escaped).
fn json_str_field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let pat = format!("\"{key}\":\"");
    let start = line.find(&pat)? + pat.len();
    let rest = &line[start..];
    let end = rest.find('"')?;
    let v = &rest[..end];
    (!v.contains('\\')).then_some(v)
}

#[cfg(test)]
fn claude_lines(lines: impl Iterator<Item = String>, file_session: &str) -> Vec<Rec> {
    claude_lines_titled(lines, file_session).0
}

// ---------------------------------------------------------------- Gemini CLI

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GmChat {
    session_id: Option<String>,
    #[serde(default)]
    messages: Vec<GmMsg>,
}

#[derive(Deserialize)]
struct GmMsg {
    id: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    model: Option<String>,
    content: Option<serde_json::Value>,
    tokens: Option<GmTokens>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct GmTokens {
    input: u64,
    output: u64,
    cached: u64,
    thoughts: u64,
    tool: u64,
}

/// Gemini CLI keeps a chat per file; `input` includes the cached tokens.
fn gemini_chat_titled(text: &str) -> ParseOut {
    let Ok(c) = serde_json::from_str::<GmChat>(text) else { return (vec![], HashMap::new()) };
    let session = c.session_id.unwrap_or_default();
    let mut title: Option<String> = None;
    let mut recs = vec![];
    for m in c.messages {
        if title.is_none() && m.kind.as_deref() == Some("user") {
            title = m.content.as_ref().and_then(content_text);
            continue;
        }
        if m.kind.as_deref() != Some("gemini") {
            continue;
        }
        let (Some(tk), Some(t)) = (m.tokens, ts(m.timestamp.as_deref())) else { continue };
        let model = m.model.unwrap_or_else(|| "unknown".into());
        let cached = tk.cached.min(tk.input);
        let rec = Rec {
            t,
            official: model.starts_with("gemini-"),
            model,
            session: session.clone(),
            alt_session: String::new(),
            input: tk.input - cached + tk.tool,
            output: tk.output + tk.thoughts,
            cache_read: cached,
            cache_write: 0,
            key: m.id.as_deref().map_or(0, |id| key_of(&[&session, id])),
            calls: 1,
        };
        if rec.tokens() > 0 {
            recs.push(rec);
        }
    }
    let mut titles = Titles::new();
    if let Some(t) = title.filter(|_| !session.is_empty()) {
        titles.insert(session, (T_PROMPT, t));
    }
    (recs, titles)
}

#[cfg(test)]
fn gemini_chat(text: &str) -> Vec<Rec> {
    gemini_chat_titled(text).0
}

// ---------------------------------------------------------------- OpenCode

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OcMsg {
    role: Option<String>,
    #[serde(rename = "modelID")]
    model_id: Option<String>,
    #[serde(rename = "providerID")]
    provider_id: Option<String>,
    time: Option<OcTime>,
    tokens: Option<OcTokens>,
}

#[derive(Deserialize)]
struct OcTime {
    created: Option<i64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OcTokens {
    input: u64,
    output: u64,
    reasoning: u64,
    cache: OcCache,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OcCache {
    read: u64,
    write: u64,
}

/// Providers that are the model vendor's own service (subscription or its API).
const OFFICIAL: &[&str] = &[
    "anthropic", "openai", "google", "gemini", "github-copilot", "deepseek", "zhipuai", "zai", "zhipu", "bigmodel", "moonshot",
    "moonshotai", "kimi", "xai", "mistral", "dashscope", "qwen", "alibaba", "minimax", "xiaomi", "mimo", "openai-codex",
];

fn is_official(provider: &str) -> bool {
    let p = provider.trim().to_ascii_lowercase();
    OFFICIAL.contains(&p.as_str())
}

/// One assistant message of OpenCode (its `message.data` JSON); `input` excludes the cache.
fn opencode_msg(id: &str, session: &str, data: &str) -> Option<Rec> {
    let m: OcMsg = serde_json::from_str(data).ok()?;
    if m.role.as_deref() != Some("assistant") {
        return None;
    }
    let tk = m.tokens?;
    let t = m.time?.created? / 1000;
    let rec = Rec {
        t,
        model: m.model_id.unwrap_or_else(|| "unknown".into()),
        session: session.to_string(),
        alt_session: String::new(),
        input: tk.input,
        output: tk.output + tk.reasoning,
        cache_read: tk.cache.read,
        cache_write: tk.cache.write,
        official: m.provider_id.as_deref().is_some_and(is_official),
        key: key_of(&["opencode", id]),
            calls: 1,
    };
    (rec.tokens() > 0).then_some(rec)
}

/// Whether SQLite can't lock `p`: it is on the WSL file share (the WSL environment, or a
/// folder picked there by hand).
fn on_wsl_share(p: &Path) -> bool {
    let s = p.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    s.starts_with(r"\\wsl.localhost\") || s.starts_with(r"\\wsl$\")
}

fn open_db(p: &Path) -> anyhow::Result<rusqlite::Connection> {
    use rusqlite::{Connection, OpenFlags};
    // Over the WSL share every open fails with "database is locked": read a copy instead.
    if crate::env::is_wsl() || on_wsl_share(p) {
        return crate::sessions::open_snapshot(p);
    }
    let c = Connection::open_with_flags(p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.busy_timeout(std::time::Duration::from_secs(2))?;
    Ok(c)
}

/// Softly queries `(id, title)` pairs from a SQLite table without failing if missing.
fn query_titles(c: &rusqlite::Connection, sql: &str) -> HashMap<String, String> {
    let mut titles = HashMap::new();
    let Ok(mut st) = c.prepare(sql) else { return titles };
    let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) else { return titles };
    for (id, raw) in rows.flatten() {
        if let Some(t) = clean_title(&raw).filter(|_| !id.is_empty()) {
            titles.insert(id, t);
        }
    }
    titles
}

fn ranked(titles: HashMap<String, String>, rank: u8) -> Titles {
    titles.into_iter().map(|(k, v)| (k, (rank, v))).collect()
}

fn opencode_db(p: &Path) -> anyhow::Result<ParseOut> {
    let c = open_db(p)?;
    let mut st = c.prepare("SELECT id, session_id, data FROM message WHERE data LIKE '%\"tokens\"%' ORDER BY time_created")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    let recs = rows.filter_map(Result::ok).filter_map(|(id, s, d)| opencode_msg(&id, &s, &d)).collect();
    let titles = ranked(query_titles(&c, "SELECT id, coalesce(title, '') FROM session WHERE title IS NOT NULL AND title != ''"), T_TITLE);
    Ok((recs, titles))
}

// ---------------------------------------------------------------- ZCode

/// One row of ZCode's `model_usage` (one model call): input includes the cache, output
/// includes reasoning (`provider_total_tokens` = input + output).
#[allow(clippy::too_many_arguments)]
fn zcode_row(id: &str, session: &str, provider: &str, model: &str, at_ms: i64, input: i64, output: i64, cache_read: i64, cache_write: i64) -> Option<Rec> {
    let u = |x: i64| x.max(0) as u64;
    let (input, cache_read) = (u(input), u(cache_read));
    let cache_read = cache_read.min(input);
    let cache_write = u(cache_write).min(input - cache_read);
    let rec = Rec {
        t: at_ms / 1000,
        model: model.to_string(),
        session: session.to_string(),
        alt_session: String::new(),
        input: input - cache_read - cache_write,
        output: u(output),
        cache_read,
        cache_write,
        official: is_official(provider),
        key: key_of(&["zcode", id]),
        calls: 1,
    };
    (rec.tokens() > 0).then_some(rec)
}

fn zcode_db(p: &Path) -> anyhow::Result<ParseOut> {
    let c = open_db(p)?;
    let mut st = c.prepare(
        "SELECT id, session_id, provider_id, model_id, COALESCE(completed_at, started_at), input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens \
         FROM model_usage ORDER BY started_at",
    )?;
    let rows = st.query_map([], |r| {
        Ok(zcode_row(&r.get::<_, String>(0)?, &r.get::<_, String>(1)?, &r.get::<_, String>(2)?, &r.get::<_, String>(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?))
    })?;
    let recs = rows.filter_map(Result::ok).flatten().collect();
    let titles = ranked(query_titles(&c, "SELECT id, coalesce(title, '') FROM sessions WHERE title IS NOT NULL AND title != ''"), T_TITLE);
    Ok((recs, titles))
}

// ---------------------------------------------------------------- Hermes

/// Hermes keeps totals per session, model and billing route (`session_model_usage`), not
/// per call: each row is one record at the time it was last used. Input excludes the cache.
#[allow(clippy::too_many_arguments)]
fn hermes_row(session: &str, model: &str, provider: &str, task: &str, last_seen: f64, calls: i64, input: i64, output: i64, cache_read: i64, cache_write: i64) -> Option<Rec> {
    let u = |x: i64| x.max(0) as u64;
    let rec = Rec {
        t: last_seen as i64,
        model: model.to_string(),
        session: session.to_string(),
        alt_session: String::new(),
        input: u(input),
        output: u(output),
        cache_read: u(cache_read),
        cache_write: u(cache_write),
        official: is_official(provider),
        key: key_of(&["hermes", session, model, provider, task]),
        calls: u(calls).max(1),
    };
    (rec.tokens() > 0 && last_seen > 0.0).then_some(rec)
}

fn hermes_db(p: &Path) -> anyhow::Result<ParseOut> {
    let c = open_db(p)?;
    let mut st = c.prepare(
        "SELECT u.session_id, u.model, u.billing_provider, u.task, COALESCE(u.last_seen, u.first_seen, s.started_at, 0), u.api_call_count, \
         u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens \
         FROM session_model_usage u LEFT JOIN sessions s ON s.id = u.session_id ORDER BY 5",
    )?;
    let rows = st.query_map([], |r| {
        Ok(hermes_row(&r.get::<_, String>(0)?, &r.get::<_, String>(1)?, &r.get::<_, String>(2)?, &r.get::<_, String>(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?))
    })?;
    let recs = rows.filter_map(Result::ok).flatten().collect();
    let titles = ranked(query_titles(&c, "SELECT id, coalesce(title, '') FROM sessions WHERE title IS NOT NULL AND title != ''"), T_TITLE);
    Ok((recs, titles))
}

// ---------------------------------------------------------------- Antigravity

/// A protobuf field: wire types 0 (varint) and 2 (length-delimited). Fixed-width values
/// are skipped.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Pb<'a> {
    Int(u64),
    Bytes(&'a [u8]),
}

fn pb_varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*i)?;
        *i += 1;
        v |= u64::from(x & 0x7f) << shift;
        if x < 0x80 {
            return Some(v);
        }
    }
    None
}

/// The fields of a protobuf message in order, or None when `b` isn't one.
fn pb_fields(b: &[u8]) -> Option<Vec<(u64, Pb<'_>)>> {
    let mut i = 0;
    let mut out = vec![];
    while i < b.len() {
        let key = pb_varint(b, &mut i)?;
        match key & 7 {
            0 => out.push((key >> 3, Pb::Int(pb_varint(b, &mut i)?))),
            1 => i = i.checked_add(8)?,
            5 => i = i.checked_add(4)?,
            2 => {
                let n = usize::try_from(pb_varint(b, &mut i)?).ok()?;
                let end = i.checked_add(n)?;
                out.push((key >> 3, Pb::Bytes(b.get(i..end)?)));
                i = end;
            }
            _ => return None,
        }
    }
    (i == b.len()).then_some(out)
}

fn pb_int(f: &[(u64, Pb)], n: u64) -> Option<u64> {
    f.iter().find_map(|(k, v)| match v {
        Pb::Int(x) if *k == n => Some(*x),
        _ => None,
    })
}

fn pb_bytes<'a>(f: &[(u64, Pb<'a>)], n: u64) -> Option<&'a [u8]> {
    f.iter().find_map(|(k, v)| match v {
        Pb::Bytes(x) if *k == n => Some(*x),
        _ => None,
    })
}

/// One model call from a step's `metadata`, with its model as Antigravity's enum number.
/// Field 1 is when the step was created (a Timestamp), field 9 the call's usage: 1 model,
/// 2 input without the cache, 3 output (thinking included), 4 cache writes, 5 cache reads,
/// 7 the response id. Antigravity signs in with a Google account only, so every call is
/// the vendor's own service.
fn antigravity_step(session: &str, idx: i64, meta: &[u8]) -> Option<(u64, Rec)> {
    let f = pb_fields(meta)?;
    let usage = pb_fields(pb_bytes(&f, 9)?)?;
    let t = pb_int(&pb_fields(pb_bytes(&f, 1)?)?, 1)?;
    let n = |k| pb_int(&usage, k).unwrap_or(0);
    let id = pb_bytes(&usage, 7).and_then(|b| std::str::from_utf8(b).ok()).filter(|s| !s.is_empty()).map_or_else(|| format!("step-{idx}"), str::to_string);
    let rec = Rec {
        t: i64::try_from(t).ok()?,
        model: String::new(),
        session: session.to_string(),
        alt_session: String::new(),
        input: n(2),
        output: n(3),
        cache_read: n(5),
        cache_write: n(4),
        official: true,
        key: key_of(&["antigravity", session, &id]),
        calls: 1,
    };
    (rec.tokens() > 0 && rec.t > 0).then_some((n(1), rec))
}

/// The model of one generation in `gen_metadata`: field 1 holds the generation, with the
/// model's enum number in 3 and its id in 19.
fn antigravity_gen_model(data: &[u8]) -> Option<(u64, String)> {
    let g = pb_fields(pb_bytes(&pb_fields(data)?, 1)?)?;
    let name = std::str::from_utf8(pb_bytes(&g, 19)?).ok()?.trim();
    (!name.is_empty()).then(|| (pb_int(&g, 3).unwrap_or(0), name.to_string()))
}

/// The model without Antigravity's tier and experiment tags (`gemini-4-hydrogen-tiered-high`
/// → `gemini-4-hydrogen`, `claude-opus-5-5-medium` → `claude-opus-5-5`), as price lists name it.
fn antigravity_model(raw: &str) -> String {
    const TAGS: &[&str] = &["control", "tiered", "minimal", "low", "medium", "high", "xhigh", "max"];
    let mut m = raw.trim().to_ascii_lowercase();
    while let Some((head, tail)) = m.rsplit_once('-') {
        if !TAGS.contains(&tail) || !head.contains('-') {
            break;
        }
        m.truncate(head.len());
    }
    m
}

/// The user's text in a user-input step's `step_payload` (field 19, its text in 2).
fn antigravity_prompt(payload: &[u8]) -> Option<String> {
    let input = pb_fields(pb_bytes(&pb_fields(payload)?, 19)?)?;
    clean_title(std::str::from_utf8(pb_bytes(&input, 2)?).ok()?)
}

/// Step type of the user's input.
const AG_USER_INPUT: i64 = 14;

/// One conversation's database (`conversations/<id>.db`).
fn antigravity_db(p: &Path) -> anyhow::Result<ParseOut> {
    let session = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let c = open_db(p)?;
    let mut calls: Vec<(u64, Rec)> = vec![];
    {
        let mut st = c.prepare("SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            if let Some(call) = antigravity_step(&session, r.get(0)?, r.get_ref(1)?.as_blob()?) {
                calls.push(call);
            }
        }
    }
    if calls.is_empty() {
        return Ok((vec![], Titles::new()));
    }
    let mut models: HashMap<u64, String> = HashMap::new();
    {
        // One generation per model is enough; the largest rows carry whole prompts, so the
        // smallest go first.
        let mut st = c.prepare("SELECT data FROM gen_metadata WHERE data IS NOT NULL ORDER BY length(data)")?;
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            if let Some((m, name)) = antigravity_gen_model(r.get_ref(0)?.as_blob()?) {
                models.entry(m).or_insert(name);
            }
            if calls.iter().all(|(m, _)| models.contains_key(m)) {
                break;
            }
        }
    }
    let recs = calls
        .into_iter()
        .map(|(m, mut rec)| {
            rec.model = models.get(&m).map_or_else(|| "unknown".into(), |n| antigravity_model(n));
            rec
        })
        .collect();
    // The title Antigravity generates comes from `antigravity_summaries` at each scan.
    let payload: Option<Vec<u8>> =
        c.query_row("SELECT step_payload FROM steps WHERE step_type = ?1 AND step_payload IS NOT NULL ORDER BY idx LIMIT 1", [AG_USER_INPUT], |r| r.get(0)).ok();
    let mut titles = Titles::new();
    if let Some(t) = payload.as_deref().and_then(antigravity_prompt) {
        titles.insert(session, (T_PROMPT, t));
    }
    Ok((recs, titles))
}

/// The titles Antigravity generates for its conversations (`conversation_summaries.db`, next
/// to the `conversations` folder). It writes them after a turn ends, so they are read at each
/// scan rather than cached with the conversation's file.
fn antigravity_summaries(db: &Path) -> HashMap<String, String> {
    let Ok(c) = open_db(db) else { return HashMap::new() };
    query_titles(&c, "SELECT conversation_id, title FROM conversation_summaries WHERE title != ''")
}

/// The titles read from a database, with the database's and its WAL's stats when read.
type TitleDb = (Vec<Option<Stat>>, HashMap<String, String>);

/// Titles an agent keeps in a database of its own, by database.
static TITLE_DBS: Mutex<Option<HashMap<PathBuf, TitleDb>>> = Mutex::new(None);

/// `load`'s titles from `db`, read again only when the database or its WAL changes.
fn db_titles(db: &Path, load: impl FnOnce(&Path) -> HashMap<String, String>) -> HashMap<String, String> {
    let stat = vec![file_stat(db), file_stat(&wal_of(db))];
    if stat[0].is_none() {
        return HashMap::new();
    }
    if let Some((s, t)) = crate::util::lock(&TITLE_DBS).as_ref().and_then(|m| m.get(db)) {
        if *s == stat {
            return t.clone();
        }
    }
    let titles = load(db);
    crate::util::lock(&TITLE_DBS).get_or_insert_with(HashMap::new).insert(db.to_path_buf(), (stat, titles.clone()));
    titles
}

// ---------------------------------------------------------------- scanning

static SCAN: Mutex<()> = Mutex::new(());

/// The last scan, for the environment it read.
struct Last {
    at: std::time::Instant,
    env: String,
    scan: Arc<Scanned>,
}

static LAST: Mutex<Option<Last>> = Mutex::new(None);

/// The last scan of the current environment if it is at most `max_age` old, else a new one.
/// Switching the page's range or filters reuses it instead of reading every log again.
pub fn scan_cached(max_age: std::time::Duration) -> Arc<Scanned> {
    let recent = |since: Option<std::time::Instant>| {
        let env = crate::env::id();
        crate::util::lock(&LAST).as_ref().filter(|l| l.env == env && l.at.elapsed() <= max_age && since.is_none_or(|s| l.at >= s)).map(|l| l.scan.clone())
    };
    if let Some(s) = recent(None) {
        return s;
    }
    let asked = std::time::Instant::now();
    let _one = crate::util::lock(&SCAN);
    // Another caller may have scanned while this one waited: that scan is new enough.
    recent(Some(asked)).unwrap_or_else(scan_locked)
}

/// Reads every agent's logs, parsing only files that changed since the last scan.
pub fn scan_all() -> Arc<Scanned> {
    let _one = crate::util::lock(&SCAN);
    scan_locked()
}

fn scan_locked() -> Arc<Scanned> {
    let env = crate::env::id();
    let mut guard = crate::util::lock(&CACHE);
    let cache = guard.get_or_insert_with(load_cache);
    let mut out = Scanned { agents: vec![], titles: HashMap::new(), sources: vec![], errors: vec![], at: chrono::Local::now().timestamp() };
    let mut seen: std::collections::HashSet<String> = Default::default();
    let mut scope: Vec<String> = vec![];
    let mut changed = false;
    let mut titles: HashMap<(String, String), (u8, String)> = HashMap::new();
    for found in discover(&[Kind::Codex, Kind::Claude, Kind::Gemini, Kind::OpenCode, Kind::ZCode, Kind::Hermes, Kind::Antigravity]) {
        let Found { kind, display: root, files: list, scope: s } = found;
        scope.extend(s);
        let mut todo: Vec<Job> = vec![];
        for (p, st) in &list {
            let k = p.to_string_lossy().to_string();
            seen.insert(k.clone());
            if cache.files.get(&k).is_none_or(|c| (c.len, c.mtime) != *st) {
                todo.push((k, p.clone(), *st));
            }
        }
        changed |= !todo.is_empty();
        for (k, res, (len, mtime)) in parse_many(kind, todo) {
            match res {
                Ok((recs, titles)) => {
                    cache.files.insert(k, Cached { len, mtime, recs, titles });
                }
                Err(e) => {
                    if out.errors.len() < MAX_ERRORS {
                        out.errors.push(tr!("Can't read {k}: {e:#}", "读取 {k} 失败：{e:#}"));
                    }
                }
            }
        }
        if list.is_empty() {
            continue;
        }
        let agent_id = kind.agent();
        let mut recs: Vec<Rec> = vec![];
        for (p, _) in &list {
            if let Some(c) = cache.files.get(&*p.to_string_lossy()) {
                recs.extend(c.recs.iter().cloned());
                for (sid, (rank, title)) in &c.titles {
                    note_title(&mut titles, (agent_id.to_string(), sid.clone()), *rank, title.clone());
                }
            }
        }
        let own: Vec<HashMap<String, String>> = match kind {
            Kind::Codex => vec![db_titles(&crate::sessions::state_path(), |_| crate::sessions::codex_titles())],
            Kind::Antigravity => antigravity::conversation_dirs().iter().filter_map(|d| d.parent()).map(|d| db_titles(&d.join("conversation_summaries.db"), antigravity_summaries)).collect(),
            _ => vec![],
        };
        for (sid, title) in own.into_iter().flatten() {
            note_title(&mut titles, (agent_id.to_string(), sid), T_TITLE, title);
        }
        out.sources.push(SourceInfo { agent: agent_id.into(), files: list.len(), path: root.display().to_string() });
        out.agents.push((agent_id.into(), recs));
    }
    out.titles = titles.into_iter().map(|(k, (_, t))| (k, t)).collect();
    let before = cache.files.len();
    // Forget only files gone from the folders just read: the other environment's (Windows or
    // a WSL distro) stay cached for when it is picked again.
    cache.files.retain(|k, _| seen.contains(k) || !in_scope(k, &scope));
    // Agents append to their logs all the time: write the (multi-MB) cache at most once a minute
    // for that; a removed file or the first scan saves at once.
    let due = LAST_SAVE.lock().map(|t| t.is_none_or(|t| t.elapsed() >= std::time::Duration::from_secs(60))).unwrap_or(true);
    if (changed && due) || cache.files.len() != before {
        *crate::util::lock(&LAST_SAVE) = Some(std::time::Instant::now());
        save_cache(cache);
    }
    let scan = Arc::new(out);
    *crate::util::lock(&LAST) = Some(Last { at: std::time::Instant::now(), env, scan: scan.clone() });
    scan
}

/// Whether a cache key is a file of one of `scope`'s folders (ending in a separator) or files.
fn in_scope(key: &str, scope: &[String]) -> bool {
    let k = key.to_lowercase();
    scope.iter().any(|s| {
        let s = s.to_lowercase();
        if s.ends_with(['\\', '/']) { k.starts_with(&s) } else { k == s }
    })
}

/// A file to parse: cache key, path, (size, mtime).
type Job = (String, PathBuf, (u64, u64));
type Parsed = (String, anyhow::Result<ParseOut>, (u64, u64));

/// Parses files on a few threads (the first scan can be gigabytes of logs).
fn parse_many(kind: Kind, todo: Vec<Job>) -> Vec<Parsed> {
    let n = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 8).min(todo.len().max(1));
    let chunks: Vec<Vec<Job>> = {
        let mut c: Vec<Vec<_>> = (0..n).map(|_| vec![]).collect();
        for (i, t) in todo.into_iter().enumerate() {
            c[i % n].push(t);
        }
        c
    };
    std::thread::scope(|s| {
        let hs: Vec<_> = chunks.into_iter().map(|chunk| s.spawn(move || chunk.into_iter().map(|(k, p, st)| (k, parse(kind, &p), st)).collect::<Vec<_>>())).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn it(s: &[&str]) -> impl Iterator<Item = String> {
        s.iter().map(|x| x.to_string()).collect::<Vec<_>>().into_iter()
    }

    const META: &str = r#"{"timestamp":"2026-11-10T14:06:01.305Z","type":"session_meta","payload":{"id":"01a1c5c7-861e-78b0-bd26-5a127b4adfa0","model_provider":"openai","base_instructions":{"text":"..."}}}"#;
    const TURN: &str = r#"{"timestamp":"2026-11-10T14:06:02Z","type":"turn_context","payload":{"model":"gpt-5.1-codex","cwd":"x"}}"#;

    fn tc(stamp: &str, total: (u64, u64, u64), last: (u64, u64, u64)) -> String {
        let u = |(i, c, o): (u64, u64, u64)| format!(r#"{{"input_tokens":{i},"cached_input_tokens":{c},"output_tokens":{o},"reasoning_output_tokens":0,"total_tokens":{}}}"#, i + o);
        format!(r#"{{"timestamp":"{stamp}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{},"last_token_usage":{},"model_context_window":258400}},"rate_limits":{{}}}}}}"#, u(total), u(last))
    }

    #[test]
    fn codex_counts_each_call_once() {
        let a = tc("2026-11-10T14:06:08Z", (100, 60, 10), (100, 60, 10));
        let again = tc("2026-11-10T14:06:09Z", (100, 60, 10), (100, 60, 10));
        let b = tc("2026-11-10T14:06:20Z", (250, 160, 30), (150, 100, 20));
        let null_info = r#"{"timestamp":"2026-11-10T14:06:21Z","type":"event_msg","payload":{"type":"token_count","info":null}}"#;
        let r = codex_lines(it(&[META, TURN, &a, &again, null_info, &b]), "f".into());
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].input, r[0].cache_read, r[0].output), (40, 60, 10));
        assert_eq!((r[1].input, r[1].cache_read, r[1].output), (50, 100, 20));
        assert_eq!(r[0].model, "gpt-5.1-codex");
        assert_eq!(r[0].session, "01a1c5c7-861e-78b0-bd26-5a127b4adfa0");
        assert!(r[0].official);
        assert_ne!(r[0].key, r[1].key);
    }

    #[test]
    fn codex_without_last_usage_uses_the_difference_and_third_party_provider() {
        let meta = META.replace("\"openai\"", "\"agentplus\"");
        let a = tc("2026-11-10T14:06:08Z", (100, 0, 10), (100, 0, 10));
        let b = r#"{"timestamp":"2026-11-10T14:06:30Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":300,"cached_input_tokens":50,"output_tokens":40,"total_tokens":340}}}}"#;
        let r = codex_lines(it(&[&meta, &a, b]), "f".into());
        assert_eq!((r[1].input, r[1].cache_read, r[1].output), (150, 50, 30));
        assert!(!r[1].official);
        assert_eq!(r[1].model, "unknown");
    }

    #[test]
    fn codex_fork_copies_share_keys() {
        let call = tc("2026-11-10T14:06:08Z", (100, 0, 10), (100, 0, 10));
        let parent = codex_lines(it(&[META, &call]), "p".into());
        let fork_meta = META.replace("01a1c5c7-861e-78b0-bd26-5a127b4adfa0", "aaaaaaaa-0000-0000-0000-000000000000");
        let fork = codex_lines(it(&[&fork_meta, META, &call]), "c".into());
        assert_eq!(parent[0].key, fork[0].key);
        assert_eq!(fork[0].session, "aaaaaaaa-0000-0000-0000-000000000000", "first meta wins");
    }

    #[test]
    fn codex_keeps_the_root_session_and_counts_the_call_after_a_reset() {
        let meta = META.replace(r#""id":"01a1c5c7-861e-78b0-bd26-5a127b4adfa0""#, r#""id":"thread-2","session_id":"root-1""#);
        let a = tc("2026-11-10T14:06:08Z", (500, 0, 50), (500, 0, 50));
        let reset = tc("2026-11-10T14:07:00Z", (100, 0, 10), (100, 0, 10));
        let r = codex_lines(it(&[&meta, &a, &reset]), "f".into());
        assert_eq!(r.len(), 2, "the call after the reset counts");
        assert_eq!((r[1].input, r[1].output), (100, 10));
        assert_eq!((r[0].session.as_str(), r[0].alt_session.as_str()), ("thread-2", "root-1"));
        let plain = codex_lines(it(&[META, &a]), "f".into());
        assert!(plain[0].alt_session.is_empty());
    }

    #[test]
    fn codex_session_from_file_name() {
        assert_eq!(codex_file_session("rollout-2026-11-10T22-06-01-01a1c5c7-861e-78b0-bd26-5a127b4adfa0_01a1c5c7-b258-79d1-aa13-8b9e4751afaa"), "01a1c5c7-861e-78b0-bd26-5a127b4adfa0");
    }

    fn cl(id: &str, req: &str, model: &str, out: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"2026-11-11T01:00:00Z","sessionId":"s1","requestId":"{req}","message":{{"model":"{model}","id":"{id}","role":"assistant","content":[{{"type":"text","text":"usage"}}],"usage":{{"input_tokens":2,"cache_creation_input_tokens":300,"cache_read_input_tokens":4000,"output_tokens":{out}}}}}}}"#
        )
    }

    #[test]
    fn claude_merges_content_block_lines() {
        let user = r#"{"type":"user","message":{"role":"user","content":"what is \"usage\" of assistant"},"timestamp":"2026-11-11T01:00:00Z"}"#;
        let synthetic = cl("m0", "r0", "<synthetic>", 0);
        let lines = [user.to_string(), cl("m1", "r1", "claude-opus-5-5", 5), cl("m1", "r1", "claude-opus-5-5", 458), cl("m2", "r2", "glm-5", 9), synthetic];
        let r = claude_lines(lines.into_iter(), "file");
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].input, r[0].cache_write, r[0].cache_read, r[0].output), (2, 300, 4000, 458));
        assert!(r[0].official && !r[1].official);
        assert_eq!(r[0].session, "s1");
    }

    #[test]
    fn gemini_chat_tokens() {
        let text = r#"{"sessionId":"g1","messages":[
            {"id":"u","timestamp":"2026-05-22T12:12:06Z","type":"user","content":[]},
            {"id":"a","timestamp":"2026-05-22T12:12:09Z","type":"gemini","model":"gemini-2.5-pro","tokens":{"input":1000,"output":50,"cached":800,"thoughts":20,"tool":5,"total":1075}},
            {"id":"b","timestamp":"2026-05-22T12:12:10Z","type":"gemini","content":"no tokens"}]}"#;
        let r = gemini_chat(text);
        assert_eq!(r.len(), 1);
        assert_eq!((r[0].input, r[0].cache_read, r[0].output, r[0].session.as_str()), (205, 800, 70, "g1"));
        assert!(r[0].official);
        assert!(gemini_chat("not json").is_empty());
    }

    #[test]
    fn opencode_assistant_messages() {
        let d = r#"{"role":"assistant","cost":0,"tokens":{"total":76432,"input":891,"output":483,"reasoning":370,"cache":{"write":0,"read":74688}},"modelID":"mimo-v2.6-flash-free","providerID":"opencode","time":{"created":1792178912239}}"#;
        let r = opencode_msg("msg_1", "ses_1", d).unwrap();
        assert_eq!((r.t, r.input, r.output, r.cache_read), (1792178912, 891, 853, 74688));
        assert!(!r.official);
        let a = d.replace("\"opencode\"", "\"anthropic\"");
        assert!(opencode_msg("msg_1", "ses_1", &a).unwrap().official);
        assert!(opencode_msg("m", "s", r#"{"role":"user","time":{"created":1}}"#).is_none());
    }

    #[test]
    fn wsl_share_paths_are_read_from_a_copy() {
        assert!(on_wsl_share(Path::new(r"\\wsl.localhost\Ubuntu\home\me\.zcode\cli\db\db.sqlite")));
        assert!(on_wsl_share(Path::new(r"\\WSL$\Ubuntu\home\me\x.db")));
        assert!(on_wsl_share(Path::new("//wsl.localhost/Ubuntu/home/me/x.db")));
        assert!(!on_wsl_share(Path::new(r"C:\Users\me\.zcode\cli\db\db.sqlite")));
        assert!(!on_wsl_share(Path::new(r"\\nas\share\x.db")));
    }

    /// A database opened through a snapshot reads the same rows, the WAL's included.
    #[test]
    fn snapshot_reads_what_the_database_holds() {
        let h = crate::util::TestHome::new("usage-snapshot");
        let db = h.0.join("db.sqlite");
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);").unwrap();
        c.execute(
            "INSERT INTO message VALUES ('m1', 's1', 1, ?1)",
            [r#"{"role":"assistant","modelID":"glm-5","providerID":"x","time":{"created":5000},"tokens":{"input":7,"output":3,"reasoning":0,"cache":{"read":0,"write":0}}}"#],
        )
        .unwrap();
        // The writer is still open (the row may sit in the WAL) while the snapshot is taken.
        let snap = crate::sessions::open_snapshot(&db).unwrap();
        let (id, s, d): (String, String, String) = snap.query_row("SELECT id, session_id, data FROM message", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let rec = opencode_msg(&id, &s, &d).unwrap();
        assert_eq!((rec.input, rec.output, rec.t), (7, 3, 5));
    }

    #[test]
    fn zcode_rows_split_the_cache_out_of_input() {
        let r = zcode_row("u1", "session_1", "deepseek", "deepseek-flash", 1_793_793_013_800, 67757, 337, 67584, 0).unwrap();
        assert_eq!((r.t, r.input, r.cache_read, r.output, r.calls), (1_793_793_013, 173, 67584, 337, 1));
        assert!(r.official);
        assert!(!zcode_row("u2", "s", "my-relay", "glm-5", 1000, 10, 1, 0, 0).unwrap().official);
        assert!(zcode_row("u3", "s", "x", "m", 1000, 0, 0, 0, 0).is_none(), "a failed call without tokens");
        let odd = zcode_row("u4", "s", "x", "m", 1000, 10, 1, 50, 50).unwrap();
        assert_eq!((odd.input, odd.cache_read, odd.cache_write), (0, 10, 0), "cache counts beyond the input are capped");
    }

    #[test]
    fn hermes_rows_are_session_totals() {
        let r = hermes_row("s1", "claude-opus-5-5", "anthropic", "", 1_800_000_000.5, 12, 100, 50, 900, 10).unwrap();
        assert_eq!((r.t, r.calls, r.input, r.cache_read, r.cache_write), (1_800_000_000, 12, 100, 900, 10));
        assert!(r.official);
        assert_ne!(r.key, hermes_row("s1", "claude-opus-5-5", "anthropic", "compress", 1.0, 1, 1, 1, 0, 0).unwrap().key);
        assert!(hermes_row("s1", "m", "custom", "", 0.0, 1, 5, 5, 0, 0).is_none(), "no time");
    }

    #[test]
    fn find_script_and_its_output() {
        let s = find_script(&[(0, "/home/me/.codex/sessions", Some(Pick::Jsonl)), (3, "/home/o'b/x.db", None)]);
        assert!(s.contains("echo @0; find '/home/me/.codex/sessions' -type f -name '*.jsonl' -printf"));
        assert!(s.contains(r"echo @3; find '/home/o'\''b/x.db' -maxdepth 0 -type f -printf"));
        assert!(s.trim_end().ends_with("echo @end"));
        let out = "@0\n120\t1792178912.2394893370\t/home/me/.codex/sessions/2026/11/a.jsonl\n@3\n@end\n";
        let m = parse_listing(out).unwrap();
        assert_eq!(m[&0], vec![("/home/me/.codex/sessions/2026/11/a.jsonl".to_string(), (120, 1_792_178_912_239_489))]);
        assert!(m[&3].is_empty(), "a missing file lists nothing");
        assert!(parse_listing("@0\n1\t2\t/x\n").is_none(), "cut short: walk instead");
        assert!(parse_listing("").is_none());
    }

    #[test]
    fn gemini_pick_only_takes_chat_files() {
        assert!(Pick::Chat.keep(Path::new("/h/.gemini/tmp/p/chats/session-1.json")));
        assert!(!Pick::Chat.keep(Path::new("/h/.gemini/tmp/p/chats/sub/x.json")));
        assert!(!Pick::Chat.keep(Path::new("/h/.gemini/tmp/p/logs.json")));
    }

    #[test]
    fn cache_scope_spares_the_other_environment() {
        let scope = vec![r"\\wsl.localhost\Ubuntu\home\me\.claude\projects\".to_string(), r"\\wsl.localhost\Ubuntu\home\me\x.db".to_string()];
        assert!(in_scope(r"\\wsl.localhost\Ubuntu\home\me\.claude\projects\p\a.jsonl", &scope));
        assert!(in_scope(r"\\WSL.localhost\Ubuntu\home\me\x.db", &scope));
        assert!(!in_scope(r"C:\Users\me\.claude\projects\p\a.jsonl", &scope), "the Windows side's files stay cached");
        assert!(!in_scope(r"\\wsl.localhost\Ubuntu\home\me\x.db-old", &scope));
    }

    /// Discovery by walking (Windows) finds the logs and folds a database's WAL into its stat.
    #[test]
    fn discover_walks_local_folders() {
        let h = crate::util::TestHome::new("usage-discover");
        let p = h.0.join(".codex").join("sessions").join("2026").join("11");
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("rollout-a.jsonl"), "x").unwrap();
        fs::write(p.join("notes.txt"), "x").unwrap();
        let db = h.0.join(".local").join("share").join("opencode");
        fs::create_dir_all(&db).unwrap();
        fs::write(db.join("opencode.db"), "1234").unwrap();
        fs::write(db.join("opencode.db-wal"), "56").unwrap();
        let found = discover(&[Kind::Codex, Kind::OpenCode]);
        assert_eq!(found[0].files.len(), 1);
        assert!(found[0].files[0].0.ends_with("rollout-a.jsonl"));
        assert_eq!(found[1].files[0].1 .0, 6, "database plus WAL");
        assert!(found[0].scope.iter().any(|s| s.ends_with(std::path::MAIN_SEPARATOR)));
    }

    /// Times each phase of a scan of a home folder (a WSL one over \\wsl.localhost, say):
    /// `AGP_BENCH_HOME=\\wsl.localhost\Ubuntu\tmp\agp-bench cargo test --release bench_home -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn bench_home() {
        let Some(home) = std::env::var_os("AGP_BENCH_HOME").map(PathBuf::from) else { return };
        // Same layout as an environment's home: point the agents' folders at it.
        let base = home.to_string_lossy().to_string();
        let roots_of = |k: Kind| match k {
            Kind::Codex => Roots { display: home.join(".codex"), dirs: vec![(home.join(".codex").join("sessions"), Pick::Jsonl)], dbs: vec![] },
            Kind::Claude => Roots { display: home.join(".claude"), dirs: vec![(home.join(".claude").join("projects"), Pick::Jsonl)], dbs: vec![] },
            _ => Roots { display: home.clone(), dirs: vec![], dbs: vec![home.join(".local/share/opencode/opencode.db"), home.join(".zcode/cli/db/db.sqlite")] },
        };
        let t = std::time::Instant::now();
        let mut files = vec![];
        walk(&home.join(".codex").join("sessions"), &mut files, &|p| ext_is(p, "jsonl"));
        walk(&home.join(".claude").join("projects"), &mut files, &|p| ext_is(p, "jsonl"));
        let n = files.iter().filter(|p| file_stat(p).is_some()).count();
        println!("walk + stat over the share: {n} files in {:?}", t.elapsed());
        // The `find` listing, as discover() runs it.
        let (distro, _) = crate::env::wsl_path(&base).expect("a WSL path");
        let mut items = vec![];
        for (i, k) in [Kind::Codex, Kind::Claude, Kind::OpenCode].into_iter().enumerate() {
            let r = roots_of(k);
            for (d, p) in r.dirs {
                items.push((i * 10, crate::env::wsl_path(&d.to_string_lossy()).unwrap().1, Some(p)));
            }
            for d in r.dbs {
                items.push((i * 10 + 1, crate::env::wsl_path(&d.to_string_lossy()).unwrap().1, None));
            }
        }
        let t = std::time::Instant::now();
        let script = find_script(&items.iter().map(|(i, u, p)| (*i, u.as_str(), *p)).collect::<Vec<_>>());
        let out = crate::env::wsl_sh_in(&distro, &script).expect("wsl.exe");
        let listed = parse_listing(&out).expect("listing");
        println!("one find in WSL: {} files in {:?}", listed.values().map(Vec::len).sum::<usize>(), t.elapsed());
    }

    /// A whole scan with the environment set to a WSL home:
    /// `AGP_BENCH_DISTRO=Ubuntu AGP_BENCH_UNIX_HOME=/home/me/agp-bench cargo test --release bench_wsl_scan -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn bench_wsl_scan() {
        let (Ok(distro), Ok(unix_home)) = (std::env::var("AGP_BENCH_DISTRO"), std::env::var("AGP_BENCH_UNIX_HOME")) else { return };
        crate::env::force(crate::env::Target::Wsl { distro, unix_home });
        for label in ["first scan", "nothing changed", "nothing changed"] {
            let t = std::time::Instant::now();
            let s = scan_all();
            let recs: usize = s.agents.iter().map(|(_, r)| r.len()).sum();
            println!("{label}: {recs} records from {:?} in {:?}; errors {:?}", s.sources.iter().map(|x| (x.agent.as_str(), x.files)).collect::<Vec<_>>(), t.elapsed(), s.errors);
        }
        let t = std::time::Instant::now();
        let s = scan_cached(std::time::Duration::from_secs(300));
        println!("reused for a range switch: {} agents in {:?}", s.agents.len(), t.elapsed());
        crate::env::force(crate::env::Target::Windows);
    }

    #[test]
    fn extracts_session_titles_from_claude_codex_and_gemini() {
        let (_, cl) = claude_lines_titled(
            it(&[
                r#"{"type":"user","sessionId":"s1","message":{"role":"user","content":"first prompt"}}"#,
                r#"{"type":"ai-title","sessionId":"s1","aiTitle":"Auto AI Title"}"#,
                r#"{"type":"custom-title","sessionId":"s1","customTitle":"Renamed Session"}"#,
                r#"{"type":"user","sessionId":"s2","message":{"role":"user","content":"<local-command-caveat>skip</local-command-caveat>\nReal question here"}}"#,
            ]),
            "fallback",
        );
        assert_eq!(cl.get("s1"), Some(&(T_CUSTOM, "Renamed Session".into())));
        assert_eq!(cl.get("s2"), Some(&(T_PROMPT, "Real question here".into())));

        let (_, cx) = codex_lines_titled(
            it(&[
                META,
                r#"{"timestamp":"2026-11-10T14:06:03Z","type":"event_msg","payload":{"type":"user_message","message":"Fix the login chart\nsecond line"}}"#,
            ]),
            "f".into(),
        );
        assert_eq!(cx.get("01a1c5c7-861e-78b0-bd26-5a127b4adfa0"), Some(&(T_PROMPT, "Fix the login chart".into())));

        let (_, gm) = gemini_chat_titled(r#"{"sessionId":"g1","messages":[{"type":"user","content":"Explain rust lifetimes"}]}"#);
        assert_eq!(gm.get("g1"), Some(&(T_PROMPT, "Explain rust lifetimes".into())));
    }

    #[test]
    fn subagent_prompts_rank_below_the_parents_titles() {
        // A subagent's transcript carries the parent's session id.
        let (_, sub) = claude_lines_titled(
            it(&[r#"{"type":"user","isSidechain":true,"sessionId":"s1","message":{"role":"user","content":"Search the repo for X"}}"#]),
            "agent-x",
        );
        assert_eq!(sub.get("s1"), Some(&(T_SUB, "Search the repo for X".into())));
        let (_, main) = claude_lines_titled(
            it(&[
                r#"{"type":"user","sessionId":"s1","message":{"role":"user","content":"first prompt"}}"#,
                r#"{"type":"user","sessionId":"s1","message":{"role":"user","content":"second prompt"}}"#,
                r#"{"type":"custom-title","sessionId":"s1","customTitle":"Renamed Session"}"#,
            ]),
            "s1",
        );
        // Whichever file is read last, the parent's own title stays.
        for order in [[&sub, &main], [&main, &sub]] {
            let mut m = HashMap::new();
            for t in order {
                for (k, (r, v)) in t {
                    note_title(&mut m, k.clone(), *r, v.clone());
                }
            }
            assert_eq!(m["s1"].1, "Renamed Session");
        }
        // The first prompt stays the first; a later summary replaces an earlier one.
        let mut m = HashMap::new();
        note_title(&mut m, "a", T_PROMPT, "one".into());
        note_title(&mut m, "a", T_PROMPT, "two".into());
        assert_eq!(m["a"].1, "one");
        note_title(&mut m, "a", T_SUMMARY, "s1".into());
        note_title(&mut m, "a", T_SUMMARY, "s2".into());
        note_title(&mut m, "a", T_SUB, "sub".into());
        assert_eq!(m["a"], (T_SUMMARY, "s2".into()));
        // A Codex subagent thread files its prompt under the root thread.
        let (_, cx) = codex_lines_titled(
            it(&[
                r#"{"timestamp":"2026-11-10T14:06:00Z","type":"session_meta","payload":{"id":"child","session_id":"root","model_provider":"openai"}}"#,
                r#"{"timestamp":"2026-11-10T14:06:03Z","type":"event_msg","payload":{"type":"user_message","message":"Subtask"}}"#,
            ]),
            "f".into(),
        );
        assert_eq!(cx.get("root"), Some(&(T_SUB, "Subtask".into())));
    }

    #[test]
    fn json_fields_without_parsing() {
        assert_eq!(json_str_field(r#"{"type":"user","sessionId":"s-1","x":1}"#, "sessionId"), Some("s-1"));
        assert_eq!(json_str_field(r#"{"type":"user"}"#, "sessionId"), None);
        assert_eq!(json_str_field(r#"{"sessionId":"a\"b"}"#, "sessionId"), None);
    }

    #[test]
    fn database_titles_are_read_again_only_when_it_changes() {
        let h = crate::util::TestHome::new("usage-title-db");
        let db = h.0.join("conversation_summaries.db");
        assert!(db_titles(&db, |_| panic!("no database, nothing to read")).is_empty());
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT ''); INSERT INTO conversation_summaries VALUES ('conv-1', '网关评审'), ('conv-2', '');").unwrap();
        drop(c);
        let t = db_titles(&db, antigravity_summaries);
        assert_eq!(t.get("conv-1").map(String::as_str), Some("网关评审"));
        assert!(!t.contains_key("conv-2"));
        assert_eq!(db_titles(&db, |_| panic!("unchanged: from memory")), t);
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute("UPDATE conversation_summaries SET title = 'Later title' WHERE conversation_id = 'conv-2'", []).unwrap();
        drop(c);
        assert_eq!(db_titles(&db, antigravity_summaries).get("conv-2").map(String::as_str), Some("Later title"));
    }

    /// Protobuf encoding for the Antigravity tests.
    fn pv(mut x: u64) -> Vec<u8> {
        let mut out = vec![];
        loop {
            let b = (x & 0x7f) as u8;
            x >>= 7;
            if x == 0 {
                out.push(b);
                return out;
            }
            out.push(b | 0x80);
        }
    }

    fn pint(field: u64, x: u64) -> Vec<u8> {
        [pv(field << 3), pv(x)].concat()
    }

    fn pmsg(field: u64, body: &[u8]) -> Vec<u8> {
        [pv(field << 3 | 2), pv(body.len() as u64), body.to_vec()].concat()
    }

    /// A step's `metadata` as Antigravity 2 writes it, with a fixed-width field to skip.
    fn ag_meta(t: u64, model: u64, input: u64, output: u64, cache_read: u64, id: &str) -> Vec<u8> {
        let usage = [pint(1, model), pint(2, input), pint(3, output), pint(5, cache_read), pint(6, 24), pmsg(7, id.as_bytes()), pint(9, 3), pint(10, output - 3)].concat();
        [pmsg(1, &[pint(1, t), pint(2, 449_630_100)].concat()), pint(3, 2), vec![0x29, 1, 2, 3, 4, 5, 6, 7, 8], pmsg(9, &usage), pint(11, model)].concat()
    }

    fn ag_gen(model: u64, name: &str) -> Vec<u8> {
        let g = [pint(3, model), pmsg(4, &pint(1, model)), pmsg(19, name.as_bytes()), pmsg(21, b"Display (High)")].concat();
        [pmsg(1, &g), pmsg(4, b"2ab64bfe")].concat()
    }

    #[test]
    fn protobuf_fields_and_bad_input() {
        let b = [pint(1, 300), pmsg(2, b"hi"), vec![0x1d, 0, 0, 0, 0], pint(4, u64::MAX)].concat();
        assert_eq!(pb_fields(&b), Some(vec![(1, Pb::Int(300)), (2, Pb::Bytes(b"hi")), (4, Pb::Int(u64::MAX))]));
        assert_eq!(pb_fields(&[]), Some(vec![]));
        // Truncated length, cut-off varint, group wire type.
        assert_eq!(pb_fields(&[0x12, 5, b'a']), None);
        assert_eq!(pb_fields(&[0x08, 0x80]), None);
        assert_eq!(pb_fields(&[0x0b]), None);
        assert_eq!(pb_fields(&[0x09, 1, 2]), None);
    }

    #[test]
    fn antigravity_step_reads_the_usage() {
        let (m, r) = antigravity_step("conv", 1, &ag_meta(1_797_055_997, 1532, 56252, 353, 18059, "BuYca9")).unwrap();
        assert_eq!(m, 1532);
        assert_eq!((r.t, r.input, r.output, r.cache_read, r.cache_write, r.official, r.calls), (1_797_055_997, 56252, 353, 18059, 0, true, 1));
        assert_eq!(r.key, key_of(&["antigravity", "conv", "BuYca9"]));
        // Without a response id the step number keeps calls apart.
        let (_, r) = antigravity_step("conv", 7, &ag_meta(5, 1, 1, 4, 0, "")).unwrap();
        assert_eq!(r.key, key_of(&["antigravity", "conv", "step-7"]));
        // Steps without usage, without tokens, or that aren't protobuf.
        assert!(antigravity_step("conv", 0, &pmsg(1, &pint(1, 5))).is_none());
        assert!(antigravity_step("conv", 0, &[pmsg(1, &pint(1, 5)), pmsg(9, &pint(1, 1532))].concat()).is_none());
        assert!(antigravity_step("conv", 0, b"\xff\xff").is_none());
    }

    #[test]
    fn antigravity_models_drop_tier_tags() {
        assert_eq!(antigravity_gen_model(&ag_gen(1525, "gemini-4-hydrogen")), Some((1525, "gemini-4-hydrogen".into())));
        assert_eq!(antigravity_gen_model(&pmsg(1, &pint(3, 1))), None);
        for (raw, want) in [
            ("gemini-4-neon", "gemini-4-neon"),
            ("gemini-4-neon-control", "gemini-4-neon"),
            ("gemini-4-hydrogen-tiered-high", "gemini-4-hydrogen"),
            ("Claude-Opus-5-5-Medium", "claude-opus-5-5"),
            ("gemini-3.8-flash-low", "gemini-3.8-flash"),
            ("gemini-3.5-flash-lite", "gemini-3.5-flash-lite"),
            ("gemini-4-neon-fast", "gemini-4-neon-fast"),
            ("high-max", "high-max"),
        ] {
            assert_eq!(antigravity_model(raw), want, "{raw}");
        }
    }

    #[test]
    fn wals_fold_into_their_database() {
        let mut files = vec![
            (PathBuf::from("c/a.db"), (100, 5)),
            (PathBuf::from("c/a.db-wal"), (20, 9)),
            (PathBuf::from("c/b.db"), (50, 7)),
            (PathBuf::from("c/b.db-wal"), (0, 3)),
            (PathBuf::from("c/gone.db-wal"), (1, 1)),
        ];
        merge_wals(&mut files);
        assert_eq!(files, vec![(PathBuf::from("c/a.db"), (120, 9)), (PathBuf::from("c/b.db"), (50, 7))]);
        assert!(Pick::ConvDb.keep(Path::new("x/conversations/a.db-wal")));
        assert!(!Pick::ConvDb.keep(Path::new("x/conversations/a.db-shm")));
        assert!(!Pick::ConvDb.keep(Path::new("x/other/a.db")));
    }

    #[test]
    fn antigravity_conversation_database() {
        let h = crate::util::TestHome::new("usage-antigravity");
        let dir = h.0.join("conversations");
        fs::create_dir_all(&dir).unwrap();
        let db = dir.join("conv-1.db");
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);").unwrap();
        let user = [pmsg(5, b"meta"), pmsg(19, &[pint(1, 2), pmsg(2, "Review the gateway\nsecond line".as_bytes())].concat())].concat();
        c.execute("INSERT INTO steps VALUES (0, 14, ?1, ?2)", rusqlite::params![pmsg(1, &pint(1, 4)), user]).unwrap();
        c.execute("INSERT INTO steps VALUES (1, 15, ?1, NULL)", [ag_meta(100, 1532, 10, 5, 2, "r1")]).unwrap();
        c.execute("INSERT INTO steps VALUES (2, 15, ?1, NULL)", [ag_meta(200, 1525, 20, 6, 0, "r2")]).unwrap();
        c.execute("INSERT INTO steps VALUES (3, 15, ?1, NULL)", [ag_meta(300, 1600, 30, 7, 0, "r3")]).unwrap();
        // The big generation (the whole prompt) also names a model; a smaller one wins.
        c.execute("INSERT INTO gen_metadata VALUES (0, ?1)", [[ag_gen(1532, "gemini-4-neon-high"), pmsg(30, &[b'x'; 4096])].concat()]).unwrap();
        c.execute("INSERT INTO gen_metadata VALUES (1, ?1)", [ag_gen(1532, "gemini-4-neon-control")]).unwrap();
        c.execute("INSERT INTO gen_metadata VALUES (2, ?1)", [ag_gen(1525, "gemini-4-hydrogen-tiered-high")]).unwrap();
        drop(c);
        let (recs, titles) = antigravity_db(&db).unwrap();
        let got: Vec<_> = recs.iter().map(|r| (r.t, r.model.as_str(), r.session.as_str(), r.input)).collect();
        assert_eq!(got, vec![(100, "gemini-4-neon", "conv-1", 10), (200, "gemini-4-hydrogen", "conv-1", 20), (300, "unknown", "conv-1", 30)]);
        assert_eq!(titles.get("conv-1"), Some(&(T_PROMPT, "Review the gateway".into())));
        // A conversation that never ran a turn has nothing to count.
        let empty = dir.join("conv-2.db");
        rusqlite::Connection::open(&empty).unwrap().execute_batch("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);").unwrap();
        assert_eq!(antigravity_db(&empty).unwrap(), (vec![], Titles::new()));
    }

    /// Scans the real logs of this machine: `cargo test real_usage -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_usage() {
        let t = std::time::Instant::now();
        let s = scan_all();
        for (a, r) in &s.agents {
            println!("{a}: {} records, {} tokens", r.len(), r.iter().map(Rec::tokens).sum::<u64>());
        }
        println!("{:?} errors={:?} in {:?}", s.sources, s.errors, t.elapsed());
        let t = std::time::Instant::now();
        let _ = scan_all();
        println!("cached rescan {:?}", t.elapsed());
    }
}
