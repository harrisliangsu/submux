import { useMemo, useState } from "react";
import type {
  BackendProbeResult,
  ModelPerformanceStats,
  SubmuxConfig,
  TelemetrySummary
} from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";

export interface AgentsViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  telemetry?: TelemetrySummary;
  messages: UiMessages;
  onProbeBackends: (force: boolean) => Promise<void>;
}

function formatPerfMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) return `${safe}ms`;
  if (safe < 10_000) return `${(safe / 1000).toFixed(1)}s`;
  return `${Math.round(safe / 1000)}s`;
}

export function AgentsView({
  config,
  backends,
  telemetry,
  messages,
  onProbeBackends
}: AgentsViewProps) {
  const [probing, setProbing] = useState(false);
  const [expandedBackends, setExpandedBackends] = useState<Record<string, boolean>>({});
  const a = messages.agents;

  const handleProbe = async (): Promise<void> => {
    setProbing(true);
    try {
      await onProbeBackends(true);
    } finally {
      setProbing(false);
    }
  };

  const toggleBackendModels = (backendId: string): void => {
    setExpandedBackends((prev) => ({ ...prev, [backendId]: !prev[backendId] }));
  };

  const profileCountByBackend = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of config.profiles) {
      counts.set(p.backend, (counts.get(p.backend) ?? 0) + 1);
    }
    return counts;
  }, [config.profiles]);

  const statsByBackend = useMemo(() => {
    const backendTotals = new Map<string, { totalRuns: number; completedRuns: number }>();
    const byModel = new Map<string, ModelPerformanceStats[]>();
    for (const row of telemetry?.byModelEffort ?? []) {
      const agg = backendTotals.get(row.backend) ?? { totalRuns: 0, completedRuns: 0 };
      agg.totalRuns += row.totalRuns;
      agg.completedRuns += row.completedRuns;
      backendTotals.set(row.backend, agg);

      const key = `${row.backend}\0${row.model}`;
      const list = byModel.get(key) ?? [];
      list.push(row);
      byModel.set(key, list);
    }
    return { backendTotals, byModel };
  }, [telemetry]);

  const knownAgents: Array<{
    id: string;
    name: string;
    desc: string;
    planned?: boolean;
  }> = [
    { id: "codex", name: "Codex CLI", desc: a.codexDesc },
    { id: "claude", name: "Claude Code CLI", desc: a.claudePlannedDesc, planned: true },
    { id: "direct-api", name: "Direct-API", desc: a.directApiPlannedDesc, planned: true }
  ];

  const extraBackendIds = Object.keys(backends).filter(
    (id) => !knownAgents.some((agent) => agent.id === id)
  );
  const agentRows: Array<{
    id: string;
    name: string;
    desc: string;
    planned?: boolean;
  }> = [
    ...knownAgents,
    ...extraBackendIds.map((id) => ({ id, name: id, desc: "" }))
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{a.title}</h2>
            <div className="smx-muted">{a.desc}</div>
          </div>
          <button
            type="button"
            id="btn-probe-backends"
            className="smx-btn"
            disabled={probing}
            onClick={() => void handleProbe()}
          >
            {probing ? a.probing : a.refreshProbe}
          </button>
        </div>

        <div className="smx-agent-list">
          {agentRows.map((agent) => {
            const probe = backends[agent.id];
            const isPlanned = Boolean(agent.planned && !probe);
            const expanded = Boolean(expandedBackends[agent.id]);
            const modelCount = probe?.models.length ?? 0;
            const boundProfiles = profileCountByBackend.get(agent.id) ?? 0;
            const backendPerf = statsByBackend.backendTotals.get(agent.id);

            return (
              <div
                key={agent.id}
                className={`smx-agent-row${isPlanned ? " is-planned" : ""}`}
                data-backend-id={agent.id}
              >
                <div className="smx-agent-main">
                  <div className="smx-agent-info">
                    <div className="smx-agent-title-line">
                      <strong>{agent.name}</strong>
                      {isPlanned ? (
                        <span className="smx-badge">{a.plannedBadge}</span>
                      ) : probe ? (
                        <span
                          className={`smx-badge ${
                            probe.available ? "smx-badge-success" : "smx-badge-danger"
                          }`}
                        >
                          <span className="smx-dot" />
                          {probe.available ? a.available : a.unavailable}
                        </span>
                      ) : (
                        <span className="smx-badge">{a.notProbed}</span>
                      )}
                      {probe?.version && (
                        <span className="smx-muted smx-mono">{probe.version}</span>
                      )}
                    </div>

                    <div className="smx-agent-sub">
                      {probe ? (
                        <>
                          {probe.binaryPath && (
                            <code
                              className="smx-muted smx-mono smx-truncate"
                              title={probe.binaryPath}
                            >
                              {probe.binaryPath}
                            </code>
                          )}
                          {probe.available && (
                            <span className="smx-muted">
                              {probe.binaryPath ? "· " : ""}
                              {a.modelCountSummary(modelCount)}
                            </span>
                          )}
                          {boundProfiles > 0 && (
                            <span className="smx-muted">
                              · {a.boundProfilesSummary(boundProfiles)}
                            </span>
                          )}
                          {backendPerf && backendPerf.totalRuns > 0 && (
                            <span className="smx-muted">
                              ·{" "}
                              {a.perfRunsSummary(
                                backendPerf.totalRuns,
                                Math.round((backendPerf.completedRuns / backendPerf.totalRuns) * 100)
                              )}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="smx-muted">{agent.desc}</span>
                      )}
                    </div>

                    {probe?.error && (
                      <div className="smx-muted" style={{ color: "var(--smx-danger)" }}>
                        {probe.error}
                      </div>
                    )}
                  </div>

                  {probe?.available && (
                    <button
                      type="button"
                      id={`btn-toggle-models-${agent.id}`}
                      className="smx-btn"
                      aria-expanded={expanded}
                      onClick={() => toggleBackendModels(agent.id)}
                    >
                      {expanded ? a.hideModels : a.showModels(modelCount)}
                    </button>
                  )}
                </div>

                {expanded && probe?.available && (
                  <div className="smx-model-catalog" id={`model-catalog-${agent.id}`}>
                    {probe.models.length > 0 ? (
                      <div className="smx-model-table" role="table">
                        <div className="smx-model-table-head" role="row">
                          <span role="columnheader">{a.modelColHeader}</span>
                          <span role="columnheader">{a.effortColHeader}</span>
                          <span role="columnheader">{a.perfColHeader}</span>
                        </div>
                        {probe.models.map((m) => {
                          const perfRows = statsByBackend.byModel.get(`${agent.id}\0${m.slug}`) ?? [];
                          const totalRuns = perfRows.reduce((sum, r) => sum + r.totalRuns, 0);
                          const completedRuns = perfRows.reduce(
                            (sum, r) => sum + r.completedRuns,
                            0
                          );
                          const successPct =
                            totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;

                          return (
                            <div key={m.slug} className="smx-model-table-row" role="row">
                              <code className="smx-mono" role="cell">
                                {m.slug}
                              </code>
                              <span className="smx-muted smx-mono" role="cell">
                                {m.supportedReasoningEfforts.length > 0
                                  ? m.supportedReasoningEfforts.join(" · ")
                                  : "—"}
                              </span>
                              <div className="smx-model-perf" role="cell">
                                {totalRuns > 0 ? (
                                  <>
                                    <span className="smx-mono">
                                      {a.perfRunsSummary(totalRuns, successPct)}
                                    </span>
                                    <div className="smx-model-perf-sub smx-muted smx-mono">
                                      {perfRows.map((row) => (
                                        <span key={row.reasoningEffort}>
                                          {row.reasoningEffort}: {row.totalRuns}x
                                          {row.medianRunningMs !== undefined
                                            ? ` ${formatPerfMs(row.medianRunningMs)}`
                                            : ""}
                                          {row.avgCacheHitRate !== undefined
                                            ? ` (${a.perfCacheLabel(
                                                Math.round(row.avgCacheHitRate * 100)
                                              )})`
                                            : ""}
                                        </span>
                                      ))}
                                    </div>
                                  </>
                                ) : (
                                  <span className="smx-muted">—</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="smx-muted">{a.noModelsCatalog}</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
