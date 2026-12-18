//! The Dubias fingerprint bank (https://github.com/Ikaleio/dubias), downloaded on request.
//! ModelTrace's bank ships with the app; Dubias's is fetched from GitHub when the user asks,
//! because it gains new models every few days. The frontend scores with Dubias's own code,
//! copied verbatim into `src/attribution/dubias` (see `src/attribution/NOTICE.md`).
//!
//! A download takes the newest commit on the default branch, refuses it when the scoring code
//! there differs from the copy this build carries (its data may need code we don't have), and
//! fetches the bank and the detector of that one commit, checked against their git blob ids.
//! Only the part of the bank scoring reads is kept (the full file is about 20 MB).

use crate::i18n::l;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

const REPO: &str = "Ikaleio/dubias";
const BRANCH: &str = "main";
pub const REPOSITORY_URL: &str = "https://github.com/Ikaleio/dubias";

/// Git blob ids of the scoring files copied into `src/attribution/dubias`, at the commit
/// `DUBIAS_SOURCE` in `src/attribution/dubias.ts` names. Keep the two in step.
const SCORING_FILES: &[(&str, &str)] = &[
    ("shared-detector.ts", "33236f3df6ff517b5944f1adcc2c94824271e9ab"),
    ("positional.ts", "5b548a8e95ab143638ba1e872fb10b599cabc99f"),
    ("rerank.ts", "8381324db9770d5209af113a07c8ee3349e9d5e0"),
    ("rerank-wasm.ts", "029dd2f8f38c1456d2b7fec6d2770f878e82ed7b"),
    ("detector-codec.ts", "1f112f3b0ef949ee7e76d979439af72e9960a074"),
    ("fingerprint-core.js", "14165081d6fb4f6bfffff82351601e2408298527"),
    ("challenge-browser.js", "1057a1aa57711b8163c31d37a7c7374d1d7df745"),
];
const BANK_FILE: &str = "unified_bank.json";
const DETECTOR_FILE: &str = "shared_detector.bin";
/// The detector format the copied code reads.
const DETECTOR_SCHEMA: &str = "shared-detector-v2";
/// The bank is about 20 MB and the detector 12 MB; far bigger is not them.
const MAX_FILE: u64 = 128 << 20;
/// Per connect and read (reqwest's blocking timeout), not for the whole download.
const TIMEOUT: Duration = Duration::from_secs(60);

/// Where a download comes from: GitHub, or a local server in tests.
struct Source {
    api: String,
    raw: String,
}

impl Source {
    fn github() -> Self {
        Source { api: "https://api.github.com".into(), raw: "https://raw.githubusercontent.com".into() }
    }
}

/// The bank on disk. `bank` is the part of `unified_bank.json` scoring reads, with the
/// upstream field names: `schema`, `built_at` and `models` (`id`, `display_name`, `family`,
/// `family_name`, `response_count`).
#[derive(Serialize, serde::Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub repository: String,
    /// The commit the files come from, and when it was made (ISO 8601).
    pub commit: String,
    pub committed_at: String,
    /// Unix milliseconds of the download, and of the last check for a newer one.
    pub downloaded_at: i64,
    pub checked_at: i64,
    pub bank_blob: String,
    pub detector_blob: String,
    pub bank: Value,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub info: Info,
    /// False when the newest commit has the same bank and detector as the copy on disk.
    pub updated: bool,
}

/// Download progress: `step` is "check", "bank" or "detector"; bytes as they arrive (compressed
/// when the server compresses), out of `total` when the server says.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub step: &'static str,
    pub received: u64,
    pub total: Option<u64>,
}

fn dir() -> PathBuf {
    crate::util::agentplus_dir().join("attribution").join("dubias")
}

const INFO: &str = "info.json";

/// The downloaded bank, or None before the first download (or when its record is unreadable).
pub fn info() -> Option<Info> {
    info_in(&dir())
}

fn info_in(dir: &Path) -> Option<Info> {
    let info: Info = serde_json::from_str(&std::fs::read_to_string(dir.join(INFO)).ok()?).ok()?;
    dir.join(DETECTOR_FILE).is_file().then_some(info)
}

/// The detector file, checked against the blob id it was downloaded as.
pub fn detector() -> anyhow::Result<Vec<u8>> {
    detector_in(&dir())
}

