import { useEffect, useRef, useState } from "react";
import { type ImportItem, type ImportRequest, api } from "../api";
import { Icon } from "./icons";
import { Modal } from "./Modal";
import { ErrorBox } from "./controls";
import { t } from "../i18n";
import { scrubHost } from "../privacy";
import { errText } from "../util";

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Top of an add-provider dialog filled in from an import link: where it came from. */
export function ImportNote({ req }: { req: ImportRequest }) {
  return (
    <div className="import-note">
      <Icon.link size={16} />
      <div className="grow minw0">
        <div className="small strong">
          {t(req.source === "ccswitch" ? "importLink.fromCcswitch" : "importLink.fromAgentplus", { host: scrubHost(host(req.homepage ?? req.baseUrl)) })}
        </div>
        <div className="tiny muted">{t("importLink.check")}</div>
      </div>
      {req.homepage?.startsWith("https://") && (
        <button type="button" className="btn small" onClick={() => api.openUrl(req.homepage!).catch(() => undefined)}>
          <Icon.external size={12} />{t("importLink.homepage")}
        </button>
      )}
    </div>
  );
}

/** No exported file is longer than this (the backend takes links up to 64 KB). */
const MAX_FILE = 256 * 1024;

/** The import link in a file's text: its first line that is one, else all of it (for the backend to refuse). */
export function linkIn(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^(agentplus|ccswitch):\/\//i.test(l)) ?? text.trim();
}

/** Import a provider from a file the export dialog saved, or from a pasted link (also the "Import to CC Switch" kind). */
export function ImportLinkDialog({ onImport, onClose }: { onImport: (item: ImportItem) => void; onClose: () => void }) {
  const [link, setLink] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);

  // Closed (also by an environment switch) while the link was being read: drop it.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const go = async (read: () => string | Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const item = await api.parseImportLink(await read());
      if (open.current) onImport(item);
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };

  const paste = () => { if (link.trim()) void go(() => linkIn(link)); };

  const foot = (
    <>
      <button className="btn" disabled={busy} onClick={() => file.current?.click()}><Icon.folder />{t("importLink.chooseFile")}</button>
      <input ref={file} type="file" accept=".txt,text/plain" hidden onChange={(e) => {
        const f = e.target.files?.[0];
        // Picking the same file again must count as a change.
        e.target.value = "";
        if (f) void go(async () => linkIn(await f.slice(0, MAX_FILE).text()));
      }} />
      <span className="grow" />
      <button className="btn" onClick={onClose}>{t("common.cancel")}</button>
      <button className="btn primary" disabled={!link.trim() || busy} onClick={paste}>{t("importLink.next")}</button>
    </>
  );
  return (
    <Modal label={t("importLink.title")} title={t("importLink.title")} onClose={onClose} foot={foot}>
      <div className="field">
        <label htmlFor="il-link">{t("importLink.linkLabel")}</label>
        <textarea id="il-link" ref={first} className="input mono sensitive import-link-input" rows={4} spellCheck={false} value={link}
          placeholder="ccswitch://v1/import?resource=provider&app=claude&name=…"
          onChange={(e) => { setLink(e.target.value); setErr(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); paste(); } }} />
        <em className="muted tiny">{t("importLink.fileHint")}</em>
        <em className="muted tiny hint">{t("importLink.linkHint")}</em>
      </div>
      {err && <ErrorBox text={err} />}
    </Modal>
  );
}
