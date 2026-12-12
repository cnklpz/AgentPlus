//! Token usage across agents, from two sources that never count the same request twice:
//!
//! - `ledger`: every request through the local gateway, written as it finishes, with the
//!   conversation id the agent sent.
//! - `scan`: the agents' own session logs (Codex rollouts, Claude Code transcripts, Gemini
//!   CLI chats, OpenCode's database), which also cover what never passes the gateway:
//!   subscriptions (ChatGPT, Claude Pro/Max, Gemini) and providers set up directly.
//!
//! A log record whose conversation went through the gateway at that time belongs to the
//! gateway and is left out of the local side. Costs are API-equivalent prices (`price`),
//! so subscription usage shows what it would have cost on the API.

pub mod ledger;
pub mod price;
pub mod scan;

use crate::i18n::l;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// Where a token count comes from.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// The model vendor's own service (subscription or the vendor's API key).
    #[default]
    Official,
    /// A provider set up directly in the agent, not through the gateway.
    ThirdParty,
    /// The local gateway (from its ledger).
    Gateway,
}

impl Source {
    pub fn bit(self) -> u8 {
        match self {
            Source::Official => 1,
            Source::ThirdParty => 2,
            Source::Gateway => 4,
        }
    }
}

/// One model call from an agent's log.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Rec {
    /// Unix seconds.
    pub t: i64,
    #[serde(rename = "m")]
    pub model: String,
    #[serde(rename = "s")]
    pub session: String,
    /// Another id the agent may send for the same conversation (Codex: the root session of a
    /// subagent thread); empty when there is none.
    #[serde(rename = "a", default, skip_serializing_if = "String::is_empty")]
    pub alt_session: String,
    /// Input tokens not read from or written to the cache.
    #[serde(rename = "i")]
    pub input: u64,
    /// Output tokens, reasoning included.
    #[serde(rename = "o")]
    pub output: u64,
    #[serde(rename = "cr")]
    pub cache_read: u64,
    #[serde(rename = "cw")]
    pub cache_write: u64,
    /// The vendor's own service; else a third-party provider.
    #[serde(rename = "of")]
    pub official: bool,
    /// Identifies the call across files (copies of a conversation repeat it); 0 = none.
    #[serde(rename = "k")]
    pub key: u64,
    /// Model calls this record adds up (0 counts as 1): Hermes keeps totals, not calls.
    #[serde(rename = "n", default, skip_serializing_if = "is_zero")]
    pub calls: u64,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

impl Rec {
    pub fn tokens(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_write
    }
}

/// One cell of the report: a time bucket × agent × source × model.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    /// Unix seconds at the start of the bucket (local time).
    pub t: i64,
    pub agent: String,
    pub source: Source,
    pub model: String,
    pub requests: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// API-equivalent cost in USD of the requests with a known price.
    pub cost: f64,
    /// Per-component API costs (USD); sum equals `cost`.
    pub input_cost: f64,
    pub output_cost: f64,
    pub cache_read_cost: f64,
    pub cache_write_cost: f64,
    /// Extra USD paid for cache writes above the regular input price.
    pub cache_write_extra: f64,
    /// Net USD saved by prompt caching (read discount minus cache-write premium).
    pub cache_saved: f64,
    /// Requests whose model has no price.
    pub unpriced: u64,
}

/// Usage aggregated by local weekday (0 = Mon .. 6 = Sun), hour (0..23), agent and source.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HourCell {
    pub weekday: u8,
    pub hour: u8,
    pub agent: String,
    pub source: Source,
    pub requests: u64,
    pub tokens: u64,
    pub cost: f64,
}

/// Distinct conversation count per agent and bitmask of sources seen in those conversations.
/// Bit 0 = official (1), bit 1 = thirdParty (2), bit 2 = gateway (4).
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionGroup {
    pub agent: String,
    pub source_mask: u8,
    pub count: u64,
}

/// Summary of one high-spend conversation in the selected range.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopSession {
    pub session: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub agent: String,
    pub source_mask: u8,
    pub model: String,
    pub requests: u64,
    pub tokens: u64,
    pub cost: f64,
    pub last_at: i64,
}

/// Previous-period summary grouped by agent, source, and model.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrevCell {
    pub agent: String,
    pub source: Source,
    pub model: String,
    pub requests: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cost: f64,
    pub cache_saved: f64,
}

