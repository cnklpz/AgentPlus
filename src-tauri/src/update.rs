//! Self-update from GitHub Releases through tauri-plugin-updater. The endpoint (the release's
//! `latest.json`) and the public key that installers must be signed with are in tauri.conf.json.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The update found by the last check; installing uses exactly this one.
#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

static INSTALLING: AtomicBool = AtomicBool::new(false);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    /// Release notes (Markdown, as written on the GitHub release).
    pub notes: Option<String>,
    /// RFC 3339, when the release says.
    pub date: Option<String>,
    /// The running version is older than the release's `min_version`: it must update before it
    /// can be used (the frontend blocks the window until it does).
    pub mandatory: bool,
}

#[derive(serde::Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Progress {
    Download { done: u64, total: Option<u64> },
    /// Downloaded and verified; the installer is starting (on Windows the app then exits).
    Install,
}

fn info(u: &Update) -> UpdateInfo {
    UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone().filter(|s| !s.trim().is_empty()),
        date: u.raw_json.get("pub_date").and_then(|v| v.as_str()).map(String::from),
        mandatory: mandatory(&u.raw_json, &u.current_version),
    }
}

/// latest.json's optional `min_version` (written from src-tauri/update-policy.json): versions
/// before it must update. A missing or unreadable value never forces an update.
fn mandatory(raw: &serde_json::Value, current: &str) -> bool {
    let parse = |v: &str| semver::Version::parse(v.trim().trim_start_matches(['v', 'V'])).ok();
    match (raw.get("min_version").and_then(|v| v.as_str()).and_then(parse), parse(current)) {
        (Some(min), Some(cur)) => cur < min,
        _ => false,
    }
}

/// A newer release, or `None` when this is the latest.
#[tauri::command]
pub async fn update_check(app: AppHandle, pending: State<'_, Pending>) -> Result<Option<UpdateInfo>, String> {
    let fail = |e: tauri_plugin_updater::Error| {
        crate::applog::warn("update", format!("check failed: {e:?}"));
        tr!("Update check failed: {e}", "检查更新失败：{e}")
    };
    let started = Instant::now();
    let updater = app.updater_builder().timeout(Duration::from_secs(30)).build().map_err(fail)?;
    let found = updater.check().await.map_err(fail)?;
    let secs = started.elapsed().as_secs_f32();
    match &found {
        Some(u) => crate::applog::info("update", format!("{} available (running {}, {secs:.1}s)", u.version, u.current_version)),
        None => crate::applog::info("update", format!("up to date ({secs:.1}s)")),
    }
    let out = found.as_ref().map(info);
    *pending.0.lock().unwrap() = found;
    Ok(out)
}

/// Downloads the update found by the last check, verifies its signature and installs it.
/// Windows: the installer runs in passive mode, this process exits and the new version starts.
/// Elsewhere the app restarts itself once the new bundle is in place.
#[tauri::command]
pub async fn update_install(app: AppHandle, pending: State<'_, Pending>, on_progress: Channel<Progress>) -> Result<(), String> {
    let update = pending.0.lock().unwrap().clone().ok_or(crate::i18n::l("No update to install; check for updates first", "没有待安装的更新，请先检查更新"))?;
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err(crate::i18n::l("An update is already being installed", "正在安装更新").into());
    }
    let r = install(&update, &on_progress).await;
    INSTALLING.store(false, Ordering::SeqCst);
    r?;
    app.restart();
}

async fn install(update: &Update, on_progress: &Channel<Progress>) -> Result<(), String> {
    let mut done = 0u64;
    let mut last = Instant::now() - Duration::from_secs(1);
    let bytes = update
        .download(
            |chunk, total| {
                done += chunk as u64;
                // A few updates a second is plenty for a progress bar.
                if last.elapsed() >= Duration::from_millis(100) || total == Some(done) {
                    last = Instant::now();
                    let _ = on_progress.send(Progress::Download { done, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| {
            crate::applog::warn("update", format!("download of {} failed: {e:?}", update.version));
            tr!("Download failed: {e}", "下载更新失败：{e}")
        })?;
    let _ = on_progress.send(Progress::Install);
    update.install(bytes).map_err(|e| tr!("Install failed: {e}", "安装更新失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::mandatory;
    use serde_json::json;

    #[test]
    fn older_than_min_version_must_update() {
        let raw = json!({ "version": "0.7.0", "min_version": "0.6.8" });
        assert!(mandatory(&raw, "0.6.7"));
        assert!(mandatory(&raw, "0.5.10"));
        // A pre-release comes before its release.
        assert!(mandatory(&raw, "0.6.8-rc.1"));
    }

    #[test]
    fn min_version_itself_and_newer_need_not() {
        let raw = json!({ "min_version": "0.6.8" });
        assert!(!mandatory(&raw, "0.6.8"));
        assert!(!mandatory(&raw, "0.6.9"));
        assert!(!mandatory(&raw, "1.0.0"));
    }

    #[test]
    fn a_v_prefix_and_spaces_are_accepted() {
        assert!(mandatory(&json!({ "min_version": " v0.6.8 " }), "0.6.7"));
    }

    #[test]
    fn missing_or_unreadable_values_never_force() {
        assert!(!mandatory(&json!({ "version": "0.7.0" }), "0.1.0"));
        assert!(!mandatory(&json!({ "min_version": null }), "0.1.0"));
        assert!(!mandatory(&json!({ "min_version": 7 }), "0.1.0"));
        assert!(!mandatory(&json!({ "min_version": "soon" }), "0.1.0"));
        assert!(!mandatory(&json!({ "min_version": "0.6" }), "0.1.0"));
        assert!(!mandatory(&json!({ "min_version": "0.6.8" }), "dev"));
    }
}
