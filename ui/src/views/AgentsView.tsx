import { useMemo, useState } from "react";
import { KNOWN_BACKENDS } from "../../../src/shared/schema.js";
import type {
  BackendProbeResult,
  BackendStatus,
  CapabilityCatalogSnapshot,
  ModelCapabilityEntry,
  ModelCapabilityOverride,
  ModelPerformanceStats,
  SubmuxConfig,
  TaskScenario,
  TelemetrySummary
} from "../../../src/shared/types.js";
import type { UiMessages } from "../i18n.js";

export interface AgentsViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  telemetry?: TelemetrySummary;
  capabilities?: CapabilityCatalogSnapshot;
  messages: UiMessages;
  saving: boolean;
  onProbeBackends: (force: boolean) => Promise<void>;
  onSaveConfig: (next: SubmuxConfig) => Promise<boolean>;
}

const ALL_SCENARIOS: TaskScenario[] = ["coding", "review", "research", "testing"];
const AGENT_MODELS_PAGE_SIZE = 10;

interface ModelTuneDraft {
  model: string;
  coding: number;
  review: number;
  research: number;
  testing: number;
  speed: number;
  recommendedScenarios: TaskScenario[];
  disabledForAuto: boolean;
  hasExistingOverride: boolean;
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
  capabilities,
  messages,
  saving,
  onProbeBackends,
  onSaveConfig
}: AgentsViewProps) {
  const [probing, setProbing] = useState(false);
  const [expandedBackends, setExpandedBackends] = useState<Record<string, boolean>>({});
  const [modelPages, setModelPages] = useState<Record<string, number>>({});
  const [tuneDraft, setTuneDraft] = useState<ModelTuneDraft | null>(null);
  const a = messages.agents;
  const pm = messages.profiles;

  const handleProbe = async (): Promise<void> => {
    setProbing(true);
    try {
      await onProbeBackends(true);
    } finally {
      setProbing(false);
    }
  };

  const capabilityByModel = useMemo(() => {
    const map = new Map<string, ModelCapabilityEntry>();
    for (const entry of capabilities?.entries ?? []) {
      map.set(entry.model.toLowerCase(), entry);
    }
    return map;
  }, [capabilities]);

  const openTuneModal = (modelSlug: string, cap?: ModelCapabilityEntry): void => {
    const existingOverride = config.routing.modelOverrides[modelSlug];
    setTuneDraft({
      model: modelSlug,
      coding: Math.round(cap?.scores.coding ?? 85),
      review: Math.round(cap?.scores.review ?? 85),
      research: Math.round(cap?.scores.research ?? 85),
      testing: Math.round(cap?.scores.testing ?? 85),
      speed: Math.round(cap?.scores.speed ?? 80),
      recommendedScenarios: cap ? [...cap.recommendedScenarios] : ["coding"],
      disabledForAuto: cap?.disabledForAuto ?? false,
      hasExistingOverride: Boolean(existingOverride)
    });
  };

  const saveTuneModal = async (): Promise<void> => {
    if (!tuneDraft) return;
    const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
    // Preserve untouched existing override fields (e.g. costEfficiency, note).
    const existing = config.routing.modelOverrides[tuneDraft.model];
    const override: ModelCapabilityOverride = {
      ...(existing ?? {}),
      coding: clamp(tuneDraft.coding),
      review: clamp(tuneDraft.review),
      research: clamp(tuneDraft.research),
      testing: clamp(tuneDraft.testing),
      speed: clamp(tuneDraft.speed),
      recommendedScenarios: tuneDraft.recommendedScenarios,
      disabledForAuto: tuneDraft.disabledForAuto
    };
    const ok = await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        modelOverrides: {
          ...config.routing.modelOverrides,
          [tuneDraft.model]: override
        }
      }
    });
    if (ok) {
      setTuneDraft(null);
    }
  };

  const resetTuneOverride = async (): Promise<void> => {
    if (!tuneDraft) return;
    const nextOverrides = { ...config.routing.modelOverrides };
    delete nextOverrides[tuneDraft.model];
    const ok = await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        modelOverrides: nextOverrides
      }
    });
    if (ok) {
      setTuneDraft(null);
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

  const resolveStatus = (probe?: BackendProbeResult): BackendStatus | "unprobed" => {
    if (!probe) return "unprobed";
    if (probe.status) return probe.status;
    return probe.available ? "ready" : "error";
  };

  const statusOrder = (status: BackendStatus | "unprobed"): number => {
    switch (status) {
      case "ready":
        return 0;
      case "unauthenticated":
        return 1;
      case "error":
        return 2;
      case "not_installed":
        return 3;
      default:
        return 4;
    }
  };

  const knownAgentList = KNOWN_BACKENDS.map((b) => ({
    id: b.id,
    name: b.name,
    loginHint: b.loginHint
  }));
  const extraBackendIds = Object.keys(backends).filter(
    (id) => !knownAgentList.some((agent) => agent.id === id)
  );
  const agentRows = [
    ...knownAgentList,
    ...extraBackendIds.map((id) => ({ id, name: id, loginHint: "" }))
  ].sort(
    (left, right) =>
      statusOrder(resolveStatus(backends[left.id])) -
      statusOrder(resolveStatus(backends[right.id]))
  );

  const readyAgentCount = agentRows.filter((row) => backends[row.id]?.available).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <h2 className="smx-section-title">{a.title}</h2>
            <span
              className={`smx-badge smx-mono${readyAgentCount > 0 ? " smx-badge-success" : ""}`}
            >
              {a.readyCountBadge(readyAgentCount, agentRows.length)}
            </span>
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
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
        </div>

        <div className="smx-agent-list">
          {agentRows.map((agent) => {
            const probe = backends[agent.id];
            const status = resolveStatus(probe);
            const isNotInstalled = status === "not_installed";
            const expanded = Boolean(expandedBackends[agent.id]);
            const modelCount = probe?.models.length ?? 0;
            const boundProfiles = profileCountByBackend.get(agent.id) ?? 0;
            const backendPerf = statsByBackend.backendTotals.get(agent.id);
            const providers = probe?.configuredProviders ?? [];
            const loginHint = probe?.authHint || agent.loginHint;

            const statusBadgeClass =
              status === "ready"
                ? "smx-badge-success"
                : status === "unauthenticated"
                  ? "smx-badge-warning"
                  : status === "error"
                    ? "smx-badge-danger"
                    : "";
            const statusText =
              status === "ready"
                ? a.available
                : status === "unauthenticated"
                  ? a.unauthenticated
                  : status === "not_installed"
                    ? a.notInstalled
                    : status === "error"
                      ? a.errorStatus
                      : a.notProbed;

            return (
              <div
                key={agent.id}
                className={`smx-agent-row${isNotInstalled ? " is-planned" : ""}`}
                data-backend-id={agent.id}
                data-backend-status={status}
              >
                <div className="smx-agent-main">
                  <div className="smx-agent-info">
                    <div className="smx-agent-title-line">
                      <strong>{agent.name}</strong>
                      <span className={`smx-badge ${statusBadgeClass}`}>
                        {(status === "ready" || status === "unauthenticated" || status === "error") && (
                          <span className="smx-dot" />
                        )}
                        {statusText}
                      </span>
                      {probe?.version && (
                        <span className="smx-muted smx-mono">{probe.version}</span>
                      )}
                      {status === "ready" &&
                        providers.slice(0, 4).map((prov) => (
                          <span key={prov} className="smx-badge smx-mono">
                            {prov}
                          </span>
                        ))}
                    </div>

                    <div className="smx-agent-sub">
                      {probe && status !== "not_installed" ? (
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
                      ) : null}
                    </div>

                    {status === "unauthenticated" && loginHint && (
                      <div className="smx-agent-auth-hint">
                        <span className="smx-muted">{a.loginHintPrefix}:</span>
                        <code className="smx-inline-code">{loginHint}</code>
                      </div>
                    )}

                    {status === "error" && probe?.error && (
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

                {expanded && probe?.available && (() => {
                  const totalModelPages = Math.max(
                    1,
                    Math.ceil(probe.models.length / AGENT_MODELS_PAGE_SIZE)
                  );
                  const currentModelPage = Math.min(modelPages[agent.id] ?? 1, totalModelPages);
                  const modelStartIdx = (currentModelPage - 1) * AGENT_MODELS_PAGE_SIZE;
                  const visibleModels = probe.models.slice(
                    modelStartIdx,
                    modelStartIdx + AGENT_MODELS_PAGE_SIZE
                  );
                  return (
                  <div className="smx-model-catalog" id={`model-catalog-${agent.id}`}>
                    {probe.models.length > 0 ? (
                      <>
                      <div className="smx-model-table" role="table">
                        <div className="smx-model-table-head" role="row">
                          <span role="columnheader">{a.modelColHeader}</span>
                          <span role="columnheader">{a.capabilityColHeader}</span>
                          <span role="columnheader">{a.perfColHeader}</span>
                        </div>
                        {visibleModels.map((m) => {
                          const cap = capabilityByModel.get(m.slug.toLowerCase());
                          const perfRows = statsByBackend.byModel.get(`${agent.id}\0${m.slug}`) ?? [];
                          const totalRuns = perfRows.reduce((sum, r) => sum + r.totalRuns, 0);
                          const completedRuns = perfRows.reduce(
                            (sum, r) => sum + r.completedRuns,
                            0
                          );
                          const successPct =
                            totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;

                          return (
                            <div
                              key={m.slug}
                              className="smx-model-table-row"
                              role="row"
                              data-model-slug={m.slug}
                            >
                              <div className="smx-model-cell-stack" role="cell">
                                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                                  <code className="smx-mono">{m.slug}</code>
                                  {cap?.disabledForAuto && (
                                    <span className="smx-badge smx-badge-warning">
                                      {a.autoExcludedBadge}
                                    </span>
                                  )}
                                </div>
                                <span className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                                  {m.supportedReasoningEfforts.length > 0
                                    ? m.supportedReasoningEfforts.join(" · ")
                                    : "—"}
                                </span>
                              </div>

                              <div className="smx-model-cell-stack" role="cell">
                                {cap ? (
                                  <>
                                    <span className="smx-mono">
                                      {a.scoreShort.coding} {Math.round(cap.scores.coding)} ·{" "}
                                      {a.scoreShort.review} {Math.round(cap.scores.review)} ·{" "}
                                      {a.scoreShort.research} {Math.round(cap.scores.research)} ·{" "}
                                      {a.scoreShort.speed} {Math.round(cap.scores.speed)}
                                    </span>
                                    <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" }}>
                                      <span
                                        className={`smx-badge${
                                          cap.source === "override"
                                            ? " smx-badge-info"
                                            : cap.source === "synced"
                                              ? " smx-badge-success"
                                              : ""
                                        }`}
                                      >
                                        {a.capabilitySources[cap.source]}
                                      </span>
                                      {cap.recommendedScenarios.map((sc) => (
                                        <span key={sc} className="smx-muted" style={{ fontSize: "11px" }}>
                                          {a.scenarioLabels[sc]}
                                        </span>
                                      ))}
                                    </div>
                                  </>
                                ) : (
                                  <span className="smx-muted">—</span>
                                )}
                              </div>

                              <div className="smx-model-perf-cell" role="cell">
                                <div className="smx-model-perf">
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
                                <button
                                  type="button"
                                  className="smx-btn smx-btn-ghost"
                                  data-action="tune-model"
                                  onClick={() => openTuneModal(m.slug, cap)}
                                >
                                  {a.tuneButton}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {totalModelPages > 1 && (
                        <div className="smx-pagination" id={`pagination-agent-models-${agent.id}`}>
                          <span className="smx-muted smx-mono">
                            {pm.paginationRange(
                              modelStartIdx + 1,
                              Math.min(modelStartIdx + AGENT_MODELS_PAGE_SIZE, probe.models.length),
                              probe.models.length
                            )}
                          </span>
                          <div className="smx-pagination-controls">
                            <button
                              type="button"
                              className="smx-page-btn"
                              disabled={currentModelPage <= 1}
                              onClick={() =>
                                setModelPages((prev) => ({
                                  ...prev,
                                  [agent.id]: Math.max(1, currentModelPage - 1)
                                }))
                              }
                            >
                              {pm.paginationPrev}
                            </button>
                            <span className="smx-muted smx-mono" style={{ fontSize: "11px", padding: "0 4px" }}>
                              {currentModelPage} / {totalModelPages}
                            </span>
                            <button
                              type="button"
                              className="smx-page-btn"
                              disabled={currentModelPage >= totalModelPages}
                              onClick={() =>
                                setModelPages((prev) => ({
                                  ...prev,
                                  [agent.id]: Math.min(totalModelPages, currentModelPage + 1)
                                }))
                              }
                            >
                              {pm.paginationNext}
                            </button>
                          </div>
                        </div>
                      )}
                      </>
                    ) : (
                      <div className="smx-muted">{a.noModelsCatalog}</div>
                    )}
                  </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      </section>

      {tuneDraft && (
        <div className="smx-modal-backdrop" role="dialog" aria-modal="true">
          <div className="smx-modal" id="modal-tune-model">
            <h3 className="smx-section-title">{a.tuneModalTitle(tuneDraft.model)}</h3>

            <label className="smx-switch">
              <input
                id="toggle-tune-allow-auto"
                type="checkbox"
                checked={!tuneDraft.disabledForAuto}
                onChange={(e) =>
                  setTuneDraft({ ...tuneDraft, disabledForAuto: !e.target.checked })
                }
              />
              <span className="smx-switch-track" />
              <span>{a.tuneAllowAuto}</span>
            </label>

            <div>
              <div className="smx-label" style={{ marginBottom: "6px" }}>
                {a.tuneScenariosLabel}
              </div>
              <div className="smx-feedback-chips">
                {ALL_SCENARIOS.map((sc) => {
                  const selected = tuneDraft.recommendedScenarios.includes(sc);
                  return (
                    <button
                      key={sc}
                      type="button"
                      className={`smx-chip${selected ? " is-selected" : ""}`}
                      onClick={() => {
                        const next = selected
                          ? tuneDraft.recommendedScenarios.filter((x) => x !== sc)
                          : [...tuneDraft.recommendedScenarios, sc];
                        setTuneDraft({ ...tuneDraft, recommendedScenarios: next });
                      }}
                    >
                      {a.scenarioLabels[sc]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="smx-label" style={{ marginBottom: "6px" }}>
                {a.tuneScoresLabel}
              </div>
              <div className="smx-grid-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(90px, 1fr))" }}>
                {(
                  [
                    ["coding", a.scenarioLabels.coding],
                    ["review", a.scenarioLabels.review],
                    ["research", a.scenarioLabels.research],
                    ["testing", a.scenarioLabels.testing],
                    ["speed", a.scoreShort.speed]
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="smx-label">
                    {label}
                    <input
                      id={`input-tune-${field}`}
                      type="number"
                      min={0}
                      max={100}
                      className="smx-input smx-mono"
                      value={tuneDraft[field]}
                      onChange={(e) =>
                        setTuneDraft({
                          ...tuneDraft,
                          [field]: Number.parseInt(e.target.value, 10) || 0
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px", gap: "8px" }}>
              <div>
                {tuneDraft.hasExistingOverride && (
                  <button
                    type="button"
                    id="btn-reset-model-override"
                    className="smx-btn smx-btn-danger"
                    disabled={saving}
                    onClick={() => void resetTuneOverride()}
                  >
                    {a.tuneResetDefault}
                  </button>
                )}
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className="smx-btn"
                  onClick={() => setTuneDraft(null)}
                >
                  {messages.profiles.cancel}
                </button>
                <button
                  type="button"
                  id="btn-save-model-override"
                  className="smx-btn smx-btn-primary"
                  disabled={saving}
                  onClick={() => void saveTuneModal()}
                >
                  {a.tuneSave}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
