import { useEffect, useMemo, useRef, useState } from "react";
import { BENCHMARK_PRESETS, BENCHMARK_PRESET_META } from "../../../src/shared/schema.js";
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
  BenchmarkLeaderboardRow,
  BenchmarkPreset,
  CapabilityCatalogSnapshot,
  DecisionHttpFormat,
  DecisionProviderConfig,
  DecisionProviderMode,
  DiscoveredDecisionTool,
  HostRole,
  ModelCapabilityEntry,
  PermissionLevel,
  PreviewRoutingRequest,
  ProfileConfig,
  ReplayRoutingRequest,
  RoutingPreviewResult,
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
  onSaveConfig: (next: SubmuxConfig) => Promise<boolean>;
  onPreviewRouting: (req: PreviewRoutingRequest) => Promise<RoutingPreviewResult | null>;
  onReplayRouting: (req?: ReplayRoutingRequest) => Promise<RoutingReplayReport | null>;
  onSyncBenchmarks: (req?: SyncBenchmarksRequest) => Promise<void>;
  onRefreshSnapshot: () => Promise<void>;
}

const PERMISSION_OPTIONS: PermissionLevel[] = [
  "read-only",
  "workspace-write",
  "workspace-exec",
  "full-access"
];

const TRIGGER_MODES_ORDER: TriggerMode[] = ["explicit", "profile", "auto"];
const STRATEGIES_ORDER: AutoRoutingStrategy[] = ["balanced", "quality", "fast"];
const HOST_ROLES_ORDER: HostRole[] = ["host-plan-sub-exec", "sub-full", "collaborative"];
const PROVIDER_MODES_ORDER: DecisionProviderMode[] = ["rules", "skill", "http", "command"];
const SCENARIOS_ORDER: TaskScenario[] = ["coding", "review", "research", "testing"];
const COMPLEXITIES_ORDER: TaskComplexity[] = ["low", "medium", "high", "extreme"];

type RankingScope = "installed" | "full";
type FullBoardSort = "overall" | "coding" | "research" | "testing";
type BenchmarkSelectValue = BenchmarkPreset | "custom";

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

