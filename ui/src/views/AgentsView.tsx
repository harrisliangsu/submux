import { useMemo, useState } from "react";
import {
  buildSmartCandidatePool,
  lookupModelOverride,
  resolveCapabilityFromSnapshot,
  type EvaluatedModelCandidate
} from "../../../src/shared/candidate-pool.js";
import {
  DEFAULT_PRUNE_INFERIOR_EFFORTS,
  DEFAULT_TOP_MODELS_PER_PROVIDER,
  KNOWN_BACKENDS
} from "../../../src/shared/schema.js";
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
  pending?: string[];
  onProbeBackends: (force: boolean, backend?: string) => Promise<void>;
  onSaveConfig: (next: SubmuxConfig) => Promise<boolean>;
}

const ALL_SCENARIOS: TaskScenario[] = ["coding", "review", "research", "testing"];
const AGENT_MODELS_PAGE_SIZE = 10;

interface ModelTuneDraft {
  base?: ModelCapabilityOverride;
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
  pending = [],
  telemetry,
  capabilities,
  messages,
  saving,
  onProbeBackends,
  onSaveConfig
}: AgentsViewProps) {
  const [probing, setProbing] = useState<string>();
  const [expandedBackends, setExpandedBackends] = useState<Record<string, boolean>>({});
  const [modelPages, setModelPages] = useState<Record<string, number>>({});
  const [tuneDraft, setTuneDraft] = useState<ModelTuneDraft | null>(null);
  const tuneChanged = tuneDraft !== null &&
    JSON.stringify(tuneDraft.base) !== JSON.stringify(config.routing.modelOverrides[tuneDraft.model]);
  const a = messages.agents;
  const pm = messages.profiles;

  const handleProbe = async (backend?: string, force = true): Promise<void> => {
    setProbing(force ? backend ?? "*" : "due");
    try {
      await onProbeBackends(force, backend);
    } finally {
      setProbing(undefined);
    }
  };

  const capabilityByModel = useMemo(() => {
    const map = new Map<string, ModelCapabilityEntry>();
    for (const entry of capabilities?.entries ?? []) {
      map.set(entry.model.toLowerCase(), entry);
    }
    return map;
  }, [capabilities]);

  const candidatePool = useMemo(
    () =>
      buildSmartCandidatePool({
        backends,
        routing: config.routing,
        defaultEffort: config.defaults.reasoningEffort,
        resolveCapability: (slug) =>
          resolveCapabilityFromSnapshot(slug, capabilities, config.routing.modelOverrides),
        lookupOverride: (slug) => lookupModelOverride(slug, config.routing.modelOverrides)
      }),
    [backends, capabilities, config.defaults.reasoningEffort, config.routing]
  );

  const candidatesByBackend = useMemo(() => {
    const byBackend = new Map<string, EvaluatedModelCandidate[]>();
    const byKey = new Map<string, EvaluatedModelCandidate>();
    for (const cand of candidatePool.candidates) {
      const list = byBackend.get(cand.backend) ?? [];
      list.push(cand);
      byBackend.set(cand.backend, list);
      byKey.set(`${cand.backend}\0${cand.slug.toLowerCase()}`, cand);
    }
    return { byBackend, byKey };
  }, [candidatePool.candidates]);

  const toggleAgentAuto = async (backendId: string, enable: boolean): Promise<void> => {
    const lower = backendId.toLowerCase();
    const existing = config.routing.disabledBackends;
    const nextDisabled = enable
      ? existing.filter((b) => b.toLowerCase() !== lower)
      : existing.some((b) => b.toLowerCase() === lower)
        ? existing
        : [...existing, backendId];
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        disabledBackends: nextDisabled
      }
    });
  };

  const toggleModelAuto = async (modelSlug: string, enable: boolean): Promise<void> => {
    const existing = config.routing.modelOverrides[modelSlug];
    const nextOverride: ModelCapabilityOverride = {
      ...(existing ?? {}),
      enabledForAuto: enable,
      disabledForAuto: !enable
    };
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        modelOverrides: {
          ...config.routing.modelOverrides,
          [modelSlug]: nextOverride
        }
      }
    });
  };

  const toggleModelEffort = async (
    cand: EvaluatedModelCandidate,
    clickedEffort: string
  ): Promise<void> => {
    const lowerClicked = clickedEffort.toLowerCase();
    const currentlyEnabled = cand.activeEfforts.some((e) => e.toLowerCase() === lowerClicked);
    if (currentlyEnabled && cand.activeEfforts.length <= 1) {
      return;
    }
    const activeSet = new Set(cand.activeEfforts.map((e) => e.toLowerCase()));
    if (currentlyEnabled) {
      activeSet.delete(lowerClicked);
    } else {
      activeSet.add(lowerClicked);
    }
    const orderedNext = cand.effortEvaluations
      .map((ev) => ev.effort)
      .filter((eff) => activeSet.has(eff.toLowerCase()));
    if (orderedNext.length === 0) return;

    const existing = config.routing.modelOverrides[cand.slug];
    const nextOverride: ModelCapabilityOverride = {
      ...(existing ?? {}),
      enabledEfforts: orderedNext
    };
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        modelOverrides: {
          ...config.routing.modelOverrides,
          [cand.slug]: nextOverride
        }
      }
    });
  };

  const openTuneModal = (modelSlug: string, cap?: ModelCapabilityEntry): void => {
    const existingOverride = config.routing.modelOverrides[modelSlug];
    setTuneDraft({
      base: existingOverride,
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
    if (!tuneDraft || tuneChanged) return;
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
      disabledForAuto: tuneDraft.disabledForAuto,
      ...(tuneDraft.disabledForAuto
        ? { enabledForAuto: false }
        : existing?.enabledForAuto !== undefined
          ? { enabledForAuto: true }
          : {})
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
    if (!tuneDraft || tuneChanged) return;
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

  const resetSingleModelOverride = async (modelSlug: string): Promise<void> => {
    if (!config.routing.modelOverrides[modelSlug]) return;
    const nextOverrides = { ...config.routing.modelOverrides };
    delete nextOverrides[modelSlug];
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        modelOverrides: nextOverrides
      }
    });
  };

  const poolCustomCount =
    (config.routing.topModelsPerProvider !== DEFAULT_TOP_MODELS_PER_PROVIDER ? 1 : 0) +
    (config.routing.pruneInferiorEfforts !== DEFAULT_PRUNE_INFERIOR_EFFORTS ? 1 : 0) +
    config.routing.disabledBackends.length +
    Object.keys(config.routing.modelOverrides).length;

  const resetAllPoolDefaults = async (): Promise<void> => {
    await onSaveConfig({
      ...config,
      routing: {
        ...config.routing,
        topModelsPerProvider: DEFAULT_TOP_MODELS_PER_PROVIDER,
        pruneInferiorEfforts: DEFAULT_PRUNE_INFERIOR_EFFORTS,
        disabledBackends: [],
        modelOverrides: {}
      }
    });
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
  const observed = new Set([...Object.keys(backends), ...pending]);
  const extraBackendIds = [...observed].filter(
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
  const remaining = pending.map(id => agentRows.find(row => row.id === id)?.name ?? id);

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
            {poolCustomCount > 0 && (
              <>
                <span className="smx-badge smx-badge-info">
                  {a.resetPoolCustomBadge(poolCustomCount)}
                </span>
                <button
                  type="button"
                  id="btn-agents-reset-pool"
                  className="smx-btn"
                  disabled={saving}
                  onClick={() => void resetAllPoolDefaults()}
                >
                  {a.resetPoolButton}
                </button>
              </>
            )}
            <button type="button" id="btn-refresh-catalog" className="smx-btn smx-btn-primary"
              disabled={!!probing} title={a.refreshHelp}
              onClick={() => void handleProbe(undefined, false)}>
              {probing === "due" ? a.probing : a.refreshDue}
            </button>
            <button
              type="button"
              id="btn-probe-backends"
              className="smx-btn"
              disabled={!!probing || pending.length > 0}
              onClick={() => void handleProbe()}
            >
              {probing === "*" ? a.probing : a.refreshProbe}
            </button>
          </div>
        </div>

        {remaining.length > 0 && (
          <div className="smx-catalog-progress" role="status">
            <div>
              <span>{a.checking(remaining.length, remaining[0]!)}</span>
              <span className="smx-mono">{observed.size - remaining.length} / {observed.size}</span>
            </div>
            <div aria-hidden="true"><i style={{ width: (1 - remaining.length / observed.size) * 100 + "%" }} /></div>
          </div>
        )}
        <div className="smx-agent-list">
          {agentRows.map((agent) => {
            const probe = backends[agent.id];
            const status = resolveStatus(probe);
            const busy = pending.includes(agent.id) || probing === agent.id || probing === "*";
            const isNotInstalled = status === "not_installed";
            const expanded = Boolean(expandedBackends[agent.id]);
            const modelCount = probe?.models.length ?? 0;
            const boundProfiles = profileCountByBackend.get(agent.id) ?? 0;
            const backendPerf = statsByBackend.backendTotals.get(agent.id);
            const providers = probe?.configuredProviders ?? [];
            const loginHint = probe?.authHint || agent.loginHint;
            const isAgentAutoEnabled = !config.routing.disabledBackends.some(
              (b) => b.toLowerCase() === agent.id.toLowerCase()
            );
            const agentCands = candidatesByBackend.byBackend.get(agent.id) ?? [];
            const activeAgentModels = agentCands.filter((c) => c.eligible).length;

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
                aria-busy={busy}
              >
                <div className="smx-agent-main">
                  <div className="smx-agent-info">
                    <div className="smx-agent-title-line">
                      <strong>{agent.name}</strong>
                      <span className={`smx-badge ${busy ? "smx-badge-info" : statusBadgeClass}`}>
                        {busy ? <i className="smx-spinner" aria-hidden="true" /> :
                          (status === "ready" || status === "unauthenticated" || status === "error") &&
                          <span className="smx-dot" />}
                        {busy ? (probe ? a.rechecking : a.probing) : statusText}
                      </span>
                      {probe?.version && (
                        <span className="smx-muted smx-mono">{probe.version}</span>
                      )}
                      {status === "ready" && (
                        <span
                          className={`smx-badge smx-mono${
                            isAgentAutoEnabled && activeAgentModels > 0 ? " smx-badge-info" : ""
                          }`}
                        >
                          {isAgentAutoEnabled
                            ? a.agentPoolCountBadge(activeAgentModels, modelCount)
                            : a.agentAutoOffBadge}
                        </span>
                      )}
                      {status === "ready" &&
                        providers.slice(0, 4).map((prov) => (
                          <span key={prov} className="smx-badge smx-mono">
                            {prov}
                          </span>
                        ))}
                    </div>

                    <div className="smx-agent-sub">
                      <button type="button" className="smx-btn smx-probe-one"
                        aria-label={a.refreshOne(agent.name)} title={a.refreshOne(agent.name)}
                        disabled={!!probing || busy} onClick={() => void handleProbe(agent.id)}>
                        {busy ? a.refreshLabel : "↻ " + (probe?.probeMs === undefined ? a.refreshLabel : formatPerfMs(probe.probeMs))}
                      </button>
                      {probe?.probedAt && <time className="smx-muted" dateTime={probe.probedAt}>
                        {a.checked} {messages.performance.date(probe.probedAt)}
                      </time>}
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
                    <div className="smx-agent-actions">
                      <label className="smx-switch" title={a.agentAutoToggleTitle}>
                        <input
                          type="checkbox"
                          id={`toggle-agent-auto-${agent.id}`}
                          checked={isAgentAutoEnabled}
                          disabled={saving}
                          onChange={(e) => void toggleAgentAuto(agent.id, e.target.checked)}
                        />
                        <span className="smx-switch-track" />
                        <span style={{ fontSize: "11.5px" }}>{a.agentAutoToggleLabel}</span>
                      </label>
                      <button
                        type="button"
                        id={`btn-toggle-models-${agent.id}`}
                        className="smx-btn"
                        aria-expanded={expanded}
                        onClick={() => toggleBackendModels(agent.id)}
                      >
                        {expanded ? a.hideModels : a.showModels(modelCount)}
                      </button>
                    </div>
                  )}
                </div>

                {expanded && probe?.available && (() => {
                  // Keep rows strictly sorted by benchmark evaluation score (invariant to manual
                  // enable/disable toggles so toggling a model NEVER jumps or shuffles table rows).
                  const evalScoreForModel = (slug: string): number => {
                    const cand = candidatesByBackend.byKey.get(`${agent.id}\0${slug.toLowerCase()}`);
                    const cap = cand?.capability ?? capabilityByModel.get(slug.toLowerCase());
                    if (!cap) return 0;
                    let best =
                      (cap.scores.coding +
                        cap.scores.review +
                        cap.scores.research +
                        cap.scores.testing) /
                      4;
                    if (cap.effortScores) {
                      for (const eff of Object.values(cap.effortScores)) {
                        const effAvg =
                          ((eff.coding ?? cap.scores.coding) +
                            (eff.review ?? cap.scores.review) +
                            (eff.research ?? cap.scores.research) +
                            (eff.testing ?? cap.scores.testing)) /
                          4;
                        if (effAvg > best) best = effAvg;
                      }
                    }
                    return Number(best.toFixed(2));
                  };
                  const topN = config.routing.topModelsPerProvider;
                  const isNaturalTopN = (slug: string): boolean => {
                    const cand = candidatesByBackend.byKey.get(`${agent.id}\0${slug.toLowerCase()}`);
                    if (!cand || cand.vendorRank === undefined) return false;
                    return topN === 0 || cand.vendorRank <= topN;
                  };
                  const orderedModels = [...probe.models].sort((left, right) => {
                    // Place natural vendor Top-N models ahead of older/non-Top-N models using
                    // vendorRank (which is invariant to manual toggles), then sort by evaluation score.
                    const tierDiff = Number(isNaturalTopN(right.slug)) - Number(isNaturalTopN(left.slug));
                    if (tierDiff !== 0) return tierDiff;
                    const scoreDiff = evalScoreForModel(right.slug) - evalScoreForModel(left.slug);
                    if (scoreDiff !== 0) return scoreDiff;
                    const leftCand = candidatesByBackend.byKey.get(
                      `${agent.id}\0${left.slug.toLowerCase()}`
                    );
                    const rightCand = candidatesByBackend.byKey.get(
                      `${agent.id}\0${right.slug.toLowerCase()}`
                    );
                    const genDiff = (rightCand?.generation ?? 0) - (leftCand?.generation ?? 0);
                    if (genDiff !== 0) return genDiff;
                    return left.slug.localeCompare(right.slug);
                  });
                  const totalModelPages = Math.max(
                    1,
                    Math.ceil(orderedModels.length / AGENT_MODELS_PAGE_SIZE)
                  );
                  const currentModelPage = Math.min(modelPages[agent.id] ?? 1, totalModelPages);
                  const modelStartIdx = (currentModelPage - 1) * AGENT_MODELS_PAGE_SIZE;
                  const visibleModels = orderedModels.slice(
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
                          const cand = candidatesByBackend.byKey.get(
                            `${agent.id}\0${m.slug.toLowerCase()}`
                          );
                          const cap =
                            cand?.capability ??
                            capabilityByModel.get(m.slug.toLowerCase());
                          const perfRows = statsByBackend.byModel.get(`${agent.id}\0${m.slug}`) ?? [];
                          const totalRuns = perfRows.reduce((sum, r) => sum + r.totalRuns, 0);
                          const completedRuns = perfRows.reduce(
                            (sum, r) => sum + r.completedRuns,
                            0
                          );
                          const successPct =
                            totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;
                          const isModelEligible = Boolean(cand?.eligible);
                          const statusBadgeClass =
                            cand?.status === "selected_top_n"
                              ? "smx-badge-success"
                              : cand?.status === "pinned_on" ||
                                  cand?.status === "fallback_only_available"
                                ? "smx-badge-info"
                                : cand?.status === "excluded_manual_off" ||
                                    cand?.status === "excluded_permission"
                                  ? "smx-badge-warning"
                                  : "";

                          return (
                            <div
                              key={m.slug}
                              className={`smx-model-table-row${
                                !isModelEligible ? " is-excluded" : ""
                              }`}
                              role="row"
                              data-model-slug={m.slug}
                              data-model-eligible={isModelEligible ? "true" : "false"}
                            >
                              <div className="smx-model-cell-stack" role="cell">
                                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                                  <label
                                    className="smx-switch"
                                    title={a.modelAutoSwitchTitle(
                                      isAgentAutoEnabled,
                                      isModelEligible
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      data-action="toggle-model-auto"
                                      checked={isModelEligible}
                                      disabled={saving || !isAgentAutoEnabled}
                                      onChange={(e) =>
                                        void toggleModelAuto(m.slug, e.target.checked)
                                      }
                                    />
                                    <span className="smx-switch-track" />
                                  </label>
                                  <code className="smx-mono">{m.slug}</code>
                                  {cand && (
                                    <span className={`smx-badge ${statusBadgeClass}`}>
                                      {a.modelPoolStatuses[cand.status]}
                                    </span>
                                  )}
                                </div>
                                {cand && cand.effortEvaluations.length > 0 ? (
                                  <div className="smx-effort-strip">
                                    {cand.effortEvaluations.map((ev) => {
                                      const reasonLabel = ev.pruneReason
                                        ? a.effortPruneReasons[ev.pruneReason]
                                        : undefined;
                                      const isLastEnabled =
                                        ev.enabled && cand.activeEfforts.length <= 1;
                                      return (
                                        <button
                                          key={ev.effort}
                                          type="button"
                                          className={`smx-effort-btn ${
                                            ev.enabled ? "is-enabled" : "is-pruned"
                                          }`}
                                          data-action="toggle-model-effort"
                                          data-effort={ev.effort}
                                          disabled={saving || !isAgentAutoEnabled || isLastEnabled}
                                          title={a.effortToggleHint(ev.enabled, reasonLabel)}
                                          onClick={() => void toggleModelEffort(cand, ev.effort)}
                                        >
                                          <span>{ev.effort}</span>
                                          {ev.costUsd !== undefined && (
                                            <span style={{ opacity: 0.78 }}>
                                              ${ev.costUsd.toFixed(1)}
                                            </span>
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <span className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                                    {m.supportedReasoningEfforts.length > 0
                                      ? m.supportedReasoningEfforts.join(" · ")
                                      : "—"}
                                  </span>
                                )}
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
                                <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                                  {Boolean(config.routing.modelOverrides[m.slug]) && (
                                    <button
                                      type="button"
                                      className="smx-btn smx-btn-ghost"
                                      data-action="reset-model-override"
                                      disabled={saving}
                                      onClick={() => void resetSingleModelOverride(m.slug)}
                                    >
                                      {a.resetModelInline}
                                    </button>
                                  )}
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
            {tuneChanged && <div role="alert" className="smx-banner smx-banner-error">{messages.app.draftConflict}</div>}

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
                    disabled={saving || tuneChanged}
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
                  disabled={saving || tuneChanged}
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
