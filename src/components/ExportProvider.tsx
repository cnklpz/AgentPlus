import { useState } from "react";
import { api } from "../api";
import { useLoad } from "../hooks";
import { t, tn, useLang } from "../i18n";
import { scrub } from "../privacy";
import { API_LABEL, type ExportSource } from "../services";
import { type Flash, errText } from "../util";
import { Dropdown } from "./Dropdown";
import { ErrorBox, Kv, ToggleRow } from "./controls";
import { Icon } from "./icons";
import { Modal } from "./Modal";

/** Exports one provider as an import link, copied or saved to a file, for another AgentPlus. */
export function ExportProviderDialog({ sources, flash, onClose }: { sources: ExportSource[]; flash: Flash; onClose: () => void }) {
  const lang = useLang();
  const [at, setAt] = useState(0);
  const [withKey, setWithKey] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = sources[at];
  // Ready before the click: a webview may refuse the clipboard once a click is a request old.
  const { data, error } = useLoad(() => api.exportProvider(s.agent, s.provider, s.hasKey && withKey), [s, withKey, lang], { clear: true });

  /** It has a key, but not one that can be read (a keychain, an unset variable…). */
  const unreadable = s.hasKey && withKey && !!data && !data.hasKey;

  const copy = () => {
    if (!data) return;
    setErr(null);
    navigator.clipboard.writeText(data.link).then(() => {
      flash(t("exportProvider.copied"));
      onClose();
    }, () => setErr(t("common.copyFailed")));
  };
  const save = async () => {
    if (!data || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const msg = await api.saveProviderExport(s.name, data.link);
      if (msg) {
        flash(msg);
        onClose();
        return;
      }
    } catch (e) {
      setErr(errText(e));
    }
    setSaving(false);
  };

  const foot = (
    <>
      <span className="grow" />
      <button className="btn" disabled={saving} onClick={onClose}>{t("common.cancel")}</button>
      <button className="btn" disabled={!data || saving} onClick={() => { void save(); }}><Icon.download />{t("exportProvider.save")}</button>
      <button className="btn primary" disabled={!data || saving} onClick={copy}><Icon.copy />{t("common.copy")}</button>
    </>
  );
  const problem = err ?? error;
  return (
    <Modal label={t("exportProvider.title")} title={t("exportProvider.title")} busy={saving} onClose={onClose} foot={foot}>
      {sources.length > 1 && (
        <div className="field">
          <span className="field-label">{t("common.provider")}</span>
          <Dropdown disabled={saving} value={String(at)} label={t("common.provider")} onChange={(v) => { setAt(Number(v)); setErr(null); }}
            options={sources.map((x, i) => ({ value: String(i), label: x.name, hint: [API_LABEL[x.api], x.keyHint].filter(Boolean).join(" · ") }))} />
        </div>
      )}
      <div>
        {sources.length === 1 && <Kv label={t("common.name")}>{s.name}</Kv>}
        <Kv label={t("common.baseUrl")}><span className="mono">{scrub(s.baseUrl)}</span></Kv>
        <Kv label={t("exportProvider.api")}>{API_LABEL[s.api]}</Kv>
        <Kv label={t("common.models")}>{!data ? "…" : data.models ? tn("common.modelCount", data.models) : t("exportProvider.noModels")}</Kv>
      </div>
      {s.hasKey
        ? <ToggleRow icon={<Icon.key size={16} />} title={t("exportProvider.withKey")} keepHint on={withKey && !unreadable} disabled={saving || unreadable} onChange={setWithKey}
            hint={t(unreadable ? "exportProvider.keyUnreadable" : withKey ? "exportProvider.withKeyOn" : "exportProvider.withKeyOff")} />
        : <span className="muted small">{t("exportProvider.noKey")}</span>}
      <span className="muted small hint">{t("exportProvider.how")}</span>
      {problem && <ErrorBox text={problem} />}
    </Modal>
  );
}