function formatDurationSec(sec?: number): string | undefined {
  if (sec === undefined || !Number.isFinite(sec) || sec <= 0) return undefined;
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.round(sec / 60);
  return `${mins}m`;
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
  if (backendId === "claude") return "Claude Code";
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
  onPreviewRouting,
  onReplayRouting,
  onSyncBenchmarks,
  onRefreshSnapshot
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
  const [skillQuery, setSkillQuery] = useState("");

  // Benchmark source switcher & scope state
  const savedBenchKey = `${routing.benchmarkPreset}\0${routing.benchmarkCustomUrl ?? ""}`;
  const lastSavedBenchKeyRef = useRef(savedBenchKey);
  const [benchSelect, setBenchSelect] = useState<BenchmarkSelectValue>(
    () => (routing.benchmarkCustomUrl ? "custom" : routing.benchmarkPreset)
  );
  const [customBenchUrl, setCustomBenchUrl] = useState(routing.benchmarkCustomUrl ?? "");
  const [rankingScope, setRankingScope] = useState<RankingScope>("installed");
  const [fullBoardSort, setFullBoardSort] = useState<FullBoardSort>("overall");
  const [showAllFullRows, setShowAllFullRows] = useState(false);

  // Dry-run simulator state
  const [simPrompt, setSimPrompt] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<RoutingPreviewResult | null>(null);

  const [replaying, setReplaying] = useState(false);
  const [syncingBench, setSyncingBench] = useState(false);
  const [replayReport, setReplayReport] = useState<RoutingReplayReport | null>(null);
  const [previewScenario, setPreviewScenario] = useState<TaskScenario>("coding");
  const [previewComplexity, setPreviewComplexity] = useState<TaskComplexity>("medium");

  // Only resync drafts when the persisted daemon config ACTUALLY changes — never on 2.5s poll ticks!
  useEffect(() => {
    if (savedProviderKey !== lastSavedProviderKeyRef.current) {
      lastSavedProviderKeyRef.current = savedProviderKey;
      setProviderDraft(buildProviderDraft(routing.decisionProvider));
      setProviderDirty(false);
    }
  }, [savedProviderKey, routing.decisionProvider]);

  useEffect(() => {
    if (savedBenchKey !== lastSavedBenchKeyRef.current) {
      lastSavedBenchKeyRef.current = savedBenchKey;
      setBenchSelect(routing.benchmarkCustomUrl ? "custom" : routing.benchmarkPreset);
      setCustomBenchUrl(routing.benchmarkCustomUrl ?? "");
    }
  }, [savedBenchKey, routing.benchmarkCustomUrl, routing.benchmarkPreset]);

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
      endpointUrl: "",
      tokenEnvVar: ""
    }));
    setProviderDirty(true);
  };

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    const selectedName = providerDraft.skillName.trim().toLowerCase();
    const list = !q
      ? [...decisionTools]
      : decisionTools.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q) ||
            t.hosts.some((h) => h.toLowerCase().includes(q))
        );
    // Keep currently selected skill visible at the top of the list.
    if (selectedName) {
      list.sort(
        (a, b) =>
          Number(b.name.toLowerCase() === selectedName) -
          Number(a.name.toLowerCase() === selectedName)
      );
    }
    return list;
  }, [decisionTools, providerDraft.skillName, skillQuery]);

  const trimmedSkillQuery = skillQuery.trim();
  const hasExactSkillMatch = useMemo(
    () =>
      Boolean(
        trimmedSkillQuery &&
          decisionTools.some((t) => t.name.toLowerCase() === trimmedSkillQuery.toLowerCase())
      ),
    [decisionTools, trimmedSkillQuery]
  );

  const calibratedPairCount = useMemo(
    () =>
      (telemetry?.byModelEffort ?? []).filter((r) => r.totalRuns >= routing.empiricalMinSamples)
        .length,
    [routing.empiricalMinSamples, telemetry]
  );

  const updateStrategy = async (strategy: AutoRoutingStrategy): Promise<void> => {
    if (routing.strategy === strategy) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, strategy }
    });
  };

  const updateHostRole = async (hostRole: HostRole): Promise<void> => {
    if (routing.hostRole === hostRole) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, hostRole }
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
      ...(mode === "http" && trimmedUrl ? { endpointUrl: trimmedUrl } : {}),
      ...(mode === "http" && trimmedEnv ? { tokenEnvVar: trimmedEnv } : {}),
      ...(mode === "command" && trimmedCmd ? { command: trimmedCmd } : {})
    };

    const ok = await onSaveConfig({
      ...config,
      routing: {
        ...routing,
        decisionProvider: nextProvider
      }
    });
    if (ok) {
      setProviderDirty(false);
    }
  };

  const handleRunSimulator = async (): Promise<void> => {
    const trimmed = simPrompt.trim();
    if (!trimmed) return;
    setSimLoading(true);
    try {
      const result = await onPreviewRouting({ prompt: trimmed });
      if (result) {
        setSimResult(result);
        setPreviewScenario(result.classification.scenario);
        setPreviewComplexity(result.classification.complexity);
      }
    } finally {
      setSimLoading(false);
    }
  };

  const handleRunReplay = async (): Promise<void> => {
    setReplaying(true);
    try {
      const report = await onReplayRouting({
        strategy: routing.strategy,
        useEmpiricalCalibration: routing.enableEmpiricalCalibration
      });
      if (report) {
        setReplayReport(report);
      }
    } finally {
      setReplaying(false);
    }
  };

  const handleBenchmarkSelectChange = async (value: BenchmarkSelectValue): Promise<void> => {
    setBenchSelect(value);
    if (value !== "custom" && (value !== routing.benchmarkPreset || routing.benchmarkCustomUrl)) {
      const { benchmarkCustomUrl: _clearCustom, ...restRouting } = routing;
      await onSaveConfig({
        ...config,
        routing: {
          ...restRouting,
          benchmarkPreset: value
        }
      });
    }
  };

  const handleInlineSyncBenchmarks = async (): Promise<void> => {
    setSyncingBench(true);
    try {
      if (benchSelect === "custom") {
        const url = customBenchUrl.trim();
        if (!url) return;
        const ok = await onSaveConfig({
          ...config,
          routing: {
            ...routing,
            benchmarkCustomUrl: url
          }
        });
        if (!ok) return;
        await onSyncBenchmarks({ url });
      } else {
        if (routing.benchmarkPreset !== benchSelect || routing.benchmarkCustomUrl) {
          const { benchmarkCustomUrl: _clearCustom, ...restRouting } = routing;
          const ok = await onSaveConfig({
            ...config,
            routing: {
              ...restRouting,
              benchmarkPreset: benchSelect
            }
          });
          if (!ok) return;
        }
        await onSyncBenchmarks({ preset: benchSelect });
      }
    } finally {
      setSyncingBench(false);
    }
  };

  // Map locally installed models across ALL available probed Agent backends (not just Codex!).
  const installedModelToAgents = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const [backendId, probe] of Object.entries(backends)) {
      if (!probe.available) continue;
      for (const m of probe.models) {
        const key = m.slug.toLowerCase();
        const existing = map.get(key) ?? [];
        const label = formatAgentLabel(backendId);
        if (!existing.includes(label)) {
          existing.push(label);
          map.set(key, existing);
        }
      }
    }
    return map;
  }, [backends]);

  // Installed models ranking using the exact same scorer as AutoRouter (across all probed backends).
  const installedRankings = useMemo<CandidateScoreBreakdown[]>(() => {
    const capMap = new Map<string, ModelCapabilityEntry>();
    for (const entry of capabilities?.entries ?? []) {
      capMap.set(entry.model.toLowerCase(), entry);
    }

    const empiricalIndex = routing.enableEmpiricalCalibration
      ? buildEmpiricalIndex(telemetry)
      : new Map();

    const bestRows: CandidateScoreBreakdown[] = [];
    for (const [backendId, probe] of Object.entries(backends)) {
      if (!probe.available || probe.models.length === 0) continue;
      for (const m of probe.models) {
        const cap = capMap.get(m.slug.toLowerCase());
        if (!cap || cap.disabledForAuto) continue;
        const efforts =
          m.supportedReasoningEfforts.length > 0
            ? m.supportedReasoningEfforts
            : [config.defaults.reasoningEffort];

        let best: CandidateScoreBreakdown | undefined;
        for (const effort of efforts) {
          const candidate = scoreCandidateCombination({
            backend: backendId,
            capability: cap,
            effort,
            scenario: previewScenario,
            complexity: previewComplexity,
            strategy: routing.strategy,
            hostRole: routing.hostRole,
            enableEmpiricalCalibration: routing.enableEmpiricalCalibration,
            empiricalMinSamples: routing.empiricalMinSamples,
            empiricalLookup: empiricalIndex.get(`${backendId}\0${m.slug}\0${effort}`)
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
        if (best) bestRows.push(best);
      }
    }

    bestRows.sort((a, b) => b.score - a.score || a.model.localeCompare(b.model));
    return bestRows;
  }, [
    backends,
    capabilities,
    config.defaults.reasoningEffort,
    previewComplexity,
    previewScenario,
    routing.enableEmpiricalCalibration,
    routing.empiricalMinSamples,
    routing.hostRole,
    routing.strategy,
    telemetry
  ]);

  const fullLeaderboardRows = useMemo<BenchmarkLeaderboardRow[]>(() => {
    const rows = [...(capabilities?.leaderboard ?? [])];
    if (fullBoardSort === "overall") {
      rows.sort((a, b) => a.rank - b.rank || b.headlineScore - a.headlineScore);
    } else {
      rows.sort((a, b) => b.scores[fullBoardSort] - a.scores[fullBoardSort] || a.rank - b.rank);
    }
    return rows;
  }, [capabilities?.leaderboard, fullBoardSort]);

  const activeWeights = STRATEGY_WEIGHTS[routing.strategy];
  const formulaTooltip = [
    capabilities?.syncSourceUrl ? `${capabilities.syncSourceLabel ?? capabilities.syncSource}: ${capabilities.syncSourceUrl}` : "",
    `${Math.round(activeWeights.capability * 100)}% / ${Math.round(activeWeights.effortFit * 100)}% / ${Math.round(activeWeights.speed * 100)}% / ${Math.round(activeWeights.cost * 100)}%`
  ]
    .filter(Boolean)
    .join(" · ");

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

    const ok = await onSaveConfig({ ...config, profiles: nextProfiles });
    if (ok) {
      setEditingProfile(null);
    }
  };

  const displayedFullRows = showAllFullRows
    ? fullLeaderboardRows
    : fullLeaderboardRows.slice(0, 12);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{pm.triggerTitle}</h2>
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
            <h2 className="smx-section-title">{pm.autoTitle}</h2>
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
            {/* Preference + Empirical row */}
            <div className="smx-setting-row" style={{ paddingTop: 0 }}>
              <strong style={{ fontSize: "12.5px" }}>{pm.autoStrategyLabel}</strong>
              <div className="smx-segmented" role="group" aria-label={pm.autoStrategyLabel}>
                {STRATEGIES_ORDER.map((strat) => (
                  <button
                    key={strat}
                    type="button"
                    id={`auto-strategy-${strat}`}
                    title={pm.autoStrategies[strat].title}
                    className={`smx-seg-btn${routing.strategy === strat ? " is-selected" : ""}`}
                    onClick={() => void updateStrategy(strat)}
                  >
                    {pm.autoStrategies[strat].label}
                  </button>
                ))}
              </div>
            </div>

            {/* Host / Subagent Division of Labor */}
            <div>
              <div className="smx-label" style={{ marginBottom: "6px" }}>
                {pm.autoHostRoleLabel}
              </div>
              <div className="smx-grid-3">
                {HOST_ROLES_ORDER.map((role) => (
                  <button
                    key={role}
                    type="button"
                    id={`host-role-${role}`}
                    className={`smx-mode-card${routing.hostRole === role ? " is-selected" : ""}`}
                    onClick={() => void updateHostRole(role)}
                  >
                    <strong style={{ fontSize: "12px" }}>{pm.autoHostRoles[role].label}</strong>
                    <span className="smx-muted">{pm.autoHostRoles[role].desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Empirical Calibration toggle */}
            <div className="smx-setting-row" style={{ paddingTop: "4px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12.5px" }}>{pm.autoEmpiricalTitle}</strong>
                <span
                  className={`smx-badge${
                    routing.enableEmpiricalCalibration && calibratedPairCount > 0
                      ? " smx-badge-success"
                      : ""
                  }`}
                >
                  {!routing.enableEmpiricalCalibration
                    ? pm.autoEmpiricalBadgeOff
                    : calibratedPairCount > 0
                      ? pm.autoEmpiricalBadgeActive(calibratedPairCount)
                      : pm.autoEmpiricalBadgeWarmup(routing.empiricalMinSamples)}
                </span>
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

            {/* Task Classifier / Decision Provider */}
            <div className="smx-setting-row" style={{ paddingTop: "2px", borderBottom: "none", paddingBottom: 0 }}>
              <strong style={{ fontSize: "12.5px" }}>{pm.autoProviderLabel}</strong>
              <select
                id="select-decision-provider"
                className="smx-select"
                style={{ width: "260px", maxWidth: "100%" }}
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
                    selectSkillTool(decisionTools[0]!);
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
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    id="input-skill-search"
                    className="smx-input"
                    value={skillQuery}
                    placeholder={pm.autoSkillSearchPlaceholder}
                    onChange={(e) => setSkillQuery(e.target.value)}
                  />
                  <button
                    type="button"
                    id="btn-refresh-decision-tools"
                    className="smx-btn"
                    onClick={() => void onRefreshSnapshot()}
                  >
                    {pm.autoSkillRefresh}
                  </button>
                </div>

                {filteredSkills.length > 0 || (trimmedSkillQuery && !hasExactSkillMatch) ? (
                  <div className="smx-skill-list" role="listbox">
                    {filteredSkills.map((tool) => {
                      const selected = providerDraft.skillName === tool.name;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`smx-skill-item${selected ? " is-selected" : ""}`}
                          data-decision-skill={tool.name}
                          onClick={() => selectSkillTool(tool)}
                        >
                          <div className="smx-skill-item-top">
                            <code className="smx-mono" style={{ fontWeight: 600 }}>
                              /{tool.name}
                            </code>
                            {tool.recommended && (
                              <span className="smx-badge smx-badge-info">
                                {pm.autoSkillRecommendedBadge}
                              </span>
                            )}
                            <span className="smx-badge">
                              {pm.autoSkillHostDelegatedBadge}
                            </span>
                            <span className="smx-muted smx-mono" style={{ fontSize: "10.5px", marginLeft: "auto" }}>
                              {tool.hosts.join(" · ")}
                            </span>
                          </div>
                          {tool.description && (
                            <span className="smx-muted smx-truncate" style={{ fontSize: "11px" }}>
                              {tool.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {trimmedSkillQuery && !hasExactSkillMatch && (
                      <button
                        type="button"
                        id="btn-use-custom-skill"
                        role="option"
                        aria-selected={providerDraft.skillName === trimmedSkillQuery}
                        className={`smx-skill-item${providerDraft.skillName === trimmedSkillQuery ? " is-selected" : ""}`}
                        onClick={() =>
                          updateDraft({
                            mode: "skill",
                            skillName: trimmedSkillQuery,
                            skillPath: ""
                          })
                        }
                      >
                        <div className="smx-skill-item-top">
                          <code className="smx-mono" style={{ fontWeight: 600 }}>
                            {pm.autoSkillUseCustom(trimmedSkillQuery)}
                          </code>
                          <span className="smx-badge">{pm.autoSkillHostDelegatedBadge}</span>
                        </div>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="smx-muted" style={{ fontSize: "11.5px" }}>
                    {pm.autoSkillEmpty}
                  </div>
                )}

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className="smx-muted" style={{ fontSize: "11.5px" }}>
                    {providerDraft.skillName.trim()
                      ? pm.autoSkillSelectedSummary(providerDraft.skillName.trim())
                      : ""}
                  </span>
                  <div style={{ display: "flex", gap: "6px" }}>
                    {providerDirty && (
                      <button type="button" className="smx-btn" onClick={resetProviderDraft}>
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
                      <option value="systemone">{pm.autoHttpFormats.systemone}</option>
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

            {/* Interactive Dry-Run Route Simulator */}
            <div className="smx-obs-box" id="smx-route-simulator">
              <strong style={{ fontSize: "12px" }}>{pm.previewTitle}</strong>
              <div className="smx-sim-input-row">
                <textarea
                  id="input-route-sim-prompt"
                  className="smx-textarea"
                  rows={2}
                  value={simPrompt}
                  placeholder={pm.previewPlaceholder}
                  onChange={(e) => setSimPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleRunSimulator();
                    }
                  }}
                />
                <button
                  type="button"
                  id="btn-route-sim-run"
                  className="smx-btn smx-btn-primary"
                  disabled={simLoading || !simPrompt.trim()}
                  onClick={() => void handleRunSimulator()}
                >
                  {simLoading ? pm.previewRunningButton : pm.previewRunButton}
                </button>
              </div>

              {simResult && (
                <div className="smx-sim-result" id="smx-route-sim-result">
                  <div className="smx-sim-row">
                    <span className="smx-muted">{pm.previewTagLabel}</span>
                    <span className="smx-badge smx-badge-info">
                      {messages.agents.scenarioLabels[simResult.classification.scenario]}
                    </span>
                    <span className="smx-badge">
                      {messages.queue.complexityLabels[simResult.classification.complexity]}
                    </span>
                    <span
                      className={`smx-badge ${
                        simResult.classification.source === "fallback"
                          ? "smx-badge-warning"
                          : "smx-badge-success"
                      }`}
                    >
                      {messages.queue.decisionSources[simResult.classification.source]}
                    </span>
                    <span className="smx-muted smx-mono">
                      {messages.queue.decisionConfidence(
                        Math.round(simResult.classification.confidence * 100)
                      )}{" "}
                      · {messages.queue.decisionLatency(simResult.classification.decisionMs)}
                    </span>
                  </div>

                  <div className="smx-sim-row">
                    <span className="smx-muted">{pm.previewAssignLabel}</span>
                    <span className="smx-badge">{formatAgentLabel(simResult.selected.backend)}</span>
                    <code className="smx-inline-code" style={{ fontWeight: 600 }}>
                      {simResult.selected.model} · {simResult.selected.reasoningEffort}
                    </code>
                    <span className="smx-badge">
                      {messages.permissions[simResult.selected.permission]}
                    </span>
                    <span className="smx-badge">
                      {pm.autoHostRoles[simResult.hostRole].label}
                    </span>
                  </div>

                  {simResult.classification.signals.length > 0 && (
                    <div className="smx-sim-row">
                      <span className="smx-muted">{pm.previewSignalsLabel}</span>
                      {simResult.classification.signals.slice(0, 6).map((sig) => (
                        <code key={sig} className="smx-inline-code">
                          {sig}
                        </code>
                      ))}
                    </div>
                  )}

                  {simResult.decision.candidates.length > 1 && (
                    <div className="smx-candidate-list">
                      <span className="smx-muted">{messages.queue.decisionCandidatesLabel}</span>
                      {simResult.decision.candidates.slice(0, 3).map((cand, idx) => (
                        <span
                          key={`${cand.model}-${cand.reasoningEffort}-${idx}`}
                          className={`smx-badge smx-mono${cand.selected ? " smx-badge-info" : ""}`}
                          title={cand.reason}
                        >
                          {cand.model} · {cand.reasoningEffort}
                          {cand.score !== undefined ? ` (${cand.score.toFixed(2)})` : ""}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Model Rankings & Multi-Source Benchmark Switcher */}
            <div className="smx-obs-box" id="smx-auto-transparency">
              <div className="smx-ranking-toolbar">
                <strong style={{ fontSize: "12px" }}>{pm.rankingTitle}</strong>
                <div className="smx-ranking-toolbar-right">
                  <select
                    id="select-benchmark-source"
                    className="smx-select"
                    style={{ width: "255px", maxWidth: "100%" }}
                    value={benchSelect}
                    onChange={(e) =>
                      void handleBenchmarkSelectChange(e.target.value as BenchmarkSelectValue)
                    }
                  >
                    {BENCHMARK_PRESETS.map((presetId) => (
                      <option key={presetId} value={presetId}>
                        {BENCHMARK_PRESET_META[presetId].label}
                      </option>
                    ))}
                    <option value="custom">{pm.rankingCustomUrlOption}</option>
                  </select>
                  <button
                    type="button"
                    id="btn-auto-sync-benchmarks"
                    className="smx-btn"
                    disabled={syncingBench || (benchSelect === "custom" && !customBenchUrl.trim())}
                    onClick={() => void handleInlineSyncBenchmarks()}
                  >
                    {syncingBench ? messages.agents.syncingBenchmarks : pm.rankingSyncNow}
                  </button>
                  <span
                    className={`smx-badge smx-mono${capabilities?.syncSource ? " smx-badge-success" : ""}`}
                    title={formulaTooltip}
                  >
                    {capabilities?.syncSource
                      ? pm.rankingSyncedChip(
                          (capabilities.syncSource in BENCHMARK_PRESET_META
                            ? BENCHMARK_PRESET_META[capabilities.syncSource as BenchmarkPreset].shortLabel
                            : capabilities.syncSourceLabel ?? capabilities.syncSource),
                          capabilities.syncedModelCount,
                          formatSyncDate(capabilities.syncedAt)
                        )
                      : pm.rankingUnsyncedChip}
                  </span>
                </div>
              </div>

              {benchSelect === "custom" && (
                <div style={{ display: "flex", gap: "6px" }}>
                  <input
                    id="input-custom-benchmark-url"
                    className="smx-input smx-mono"
                    value={customBenchUrl}
                    placeholder={pm.rankingCustomUrlPlaceholder}
                    onChange={(e) => setCustomBenchUrl(e.target.value)}
                  />
                </div>
              )}

              {/* Scope Toggle (Installed vs Full Leaderboard) + Filters */}
              <div className="smx-ranking-controls">
                <div className="smx-segmented" role="tablist">
                  <button
                    type="button"
                    id="scope-installed"
                    role="tab"
                    aria-selected={rankingScope === "installed"}
                    className={`smx-seg-btn${rankingScope === "installed" ? " is-selected" : ""}`}
                    onClick={() => setRankingScope("installed")}
                  >
                    {pm.rankingScopeInstalled(installedRankings.length)}
                  </button>
                  <button
                    type="button"
                    id="scope-full"
                    role="tab"
                    aria-selected={rankingScope === "full"}
                    className={`smx-seg-btn${rankingScope === "full" ? " is-selected" : ""}`}
                    onClick={() => setRankingScope("full")}
                  >
                    {pm.rankingScopeFull(fullLeaderboardRows.length)}
                  </button>
                </div>

                {rankingScope === "installed" ? (
                  <div className="smx-ranking-group">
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
                    <span className="smx-muted" aria-hidden="true">|</span>
                    {COMPLEXITIES_ORDER.map((cx) => (
                      <button
                        key={cx}
                        type="button"
                        data-rank-complexity={cx}
                        className={`smx-chip${previewComplexity === cx ? " is-selected" : ""}`}
                        title={messages.queue.complexityLabels[cx]}
                        onClick={() => setPreviewComplexity(cx)}
                      >
                        {messages.queue.complexityShort[cx]}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="smx-ranking-group">
                    {(["overall", "coding", "research", "testing"] as const).map((sortKey) => (
                      <button
                        key={sortKey}
                        type="button"
                        data-board-sort={sortKey}
                        className={`smx-chip${fullBoardSort === sortKey ? " is-selected" : ""}`}
                        onClick={() => setFullBoardSort(sortKey)}
                      >
                        {sortKey === "overall"
                          ? pm.rankingSortOverall
                          : messages.agents.scenarioLabels[sortKey]}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* View 1: Installed Agent Models (Routable Now) */}
              {rankingScope === "installed" &&
                (installedRankings.length > 0 ? (
                  <div className="smx-ranking-table" id="smx-auto-ranking" role="table">
                    <div className="smx-ranking-head" role="row">
                      <span role="columnheader">{pm.rankingColModel}</span>
                      <span role="columnheader">{pm.rankingColScore}</span>
                      <span role="columnheader">{pm.rankingColSource}</span>
                      <span role="columnheader">{pm.rankingColEmpirical}</span>
                    </div>
                    {installedRankings.slice(0, 8).map((item, idx) => (
                      <div
                        key={`${item.backend}-${item.model}-${item.reasoningEffort}`}
                        className={`smx-ranking-row${idx === 0 ? " is-top" : ""}`}
                        role="row"
                      >
                        <div className="smx-model-cell-stack" role="cell">
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <span className={`smx-badge smx-mono${idx === 0 ? " smx-badge-info" : ""}`}>
                              #{idx + 1}
                            </span>
                            <code className="smx-mono">{item.model}</code>
                            <span className="smx-badge">{item.reasoningEffort}</span>
                          </div>
                          <span className="smx-muted" style={{ fontSize: "10.5px" }}>
                            {formatAgentLabel(item.backend)}
                          </span>
                        </div>

                        <div className="smx-model-cell-stack smx-mono" role="cell">
                          <div className="smx-mobile-inline">
                            <span className="smx-mobile-label">{pm.rankingColScore}:</span>
                            <strong>{item.score.toFixed(2)}</strong>
                          </div>
                          <span className="smx-muted" style={{ fontSize: "10.5px" }}>
                            {item.reason}
                          </span>
                        </div>

                        <div className="smx-model-cell-stack" role="cell">
                          <div className="smx-mobile-inline">
                            <span className="smx-mobile-label">{pm.rankingColSource}:</span>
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
                              title={pm.rankingCredibilityTitle[item.capability.source]}
                            >
                              {pm.rankingCredibility[item.capability.source]}
                            </span>
                          </div>
                          {item.capability.benchmarkRefs.length > 0 && (
                            <span className="smx-muted smx-mono smx-truncate" style={{ fontSize: "10.5px" }}>
                              {item.capability.benchmarkRefs[0]}
                            </span>
                          )}
                        </div>

                        <div className="smx-muted smx-mono smx-mobile-inline" role="cell">
                          <span className="smx-mobile-label">{pm.rankingColEmpirical}:</span>
                          {item.sampleRuns > 0
                            ? pm.rankingLocalRuns(
                                item.sampleRuns,
                                Math.round((item.successRate ?? 0) * 100)
                              )
                            : pm.rankingNoLocalRuns}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="smx-muted">{pm.rankingNoProbedModels}</div>
                ))}

              {/* View 2: Full Public Leaderboard (All Agents & Models) */}
              {rankingScope === "full" &&
                (displayedFullRows.length > 0 ? (
                  <>
                    <div className="smx-ranking-table" id="smx-full-leaderboard" role="table">
                      <div className="smx-ranking-head" role="row">
                        <span role="columnheader">{pm.rankingColModel}</span>
                        <span role="columnheader">{pm.rankingColBoardScore}</span>
                        <span role="columnheader">{pm.rankingColMetrics}</span>
                        <span role="columnheader">{pm.rankingColStatus}</span>
                      </div>
                      {displayedFullRows.map((row, idx) => {
                        const matchedAgents = installedModelToAgents.get(row.model.toLowerCase());
                        const isInstalled = Boolean(matchedAgents && matchedAgents.length > 0);
                        const dur = formatDurationSec(row.wallTimeSec);
                        return (
                          <div
                            key={`${row.rank}-${row.model}-${row.effort ?? ""}-${row.agent ?? ""}-${idx}`}
                            className={`smx-ranking-row${isInstalled ? " is-installed" : ""}`}
                            role="row"
                          >
                            <div className="smx-model-cell-stack" role="cell">
                              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                                <span className={`smx-badge smx-mono${idx === 0 ? " smx-badge-info" : ""}`}>
                                  #{idx + 1}
                                </span>
                                <span style={{ fontWeight: 550 }}>{row.displayName}</span>
                                {row.effort && (
                                  <span className="smx-badge smx-mono">{row.effort}</span>
                                )}
                              </div>
                              {row.agent && (
                                <span className="smx-muted" style={{ fontSize: "10.5px" }}>
                                  {row.agent}
                                </span>
                              )}
                            </div>

                            <div className="smx-model-cell-stack smx-mono smx-mobile-inline" role="cell">
                              <span className="smx-mobile-label">{pm.rankingColBoardScore}:</span>
                              <strong>
                                {row.headlineScore}
                                {row.headlineUnit === "%" ? "%" : ` ${row.headlineUnit}`}
                              </strong>
                            </div>

                            <div className="smx-model-cell-stack smx-mono" role="cell">
                              <span style={{ fontSize: "11px" }}>
                                {messages.agents.scoreShort.coding} {Math.round(row.scores.coding)} ·{" "}
                                {messages.agents.scoreShort.research} {Math.round(row.scores.research)} ·{" "}
                                {messages.agents.scoreShort.testing} {Math.round(row.scores.testing)}
                              </span>
                              {(dur || row.costUsd !== undefined) && (
                                <span className="smx-muted" style={{ fontSize: "10.5px" }}>
                                  {[dur, row.costUsd !== undefined ? `$${row.costUsd.toFixed(2)}` : undefined]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              )}
                            </div>

                            <div className="smx-mobile-inline" role="cell">
                              <span className="smx-mobile-label">{pm.rankingColStatus}:</span>
                              {isInstalled ? (
                                <span className="smx-badge smx-badge-success">
                                  {pm.rankingInstalledBadge(matchedAgents![0]!)}
                                </span>
                              ) : (
                                <span className="smx-badge">{pm.rankingNotInstalledBadge}</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {fullLeaderboardRows.length > 12 && (
                      <div style={{ display: "flex", justifyContent: "center" }}>
                        <button
                          type="button"
                          className="smx-btn smx-btn-ghost"
                          onClick={() => setShowAllFullRows((v) => !v)}
                        >
                          {showAllFullRows
                            ? messages.queue.hideDetail
                            : `+ ${fullLeaderboardRows.length - 12}`}
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <span className="smx-muted">{pm.rankingNoLeaderboard}</span>
                    <button
                      type="button"
                      className="smx-btn smx-btn-primary"
                      disabled={syncingBench}
                      onClick={() => void handleInlineSyncBenchmarks()}
                    >
                      {syncingBench ? messages.agents.syncingBenchmarks : pm.rankingSyncNow}
                    </button>
                  </div>
                ))}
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
          <h2 className="smx-section-title">{pm.profilesTitle(config.profiles.length)}</h2>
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
