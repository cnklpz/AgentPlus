import { useMemo, useState } from "react";
import type { AgentState } from "../api";
import { API_LABEL, type Station, type Use, USE_LABEL, liveUses, splitStations, writableAgents } from "../services";
import { AgentIcon, GatewayTile, Icon } from "./icons";
import { Avatar, Bars, type Latency, latencyText, latencyTone, stationColor } from "./ProviderCard";
import { type TKey, t, tn } from "../i18n";
import { scrubHost } from "../privacy";
import { joinList } from "../format";
import { onActivateKey } from "../util";

interface Props {
  agents: AgentState[];
  stations: Station[];
  /** Group key → uses that reach the group through a gateway forward. */
  viaGateway: Map<string, Use[]>;
  latency: Record<string, Latency>;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onAdd: () => void;
  /** Paste an import link (agentplus:// / ccswitch://). */
  onImportLink: () => void;
  onTestAll: () => void;
  onTestOne: (url: string) => void;
  onAttribution?: () => void;
  envLabel: string;
}

type Filter = "all" | "used" | "idle";

const FILTERS: [Filter, TKey][] = [["all", "providersHub.filterAll"], ["used", "providersHub.filterUsed"], ["idle", "providersHub.filterIdle"]];


/** Every provider in one place, by station (host) and its groups. Address and key live here; model lists live in each agent. */
export function ProvidersHub({ agents, stations, viaGateway, latency, selected, onSelect, onAdd, onImportLink, onTestAll, onTestOne, onAttribution, envLabel }: Props) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const shown = writableAgents(agents);

  const { relays, accounts } = splitStations(stations);
  const used = (s: Station) => s.groups.some((g) => liveUses(g).length > 0 || viaGateway.has(g.key));

  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return relays.filter((s) => {
      if (filter === "used" && !used(s)) return false;
      if (filter === "idle" && used(s)) return false;
      return !k || s.name.toLowerCase().includes(k) || s.host.includes(k)
        || s.groups.some((g) => g.name.toLowerCase().includes(k) || g.baseUrl.toLowerCase().includes(k) || g.uses.some((u) => u.p?.name.toLowerCase().includes(k)));
    });
  }, [relays, q, filter, viaGateway]);

  const counts = { all: relays.length, used: relays.filter(used).length, idle: relays.filter((s) => !used(s)).length };

  return (
    <main className="page">
      <div className="page-top">
        <div className="page-head">
          <span className="page-icon"><Icon.layers size={20} /></span>
          <div className="page-title">
            <h1>{t("common.providers")}</h1>
            <span className="muted small hint">{t("providersHub.intro", { env: envLabel })}</span>
          </div>
          {onAttribution && <button className="btn" onClick={onAttribution}><Icon.pulse />{t("app.attributionTest")}</button>}
          <button className="btn" onClick={onTestAll}><Icon.pulse />{t("providersHub.testLatency")}</button>
          <button className="btn" onClick={onImportLink} title={t("providersHub.importLinkHint")}><Icon.link />{t("providersHub.importLink")}</button>
          <button className="btn primary" onClick={onAdd}><Icon.plus />{t("common.addProvider")}</button>
        </div>
        <div className="toolbar">
          <div className="seg" role="tablist" aria-label={t("common.filter")}>
            {FILTERS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={filter === id} className={filter === id ? "on" : ""} onClick={() => setFilter(id)}>
                {t(label)}<b>{counts[id]}</b>
              </button>
            ))}
          </div>
          <label className="search-box">
            <Icon.search size={13} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("providersHub.searchPlaceholder")} />
          </label>
        </div>
      </div>

      <div className="page-body">
        <div className="hgrid">
          {list.map((s) => {
            const lat = s.baseUrl ? latencyText(latency[s.baseUrl]) : { text: "", level: 0 };
            const extra = s.groups.length - 4;
            return (
              <section
                key={s.key}
                className={`hcard${selected === s.key ? " selected" : ""}`}
                data-url={s.baseUrl ?? undefined}
                data-ctx="station"
                data-station={s.key}
                tabIndex={0}
                role="button"
                aria-pressed={selected === s.key}
                onClick={() => onSelect(selected === s.key ? null : s.key)}
                onKeyDown={onActivateKey(() => onSelect(selected === s.key ? null : s.key))}
              >
                <div className="hcard-head">
                  <Avatar name={s.name} color={stationColor(s)} />
                  <span className="pcard-title">
                    <span className="pcard-name"><span className="ellipsis" title={scrubHost(s.name)}>{scrubHost(s.name)}</span></span>
                    <span className="pcard-host mono ellipsis" title={scrubHost(s.host)}>{scrubHost(s.host)}</span>
                  </span>
                  {s.baseUrl && (
                    <button className={`hlat lat-btn${lat.level ? ` ${latencyTone(lat.level)}` : ""}`} title={t("common.retestHint")}
                      disabled={latency[s.baseUrl] === "pending"}
                      onClick={(e) => { e.stopPropagation(); onTestOne(s.baseUrl!); }}>
                      <Bars level={lat.level} />{lat.text}<span className="lat-re" aria-hidden="true">↻</span>
                    </button>
                  )}
                </div>
                <div className="hgroups">
                  {s.groups.slice(0, 4).map((g) => {
                    const uses = liveUses(g);
                    const gw = viaGateway.get(g.key) ?? [];
                    return (
                      <div key={g.key} className={`hgroup${uses.length || gw.length ? "" : " idle"}`}>
                        <span className={`api-chip api-${g.api}`}>{API_LABEL[g.api]}</span>
                        <span className="grow minw0 ellipsis small" title={g.name}>{g.name}</span>
                        <span className="hgroup-agents">
                          {uses.length === 0 && gw.length === 0 && <span className="tiny faint">{t("providersHub.notAdded")}</span>}
                          {[...new Map(uses.map((u) => [u.agent.id, u])).values()].map((u) => (
                            <span key={u.agent.id} className={`hgroup-agent ${u.state}`} title={t("providersHub.agentState", { agent: u.agent.name, state: USE_LABEL[u.state] })}>
                              <AgentIcon id={u.agent.id} size={16} />
                            </span>
                          ))}
                          {gw.length > 0 && (
                            <span className={`hgroup-agent${gw.every((u) => u.state === "new") ? " new" : ""}`}
                              title={t("providersHub.viaGateway", { agents: joinList([...new Set(gw.map((u) => u.agent.name))]) })}>
                              <GatewayTile size={16} />
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                  {extra > 0 && <div className="hgroup more tiny muted">{tn("providersHub.moreGroups", extra)}</div>}
                </div>
                <div className="hcard-foot">
                  <span className="tiny muted">{tn("providersHub.groupCount", s.groups.length)}</span>
                  <span className="grow" />
                  {s.groups.some((g) => g.lib)
                    ? <span className="hmeta" title={t("providersHub.inLibraryTitle")}><Icon.key size={12} />{t("providersHub.inLibrary", { n: s.groups.filter((g) => g.lib).length })}</span>
                    : <span className="hmeta faint" title={t("providersHub.notInLibraryTitle")}>{t("providersHub.notInLibrary")}</span>}
                </div>
              </section>
            );
          })}
          {filter !== "used" && !q && (
            <button className="hcard-add" onClick={onAdd}>
              <Icon.plus size={16} />
              <strong>{t("common.addProvider")}</strong>
              <span className="tiny muted hint">{t("providersHub.addCardHint", { agents: shown.map((a) => a.name).join(" / ") || t("providersHub.eachAgent") })}</span>
            </button>
          )}
        </div>
        {list.length === 0 && (q || filter !== "all") && <div className="empty">{t("providersHub.noMatch")}</div>}

        {accounts.length > 0 && filter === "all" && !q && (
          <>
            <div className="section-label">{t("providersHub.accounts")}</div>
            <div className="acct-row">
              {accounts.map((s) => {
                const u = s.groups[0].uses[0];
                return (
                  <button key={s.key} className={`acct${selected === s.key ? " selected" : ""}`} onClick={() => onSelect(selected === s.key ? null : s.key)}>
                    <AgentIcon id={u.agent.id} size={22} />
                    <span className="grow minw0">
                      <span className="block small strong ellipsis" title={s.name}>{s.name}</span>
                      <span className="block tiny muted ellipsis" title={`${u.agent.name} · ${USE_LABEL[u.state]}`}>{u.agent.name} · {USE_LABEL[u.state]}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
