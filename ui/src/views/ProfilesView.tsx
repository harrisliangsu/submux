import { useEffect, useMemo, useRef, useState } from "react";
import {
  STRATEGY_WEIGHTS,
  buildEmpiricalIndex,
  getReasoningEffortRank,
  scoreCandidateCombination,
  type CandidateScoreBreakdown
} from "../../../src/shared/routing-score.js";
import type {
  AutoRoutingStrategy,
  BackendProbeResult,
  CapabilityCatalogSnapshot,
  DecisionHttpFormat,
  DecisionProviderConfig,
  DecisionProviderMode,
  DiscoveredDecisionTool,
  ModelCapabilityEntry,
  PermissionLevel,
  ProfileConfig,
  ReplayRoutingRequest,
  RoutingReplayReport,
  SubmuxConfig,
  SyncBenchmarksRequest,
  TaskComplexity,
  TaskScenario,
  TelemetrySummary,
  TriggerMode
} from "../../../src/shared/types.js";

import type { UiMessages } from "../i18n.js";

export interface ProfilesViewProps {
  config: SubmuxConfig;
  backends: Record<string, BackendProbeResult>;
  capabilities?: CapabilityCatalogSnapshot;
  telemetry?: TelemetrySummary;
  decisionTools: DiscoveredDecisionTool[];
  messages: UiMessages;
  saving: boolean;
  onSaveConfig: (next: SubmuxConfig) => Promise<void>;
  onReplayRouting: (req?: ReplayRoutingRequest) => Promise<RoutingReplayReport>;
  onSyncBenchmarks: (req?: SyncBenchmarksRequest) => Promise<void>;
  onRefreshSnapshot: () => Promise<void>;
  onOpenAgentsTab: () => void;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const TRIGGER_MODES_ORDER: TriggerMode[] = ["explicit", "profile", "auto"];
const STRATEGIES_ORDER: AutoRoutingStrategy[] = ["balanced", "quality", "fast"];
const PROVIDER_MODES_ORDER: DecisionProviderMode[] = ["rules", "skill", "http", "command"];
const SCENARIOS_ORDER: TaskScenario[] = ["coding", "review", "research", "testing"];
const COMPLEXITIES_ORDER: TaskComplexity[] = ["low", "medium", "high", "extreme"];

function buildProviderDraft(dp: DecisionProviderConfig) {
  return {
    mode: dp.mode,
    skillName: dp.skillName ?? "",
    skillPath: dp.skillPath ?? "",
    endpointUrl: dp.endpointUrl ?? "",
    httpFormat: dp.httpFormat,
    tokenEnvVar: dp.tokenEnvVar ?? "",
    command: dp.command ?? "",
    argsText: dp.args.join(" "),
    timeoutMs: dp.timeoutMs
  };
}

function formatSyncDate(iso?: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso.slice(0, 16);
  }
}

const FALLBACK_EFFORTS = ["minimal", "low", "medium", "high", "max"];

function getModelChoices(
  backendId: string,
  currentModel: string,
  backends: Record<string, BackendProbeResult>
): Array<{ slug: string; efforts: string[] }> {
  const probe = backends[backendId];
  const list = (probe?.models ?? []).map((m) => ({
    slug: m.slug,
    efforts: m.supportedReasoningEfforts.length > 0 ? m.supportedReasoningEfforts : FALLBACK_EFFORTS
  }));
  if (!list.some((m) => m.slug === currentModel)) {
    list.unshift({ slug: currentModel, efforts: FALLBACK_EFFORTS });
  }
  return list;
}

function formatAgentLabel(backendId: string): string {
  if (backendId === "codex") return "Codex CLI";
  if (backendId === "claude") return "Claude Code CLI";
  if (backendId === "direct-api") return "Direct-API";
  return backendId;
}