fn detector_in(dir: &Path) -> anyhow::Result<Vec<u8>> {
    let damaged = || anyhow::anyhow!(l("The downloaded Dubias bank is damaged; download it again", "已下载的 Dubias 指纹库已损坏，请重新下载"));
    let info = info_in(dir).ok_or_else(damaged)?;
    let bytes = std::fs::read(dir.join(DETECTOR_FILE)).map_err(|_| damaged())?;
    if blob_id(&bytes) != info.detector_blob {
        return Err(damaged());
    }
    Ok(bytes)
}

/// Downloads the newest bank from GitHub, unless the copy on disk already is it.
pub fn download(on: &dyn Fn(Progress)) -> anyhow::Result<Outcome> {
    download_from(&Source::github(), &dir(), on)
}

/// Git's id of a file's contents: SHA-1 of "blob <length>\0" and the bytes.
fn blob_id(bytes: &[u8]) -> String {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY);
    ctx.update(format!("blob {}\0", bytes.len()).as_bytes());
    ctx.update(bytes);
    ctx.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn client() -> anyhow::Result<reqwest::blocking::Client> {
    crate::net::client_with(TIMEOUT).map_err(|e| anyhow::anyhow!(e))
}

fn request_failed(e: reqwest::Error) -> anyhow::Error {
    anyhow::anyhow!(tr!("Couldn't reach GitHub: {e}", "无法连接 GitHub：{e}"))
}

/// What to tell the user about a GitHub answer that isn't a success.
fn http_failed(status: reqwest::StatusCode) -> anyhow::Error {
    let code = status.as_u16();
    if matches!(code, 403 | 429) {
        anyhow::anyhow!(tr!(
            "GitHub refused the request (HTTP {code}). Without sign-in its API allows 60 requests an hour per IP address; try again later.",
            "GitHub 拒绝了请求（HTTP {code}）。未登录时它的接口每个 IP 每小时只允许 60 次请求，请稍后再试。"
        ))
    } else {
        anyhow::anyhow!(tr!("GitHub answered HTTP {code}", "GitHub 返回 HTTP {code}"))
    }
}

fn api_json(c: &reqwest::blocking::Client, url: &str) -> anyhow::Result<Value> {
    let resp = c
        .get(url)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .header("user-agent", concat!("AgentPlus/", env!("CARGO_PKG_VERSION")))
        .send()
        .map_err(request_failed)?;
    if !resp.status().is_success() {
        return Err(http_failed(resp.status()));
    }
    let mut text = String::new();
    resp.take(4 << 20).read_to_string(&mut text)?;
    serde_json::from_str(&text).map_err(|_| unexpected("API"))
}

fn unexpected(what: &str) -> anyhow::Error {
    anyhow::anyhow!(tr!("GitHub sent an unexpected answer ({what})", "GitHub 的回答不符合预期（{what}）"))
}

/// A directory listing as name → (blob id, size).
fn listing(v: &Value) -> anyhow::Result<std::collections::HashMap<String, (String, u64)>> {
    let list = v.as_array().ok_or_else(|| unexpected("contents"))?;
    Ok(list
        .iter()
        .filter_map(|e| Some((e["name"].as_str()?.to_string(), (e["sha"].as_str()?.to_string(), e["size"].as_u64()?))))
        .collect())
}

/// A file of the commit, read up to `MAX_FILE` and checked against its blob id. Asks for gzip
/// (the bank shrinks from 20 MB to about 1 MB) and inflates it here.
fn fetch(c: &reqwest::blocking::Client, url: &str, blob: &str, step: &'static str, on: &dyn Fn(Progress)) -> anyhow::Result<Vec<u8>> {
    let resp = c
        .get(url)
        .header("accept-encoding", "gzip")
        .header("user-agent", concat!("AgentPlus/", env!("CARGO_PKG_VERSION")))
        .send()
        .map_err(request_failed)?;
    if !resp.status().is_success() {
        return Err(http_failed(resp.status()));
    }
    let gzip = resp.headers().get("content-encoding").and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("gzip"));
    let total = resp.content_length();
    let mut body = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut resp = resp;
    on(Progress { step, received: 0, total });
    loop {
        let n = resp.read(&mut buf).map_err(|e| anyhow::anyhow!(tr!("Download interrupted: {e}", "下载中断：{e}")))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&buf[..n]);
        if body.len() as u64 > MAX_FILE {
            anyhow::bail!("{}", tr!("Response too large (over {} MB)", "响应太大（超过 {} MB）", MAX_FILE >> 20));
        }
        on(Progress { step, received: body.len() as u64, total });
    }
    if gzip {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(&body[..]).take(MAX_FILE + 1).read_to_end(&mut out).map_err(|_| unexpected("gzip"))?;
        if out.len() as u64 > MAX_FILE {
            anyhow::bail!("{}", tr!("Response too large (over {} MB)", "响应太大（超过 {} MB）", MAX_FILE >> 20));
        }
        body = out;
    }
    if blob_id(&body) != blob {
        anyhow::bail!("{}", tr!("The downloaded file doesn't match GitHub's record ({url})", "下载的文件与 GitHub 的记录不一致（{url}）"));
    }
    Ok(body)
}

