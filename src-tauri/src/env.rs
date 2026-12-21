//! Which machine's configs AgentPlus edits: this user (Windows, macOS), or a WSL distro.
//! The choice lives in `~/.agentplus/store.json` ("env") on the Windows side.

use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use crate::process::output_within;
use std::process::Command;
use std::time::Duration;
use std::sync::{Mutex, RwLock};

#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    Windows,
    Wsl { distro: String, unix_home: String },
}

/// A WSL UNC path, including the older `wsl$` host and canonical Windows prefixes.
pub(crate) fn wsl_path(s: &str) -> Option<(String, String)> {
    let p = s.replace('\\', "/");
    let p = p.strip_prefix("//?/UNC/").map(|s| format!("//{s}")).unwrap_or(p);
    let mut parts = p.strip_prefix("//")?.splitn(3, '/');
    let host = parts.next()?;
    if !host.eq_ignore_ascii_case("wsl.localhost") && !host.eq_ignore_ascii_case("wsl$") {
        return None;
    }
    let distro = parts.next()?;
    Some((distro.into(), format!("/{}", parts.next().unwrap_or_default())))
}

impl Target {
    /// A path as the agent sees it, rather than the UNC path used to open it on Windows.
    pub(crate) fn config_path(&self, path: &str) -> String {
        if let Self::Wsl { distro, unix_home } = self {
            if let Some((d, p)) = wsl_path(path) {
                if d.eq_ignore_ascii_case(distro) {
                    return p;
                }
            }
            if let Some(p) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
                return format!("{}/{}", unix_home.trim_end_matches('/'), p.replace('\\', "/"));
            }
        }
        path.to_string()
    }

    /// Windows paths ignore case; paths inside a Linux filesystem do not.
    pub(crate) fn path_key(&self, path: &str) -> String {
        let p = self.config_path(path).replace('\\', "/").trim_end_matches('/').to_string();
        if let Some((distro, unix)) = wsl_path(&p) {
            return format!("//wsl.localhost/{}{unix}", distro.to_lowercase());
        }
        if cfg!(windows) && !(matches!(self, Self::Wsl { .. }) && p.starts_with('/') && !p.starts_with("//")) {
            p.to_lowercase()
        } else {
            p
        }
    }
}

static CURRENT: RwLock<Option<Target>> = RwLock::new(None);
/// An apply keeps its target from changing while it resolves keys and writes files.
static OPERATIONS: Mutex<()> = Mutex::new(());

pub fn with_target<T>(expected: &str, f: impl FnOnce() -> Result<T>) -> Result<T> {
    let _guard = crate::util::lock(&OPERATIONS);
    require_target(expected, &id())?;
    f()
}

fn require_target(expected: &str, actual: &str) -> Result<()> {
    if expected != actual {
        anyhow::bail!("{}", crate::i18n::l(
            "The environment changed. Reload its configs before applying changes",
            "环境已切换，请重新加载配置后再应用修改",
        ));
    }
    Ok(())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EnvInfo {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub current: bool,
}

/// A distro that is shut down takes a few seconds to boot on the first call.
const WSL_TIMEOUT: Duration = Duration::from_secs(30);

/// Environment id of this Windows user; a distro's is `wsl:<distro>` (`wsl_id`).
const WINDOWS: &str = "windows";
const WSL_PREFIX: &str = "wsl:";

fn wsl_id(distro: &str) -> String {
    format!("{WSL_PREFIX}{distro}")
}

/// Label of this machine's own environment (its id stays "windows" on every system).
fn windows_label() -> &'static str {
    use crate::i18n::l;
    if cfg!(windows) {
        l("This PC · Windows", "本机 · Windows")
    } else if cfg!(target_os = "macos") {
        l("This Mac · macOS", "本机 · macOS")
    } else {
        l("This PC · Linux", "本机 · Linux")
    }
}

fn wsl_label(distro: &str) -> String {
    format!("WSL · {distro}")
}

