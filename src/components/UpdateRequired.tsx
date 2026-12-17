import { api } from "../api";
import { fmtSize } from "../format";
import { t } from "../i18n";
import { RELEASES_URL, installUpdate, updateBusy, updateRequired, useUpdate } from "../updater";
import { ErrorBox } from "./controls";
import { Icon } from "./icons";
import { Modal } from "./Modal";

const stay = () => undefined;

/**
 * The release says this version is below its minimum (latest.json's `min_version`): covers the
 * whole window until the update is installed. It can't be closed; the only ways out are
 * installing it, downloading it by hand, or quitting.
 */
export function UpdateRequired() {
  const u = useUpdate();
  const info = updateRequired(u);
  if (!info) return null;
  const busy = updateBusy(u);
  const pct = u.kind === "downloading" ? (u.total ? u.done / u.total : null) : u.kind === "installing" ? 1 : null;
  const status =
    u.kind === "downloading" ? t("updateRequired.downloading", { pct: u.total ? `${Math.floor((u.done / u.total) * 100)}%` : fmtSize(u.done) })
    : u.kind === "installing" ? t("updateRequired.installing")
    : null;
  const openRelease = () => { api.openUrl(`${RELEASES_URL}/tag/v${info.version}`).catch(() => undefined); };
  const foot = (
    <>
      <button className="btn" disabled={busy} onClick={() => { api.quitApp().catch(() => undefined); }}>{t("updateRequired.quit")}</button>
      <span className="grow" />
      {u.kind === "error" && <button className="btn" onClick={openRelease}><Icon.external size={13} />{t("updateRequired.download")}</button>}
      {/* Focus moves here, away from whatever was focused behind the dialog. */}
      <button className="btn primary" disabled={busy} autoFocus onClick={() => { installUpdate(); }}>
        <Icon.download size={13} />{t(u.kind === "error" ? "updateRequired.retry" : "updateRequired.update")}
      </button>
    </>
  );
  return (
    <Modal label={t("updateRequired.title")} onClose={stay} busy backdropClose={false} role="alertdialog"
      className="confirm update-required" bgClassName="update-required-bg" bare foot={foot}>
      <div className="confirm-body">
        <span className="confirm-icon"><Icon.download /></span>
        <div className="grow minw0">
          <div className="confirm-title">{t("updateRequired.title")}</div>
          <div className="confirm-msg">{t("updateRequired.message", { current: info.current, version: info.version })}</div>
          {pct !== null && <div className="upd-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}><span style={{ width: `${pct * 100}%` }} /></div>}
          {status && <div className="muted small" role="status">{status}</div>}
          {u.kind === "error" && <ErrorBox text={u.error} alert />}
          {info.notes && !busy && (
            <div className="upd-notes">
              <div className="tiny muted strong">{t("updateRequired.notes")}</div>
              <div className="small">{info.notes}</div>
            </div>
          )}
          {!busy && u.kind !== "error" && <div className="tiny muted upd-hint">{t("updateRequired.hint")}</div>}
        </div>
      </div>
    </Modal>
  );
}