/// The part of `unified_bank.json` scoring reads, checked.
fn slim_bank(bytes: &[u8]) -> anyhow::Result<Value> {
    let bad = |path: &str| anyhow::anyhow!(tr!("The Dubias bank is malformed ({path})", "Dubias 指纹库格式不对（{path}）"));
    let v: Value = serde_json::from_slice(bytes).map_err(|_| bad("JSON"))?;
    let text = |o: &Value, k: &str, path: &str| o[k].as_str().filter(|s| !s.is_empty()).map(String::from).ok_or_else(|| bad(path));
    let models = v["models"].as_array().filter(|m| m.len() >= 2).ok_or_else(|| bad("models"))?;
    let mut ids = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(models.len());
    for (i, m) in models.iter().enumerate() {
        let id = text(m, "id", &format!("models[{i}].id"))?;
        if !ids.insert(id.clone()) {
            return Err(bad(&format!("models[{i}].id")));
        }
        let mut o = Map::new();
        o.insert("id".into(), json!(id));
        for k in ["display_name", "family", "family_name"] {
            o.insert(k.into(), json!(text(m, k, &format!("models[{i}].{k}"))?));
        }
        let count = m["response_count"].as_u64().filter(|n| *n > 0).ok_or_else(|| bad(&format!("models[{i}].response_count")))?;
        o.insert("response_count".into(), json!(count));
        out.push(Value::Object(o));
    }
    Ok(json!({
        "schema": text(&v, "schema", "schema")?,
        "built_at": text(&v, "built_at", "built_at")?,
        "models": out,
    }))
}