/// A Linux path inside a distro, as a path Windows can open (`\\wsl.localhost\<distro>\…`).
fn wsl_unc(distro: &str, unix: &str) -> PathBuf {
    let mut p = PathBuf::from(format!(r"\\wsl.localhost\{distro}\"));
    for part in unix.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

/// Runs `sh -c script` in a distro (booting it if needed). None when wsl.exe fails or times out.
fn wsl_run(distro: &str, script: &str) -> Option<std::process::Output> {
    output_within(Command::new("wsl.exe").args(["-d", distro, "-e", "sh", "-c", script]), WSL_TIMEOUT)
}

fn load() -> Target {
    let s = crate::store::load();
    let e = s.get("env");
    let id = e.and_then(|e| e.get("id")).and_then(|v| v.as_str()).unwrap_or(WINDOWS);
    let home = e.and_then(|e| e.get("home")).and_then(|v| v.as_str());
    match (id.strip_prefix(WSL_PREFIX), home) {
        (Some(d), Some(h)) if !d.is_empty() && h.starts_with('/') => Target::Wsl { distro: d.into(), unix_home: h.into() },
        _ => Target::Windows,
    }
}

pub fn current() -> Target {
    if let Some(t) = CURRENT.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return t;
    }
    let t = load();
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = Some(t.clone());
    t
}

pub fn is_wsl() -> bool {
    matches!(current(), Target::Wsl { .. })
}

pub fn id() -> String {
    match current() {
        Target::Windows => WINDOWS.into(),
        Target::Wsl { distro, .. } => wsl_id(&distro),
    }
}

/// The environment for diagnostics (the exported log's header): `id()`, except that this
/// machine's own environment is `native` off Windows, where its id "windows" would mislead.
pub fn diagnostic_id() -> String {
    diagnostic_name(&id(), cfg!(windows))
}

fn diagnostic_name(id: &str, on_windows: bool) -> String {
    if id == WINDOWS && !on_windows {
        "native".into()
    } else {
        id.into()
    }
}

pub fn label() -> String {
    match current() {
        Target::Windows => windows_label().into(),
        Target::Wsl { distro, .. } => wsl_label(&distro),
    }
}

/// Home folder of the target, as a path Windows can open.
pub fn home() -> PathBuf {
    match current() {
        Target::Windows => dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")),
        Target::Wsl { distro, unix_home } => wsl_unc(&distro, &unix_home),
    }
}

/// A path typed by the user: "~/x", a Linux path inside WSL ("/home/me/.codex"),
/// or a plain Windows / UNC path.
pub fn resolve_path(s: &str) -> PathBuf {
    let s = s.trim();
    if let Some(rest) = s.strip_prefix("~/").or_else(|| s.strip_prefix("~\\")) {
        // util::home: the same folder, but it follows a test home.
        return crate::util::home().join(rest.replace('\\', "/"));
    }
    if let (Target::Wsl { distro, .. }, true) = (current(), s.starts_with('/')) {
        return wsl_unc(&distro, s);
    }
    PathBuf::from(s)
}

/// An environment variable of the agent's environment, for its config (a config folder, a
/// key variable). That is this process's environment on Windows; in WSL mode the agent runs
/// in the distro's shell, whose variables AgentPlus can't see, so it is None. Empty is None.
pub fn agent_var(name: &str) -> Option<String> {
    #[cfg(test)]
    if crate::util::test_home().is_some() {
        return test_var(name).filter(|v| !v.is_empty());
    }
    if is_wsl() {
        return None;
    }
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// Runs a command inside the current WSL distro; None on failure or outside WSL.
pub fn wsl_sh(script: &str) -> Option<String> {
    let Target::Wsl { distro, .. } = current() else { return None };
    wsl_sh_in(&distro, script)
}

/// Runs a command inside `distro`; None on failure.
pub fn wsl_sh_in(distro: &str, script: &str) -> Option<String> {
    if !cfg!(windows) {
        return None;
    }
    let out = wsl_run(distro, script)?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Installed distros (Docker's internal ones are skipped); none outside Windows.
fn distros() -> Vec<String> {
    if !cfg!(windows) {
        return vec![];
    }
    let Some(out) = output_within(Command::new("wsl.exe").args(["-l", "-q"]), Duration::from_secs(10)) else { return vec![] };
    // wsl.exe prints UTF-16LE.
    let units: Vec<u16> = out.stdout.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
        .lines()
        .map(|l| l.trim().trim_matches('\u{feff}').to_string())
        .filter(|l| !l.is_empty() && !l.starts_with("docker-desktop"))
        .collect()
}

pub fn list() -> Vec<EnvInfo> {
    let cur = id();
    let mut v = vec![EnvInfo {
        id: WINDOWS.into(),
        label: windows_label().into(),
        detail: dirs::home_dir().map(|h| h.to_string_lossy().to_string()).unwrap_or_default(),
        current: cur == WINDOWS,
    }];
    for d in distros() {
        let id = wsl_id(&d);
        v.push(EnvInfo {
            current: cur == id,
            id,
            label: wsl_label(&d),
            detail: crate::i18n::l(
                "Configs of CLI agents (Codex, Claude Code, OpenCode…) and Codex sessions; ZCode and MiMo Desktop are Windows-only",
                "CLI Agent（Codex、Claude Code、OpenCode 等）的配置与 Codex 会话；ZCode、MiMo Desktop 只在 Windows 上",
            )
            .into(),
        });
    }
    v
}

/// Switches the target. For WSL, asks the distro for its $HOME (starts it if needed).
pub fn set(id: &str) -> Result<()> {
    let target = if id == WINDOWS {
        Target::Windows
    } else if let Some(d) = id.strip_prefix(WSL_PREFIX) {
        if !distros().iter().any(|x| x == d) {
            return Err(anyhow!(tr!("WSL distro not found: {d}", "没有找到 WSL 发行版 {d}")));
        }
        // The exit status is not checked: only a printed absolute path counts.
        let out = wsl_run(d, "printf %s \"$HOME\"")
            .ok_or_else(|| anyhow!(tr!("WSL distro {d} failed to start or timed out", "启动 WSL 发行版 {d} 失败或超时")))?;
        let h = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !h.starts_with('/') {
            return Err(anyhow!(tr!("Failed to read HOME in {d}", "读取 {d} 的 HOME 失败")));
        }
        Target::Wsl { distro: d.into(), unix_home: h }
    } else {
        return Err(anyhow!(tr!("Unknown environment {id}", "未知环境 {id}")));
    };
    // Wait for an apply to finish resolving and writing in its original environment.
    let _guard = crate::util::lock(&OPERATIONS);
    // Runs off the main thread (set_env is async), so load and save under the store lock.
    crate::store::update(|s| {
        s["env"] = match &target {
            Target::Windows => json!({ "id": WINDOWS }),
            Target::Wsl { distro, unix_home } => json!({ "id": wsl_id(distro), "home": unix_home }),
        };
        Ok(())
    })?;
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = Some(target);
    Ok(())
}

#[cfg(test)]
pub fn force(t: Target) {
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = Some(t);
}

#[cfg(test)]
thread_local! {
    static TEST_VARS: std::cell::RefCell<Vec<(String, String)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Tests: the agent's environment variables on this thread while a `util::TestHome` is set
/// (the real process environment is never read then).
#[cfg(test)]
pub fn set_test_vars(vars: &[(&str, &str)]) {
    TEST_VARS.with(|v| *v.borrow_mut() = vars.iter().map(|(k, x)| (k.to_string(), x.to_string())).collect());
}

#[cfg(test)]
pub fn test_var(name: &str) -> Option<String> {
    TEST_VARS.with(|v| v.borrow().iter().find(|(k, _)| k == name).map(|(_, x)| x.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_name_the_native_environment_off_windows() {
        assert_eq!(diagnostic_name("windows", true), "windows");
        assert_eq!(diagnostic_name("windows", false), "native");
        assert_eq!(diagnostic_name("wsl:Ubuntu", true), "wsl:Ubuntu");
    }

    #[test]
    fn writes_require_the_environment_that_supplied_the_draft() {
        assert!(require_target("windows", "windows").is_ok());
        assert!(require_target("wsl:Ubuntu", "wsl:Ubuntu").is_ok());
        assert!(require_target("windows", "wsl:Ubuntu").is_err());
        assert!(require_target("wsl:Ubuntu", "wsl:Debian").is_err());
        assert!(require_target("", "windows").is_err());
    }

    #[test]
    fn a_stale_target_never_runs_the_write() {
        let _h = crate::util::TestHome::new("env-stale-write");
        let wrote = std::cell::Cell::new(false);
        let result = with_target("invalid-test-environment", || {
            wrote.set(true);
            Ok(())
        });
        assert!(result.is_err());
        assert!(!wrote.get());
    }

    #[test]
    fn agent_paths_round_trip_wsl_unc_aliases_without_folding_linux_case() {
        let t = Target::Wsl { distro: "Ubuntu".into(), unix_home: "/home/me".into() };
        let unix = "/home/me/.codex/skills/PDF/SKILL.md";
        for path in [
            r"\\wsl.localhost\Ubuntu\home\me\.codex\skills\PDF\SKILL.md",
            r"\\wsl$\Ubuntu\home\me\.codex\skills\PDF\SKILL.md",
            r"\\?\UNC\wsl.localhost\Ubuntu\home\me\.codex\skills\PDF\SKILL.md",
            "//WSL.LOCALHOST/ubuntu/home/me/.codex/skills/PDF/SKILL.md",
        ] {
            assert_eq!(t.config_path(path), unix);
            assert_eq!(t.path_key(path), t.path_key(unix));
        }
        assert_eq!(t.path_key("~/.codex/skills/PDF/SKILL.md"), unix);
        assert_ne!(t.path_key(unix), t.path_key(&unix.to_lowercase()));
        assert_ne!(t.path_key(r"\\wsl.localhost\Debian\home\me\.codex\skills\PDF\SKILL.md"), unix);
        assert_eq!(Target::Windows.config_path(r"C:\Users\me\SKILL.md"), r"C:\Users\me\SKILL.md");
        assert_ne!(Target::Windows.path_key(r"\\wsl$\Ubuntu\home\me\PDF"), Target::Windows.path_key(r"\\wsl$\Ubuntu\home\me\pdf"));
    }
}