function generateProfileId(name: string, existingProfiles: ProfileConfig[]): string {
  const used = new Set(existingProfiles.map((p) => p.id.toLowerCase()));
  const asciiSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  const base = asciiSlug.length >= 2 && /^[a-z0-9]/.test(asciiSlug) ? asciiSlug : "custom";
  if (!used.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return `custom-${Date.now().toString(36)}`;
}

export function ProfilesView({
  config,
  backends,
  capabilities,
  telemetry,
  decisionTools,
  messages,
  saving,
  onSaveConfig,
  onReplayRouting,
  onSyncBenchmarks,
  onRefreshSnapshot,
  onOpenAgentsTab
}: ProfilesViewProps) {
  const pm = messages.profiles;
  const [editingProfile, setEditingProfile] = useState<ProfileConfig | null>(null);
  const [isNewProfile, setIsNewProfile] = useState(false);

  const routing = config.routing;
  const savedProviderKey = JSON.stringify(routing.decisionProvider);
  const lastSavedProviderKeyRef = useRef(savedProviderKey);

  const [providerDraft, setProviderDraft] = useState(() =>
    buildProviderDraft(routing.decisionProvider)
  );
  const [providerDirty, setProviderDirty] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [syncingBench, setSyncingBench] = useState(false);
  const [replayReport, setReplayReport] = useState<RoutingReplayReport | null>(null);
  const [previewScenario, setPreviewScenario] = useState<TaskScenario>("coding");
  const [previewComplexity, setPreviewComplexity] = useState<TaskComplexity>("medium");

  // Only resync draft when the persisted daemon config ACTUALLY changes — never on 2.5s poll ticks!
  useEffect(() => {
    if (savedProviderKey !== lastSavedProviderKeyRef.current) {
      lastSavedProviderKeyRef.current = savedProviderKey;
      setProviderDraft(buildProviderDraft(routing.decisionProvider));
      setProviderDirty(false);
    }
  }, [savedProviderKey, routing.decisionProvider]);

  const updateDraft = (patch: Partial<typeof providerDraft>): void => {
    setProviderDraft((prev) => ({ ...prev, ...patch }));
    setProviderDirty(true);
  };

  const resetProviderDraft = (): void => {
    setProviderDraft(buildProviderDraft(routing.decisionProvider));
    setProviderDirty(false);
  };

  const selectSkillTool = (tool: DiscoveredDecisionTool): void => {
    setProviderDraft((prev) => ({
      ...prev,
      mode: "skill",
      skillName: tool.name,
      skillPath: tool.skillDir,
      endpointUrl: tool.defaultEndpointUrl ?? "",
      tokenEnvVar: tool.defaultTokenEnvVar ?? "",
      timeoutMs: prev.timeoutMs < 2000 ? 5_000 : prev.timeoutMs
    }));
    setProviderDirty(true);
  };

  const updateStrategy = async (strategy: AutoRoutingStrategy): Promise<void> => {
    if (routing.strategy === strategy) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, strategy }
    });
  };

  const updateEmpiricalCalibration = async (enabled: boolean): Promise<void> => {
    await onSaveConfig({
      ...config,
      routing: { ...routing, enableEmpiricalCalibration: enabled }
    });
  };

  const saveProviderConfig = async (modeOverride?: DecisionProviderMode): Promise<void> => {
    const mode = modeOverride ?? providerDraft.mode;
    const trimmedSkillName = providerDraft.skillName.trim();
    const trimmedSkillPath = providerDraft.skillPath.trim();
    const trimmedUrl = providerDraft.endpointUrl.trim();
    const trimmedEnv = providerDraft.tokenEnvVar.trim();
    const trimmedCmd = providerDraft.command.trim();
    const parsedArgs = providerDraft.argsText
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const timeoutMs = Math.max(100, Math.min(30_000, Number(providerDraft.timeoutMs) || 5_000));

    const nextProvider: DecisionProviderConfig = {
      mode,
      httpFormat: providerDraft.httpFormat,
      args: mode === "command" ? parsedArgs : [],
      timeoutMs,
      ...(mode === "skill" && trimmedSkillName ? { skillName: trimmedSkillName } : {}),
      ...(mode === "skill" && trimmedSkillPath ? { skillPath: trimmedSkillPath } : {}),
      ...((mode === "http" || mode === "skill") && trimmedUrl ? { endpointUrl: trimmedUrl } : {}),
      ...((mode === "http" || mode === "skill") && trimmedEnv ? { tokenEnvVar: trimmedEnv } : {}),
      ...(mode === "command" && trimmedCmd ? { command: trimmedCmd } : {})
    };

    await onSaveConfig({
      ...config,
      routing: {
        ...routing,
        decisionProvider: nextProvider
      }
    });
    setProviderDirty(false);
  };

  const handleRunReplay = async (): Promise<void> => {
    setReplaying(true);
    try {
      const report = await onReplayRouting({
        strategy: routing.strategy,
        useEmpiricalCalibration: routing.enableEmpiricalCalibration
      });
      setReplayReport(report);
    } finally {
      setReplaying(false);
    }
  };

  const handleInlineSyncBenchmarks = async (): Promise<void> => {
    setSyncingBench(true);
    try {
      await onSyncBenchmarks({ preset: "swe-bench" });
    } finally {
      setSyncingBench(false);
    }
  };

  // Transparent live ranking board using the EXACT same scorer as AutoRouter!
  const transparentRankings = useMemo<CandidateScoreBreakdown[]>(() => {
    const backendId = config.defaults.backend;
    const probe = backends[backendId];
    const capMap = new Map<string, ModelCapabilityEntry>();
    for (const entry of capabilities?.entries ?? []) {
      capMap.set(entry.model.toLowerCase(), entry);
    }

    const empiricalIndex = routing.enableEmpiricalCalibration
      ? buildEmpiricalIndex(telemetry)
      : new Map();

    const modelSpecs =
      probe && probe.models.length > 0
        ? probe.models.map((m) => ({
            slug: m.slug,
            efforts:
              m.supportedReasoningEfforts.length > 0
                ? m.supportedReasoningEfforts
                : [config.defaults.reasoningEffort]
          }))
        : [];

    const bestPerModel: CandidateScoreBreakdown[] = [];
    for (const spec of modelSpecs) {
      const cap = capMap.get(spec.slug.toLowerCase());
      if (!cap || cap.disabledForAuto) continue;

      let best: CandidateScoreBreakdown | undefined;
      for (const effort of spec.efforts) {
        const candidate = scoreCandidateCombination({
          backend: backendId,
          capability: cap,
          effort,
          scenario: previewScenario,
          complexity: previewComplexity,
          strategy: routing.strategy,
          enableEmpiricalCalibration: routing.enableEmpiricalCalibration,
          empiricalMinSamples: routing.empiricalMinSamples,
          empiricalLookup: empiricalIndex.get(`${backendId}\0${spec.slug}\0${effort}`)
        });
        if (
          !best ||
          candidate.score > best.score ||
          (candidate.score === best.score &&
            getReasoningEffortRank(candidate.reasoningEffort) <
              getReasoningEffortRank(best.reasoningEffort))
        ) {
          best = candidate;
        }
      }
      if (best) bestPerModel.push(best);
    }

    bestPerModel.sort((a, b) => b.score - a.score || a.model.localeCompare(b.model));
    return bestPerModel.slice(0, 6);
  }, [
    backends,
    capabilities,
    config.defaults.backend,
    config.defaults.reasoningEffort,
    previewComplexity,
    previewScenario,
    routing.enableEmpiricalCalibration,
    routing.empiricalMinSamples,
    routing.strategy,
    telemetry
  ]);

  const activeWeights = STRATEGY_WEIGHTS[routing.strategy];

  const updateTriggerMode = async (mode: TriggerMode): Promise<void> => {
    if (config.triggerMode === mode) return;
    await onSaveConfig({ ...config, triggerMode: mode });
  };

  const updateProfile = async (
    id: string,
    patch: Partial<ProfileConfig>
  ): Promise<void> => {
    const nextProfiles = config.profiles.map((p) =>
      p.id === id ? { ...p, ...patch } : p
    );
    await onSaveConfig({ ...config, profiles: nextProfiles });
  };

  const deleteCustomProfile = async (id: string): Promise<void> => {
    const nextProfiles = config.profiles.filter((p) => p.id !== id);
    if (nextProfiles.length === 0) return;
    await onSaveConfig({ ...config, profiles: nextProfiles });
  };

  const openCreateModal = (): void => {
    setIsNewProfile(true);
    setEditingProfile({
      id: "",
      name: "",
      builtin: false,
      enabled: true,
      whenToUse: "",
      backend: config.defaults.backend,
      model: config.defaults.model,
      reasoningEffort: config.defaults.reasoningEffort,
      permission: "workspace-write"
    });
  };

  const openEditModal = (profile: ProfileConfig): void => {
    setIsNewProfile(false);
    setEditingProfile({ ...profile });
  };

  const saveModalProfile = async (): Promise<void> => {
    if (!editingProfile) return;
    const trimmedName = editingProfile.name.trim();
    if (!trimmedName) return;

    const resolvedId = isNewProfile
      ? generateProfileId(trimmedName, config.profiles)
      : editingProfile.id.trim();

    const normalized: ProfileConfig = {
      ...editingProfile,
      id: resolvedId,
      name: trimmedName,
      whenToUse: editingProfile.whenToUse.trim()
    };

    const nextProfiles = isNewProfile
      ? [...config.profiles, normalized]
      : config.profiles.map((p) => (p.id === normalized.id ? normalized : p));

    await onSaveConfig({ ...config, profiles: nextProfiles });
    setEditingProfile(null);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{pm.triggerTitle}</h2>
            <div className="smx-muted">{pm.triggerDesc}</div>
          </div>
          {saving && <span className="smx-badge smx-badge-info">{pm.saving}</span>}
        </div>

        <div className="smx-grid-3">
          {TRIGGER_MODES_ORDER.map((mode) => {
            const item = pm.triggerModes[mode];
            return (
              <button
                key={mode}
                type="button"
                id={`trigger-mode-${mode}`}
                className={`smx-mode-card${config.triggerMode === mode ? " is-selected" : ""}`}
                onClick={() => void updateTriggerMode(mode)}
              >
                <strong style={{ fontSize: "12.5px" }}>{item.label}</strong>
                <span className="smx-muted">{item.desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      {config.triggerMode === "auto" && (
        <section className="smx-panel" id="panel-auto-routing">
          <div className="smx-section-head">
            <div>
              <h2 className="smx-section-title">{pm.autoTitle}</h2>
              <div className="smx-muted">{pm.autoDesc}</div>
            </div>
            <button
              type="button"
              id="btn-run-replay"
              className="smx-btn"
              disabled={replaying}
              onClick={() => void handleRunReplay()}
            >
              {replaying ? pm.replayingButton : pm.replayButton}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div>
              <div className="smx-label" style={{ marginBottom: "6px" }}>
                {pm.autoStrategyLabel}
              </div>
              <div className="smx-grid-3">
                {STRATEGIES_ORDER.map((strat) => (
                  <button
                    key={strat}
                    type="button"
                    id={`auto-strategy-${strat}`}
                    className={`smx-mode-card${routing.strategy === strat ? " is-selected" : ""}`}
                    onClick={() => void updateStrategy(strat)}
                  >
                    <strong style={{ fontSize: "12px" }}>{pm.autoStrategies[strat].label}</strong>
                    <span className="smx-muted">{pm.autoStrategies[strat].desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="smx-setting-row" style={{ paddingTop: "4px" }}>
              <div className="smx-setting-info">
                <strong>{pm.autoEmpiricalTitle}</strong>
                <span className="smx-muted">{pm.autoEmpiricalDesc}</span>
              </div>
              <label className="smx-switch">
                <input
                  id="toggle-empirical-calibration"
                  type="checkbox"
                  checked={routing.enableEmpiricalCalibration}
                  onChange={(e) => void updateEmpiricalCalibration(e.target.checked)}
                />
                <span className="smx-switch-track" />
              </label>
            </div>

            <div className="smx-setting-row" style={{ paddingTop: "4px", borderBottom: "none", paddingBottom: 0 }}>
              <div className="smx-setting-info">
                <strong>{pm.autoProviderLabel}</strong>
              </div>
              <select
                id="select-decision-provider"
                className="smx-select"
                style={{ width: "300px", maxWidth: "100%" }}
                value={providerDraft.mode}
                onChange={(e) => {
                  const nextMode = e.target.value as DecisionProviderMode;
                  if (nextMode === "rules") {
                    setProviderDraft((prev) => ({ ...prev, mode: "rules" }));
                    setProviderDirty(false);
                    void saveProviderConfig("rules");
                    return;
                  }
                  if (nextMode === "skill" && !providerDraft.skillName && decisionTools.length > 0) {
                    const first = decisionTools.find((t) => t.available) ?? decisionTools[0]!;
                    selectSkillTool(first);
                    return;
                  }
                  updateDraft({ mode: nextMode });
                }}
              >
                {PROVIDER_MODES_ORDER.map((m) => (
                  <option key={m} value={m}>
                    {pm.autoProviderModes[m]}
                  </option>
                ))}
              </select>
            </div>

            {providerDraft.mode === "skill" && (
              <div className="smx-obs-box" id="decision-provider-skill-fields">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className="smx-label">{pm.autoSkillSelectLabel}</span>
                  <button
                    type="button"
                    id="btn-refresh-decision-tools"
                    className="smx-btn smx-btn-ghost"
                    onClick={() => void onRefreshSnapshot()}
                  >
                    {pm.autoSkillRefresh}
                  </button>
                </div>

                {decisionTools.length > 0 ? (
                  <div className="smx-skill-grid">
                    {decisionTools.map((tool) => {
                      const selected = providerDraft.skillName === tool.name;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          className={`smx-mode-card${selected ? " is-selected" : ""}`}
                          data-decision-skill={tool.name}
                          onClick={() => selectSkillTool(tool)}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <strong style={{ fontSize: "12px" }}>{tool.displayName}</strong>
                            <span
                              className={`smx-badge ${
                                tool.available ? "smx-badge-success" : "smx-badge-warning"
                              }`}
                            >
                              {tool.available ? pm.autoSkillReadyBadge : pm.autoSkillNeedsScriptBadge}
                            </span>
                            {tool.credentialReady ? (
                              <span className="smx-badge smx-badge-info">
                                {pm.autoSkillCredReadyBadge}
                              </span>
                            ) : tool.defaultTokenEnvVar ? (
                              <span className="smx-badge smx-badge-warning smx-mono">
                                {pm.autoSkillCredEnvHint(tool.defaultTokenEnvVar)}
                              </span>
                            ) : null}
                          </div>
                          <span className="smx-muted" style={{ fontSize: "11.5px" }}>
                            {tool.description}
                          </span>
                          <div className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                            {tool.hosts.join(" · ")}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="smx-muted">{pm.autoSkillEmpty}</div>
                )}

                {providerDraft.skillName && (
                  <div className="smx-grid-2" style={{ marginTop: "4px" }}>
                    <label className="smx-label">
                      {pm.autoSkillEndpointLabel}
                      <input
                        id="input-skill-endpoint"
                        className="smx-input smx-mono"
                        value={providerDraft.endpointUrl}
                        placeholder={pm.autoSkillEndpointPlaceholder}
                        onChange={(e) => updateDraft({ endpointUrl: e.target.value })}
                      />
                    </label>
                    <label className="smx-label">
                      {pm.autoTokenEnvLabel}
                      <input
                        id="input-skill-token-env"
                        className="smx-input smx-mono"
                        value={providerDraft.tokenEnvVar}
                        placeholder={pm.autoTokenEnvPlaceholder}
                        onChange={(e) => updateDraft({ tokenEnvVar: e.target.value })}
                      />
                    </label>
                  </div>
                )}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                  {providerDirty && (
                    <button
                      type="button"
                      className="smx-btn"
                      onClick={resetProviderDraft}
                    >
                      {pm.autoCancelDraft}
                    </button>
                  )}
                  <button
                    type="button"
                    id="btn-save-decision-provider"
                    className="smx-btn smx-btn-primary"
                    disabled={saving || !providerDraft.skillName.trim()}
                    onClick={() => void saveProviderConfig("skill")}
                  >
                    {pm.autoSaveProvider}
                  </button>
                </div>
              </div>
            )}

            {providerDraft.mode === "http" && (
              <div className="smx-obs-box" id="decision-provider-http-fields">
                <div className="smx-grid-2">
                  <label className="smx-label">
                    {pm.autoEndpointLabel}
                    <input
                      id="input-decision-endpoint"
                      className="smx-input smx-mono"
                      value={providerDraft.endpointUrl}
                      placeholder={pm.autoEndpointPlaceholder}
                      onChange={(e) => updateDraft({ endpointUrl: e.target.value })}
                    />
                  </label>
                  <label className="smx-label">
                    {pm.autoHttpFormatLabel}
                    <select
                      id="select-decision-http-format"
                      className="smx-select"
                      value={providerDraft.httpFormat}
                      onChange={(e) =>
                        updateDraft({ httpFormat: e.target.value as DecisionHttpFormat })
                      }
                    >
                      <option value="generic">{pm.autoHttpFormats.generic}</option>
                      <option value="servo-decision">{pm.autoHttpFormats["servo-decision"]}</option>
                      <option value="typesafe-ai">{pm.autoHttpFormats["typesafe-ai"]}</option>
                    </select>
                  </label>
                  <label className="smx-label">
                    {pm.autoTokenEnvLabel}
                    <input
                      id="input-decision-token-env"
                      className="smx-input smx-mono"
                      value={providerDraft.tokenEnvVar}
                      placeholder={pm.autoTokenEnvPlaceholder}
                      onChange={(e) => updateDraft({ tokenEnvVar: e.target.value })}
                    />
                  </label>
                  <label className="smx-label">
                    {pm.autoTimeoutLabel}
                    <input
                      id="input-decision-timeout"
                      type="number"
                      min={100}
                      max={30000}
                      className="smx-input smx-mono"
                      value={providerDraft.timeoutMs}
                      onChange={(e) =>
                        updateDraft({ timeoutMs: Number.parseInt(e.target.value, 10) || 5000 })
                      }
                    />
                  </label>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                  {providerDirty && (
                    <button type="button" className="smx-btn" onClick={resetProviderDraft}>
                      {pm.autoCancelDraft}
                    </button>
                  )}
                  <button
                    type="button"
                    id="btn-save-decision-provider"
                    className="smx-btn smx-btn-primary"
                    disabled={saving || !providerDraft.endpointUrl.trim()}
                    onClick={() => void saveProviderConfig("http")}
                  >
                    {pm.autoSaveProvider}
                  </button>
                </div>
              </div>
            )}

            {providerDraft.mode === "command" && (
              <div className="smx-obs-box" id="decision-provider-command-fields">
                <div className="smx-grid-2">
                  <label className="smx-label">
                    {pm.autoCommandLabel}
                    <input
                      id="input-decision-command"
                      className="smx-input smx-mono"
                      value={providerDraft.command}
                      placeholder={pm.autoCommandPlaceholder}
                      onChange={(e) => updateDraft({ command: e.target.value })}
                    />
                  </label>
                  <label className="smx-label">
                    {pm.autoArgsLabel}
                    <input
                      id="input-decision-args"
                      className="smx-input smx-mono"
                      value={providerDraft.argsText}
                      placeholder={pm.autoArgsPlaceholder}
                      onChange={(e) => updateDraft({ argsText: e.target.value })}
                    />
                  </label>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                  {providerDirty && (
                    <button type="button" className="smx-btn" onClick={resetProviderDraft}>
                      {pm.autoCancelDraft}
                    </button>
                  )}
                  <button
                    type="button"
                    id="btn-save-decision-provider"
                    className="smx-btn smx-btn-primary"
                    disabled={saving || !providerDraft.command.trim()}
                    onClick={() => void saveProviderConfig("command")}
                  >
                    {pm.autoSaveProvider}
                  </button>
                </div>
              </div>
            )}

            {/* Transparent Model Ranking & Data Provenance Panel */}
            <div className="smx-obs-box" id="smx-auto-transparency">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12px" }}>{pm.transparencyTitle}</strong>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    id="btn-auto-sync-benchmarks"
                    className="smx-btn"
                    disabled={syncingBench}
                    onClick={() => void handleInlineSyncBenchmarks()}
                  >
                    {syncingBench ? messages.agents.syncingBenchmarks : pm.transparencySyncNow}
                  </button>
                  <button
                    type="button"
                    className="smx-btn smx-btn-ghost"
                    onClick={onOpenAgentsTab}
                  >
                    {pm.transparencyTuneAgents}
                  </button>
                </div>
              </div>

              {/* Transparent Data Sources & Formula */}
              <div className="smx-provenance-meta">
                <div className="smx-muted">
                  {capabilities?.syncSource ? (
                    <>
                      {pm.transparencySourceBenchmarkSynced(
                        capabilities.syncSource,
                        capabilities.syncedModelCount,
                        formatSyncDate(capabilities.syncedAt)
                      )}
                      {capabilities.syncSourceUrl && (
                        <>
                          {" "}
                          <code className="smx-inline-code" title={capabilities.syncSourceUrl}>
                            {capabilities.syncSourceUrl.replace(/^https?:\/\//, "").slice(0, 62)}
                          </code>
                        </>
                      )}
                    </>
                  ) : (
                    pm.transparencySourceBenchmarkUnsynced
                  )}
                </div>
                <div className="smx-muted">
                  {(telemetry?.totalRuns ?? 0) >= routing.empiricalMinSamples
                    ? pm.transparencySourceTelemetryActive(telemetry?.totalRuns ?? 0)
                    : pm.transparencySourceTelemetryWarmup(
                        telemetry?.totalRuns ?? 0,
                        routing.empiricalMinSamples
                      )}
                </div>
                <div className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                  {pm.transparencyFormula(
                    Math.round(activeWeights.capability * 100),
                    Math.round(activeWeights.effortFit * 100),
                    Math.round(activeWeights.speed * 100),
                    Math.round(activeWeights.cost * 100)
                  )}
                </div>
              </div>

              {/* Interactive Scenario & Complexity selectors */}
              <div className="smx-ranking-controls">
                <div className="smx-ranking-group">
                  <span className="smx-muted">{pm.transparencyScenarioLabel}:</span>
                  {SCENARIOS_ORDER.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      data-rank-scenario={sc}
                      className={`smx-chip${previewScenario === sc ? " is-selected" : ""}`}
                      onClick={() => setPreviewScenario(sc)}
                    >
                      {messages.agents.scenarioLabels[sc]}
                    </button>
                  ))}
                </div>
                <div className="smx-ranking-group">
                  <span className="smx-muted">{pm.transparencyComplexityLabel}:</span>
                  {COMPLEXITIES_ORDER.map((cx) => (
                    <button
                      key={cx}
                      type="button"
                      data-rank-complexity={cx}
                      className={`smx-chip${previewComplexity === cx ? " is-selected" : ""}`}
                      onClick={() => setPreviewComplexity(cx)}
                    >
                      {messages.queue.complexityLabels[cx]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Ranked Top-6 models table */}
              {transparentRankings.length > 0 ? (
                <div className="smx-ranking-table" id="smx-auto-ranking" role="table">
                  <div className="smx-ranking-head" role="row">
                    <span role="columnheader">{pm.transparencyColModel}</span>
                    <span role="columnheader">{pm.transparencyColScore}</span>
                    <span role="columnheader">{pm.transparencyColProvenance}</span>
                    <span role="columnheader">{pm.transparencyColEmpirical}</span>
                  </div>
                  {transparentRankings.map((item, idx) => (
                    <div
                      key={`${item.model}-${item.reasoningEffort}`}
                      className={`smx-ranking-row${idx === 0 ? " is-top" : ""}`}
                      role="row"
                    >
                      <div className="smx-model-cell-stack" role="cell">
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <span className={`smx-badge smx-mono${idx === 0 ? " smx-badge-info" : ""}`}>
                            #{idx + 1}
                          </span>
                          <code className="smx-mono">{item.model}</code>
                        </div>
                        <span className="smx-muted smx-mono" style={{ fontSize: "11px" }}>
                          {item.reasoningEffort}
                        </span>
                      </div>

                      <div className="smx-model-cell-stack smx-mono" role="cell">
                        <strong>{item.score.toFixed(2)}</strong>
                        <span className="smx-muted" style={{ fontSize: "11px" }}>
                          {item.reason}
                        </span>
                      </div>

                      <div className="smx-model-cell-stack" role="cell">
                        <span
                          className={`smx-badge ${
                            item.capability.source === "synced"
                              ? "smx-badge-success"
                              : item.capability.source === "override"
                                ? "smx-badge-info"
                                : item.capability.source === "inferred"
                                  ? "smx-badge-warning"
                                  : ""
                          }`}
                          style={{ width: "fit-content" }}
                        >
                          {pm.transparencyCredibility[item.capability.source]}
                        </span>
                        {item.capability.benchmarkRefs.length > 0 && (
                          <span className="smx-muted smx-mono" style={{ fontSize: "10.5px" }}>
                            {item.capability.benchmarkRefs[0]}
                          </span>
                        )}
                      </div>

                      <div className="smx-muted smx-mono" role="cell">
                        {item.sampleRuns > 0
                          ? pm.transparencyLocalRuns(
                              item.sampleRuns,
                              Math.round((item.successRate ?? 0) * 100)
                            )
                          : pm.transparencyNoLocalRuns}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="smx-muted">{pm.transparencyNoProbedModels}</div>
              )}
            </div>

            {replayReport && (
              <div className="smx-obs-box" id="smx-replay-report">
                <strong style={{ fontSize: "12px" }}>
                  {pm.replayHeading(replayReport.golden.totalCases)}
                </strong>
                <div className="smx-metrics-strip smx-mono">
                  <span className="smx-metric-pill">
                    {pm.replayMatchRate(
                      Math.round(replayReport.golden.before.scenarioMatchRate * 100),
                      Math.round(replayReport.golden.after.scenarioMatchRate * 100)
                    )}
                  </span>
                  <span className="smx-metric-pill">
                    {pm.replayOverthinkRate(
                      Math.round(replayReport.golden.before.overthinkingWasteRate * 100),
                      Math.round(replayReport.golden.after.overthinkingWasteRate * 100)
                    )}
                  </span>
                  <span className="smx-metric-pill">
                    {pm.replayUnderProvisionRate(
                      Math.round(replayReport.golden.before.underProvisionRate * 100),
                      Math.round(replayReport.golden.after.underProvisionRate * 100)
                    )}
                  </span>
                  <span className="smx-metric-pill">
                    {pm.replayRelLatency(
                      replayReport.golden.before.estimatedRelativeLatency.toFixed(2),
                      replayReport.golden.after.estimatedRelativeLatency.toFixed(2)
                    )}
                  </span>
                  <span className="smx-metric-pill">
                    {pm.replayInvalidRate(
                      Math.round(replayReport.golden.after.invalidModelRate * 100)
                    )}
                  </span>
                </div>
                {replayReport.historical.totalFeedbackRuns > 0 && (
                  <div className="smx-muted smx-mono">
                    {pm.replayHistorical(
                      replayReport.historical.negativeRerouted,
                      replayReport.historical.negativeRuns,
                      replayReport.historical.positivePreserved,
                      replayReport.historical.positiveRuns
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      <section className="smx-panel">
        <div className="smx-section-head">
          <div>
            <h2 className="smx-section-title">{pm.profilesTitle(config.profiles.length)}</h2>
            <div className="smx-muted">{pm.profilesDesc}</div>
          </div>
          <button
            type="button"
            id="btn-new-profile"
            className="smx-btn smx-btn-primary"
            onClick={openCreateModal}
          >
            {pm.newProfile}
          </button>
        </div>

        <div className="smx-grid-2">
          {config.profiles.map((profile) => {
            const models = getModelChoices(profile.backend, profile.model, backends);
            const selectedModel = models.find((m) => m.slug === profile.model) ?? models[0];
            const efforts = selectedModel?.efforts.includes(profile.reasoningEffort)
              ? selectedModel.efforts
              : [profile.reasoningEffort, ...(selectedModel?.efforts ?? FALLBACK_EFFORTS)];

            return (
              <div
                key={profile.id}
                className={`smx-profile-card${profile.enabled ? "" : " is-disabled"}`}
                data-profile-id={profile.id}
              >
                <div className="smx-profile-card-head">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <strong>{profile.name}</strong>
                      {profile.builtin && <span className="smx-badge">{pm.builtinBadge}</span>}
                    </div>
                    {profile.whenToUse && (
                      <div className="smx-muted" style={{ marginTop: "3px" }}>
                        {profile.whenToUse}
                      </div>
                    )}
                  </div>

                  <label className="smx-switch" title={pm.toggleProfileTitle}>
                    <input
                      type="checkbox"
                      id={`toggle-profile-${profile.id}`}
                      checked={profile.enabled}
                      onChange={(e) =>
                        void updateProfile(profile.id, { enabled: e.target.checked })
                      }
                    />
                    <span className="smx-switch-track" />
                  </label>
                </div>

                <div className="smx-grid-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
                  <label className="smx-label">
                    {pm.modelLabel}
                    <select
                      className="smx-select smx-mono"
                      value={profile.model}
                      onChange={(e) => {
                        const nextSlug = e.target.value;
                        const nextModel = models.find((m) => m.slug === nextSlug);
                        const nextEffort =
                          nextModel && !nextModel.efforts.includes(profile.reasoningEffort)
                            ? (nextModel.efforts[0] ?? profile.reasoningEffort)
                            : profile.reasoningEffort;
                        void updateProfile(profile.id, {
                          model: nextSlug,
                          reasoningEffort: nextEffort
                        });
                      }}
                    >
                      {models.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.slug}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.effortLabel}
                    <select
                      className="smx-select smx-mono"
                      value={profile.reasoningEffort}
                      onChange={(e) =>
                        void updateProfile(profile.id, { reasoningEffort: e.target.value })
                      }
                    >
                      {efforts.map((eff) => (
                        <option key={eff} value={eff}>
                          {eff}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.permissionLabel}
                    <select
                      className="smx-select"
                      value={profile.permission}
                      onChange={(e) =>
                        void updateProfile(profile.id, {
                          permission: e.target.value as PermissionLevel
                        })
                      }
                    >
                      {PERMISSION_OPTIONS.map((perm) => (
                        <option key={perm} value={perm}>
                          {messages.permissions[perm]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="smx-muted">
                    {pm.backendPrefix}: {formatAgentLabel(profile.backend)}
                  </span>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      className="smx-btn smx-btn-ghost"
                      data-action="edit-profile"
                      onClick={() => openEditModal(profile)}
                    >
                      {pm.edit}
                    </button>
                    {!profile.builtin && (
                      <button
                        type="button"
                        className="smx-btn smx-btn-danger"
                        data-action="delete-profile"
                        onClick={() => void deleteCustomProfile(profile.id)}
                      >
                        {pm.delete}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {editingProfile && (
        <div className="smx-modal-backdrop" role="dialog" aria-modal="true">
          <div className="smx-modal">
            <h3 className="smx-section-title">
              {isNewProfile ? pm.modalCreateTitle : pm.modalEditTitle(editingProfile.name)}
            </h3>

            <label className="smx-label">
              {pm.modalNameLabel}
              <input
                id="modal-profile-name"
                className="smx-input"
                value={editingProfile.name}
                placeholder={pm.modalNamePlaceholder}
                autoFocus
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, name: e.target.value })
                }
              />
            </label>

            <label className="smx-label">
              {pm.modalWhenLabel}
              <textarea
                id="modal-profile-when"
                className="smx-textarea"
                rows={2}
                value={editingProfile.whenToUse}
                placeholder={pm.modalWhenPlaceholder}
                onChange={(e) =>
                  setEditingProfile({ ...editingProfile, whenToUse: e.target.value })
                }
              />
            </label>

            {(() => {
              const modalModels = getModelChoices(
                editingProfile.backend,
                editingProfile.model,
                backends
              );
              const selectedModalModel =
                modalModels.find((m) => m.slug === editingProfile.model) ?? modalModels[0];
              const modalEfforts = selectedModalModel?.efforts.includes(
                editingProfile.reasoningEffort
              )
                ? selectedModalModel.efforts
                : [
                    editingProfile.reasoningEffort,
                    ...(selectedModalModel?.efforts ?? FALLBACK_EFFORTS)
                  ];

              return (
                <div className="smx-grid-3" style={{ gridTemplateColumns: "1fr 1fr" }}>
                  <label className="smx-label">
                    {pm.modelLabel}
                    <select
                      className="smx-select smx-mono"
                      value={editingProfile.model}
                      onChange={(e) => {
                        const nextSlug = e.target.value;
                        const nextModel = modalModels.find((m) => m.slug === nextSlug);
                        const nextEffort =
                          nextModel && !nextModel.efforts.includes(editingProfile.reasoningEffort)
                            ? (nextModel.efforts[0] ?? editingProfile.reasoningEffort)
                            : editingProfile.reasoningEffort;
                        setEditingProfile({
                          ...editingProfile,
                          model: nextSlug,
                          reasoningEffort: nextEffort
                        });
                      }}
                    >
                      {modalModels.map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.slug}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="smx-label">
                    {pm.effortLabel}
                    <select
                      className="smx-select smx-mono"
                      value={editingProfile.reasoningEffort}
                      onChange={(e) =>
                        setEditingProfile({
                          ...editingProfile,
                          reasoningEffort: e.target.value
                        })
                      }
                    >
                      {modalEfforts.map((eff) => (
                        <option key={eff} value={eff}>
                          {eff}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })()}

            <label className="smx-label">
              {pm.modalPermissionLabel}
              <select
                className="smx-select"
                value={editingProfile.permission}
                onChange={(e) =>
                  setEditingProfile({
                    ...editingProfile,
                    permission: e.target.value as PermissionLevel
                  })
                }
              >
                {PERMISSION_OPTIONS.map((perm) => (
                  <option key={perm} value={perm}>
                    {messages.permissions[perm]}
                  </option>
                ))}
              </select>
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
              <button
                type="button"
                className="smx-btn"
                onClick={() => setEditingProfile(null)}
              >
                {pm.cancel}
              </button>
              <button
                type="button"
                id="btn-save-profile-modal"
                className="smx-btn smx-btn-primary"
                disabled={!editingProfile.name.trim() || saving}
                onClick={() => void saveModalProfile()}
              >
                {saving ? pm.saving : pm.saveProfile}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