/// Checks the detector's header against the bank: its format, the bank build it was trained
/// for, and the models in the same order. (The frontend checks the response counts too.)
fn check_detector(bytes: &[u8], bank: &Value) -> anyhow::Result<()> {
    let bad = || anyhow::anyhow!(l("The Dubias detector doesn't match its bank", "Dubias 检测器与指纹库不匹配"));
    let len = bytes.get(..4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or_else(bad)?;
    let header: Value = bytes.get(4..4 + len).and_then(|h| serde_json::from_slice(h).ok()).ok_or_else(bad)?;
    if header["schema"] != DETECTOR_SCHEMA {
        anyhow::bail!("{}", l(
            "Dubias's newest bank uses a format this version of AgentPlus can't read; update AgentPlus",
            "Dubias 最新的指纹库格式这个版本的 AgentPlus 读不了，请更新 AgentPlus"
        ));
    }
    let ids: Vec<&Value> = bank["models"].as_array().map(|m| m.iter().map(|x| &x["id"]).collect()).unwrap_or_default();
    let header_ids: Vec<&Value> = header["model_ids"].as_array().map(|m| m.iter().collect()).unwrap_or_default();
    if header["bank_built_at"] != bank["built_at"] || ids != header_ids {
        return Err(bad());
    }
    Ok(())
}

fn download_from(src: &Source, dir: &Path, on: &dyn Fn(Progress)) -> anyhow::Result<Outcome> {
    let c = client()?;
    on(Progress { step: "check", received: 0, total: None });
    let head = api_json(&c, &format!("{}/repos/{REPO}/commits/{BRANCH}", src.api))?;
    let commit = head["sha"].as_str().filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())).ok_or_else(|| unexpected("commit"))?.to_string();
    let committed_at = head["commit"]["committer"]["date"].as_str().unwrap_or_default().to_string();

    let shared = listing(&api_json(&c, &format!("{}/repos/{REPO}/contents/shared?ref={commit}", src.api))?)?;
    let changed: Vec<&str> = SCORING_FILES.iter().filter(|(name, blob)| shared.get(*name).map(|x| x.0.as_str()) != Some(*blob)).map(|(name, _)| *name).collect();
    if !changed.is_empty() {
        anyhow::bail!("{}", tr!(
            "Dubias changed its scoring code in its newest version ({}: {}), and this version of AgentPlus doesn't have the change yet. Update AgentPlus, or keep using the bank you have.",
            "Dubias 在最新版本（{}）中改了评分代码（{}），这个版本的 AgentPlus 还没有跟进。请更新 AgentPlus，或继续使用已有的指纹库。",
            &commit[..7], changed.join(", ")
        ));
    }

    let data = listing(&api_json(&c, &format!("{}/repos/{REPO}/contents/data?ref={commit}", src.api))?)?;
    let (bank_blob, _) = data.get(BANK_FILE).cloned().ok_or_else(|| unexpected(BANK_FILE))?;
    let (detector_blob, _) = data.get(DETECTOR_FILE).cloned().ok_or_else(|| unexpected(DETECTOR_FILE))?;
    let now = chrono::Utc::now().timestamp_millis();

    // The same files under a newer commit: only the record changes.
    if let Some(mut old) = info_in(dir).filter(|i| i.bank_blob == bank_blob && i.detector_blob == detector_blob) {
        old.commit = commit;
        old.committed_at = committed_at;
        old.checked_at = now;
        save_info(dir, &old)?;
        return Ok(Outcome { info: old, updated: false });
    }

    let raw = |name: &str| format!("{}/{REPO}/{commit}/data/{name}", src.raw);
    let bank = slim_bank(&fetch(&c, &raw(BANK_FILE), &bank_blob, "bank", on)?)?;
    let detector = fetch(&c, &raw(DETECTOR_FILE), &detector_blob, "detector", on)?;
    check_detector(&detector, &bank)?;

    let info = Info {
        repository: REPOSITORY_URL.into(),
        commit,
        committed_at,
        downloaded_at: now,
        checked_at: now,
        bank_blob,
        detector_blob,
        bank,
    };
    std::fs::create_dir_all(dir)?;
    // The detector first: a record naming a detector that isn't there yet reads as damaged.
    crate::util::write_bytes_atomic(&dir.join(DETECTOR_FILE), &detector)?;
    save_info(dir, &info)?;
    Ok(Outcome { info, updated: true })
}