/// Month-to-date and trailing-7-day totals per agent and source, for end-of-month pace projection.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonthPaceCell {
    pub agent: String,
    pub source: Source,
    pub mtd_cost: f64,
    pub mtd_tokens: u64,
    pub recent7d_cost: f64,
    pub recent7d_tokens: u64,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub from: i64,
    pub to: i64,
    pub bucket: String,
    pub cells: Vec<Cell>,
    /// Local weekday × hour distribution across the selected range.
    pub hourly: Vec<HourCell>,
    /// Distinct sessions per agent and source bitmask.
    pub sessions: Vec<SessionGroup>,
    /// The range's top conversations for every agent, source and metric (see `TOP_PER_GROUP`),
    /// by spend.
    pub top_sessions: Vec<TopSession>,
    /// Preceding equal-length period totals for delta comparison (empty when `from == 0`).
    pub prev: Vec<PrevCell>,
    /// The range has a previous window to compare with (it has a start).
    pub has_prev_window: bool,
    /// Agents and sources whose records start inside the previous window, so a change against
    /// it would compare with a partial period: an agent's logs (official and third-party)
    /// that begin there, and the gateway's ledger when it begins there.
    pub prev_short: Vec<AgentSource>,
    /// Current-month spend and trailing 7-day pace per agent and source.
    pub month_pace: Vec<MonthPaceCell>,
    pub month_days_total: u32,
    pub month_days_elapsed: f64,
    pub recent7d_days: f64,
    /// Log records left out because the gateway counted them.
    pub deduped_requests: u64,
    pub deduped_tokens: u64,
    /// Log records counted once although several files repeat them (forks, resumes).
    pub repeated_requests: u64,
    /// When the gateway ledger starts (None: nothing recorded yet).
    pub ledger_since: Option<i64>,
    /// Agents whose logs were found, and how many files each.
    pub sources: Vec<SourceInfo>,
    /// When the logs were read (Unix seconds): the page re-reads them when this is old.
    pub scanned_at: i64,
    pub errors: Vec<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct AgentSource {
    pub agent: String,
    pub source: Source,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub agent: String,
    pub files: usize,
    pub path: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Bucket {
    Hour,
    Day,
}

impl Bucket {
    pub fn parse(s: &str) -> Bucket {
        if s == "hour" { Bucket::Hour } else { Bucket::Day }
    }

    /// Start of the local-time bucket holding `t`.
    pub fn start(self, t: i64) -> i64 {
        use chrono::{Local, TimeZone, Timelike};
        let Some(dt) = Local.timestamp_opt(t, 0).single() else { return t - t.rem_euclid(3600) };
        match self {
            Bucket::Hour => t - i64::from(dt.minute()) * 60 - i64::from(dt.second()),
            Bucket::Day => {
                // Where DST starts at midnight that time doesn't exist: the day starts at the first
                // valid time after it (01:00), not at UTC midnight.
                let date = dt.date_naive();
                let midnight = (0..=3).find_map(|h| date.and_hms_opt(h, 0, 0).and_then(|n| Local.from_local_datetime(&n).earliest()));
                midnight.map_or(t - t.rem_euclid(86400), |m| m.timestamp())
            }
        }
    }
}

/// Seconds around a gateway request within which a log record of the same conversation
/// is taken to be that request (logs stamp a call when it starts or ends).
const MATCH_SLACK: i64 = 120;
/// Longest a single request is assumed to take, for the interval search.
const MAX_REQUEST: i64 = 3600;

/// Gateway requests by (agent, conversation): (start, end) sorted by start.
pub struct GatewaySessions(HashMap<(String, String), Vec<(i64, i64)>>);

impl GatewaySessions {
    pub fn new(rows: &[ledger::Row]) -> Self {
        let mut m: HashMap<(String, String), Vec<(i64, i64)>> = HashMap::new();
        for r in rows {
            if let Some(s) = r.session.as_deref().filter(|s| !s.is_empty()) {
                m.entry((r.agent.clone(), s.to_string())).or_default().push((r.t0.min(r.t), r.t));
            }
        }
        for v in m.values_mut() {
            v.sort_unstable();
        }
        GatewaySessions(m)
    }

    /// The record's conversation had a gateway request around its time.
    pub fn covers(&self, agent: &str, session: &str, t: i64) -> bool {
        let Some(v) = self.0.get(&(agent.to_string(), session.to_string())) else { return false };
        let end = v.partition_point(|&(s, _)| s - MATCH_SLACK <= t);
        v[..end].iter().rev().take_while(|&&(s, _)| s >= t - MAX_REQUEST - MATCH_SLACK).any(|&(_, e)| t <= e + MATCH_SLACK)
    }
}

/// Local (weekday 0=Mon..6=Sun, hour 0..23) of Unix timestamp `t`.
fn local_weekday_hour(t: i64) -> Option<(u8, u8)> {
    use chrono::{Datelike, Local, TimeZone, Timelike};
    let dt = Local.timestamp_opt(t, 0).single()?;
    Some((dt.weekday().num_days_from_monday() as u8, dt.hour() as u8))
}

/// Previous comparison window for `[from, to)`: shifts back by whole days so partial-day
/// ranges (`today`, `7d`, `30d`, `90d`) compare against the same elapsed time of day.
pub fn prev_window(from: i64, to: i64) -> Option<(i64, i64)> {
    if from <= 0 || to <= from {
        return None;
    }
    let span = to - from;
    // Strip 120s of slack (`rangeWindow` adds +60s to `now`) so 23:59:30 stays 1 day, not 2.
    let shift = if from >= 86_400 {
        let days = ((span.saturating_sub(120) + 86_399) / 86_400).max(1);
        days * 86_400
    } else {
        span
    };
    let pf = from.saturating_sub(shift);
    let pt = to.saturating_sub(shift).min(from);
    (pt > pf).then_some((pf, pt))
}

/// Local start of the month containing `anchor`, total days in that month, and elapsed days.
fn month_bounds(anchor: i64) -> Option<(i64, u32, f64)> {
    use chrono::{Datelike, Local, NaiveDate, TimeZone};
    let dt = Local.timestamp_opt(anchor, 0).single()?;
    let y = dt.year();
    let m = dt.month();
    let first = NaiveDate::from_ymd_opt(y, m, 1)?;
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    let next = NaiveDate::from_ymd_opt(ny, nm, 1)?;
    let total_days = (next - first).num_days().max(1) as u32;
    let start_ts = first.and_hms_opt(0, 0, 0).and_then(|n| Local.from_local_datetime(&n).earliest())?.timestamp();
    let elapsed = ((anchor - start_ts).max(3600) as f64 / 86_400.0).min(f64::from(total_days));
    Some((start_ts, total_days, elapsed))
}

#[derive(Default)]
struct SessionAcc {
    source_mask: u8,
    requests: u64,
    tokens: u64,
    cost: f64,
    last_at: i64,
    models: HashMap<String, (f64, u64)>,
}

/// Top sessions kept per agent, source and metric (cost, tokens, requests). The page lists
/// this many after filtering by agent and sources and sorting by a metric, so each session
/// it can list is among these in its own group.
const TOP_PER_GROUP: usize = 6;

/// The sessions to send: the top `TOP_PER_GROUP` of each agent and source by each metric,
/// ordered by spend.
fn top_sessions(all: Vec<TopSession>) -> Vec<TopSession> {
    use std::cmp::Ordering;
    let by_cost = |a: &TopSession, b: &TopSession| b.cost.total_cmp(&a.cost).then_with(|| b.tokens.cmp(&a.tokens));
    type Cmp<'a> = &'a dyn Fn(&TopSession, &TopSession) -> Ordering;
    let metrics: [Cmp; 3] = [
        &|a, b| by_cost(a, b).then_with(|| b.last_at.cmp(&a.last_at)),
        &|a, b| b.tokens.cmp(&a.tokens).then_with(|| by_cost(a, b)),
        &|a, b| b.requests.cmp(&a.requests).then_with(|| by_cost(a, b)),
    ];
    let mut groups: HashMap<(&str, u8), Vec<usize>> = HashMap::new();
    for (i, s) in all.iter().enumerate() {
        for src in [Source::Official, Source::ThirdParty, Source::Gateway] {
            if s.source_mask & src.bit() != 0 {
                groups.entry((s.agent.as_str(), src.bit())).or_default().push(i);
            }
        }
    }
    let mut keep: HashSet<usize> = HashSet::new();
    for idx in groups.values_mut() {
        for cmp in metrics {
            idx.sort_by(|&a, &b| cmp(&all[a], &all[b]));
            keep.extend(idx.iter().take(TOP_PER_GROUP));
        }
    }
    let mut out: Vec<TopSession> = all.into_iter().enumerate().filter(|(i, _)| keep.contains(i)).map(|(_, s)| s).collect();
    out.sort_by(metrics[0]);
    out
}

/// Adds up log records and ledger rows in [from, to) into cells, hourly distribution,
/// session groups, top sessions, previous-period totals, and the pace of the month holding
/// `now`.
pub fn build(
    from: i64,
    to: i64,
    bucket: Bucket,
    logs: &[(String, &[Rec])],
    ledger: &[ledger::Row],
    prices: &price::Table,
    now: i64,
) -> Report {
    let gw = GatewaySessions::new(ledger);
    let mut cells: BTreeMap<(i64, String, Source, String), Cell> = BTreeMap::new();
    let mut hourly: BTreeMap<(u8, u8, String, Source), HourCell> = BTreeMap::new();
    let mut session_acc: HashMap<(String, String), SessionAcc> = HashMap::new();
    let mut prev: BTreeMap<(String, Source, String), PrevCell> = BTreeMap::new();
    let mut pace: BTreeMap<(String, Source), MonthPaceCell> = BTreeMap::new();
    let prev_range = prev_window(from, to);
    // The pace is always this month's, whatever range is shown.
    let anchor = now;
    let month_info = month_bounds(anchor);
    let recent7d_from = anchor.saturating_sub(7 * 86_400);
    let mut earliest_at: Option<i64> = None;
    // Where each agent's logs begin; the gateway's ledger begins at its first row.
    let mut log_start: HashMap<String, i64> = HashMap::new();
    let mut rep = Report { from, to, bucket: if bucket == Bucket::Hour { "hour" } else { "day" }.into(), ..Default::default() };
    let mut seen: HashSet<u64> = HashSet::new();

    let mut add = |t: i64, agent: &str, source: Source, r: &Rec| {
        let reqs = r.calls.max(1);
        let breakdown = prices.cost_breakdown(&r.model, r);
        let cost = breakdown.map_or(0.0, price::CostBreakdown::total);
        let toks = r.tokens();
        let b = bucket.start(t);
        let c = cells.entry((b, agent.to_string(), source, r.model.clone())).or_insert_with(|| Cell {
            t: b,
            agent: agent.to_string(),
            source,
            model: r.model.clone(),
            ..Default::default()
        });
        c.requests += reqs;
        c.input += r.input;
        c.output += r.output;
        c.cache_read += r.cache_read;
        c.cache_write += r.cache_write;
        match breakdown {
            Some(cb) => {
                c.cost += cost;
                c.input_cost += cb.input;
                c.output_cost += cb.output;
                c.cache_read_cost += cb.cache_read;
                c.cache_write_cost += cb.cache_write;
                c.cache_write_extra += cb.cache_write_extra;
                c.cache_saved += cb.cache_saved;
            }
            None => c.unpriced += reqs,
        }
        if let Some((weekday, hour)) = local_weekday_hour(t) {
            let h = hourly.entry((weekday, hour, agent.to_string(), source)).or_insert_with(|| HourCell {
                weekday,
                hour,
                agent: agent.to_string(),
                source,
                ..Default::default()
            });
            h.requests += reqs;
            h.tokens += toks;
            h.cost += cost;
        }
        let sid = if !r.alt_session.is_empty() { r.alt_session.as_str() } else { r.session.as_str() };
        if !sid.is_empty() {
            let s = session_acc.entry((agent.to_string(), sid.to_string())).or_default();
            s.source_mask |= source.bit();
            s.requests += reqs;
            s.tokens += toks;
            s.cost += cost;
            s.last_at = s.last_at.max(t);
            let me = s.models.entry(r.model.clone()).or_default();
            me.0 += cost;
            me.1 += toks;
        }
    };
    let mut add_prev = |agent: &str, source: Source, r: &Rec| {
        let p = prev.entry((agent.to_string(), source, r.model.clone())).or_insert_with(|| PrevCell {
            agent: agent.to_string(),
            source,
            model: r.model.clone(),
            ..Default::default()
        });
        p.requests += r.calls.max(1);
        p.input += r.input;
        p.output += r.output;
        p.cache_read += r.cache_read;
        p.cache_write += r.cache_write;
        if let Some(cb) = prices.cost_breakdown(&r.model, r) {
            p.cost += cb.total();
            p.cache_saved += cb.cache_saved;
        }
    };
    let mut add_pace = |t: i64, agent: &str, source: Source, r: &Rec| {
        let in_mtd = month_info.is_some_and(|(ms, _, _)| t >= ms && t <= anchor);
        let in_7d = t >= recent7d_from && t <= anchor;
        if !in_mtd && !in_7d {
            return;
        }
        let cost = prices.cost_breakdown(&r.model, r).map_or(0.0, price::CostBreakdown::total);
        let toks = r.tokens();
        let entry = pace.entry((agent.to_string(), source)).or_insert_with(|| MonthPaceCell {
            agent: agent.to_string(),
            source,
            ..Default::default()
        });
        if in_mtd {
            entry.mtd_cost += cost;
            entry.mtd_tokens += toks;
        }
        if in_7d {
            entry.recent7d_cost += cost;
            entry.recent7d_tokens += toks;
        }
    };

    for (agent, recs) in logs {
        for r in recs.iter() {
            if r.key != 0 && !seen.insert(r.key) {
                if (from..to).contains(&r.t) {
                    rep.repeated_requests += 1;
                }
                continue;
            }
            let src = if r.official { Source::Official } else { Source::ThirdParty };
            if r.t > 0 {
                earliest_at = Some(earliest_at.map_or(r.t, |e| e.min(r.t)));
                let e = log_start.entry(agent.clone()).or_insert(r.t);
                *e = (*e).min(r.t);
            }
            let in_cur = (from..to).contains(&r.t);
            let in_prev = !in_cur && prev_range.is_some_and(|(pf, pt)| (pf..pt).contains(&r.t));
            let in_pace = r.t <= anchor && (r.t >= recent7d_from || month_info.is_some_and(|(ms, _, _)| r.t >= ms));
            if !in_cur && !in_prev && !in_pace {
                continue;
            }
            if gw.covers(agent, &r.session, r.t) || (!r.alt_session.is_empty() && gw.covers(agent, &r.alt_session, r.t)) {
                if in_cur {
                    rep.deduped_requests += 1;
                    rep.deduped_tokens += r.tokens();
                }
                continue;
            }
            if in_cur {
                add(r.t, agent, src, r);
            } else if in_prev {
                add_prev(agent, src, r);
            }
            if in_pace {
                add_pace(r.t, agent, src, r);
            }
        }
    }
    for row in ledger {
        if row.t > 0 {
            earliest_at = Some(earliest_at.map_or(row.t, |e| e.min(row.t)));
        }
        let rec = row.as_rec();
        if (from..to).contains(&row.t) {
            add(row.t, &row.agent, Source::Gateway, &rec);
        } else if prev_range.is_some_and(|(pf, pt)| (pf..pt).contains(&row.t)) {
            add_prev(&row.agent, Source::Gateway, &rec);
        }
        add_pace(row.t, &row.agent, Source::Gateway, &rec);
    }

    let mut sess_groups: BTreeMap<(String, u8), u64> = BTreeMap::new();
    let mut top: Vec<TopSession> = Vec::with_capacity(session_acc.len());
    for ((agent, session), s) in session_acc {
        *sess_groups.entry((agent.clone(), s.source_mask)).or_default() += 1;
        let model = s
            .models
            .into_iter()
            .max_by(|a, b| a.1.0.total_cmp(&b.1.0).then_with(|| a.1.1.cmp(&b.1.1)))
            .map(|(m, _)| m)
            .unwrap_or_default();
        top.push(TopSession {
            session,
            title: None,
            agent,
            source_mask: s.source_mask,
            model,
            requests: s.requests,
            tokens: s.tokens,
            cost: s.cost,
            last_at: s.last_at,
        });
    }
    let top = top_sessions(top);

    rep.ledger_since = ledger.iter().map(|r| r.t).min();
    rep.cells = cells.into_values().collect();
    rep.hourly = hourly.into_values().collect();
    rep.sessions = sess_groups.into_iter().map(|((agent, source_mask), count)| SessionGroup { agent, source_mask, count }).collect();
    rep.top_sessions = top;
    rep.prev = prev.into_values().collect();
    rep.has_prev_window = prev_range.is_some();
    if let Some((pf, _)) = prev_range {
        let mut short: Vec<AgentSource> = vec![];
        for (agent, start) in log_start {
            if start > pf {
                short.extend([Source::Official, Source::ThirdParty].map(|source| AgentSource { agent: agent.clone(), source }));
            }
        }
        if rep.ledger_since.is_some_and(|since| since > pf) {
            let gw_agents: HashSet<&str> = ledger.iter().map(|r| r.agent.as_str()).collect();
            short.extend(gw_agents.into_iter().map(|a| AgentSource { agent: a.to_string(), source: Source::Gateway }));
        }
        short.sort();
        rep.prev_short = short;
    }
    rep.month_pace = pace.into_values().collect();
    if let Some((_, total_days, elapsed)) = month_info {
        rep.month_days_total = total_days;
        rep.month_days_elapsed = elapsed;
    }
    rep.recent7d_days = match earliest_at {
        Some(e) if e < anchor => ((anchor - e.max(recent7d_from)).max(86_400) as f64 / 86_400.0).min(7.0),
        _ => 7.0,
    };
    rep
}

/// The report for [from, to): the agents' logs (read again unless a scan at most `max_age`
/// seconds old exists) and the gateway ledger.
pub fn report(from: i64, to: i64, bucket: &str, max_age: u64) -> anyhow::Result<Report> {
    let bucket = Bucket::parse(bucket);
    let scanned = scan::scan_cached(std::time::Duration::from_secs(max_age));
    let ledger = ledger::read_all();
    let prices = price::Table::load();
    let logs: Vec<(String, &[Rec])> = scanned.agents.iter().map(|(a, recs)| (a.clone(), recs.as_slice())).collect();
    let mut rep = build(from, to, bucket, &logs, &ledger.rows, &prices, chrono::Local::now().timestamp());
    for s in &mut rep.top_sessions {
        s.title = scanned.titles.get(&(s.agent.clone(), s.session.clone())).cloned();
    }
    rep.sources = scanned.sources.clone();
    rep.errors = scanned.errors.clone();
    rep.scanned_at = scanned.at;
    rep.errors.extend(ledger.errors);
    if from >= to {
        rep.errors.push(l("The time range is empty", "时间范围为空").into());
    }
    Ok(rep)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(t: i64, session: &str, model: &str, input: u64, key: u64) -> Rec {
        Rec { t, model: model.into(), session: session.into(), input, output: 10, official: true, key, ..Default::default() }
    }

    fn row(t0: i64, t: i64, agent: &str, session: Option<&str>) -> ledger::Row {
        ledger::Row { t0, t, agent: agent.into(), session: session.map(String::from), model: "glm-5".into(), input: 100, output: 5, ..Default::default() }
    }

    #[test]
    fn covers_matches_session_and_time() {
        let g = GatewaySessions::new(&[row(1000, 1300, "claude", Some("s1")), row(5000, 5010, "claude", Some("s1"))]);
        assert!(g.covers("claude", "s1", 1000));
        assert!(g.covers("claude", "s1", 1300 + MATCH_SLACK));
        assert!(g.covers("claude", "s1", 1000 - MATCH_SLACK));
        assert!(!g.covers("claude", "s1", 3000), "between two gateway requests");
        assert!(!g.covers("claude", "s2", 1000), "other conversation");
        assert!(!g.covers("codex", "s1", 1000), "other agent");
        assert!(g.covers("claude", "s1", 5005));
    }

    #[test]
    fn the_alternate_session_id_matches_too() {
        let prices = price::Table::builtin();
        let mut r = rec(1000, "thread-2", "gpt-5", 100, 1);
        r.alt_session = "root-1".into();
        let ledger = vec![row(990, 1005, "codex", Some("root-1"))];
        let rep = build(0, 10_000, Bucket::Day, &[("codex".into(), &[r])], &ledger, &prices, 10_000);
        assert_eq!(rep.deduped_requests, 1);
    }

    #[test]
    fn covers_long_overlapping_requests() {
        // A long request that started first, then a short one inside it.
        let g = GatewaySessions::new(&[row(0, 2000, "codex", Some("s")), row(100, 110, "codex", Some("s"))]);
        assert!(g.covers("codex", "s", 1500));
        assert!(!g.covers("codex", "s", 2000 + MATCH_SLACK + 1));
    }

    #[test]
    fn gateway_rows_replace_their_log_records() {
        let prices = price::Table::builtin();
        let logs = vec![rec(1000, "s1", "glm-5", 100, 1), rec(9000, "s1", "claude-opus-5-5", 50, 2), rec(9100, "s2", "claude-opus-5-5", 50, 3)];
        let ledger = vec![row(990, 1005, "claude", Some("s1")), row(100, 120, "claude", None)];
        let r = build(0, 100_000, Bucket::Day, &[("claude".into(), &logs)], &ledger, &prices, 100_000);
        assert_eq!((r.deduped_requests, r.deduped_tokens), (1, 110));
        let by = |s: Source| r.cells.iter().filter(|c| c.source == s).map(|c| c.requests).sum::<u64>();
        assert_eq!((by(Source::Official), by(Source::ThirdParty), by(Source::Gateway)), (2, 0, 2));
        assert_eq!(r.ledger_since, Some(120));
    }

    #[test]
    fn repeated_keys_count_once_and_range_is_half_open() {
        let prices = price::Table::builtin();
        let a = vec![rec(10, "s", "m", 1, 7), rec(20, "s", "m", 1, 0), rec(30, "s", "m", 1, 0)];
        let b = vec![rec(10, "s2", "m", 1, 7)];
        let r = build(10, 30, Bucket::Day, &[("codex".into(), &a), ("codex".into(), &b)], &[], &prices, 30);
        assert_eq!(r.cells.iter().map(|c| c.requests).sum::<u64>(), 2);
        assert_eq!(r.repeated_requests, 1);
        assert_eq!(r.cells[0].unpriced, 2, "model m has no price");
    }

    #[test]
    fn third_party_and_cost() {
        let prices = price::Table::builtin();
        let mut x = rec(5, "s", "claude-opus-5-5", 1_000_000, 0);
        x.output = 1_000_000;
        let mut y = x.clone();
        y.official = false;
        let r = build(0, 10, Bucket::Hour, &[("claude".into(), &[x, y])], &[], &prices, 10);
        assert_eq!(r.cells.len(), 2);
        assert!(r.cells.iter().all(|c| (c.cost - 24.0).abs() < 1e-9), "{:?}", r.cells);
        assert_eq!(r.bucket, "hour");
    }

    #[test]
    fn buckets_start_on_the_hour_and_local_midnight() {
        use chrono::{Local, TimeZone};
        let t = Local.with_ymd_and_hms(2026, 3, 4, 15, 42, 7).unwrap().timestamp();
        assert_eq!(Bucket::Hour.start(t), Local.with_ymd_and_hms(2026, 3, 4, 15, 0, 0).unwrap().timestamp());
        assert_eq!(Bucket::Day.start(t), Local.with_ymd_and_hms(2026, 3, 4, 0, 0, 0).unwrap().timestamp());
    }

    #[test]
    fn enriched_report_populates_cost_breakdown_hourly_sessions_and_prev() {
        use chrono::{Datelike, Local, TimeZone};
        let prices = price::Table::builtin();
        // 2026-03-04 is a Wednesday (weekday = 2).
        let from = Local.with_ymd_and_hms(2026, 3, 4, 0, 0, 0).unwrap().timestamp();
        let to = Local.with_ymd_and_hms(2026, 3, 5, 0, 0, 0).unwrap().timestamp();
        let t_cur = Local.with_ymd_and_hms(2026, 3, 4, 14, 25, 0).unwrap().timestamp();
        let t_prev = Local.with_ymd_and_hms(2026, 3, 3, 10, 0, 0).unwrap().timestamp();
        let t_too_old = Local.with_ymd_and_hms(2026, 3, 2, 10, 0, 0).unwrap().timestamp();

        let mut c1 = rec(t_cur, "s1", "claude-opus-5-5", 1_000_000, 1);
        c1.output = 500_000;
        c1.cache_read = 2_000_000;
        c1.cache_write = 1_000_000;
        // Same conversation using third-party too -> source_mask = 1 | 2 = 3.
        let mut c2 = rec(t_cur + 60, "sub-1", "claude-opus-5-5", 100, 2);
        c2.alt_session = "s1".into();
        c2.official = false;
        // Separate session.
        let c3 = rec(t_cur + 120, "s2", "claude-opus-5-5", 200, 3);
        // Previous period record and older out-of-range record.
        let mut p1 = rec(t_prev, "s0", "claude-opus-5-5", 500_000, 4);
        p1.cache_read = 1_000_000;
        let old = rec(t_too_old, "sold", "claude-opus-5-5", 999_999, 5);

        let rep = build(from, to, Bucket::Day, &[("claude".into(), &[c1, c2, c3, p1.clone(), old])], &[], &prices, to);

        // Cost breakdown on official cell:
        let off = rep.cells.iter().find(|c| c.source == Source::Official).unwrap();
        assert!((off.input_cost - (1_000_200.0 * 4.0 / 1e6)).abs() < 1e-9);
        assert!((off.output_cost - (500_010.0 * 20.0 / 1e6)).abs() < 1e-9);
        assert!((off.cache_read_cost - (2_000_000.0 * 0.2 / 1e6)).abs() < 1e-9);
        assert!((off.cache_write_cost - (1_000_000.0 * 5.0 / 1e6)).abs() < 1e-9);
        assert!((off.cache_write_extra - (1_000_000.0 * 1.0 / 1e6)).abs() < 1e-9);
        // Net cache savings = 2M * (4.0 - 0.2) - 1M * (5.0 - 4.0) = 7.6 - 1.0 = 6.6 USD.
        assert!((off.cache_saved - 6.6).abs() < 1e-9);
        assert!((off.cost - (off.input_cost + off.output_cost + off.cache_read_cost + off.cache_write_cost)).abs() < 1e-9);

        // Hourly bucket at local Wed (2), 14:00.
        let expected_wd = Local.timestamp_opt(t_cur, 0).single().unwrap().weekday().num_days_from_monday() as u8;
        let h_off = rep.hourly.iter().find(|h| h.source == Source::Official).unwrap();
        assert_eq!((h_off.weekday, h_off.hour, h_off.requests), (expected_wd, 14, 2));

        // Sessions: s1 has official|thirdParty (mask 3), s2 has official (mask 1).
        assert_eq!(rep.sessions.len(), 2);
        assert_eq!(rep.sessions.iter().find(|s| s.source_mask == 3).unwrap().count, 1);
        assert_eq!(rep.sessions.iter().find(|s| s.source_mask == 1).unwrap().count, 1);

        // Top sessions sorted by cost descending: s1 first, s2 second.
        assert_eq!(rep.top_sessions.len(), 2);
        assert_eq!(rep.top_sessions[0].session, "s1");
        assert_eq!(rep.top_sessions[0].source_mask, 3);
        assert_eq!(rep.top_sessions[0].model, "claude-opus-5-5");
        assert_eq!(rep.top_sessions[1].session, "s2");

        // Previous period includes p1 only (not old), and `old` before prev_from makes it complete.
        assert!(rep.has_prev_window && rep.prev_short.is_empty());
        assert_eq!(rep.prev.len(), 1);
        assert_eq!(rep.prev[0].model, "claude-opus-5-5");
        assert_eq!((rep.prev[0].requests, rep.prev[0].input, rep.prev[0].cache_read), (1, 500_000, 1_000_000));
        assert!((rep.prev[0].cache_saved - 3.8).abs() < 1e-9);

        // Month pace covers March 2026 (31 days).
        assert_eq!(rep.month_days_total, 31);
        assert!(!rep.month_pace.is_empty());

        // Without history reaching prev_from, the change is not shown for that agent and source.
        let partial = build(from, to, Bucket::Day, &[("claude".into(), &[p1.clone()])], &[], &prices, to);
        assert_eq!(partial.prev_short, vec![AgentSource { agent: "claude".into(), source: Source::Official }, AgentSource { agent: "claude".into(), source: Source::ThirdParty }]);

        // Open-ended range (from == 0) produces no prev comparison.
        let all = build(0, to, Bucket::Day, &[("claude".into(), &[p1])], &[], &prices, to);
        assert!(all.prev.is_empty());
        assert!(!all.has_prev_window);
    }

    #[test]
    fn short_history_is_told_per_agent_and_source() {
        let prices = price::Table::builtin();
        let day = 86_400;
        let (from, to) = (10 * day, 11 * day);
        // Claude goes back long before the previous window; Gemini starts inside it.
        let logs = [rec(day, "c0", "claude-opus-5-5", 5, 1), rec(10 * day + 5, "c1", "claude-opus-5-5", 5, 2)];
        let gem = [rec(9 * day + 3600, "g0", "gemini-x", 5, 3), rec(10 * day + 7, "g1", "gemini-x", 5, 4)];
        // Claude's first third-party call is in the range: new usage, not missing history.
        let mut third = rec(10 * day + 9, "c2", "glm-5", 5, 5);
        third.official = false;
        let logs = [logs[0].clone(), logs[1].clone(), third];
        let r = build(from, to, Bucket::Day, &[("claude".into(), &logs), ("gemini".into(), &gem)], &[], &prices, to);
        let gemini = |source| AgentSource { agent: "gemini".into(), source };
        assert_eq!(r.prev_short, vec![gemini(Source::Official), gemini(Source::ThirdParty)]);
        // A ledger that begins inside the previous window makes the gateway's change partial too.
        let r = build(from, to, Bucket::Day, &[("claude".into(), &logs)], &[row(10 * day, 10 * day + 1, "codex", None)], &prices, to);
        assert_eq!(r.prev_short, vec![AgentSource { agent: "codex".into(), source: Source::Gateway }]);
    }

    #[test]
    fn month_pace_is_this_months_for_an_earlier_range() {
        use chrono::{Local, TimeZone};
        let prices = price::Table::builtin();
        let (from, to) = (Local.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap().timestamp(), Local.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap().timestamp());
        let now = Local.with_ymd_and_hms(2026, 12, 12, 12, 0, 0).unwrap().timestamp();
        let nov = rec(from + 86_400, "n", "claude-opus-5-5", 1_000_000, 1);
        let dec = rec(now - 3600, "d", "claude-opus-5-5", 2_000_000, 2);
        let r = build(from, to, Bucket::Day, &[("claude".into(), &[nov, dec])], &[], &prices, now);
        assert_eq!(r.month_days_total, 31);
        assert!((r.month_days_elapsed - 11.5).abs() < 0.05);
        let mtd: u64 = r.month_pace.iter().map(|p| p.mtd_tokens).sum();
        assert_eq!(mtd, 2_000_010, "December's spend, not November's");
    }

    #[test]
    fn top_sessions_cover_every_agent_source_and_metric() {
        let s = |session: &str, agent: &str, mask: u8, cost: f64, tokens: u64, requests: u64| TopSession {
            session: session.into(),
            agent: agent.into(),
            source_mask: mask,
            cost,
            tokens,
            requests,
            ..Default::default()
        };
        let mut all: Vec<TopSession> = (0..20).map(|i| s(&format!("claude-{i}"), "claude", 1, 100.0 + f64::from(i), 1000, 10)).collect();
        all.push(s("gemini-cheap", "gemini", 1, 0.5, 10, 1));
        all.push(s("claude-long", "claude", 1, 1.0, 9_000_000, 2));
        all.push(s("claude-busy", "claude", 1, 2.0, 100, 5000));
        all.push(s("claude-third", "claude", 2, 0.1, 1, 1));
        let top = top_sessions(all);
        let has = |id: &str| top.iter().any(|t| t.session == id);
        assert!(has("gemini-cheap") && has("claude-long") && has("claude-busy") && has("claude-third"));
        assert!(has("claude-19") && !has("claude-0"), "only the top by cost of the expensive group");
        assert_eq!(top[0].session, "claude-19", "ordered by spend");
        assert!(top.len() <= 3 * TOP_PER_GROUP + 2);
    }

    #[test]
    fn prev_window_shifts_by_whole_days_for_same_time_of_day() {
        use chrono::{Local, TimeZone};
        // Today 00:00 .. 10:01 -> Yesterday 00:00 .. 10:01 (NOT yesterday 14:00 .. 24:00).
        let from = Local.with_ymd_and_hms(2026, 3, 4, 0, 0, 0).unwrap().timestamp();
        let to = Local.with_ymd_and_hms(2026, 3, 4, 10, 1, 0).unwrap().timestamp();
        assert_eq!(prev_window(from, to), Some((from - 86_400, to - 86_400)));

        // Today at 23:59:30 with +60s slack still shifts by 1 day and clamps end at `from`.
        let to_late = from + 86_430;
        assert_eq!(prev_window(from, to_late), Some((from - 86_400, from)));

        // 7 days (6 full days + 10h) shifts by 7 whole days.
        let from7 = from - 6 * 86_400;
        assert_eq!(prev_window(from7, to), Some((from7 - 7 * 86_400, to - 7 * 86_400)));

        assert_eq!(prev_window(0, to), None);
    }
}