fn save_info(dir: &Path, info: &Info) -> anyhow::Result<()> {
    std::fs::create_dir_all(dir)?;
    crate::util::write_bytes_atomic(&dir.join(INFO), serde_json::to_string(info)?.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn bank_json(ids: &[&str], built: &str) -> Vec<u8> {
        let models: Vec<Value> = ids
            .iter()
            .map(|id| json!({ "id": id, "display_name": id, "family": "gpt", "family_name": "GPT", "response_count": 36, "counts": [1, 2, 3], "sources": {} }))
            .collect();
        serde_json::to_vec(&json!({ "schema": "robust-number-fingerprint-bank", "built_at": built, "models": models, "robust": { "big": vec![0; 64] } })).unwrap()
    }

    fn detector_bin(schema: &str, ids: &[&str], built: &str) -> Vec<u8> {
        let header = serde_json::to_vec(&json!({ "schema": schema, "bank_built_at": built, "model_ids": ids, "response_counts": { "$f32": 0, "n": ids.len() } })).unwrap();
        let mut out = (header.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(&header);
        while !out.len().is_multiple_of(4) {
            out.push(0);
        }
        out.extend(std::iter::repeat_n(0u8, ids.len() * 4));
        out
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        e.write_all(bytes).unwrap();
        e.finish().unwrap()
    }

    /// A fake GitHub: answers API and raw paths from `files` (path → (body, gzip)); counts raw downloads.
    struct Fake {
        base: String,
        downloads: Arc<Mutex<Vec<String>>>,
    }

    fn fake(routes: Vec<(String, Vec<u8>, bool)>) -> Fake {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        let downloads = Arc::new(Mutex::new(Vec::new()));
        let seen = downloads.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let Ok(mut s) = s else { continue };
                let mut buf = [0u8; 8192];
                let n = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = req.split_whitespace().nth(1).unwrap_or("").to_string();
                let found = routes.iter().find(|(p, _, _)| *p == path);
                let _ = match found {
                    Some((_, body, gz)) => {
                        if path.starts_with("/raw/") {
                            seen.lock().unwrap().push(path.clone());
                        }
                        let enc = if *gz { "content-encoding: gzip\r\n" } else { "" };
                        s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n{enc}connection: close\r\n\r\n", body.len()).as_bytes()).and_then(|_| s.write_all(body))
                    }
                    None => s.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"),
                };
            }
        });
        Fake { base, downloads }
    }

    const COMMIT: &str = "99c77bca4a9e07c9d17b9f3e44fd0c274e3356b7";

    /// Routes for a repo at `COMMIT` with these data files and scoring files.
    fn repo(bank: &[u8], detector: &[u8], scoring: &[(&str, &str)], gz: bool) -> Vec<(String, Vec<u8>, bool)> {
        let commit = serde_json::to_vec(&json!({ "sha": COMMIT, "commit": { "committer": { "date": "2026-12-17T11:38:29Z" } } })).unwrap();
        let shared: Vec<Value> = scoring.iter().map(|(n, s)| json!({ "name": n, "sha": s, "size": 1 })).collect();
        let data = json!([
            { "name": BANK_FILE, "sha": blob_id(bank), "size": bank.len() },
            { "name": DETECTOR_FILE, "sha": blob_id(detector), "size": detector.len() },
            { "name": "README.md", "sha": "0".repeat(40), "size": 1 },
        ]);
        let body = |b: &[u8]| if gz { gzip(b) } else { b.to_vec() };
        vec![
            (format!("/api/repos/{REPO}/commits/{BRANCH}"), commit, false),
            (format!("/api/repos/{REPO}/contents/shared?ref={COMMIT}"), serde_json::to_vec(&shared).unwrap(), false),
            (format!("/api/repos/{REPO}/contents/data?ref={COMMIT}"), serde_json::to_vec(&data).unwrap(), false),
            (format!("/raw/{REPO}/{COMMIT}/data/{BANK_FILE}"), body(bank), gz),
            (format!("/raw/{REPO}/{COMMIT}/data/{DETECTOR_FILE}"), body(detector), gz),
        ]
    }

    fn source(f: &Fake) -> Source {
        Source { api: format!("{}/api", f.base), raw: format!("{}/raw", f.base) }
    }

    #[test]
    fn blob_id_is_gits() {
        // `git hash-object` of an empty file and of "hello\n".
        assert_eq!(blob_id(b""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        assert_eq!(blob_id(b"hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
    }

    #[test]
    fn downloads_checks_and_keeps_the_scoring_part() {
        let tmp = tempdir();
        let bank = bank_json(&["gpt-6.3-astra", "gpt-6.2-astra"], "2026-12-17T10:18:43.421Z");
        let det = detector_bin(DETECTOR_SCHEMA, &["gpt-6.3-astra", "gpt-6.2-astra"], "2026-12-17T10:18:43.421Z");
        let f = fake(repo(&bank, &det, SCORING_FILES, true));
        let steps = Mutex::new(Vec::new());
        let out = download_from(&source(&f), &tmp, &|p| steps.lock().unwrap().push(p.step)).unwrap();
        assert!(out.updated);
        assert_eq!(out.info.commit, COMMIT);
        assert_eq!(out.info.committed_at, "2026-12-17T11:38:29Z");
        assert_eq!(out.info.bank["built_at"], "2026-12-17T10:18:43.421Z");
        assert_eq!(
            out.info.bank["models"][0],
            json!({ "id": "gpt-6.3-astra", "display_name": "gpt-6.3-astra", "family": "gpt", "family_name": "GPT", "response_count": 36 })
        );
        let steps = steps.into_inner().unwrap();
        assert_eq!(steps.first(), Some(&"check"));
        assert!(steps.contains(&"bank") && steps.contains(&"detector"));
        assert_eq!(info_in(&tmp), Some(out.info.clone()));
        assert_eq!(detector_in(&tmp).unwrap(), det);

        // The same files again: nothing is downloaded, only the record changes.
        let again = download_from(&source(&f), &tmp, &|_| {}).unwrap();
        assert!(!again.updated);
        assert_eq!(f.downloads.lock().unwrap().len(), 2);
        assert_eq!(again.info.downloaded_at, out.info.downloaded_at);
    }

    #[test]
    fn refuses_changed_scoring_code() {
        let tmp = tempdir();
        let bank = bank_json(&["a", "b"], "t");
        let det = detector_bin(DETECTOR_SCHEMA, &["a", "b"], "t");
        let mut scoring = SCORING_FILES.to_vec();
        scoring[0].1 = "1111111111111111111111111111111111111111";
        let f = fake(repo(&bank, &det, &scoring, false));
        let e = download_from(&source(&f), &tmp, &|_| {}).unwrap_err().to_string();
        assert!(e.contains("shared-detector.ts") && e.contains("99c77bc"), "{e}");
        assert!(f.downloads.lock().unwrap().is_empty());
        assert_eq!(info_in(&tmp), None);
    }

    #[test]
    fn refuses_a_detector_of_another_bank_or_format() {
        let tmp = tempdir();
        let bank = bank_json(&["a", "b"], "t1");
        for det in [detector_bin(DETECTOR_SCHEMA, &["a", "b"], "t0"), detector_bin(DETECTOR_SCHEMA, &["b", "a"], "t1"), detector_bin("shared-detector-v3", &["a", "b"], "t1")] {
            let f = fake(repo(&bank, &det, SCORING_FILES, false));
            assert!(download_from(&source(&f), &tmp, &|_| {}).is_err());
            assert_eq!(info_in(&tmp), None);
        }
    }

    #[test]
    fn refuses_a_file_that_differs_from_its_blob() {
        let tmp = tempdir();
        let bank = bank_json(&["a", "b"], "t");
        let det = detector_bin(DETECTOR_SCHEMA, &["a", "b"], "t");
        let mut routes = repo(&bank, &det, SCORING_FILES, false);
        routes[4].1.push(0);
        let f = fake(routes);
        assert!(download_from(&source(&f), &tmp, &|_| {}).is_err());
        assert_eq!(info_in(&tmp), None);
    }

    #[test]
    fn slim_bank_names_what_is_malformed() {
        let err = |v: Value| slim_bank(&serde_json::to_vec(&v).unwrap()).unwrap_err().to_string();
        let m = |id: &str| json!({ "id": id, "display_name": id, "family": "f", "family_name": "F", "response_count": 36 });
        assert!(err(json!({ "schema": "s", "built_at": "t", "models": [m("a")] })).contains("models"));
        assert!(err(json!({ "schema": "s", "built_at": "t", "models": [m("a"), m("a")] })).contains("models[1].id"));
        assert!(err(json!({ "schema": "s", "models": [m("a"), m("b")] })).contains("built_at"));
        let mut bad = m("b");
        bad["response_count"] = json!(0);
        assert!(err(json!({ "schema": "s", "built_at": "t", "models": [m("a"), bad] })).contains("models[1].response_count"));
    }

    #[test]
    fn a_detector_changed_on_disk_reads_as_damaged() {
        let tmp = tempdir();
        let bank = bank_json(&["a", "b"], "t");
        let det = detector_bin(DETECTOR_SCHEMA, &["a", "b"], "t");
        let f = fake(repo(&bank, &det, SCORING_FILES, false));
        download_from(&source(&f), &tmp, &|_| {}).unwrap();
        std::fs::write(tmp.join(DETECTOR_FILE), b"x").unwrap();
        assert!(detector_in(&tmp).is_err());
        std::fs::remove_file(tmp.join(DETECTOR_FILE)).unwrap();
        assert_eq!(info_in(&tmp), None);
    }

    /// The real thing: `cargo test real_github -- --ignored` (network; uses GitHub's API quota).
    #[test]
    #[ignore]
    fn real_github() {
        let tmp = tempdir();
        let out = download_from(&Source::github(), &tmp, &|_| {}).unwrap();
        assert!(out.updated);
        let n = out.info.bank["models"].as_array().unwrap().len();
        assert!(n > 50, "{n} models");
        assert!(detector_in(&tmp).unwrap().len() > 1 << 20);
        eprintln!("{} ({}): {n} models, built {}", out.info.commit, out.info.committed_at, out.info.bank["built_at"]);
    }

    fn tempdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("agp-dubias-{:x}-{:?}", chrono::Utc::now().timestamp_micros(), std::thread::current().id()).replace(['(', ')'], ""));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
}
