import { useEffect, useMemo, useRef, useState } from "react";
import {
  BENCHMARK_PRESETS,
  BENCHMARK_PRESET_META,
  DEFAULT_PRUNE_INFERIOR_EFFORTS,
  DEFAULT_TOP_MODELS_PER_PROVIDER,
  KNOWN_BACKENDS
} from "../../../src/shared/schema.js";
import {
  buildSmartCandidatePool,
  lookupModelOverride,
  resolveCapabilityFromSnapshot
} from "../../../src/shared/candidate-pool.js";
import {
  STRATEGY_WEIGHTS,
  TIER_PROFILES,
  getReasoningEffortRank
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
  ReplayAssignment,
  ReplayRoutingRequest,
  RoutingMode,
  RoutingPreviewResult,
  RoutingReplayReport,
  SubmuxConfig,
  SyncBenchmarksRequest,
  TaskScenario,
  TelemetrySummary,
  TriggerMode,
  UnmatchedPolicy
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

const TRIGGER_MODES_ORDER: TriggerMode[] = ["explicit", "auto"];
const ROUTING_MODES_ORDER: RoutingMode[] = ["rules", "smart"];
const UNMATCHED_POLICIES_ORDER: UnmatchedPolicy[] = ["smart", "default", "reject"];
const STRATEGIES_ORDER: AutoRoutingStrategy[] = [
  "economy",
  "fast",
  "balanced",
  "quality",
  "flagship"
];
const HOST_ROLES_ORDER: HostRole[] = ["host-plan-sub-exec", "sub-full", "collaborative"];
const PROVIDER_MODES_ORDER: DecisionProviderMode[] = ["rules", "skill", "http", "command"];
const SCENARIOS_ORDER: TaskScenario[] = ["coding", "review", "research", "testing"];
const RANKING_PAGE_SIZE = 10;

function buildPaginationItems(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const items: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push("ellipsis");
  for (let p = start; p <= end; p++) {
    items.push(p);
  }
  if (end < total - 1) items.push("ellipsis");
  items.push(total);
  return items;
}

type RankingScope = "installed" | "full";
type InstalledBoardSort = "overall" | TaskScenario;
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

function normalizeProviderDraft(
  draft: ReturnType<typeof buildProviderDraft>,
  modeOverride?: DecisionProviderMode
): DecisionProviderConfig {
  const mode = modeOverride ?? draft.mode;
  const trimmedSkillName = draft.skillName.trim();
  const trimmedSkillPath = draft.skillPath.trim();
  const trimmedUrl = draft.endpointUrl.trim();
  const trimmedEnv = draft.tokenEnvVar.trim();
  const trimmedCmd = draft.command.trim();
  const parsedArgs = draft.argsText
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const timeoutMs = Math.max(100, Math.min(30_000, Number(draft.timeoutMs) || 5_000));

  return {
    mode,
    httpFormat: draft.httpFormat,
    args: mode === "command" ? parsedArgs : [],
    timeoutMs,
    ...(mode === "skill" && trimmedSkillName ? { skillName: trimmedSkillName } : {}),
    ...(mode === "skill" && trimmedSkillPath ? { skillPath: trimmedSkillPath } : {}),
    ...(mode === "http" && trimmedUrl ? { endpointUrl: trimmedUrl } : {}),
    ...(mode === "http" && trimmedEnv ? { tokenEnvVar: trimmedEnv } : {}),
    ...(mode === "command" && trimmedCmd ? { command: trimmedCmd } : {})
  };
}

function isSameDecisionProvider(a: DecisionProviderConfig, b: DecisionProviderConfig): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === "rules") return true;
  if (a.mode === "skill") {
    return (
      (a.skillName ?? "").trim() === (b.skillName ?? "").trim() &&
      (a.skillPath ?? "").trim() === (b.skillPath ?? "").trim()
    );
  }
  if (a.mode === "http") {
    return (
      (a.endpointUrl ?? "").trim() === (b.endpointUrl ?? "").trim() &&
      a.httpFormat === b.httpFormat &&
      (a.tokenEnvVar ?? "").trim() === (b.tokenEnvVar ?? "").trim() &&
      a.timeoutMs === b.timeoutMs
    );
  }
  return (
    (a.command ?? "").trim() === (b.command ?? "").trim() &&
    JSON.stringify(a.args) === JSON.stringify(b.args)
  );
}

function stripProviderPrefixUi(rawSlug: string): string {
  const trimmed = rawSlug.trim();
  const slashIdx = trimmed.lastIndexOf("/");
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.replace(/[:#][^/:]+$/, "").trim();
}

function buildUiModelMatchKeys(rawSlug: string): string[] {
  const keys: string[] = [];
  const push = (val: string): void => {
    const k = val.trim().toLowerCase();
    if (k && !keys.includes(k)) keys.push(k);
  };
  push(rawSlug);
  const slashIdx = rawSlug.lastIndexOf("/");
  const provider = slashIdx >= 0 ? rawSlug.slice(0, slashIdx).trim().toLowerCase() : "";
  const bare = stripProviderPrefixUi(rawSlug);
  push(bare);
  const slugified = bare
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
  push(slugified);
  const noSuffix = slugified.replace(/-(free|highspeed|preview|latest|turbo)$/i, "");
  push(noSuffix);
  if (provider.includes("kimi") && /^k\d/.test(noSuffix)) {
    push(`kimi-${noSuffix}`);
  }
  return keys;
}

function formatEndpointShort(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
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
  const known = KNOWN_BACKENDS.find((b) => b.id === backendId);
  if (known) return known.name;
  if (backendId === "direct-api") return "Direct-API";
  return backendId;
}

interface InstalledRankingRow {
  canonicalKey: string;
  displayModel: string;
  agentLabels: string[];
  backends: string[];
  capability: ModelCapabilityEntry;
  activeScore: number;
  inActivePool: boolean;
  effortEntries: Array<{
    effort: string;
    score: number;
    isPeak: boolean;
    isEnabled: boolean;
    costUsd?: number;
  }>;
  sampleRuns: number;
  successRate?: number;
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

function ReplayResults({ report, messages, onDismiss }: {
  report: RoutingReplayReport;
  messages: UiMessages;
  onDismiss: () => void;
}) {
  const pm = messages.profiles;
  const { before, after, cases, totalCases } = report.golden;
  const history = report.historical;
  const wrap = { whiteSpace: "normal", overflowWrap: "anywhere" } as const;
  const effortNames = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
  const classifications = [
    [pm.replayScenario, after.scenarioAccuracy],
    [pm.replayComplexity, after.complexityAccuracy],
    [pm.replayJoint, after.jointClassificationAccuracy]
  ] as const;
  const comparisons = [pm.replayMatchRate(before, after)];
  const incomplete = Boolean(before.unroutableCases || after.unroutableCases);
  if (!incomplete) {
    if (before.overthinkingWasteRate !== undefined && after.overthinkingWasteRate !== undefined) {
      comparisons.push(pm.replayOverthinkRate(Math.round(before.overthinkingWasteRate * 100), Math.round(after.overthinkingWasteRate * 100)));
    }
    if (before.underProvisionRate !== undefined && after.underProvisionRate !== undefined) {
      comparisons.push(pm.replayUnderProvisionRate(Math.round(before.underProvisionRate * 100), Math.round(after.underProvisionRate * 100)));
    }
    if (before.estimatedRelativeLatency !== undefined && after.estimatedRelativeLatency !== undefined) {
      comparisons.push(pm.replayRelLatency(before.estimatedRelativeLatency.toFixed(2), after.estimatedRelativeLatency.toFixed(2)));
    }
    if (before.estimatedRelativeCost !== undefined && after.estimatedRelativeCost !== undefined) {
      comparisons.push(pm.replayRelCost(before.estimatedRelativeCost.toFixed(2), after.estimatedRelativeCost.toFixed(2)));
    }
  }
  if (after.invalidModelRate > 0) comparisons.push(pm.replayInvalidRate(Math.round(after.invalidModelRate * 100)));

  const assignment = (label: string, target: ReplayAssignment) => (
    <div className="smx-replay-case-diff">
      <span className="smx-muted">{label}</span>
      {target.errorCode ? (
        <span className="smx-badge smx-badge-warning" style={wrap} title={target.errorCode}>
          {pm.replayError(target.errorCode)}
        </span>
      ) : (
        <>
          <span className="smx-mono" style={wrap}>
            {target.model} · {target.reasoningEffort} · {messages.permissions[target.permission]}
          </span>
          <span className={`smx-badge ${target.matched ? "smx-badge-success" : "smx-badge-warning"}`} style={wrap}>
            {target.matched ? pm.replayFits : pm.replayMisses}
          </span>
        </>
      )}
    </div>
  );

  return (
    <div className="smx-obs-box smx-replay-box" id="smx-replay-report">
      <div className="smx-obs-head" style={{ justifyContent: "space-between" }}>
        <strong style={{ fontSize: "12px" }}>{pm.replayHeading(totalCases)}</strong>
        <button type="button" id="btn-close-replay" className="smx-btn smx-btn-ghost"
          style={{ padding: "2px 7px", fontSize: "11px" }} onClick={onDismiss}>
          {messages.app.dismiss}
        </button>
      </div>
      <div className="smx-metrics-strip">
        {comparisons.map((text) => <span key={text} className="smx-metric-pill" style={wrap}>{text}</span>)}
      </div>
      {incomplete && (
        <div className="smx-muted">{pm.replayUnavailable(before.unroutableCases ?? 0, after.unroutableCases ?? 0)}</div>
      )}
      {classifications.some(([, rate]) => rate !== undefined) && (
        <div className="smx-metrics-strip">
          <strong>{pm.replayClassification}</strong>
          {classifications.map(([label, rate]) => rate !== undefined && (
            <span key={label} className="smx-metric-pill" style={wrap}>
              {label} {Math.round(rate * totalCases)}/{totalCases} · {Number((rate * 100).toFixed(2))}%
            </span>
          ))}
        </div>
      )}
      {history.totalFeedbackRuns > 0 && (
        <div className="smx-muted">
          {pm.replayHistorical(history.negativeRerouted, history.negativeRuns, history.positivePreserved, history.positiveRuns)}
          {!!history.unroutableCases && ` · ${pm.replayHistoricalSkipped(history.unroutableCases)}`}
        </div>
      )}
      {cases.length > 0 && (
        <details className="smx-replay-details">
          <summary className="smx-replay-summary">{pm.replayCasesToggle(cases.length)}</summary>
          <div className="smx-replay-cases">
            {cases.map((c) => {
              const correct = c.expectedScenario === c.after.classifiedScenario &&
                c.expectedComplexity === c.after.classifiedComplexity;
              return (
                <div key={c.id} className="smx-replay-case-row">
                  <div className="smx-replay-case-title" style={wrap}>{c.title}</div>
                  <div className="smx-replay-case-diff">
                    <span>
                      {pm.replayExpected} · {messages.agents.scenarioLabels[c.expectedScenario]} ·{" "}
                      {messages.queue.complexityShort[c.expectedComplexity]}
                      {c.acceptableEffortRank && ` · ${c.acceptableEffortRank.map((rank) => effortNames[rank]).join("–")}`}
                      {c.expectReadOnly && ` · ${messages.permissions["read-only"]}`}
                    </span>
                    <span className={`smx-badge ${correct ? "" : "smx-badge-warning"}`} style={wrap}>
                      {pm.replayPredicted} · {messages.agents.scenarioLabels[c.after.classifiedScenario]} ·{" "}
                      {messages.queue.complexityShort[c.after.classifiedComplexity]}
                    </span>
                  </div>
                  {assignment(pm.replayBeforeLabel, c.before)}
                  {assignment(pm.replayAfterLabel, c.after)}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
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
  const [profileBase, setProfileBase] = useState<ProfileConfig | null>(null);
  const profileChanged = !isNewProfile && profileBase !== null &&
    JSON.stringify(profileBase) !== JSON.stringify(config.profiles.find(p => p.id === profileBase.id));

  const routing = config.routing;
  const savedProviderKey = JSON.stringify(routing.decisionProvider);
  const lastSavedProviderKeyRef = useRef(savedProviderKey);

  const [providerDraft, setProviderDraft] = useState(() =>
    buildProviderDraft(routing.decisionProvider)
  );
  const [savingProvider, setSavingProvider] = useState(false);
  const [justSavedProvider, setJustSavedProvider] = useState(false);
  const savedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [skillQuery, setSkillQuery] = useState("");

  // Benchmark source switcher & scope state
  const savedBenchKey = `${routing.benchmarkPreset}\0${routing.benchmarkCustomUrl ?? ""}`;
  const lastSavedBenchKeyRef = useRef(savedBenchKey);
  const [benchSelect, setBenchSelect] = useState<BenchmarkSelectValue>(
    () => (routing.benchmarkCustomUrl ? "custom" : routing.benchmarkPreset)
  );
  const [customBenchUrl, setCustomBenchUrl] = useState(routing.benchmarkCustomUrl ?? "");
  const [rankingScope, setRankingScope] = useState<RankingScope>("installed");
  const [installedPoolOnly, setInstalledPoolOnly] = useState(true);
  const [installedSort, setInstalledSort] = useState<InstalledBoardSort>("overall");
  const [installedAgentFilter, setInstalledAgentFilter] = useState<string>("all");
  const [installedPage, setInstalledPage] = useState(1);
  const [expandedRankingKey, setExpandedRankingKey] = useState<string | null>(null);
  const [fullBoardSort, setFullBoardSort] = useState<FullBoardSort>("overall");
  const [fullPage, setFullPage] = useState(1);

  // Dry-run simulator state
  const [simPrompt, setSimPrompt] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<RoutingPreviewResult | null>(null);

  const [replaying, setReplaying] = useState(false);
  const [syncingBench, setSyncingBench] = useState(false);
  const [replayReport, setReplayReport] = useState<RoutingReplayReport | null>(null);

  useEffect(() => {
    return () => {
      if (savedFlashTimerRef.current) {
        clearTimeout(savedFlashTimerRef.current);
      }
    };
  }, []);

  // Only resync drafts when the persisted daemon config ACTUALLY changes — never on 2.5s poll ticks!
  useEffect(() => {
    if (savedProviderKey !== lastSavedProviderKeyRef.current) {
      lastSavedProviderKeyRef.current = savedProviderKey;
      setProviderDraft(buildProviderDraft(routing.decisionProvider));
    }
  }, [savedProviderKey, routing.decisionProvider]);

  useEffect(() => {
    if (savedBenchKey !== lastSavedBenchKeyRef.current) {
      lastSavedBenchKeyRef.current = savedBenchKey;
      setBenchSelect(routing.benchmarkCustomUrl ? "custom" : routing.benchmarkPreset);
      setCustomBenchUrl(routing.benchmarkCustomUrl ?? "");
    }
  }, [savedBenchKey, routing.benchmarkCustomUrl, routing.benchmarkPreset]);

  const normalizedDraft = useMemo(
    () => normalizeProviderDraft(providerDraft),
    [providerDraft]
  );
  const isProviderModified = !isSameDecisionProvider(normalizedDraft, routing.decisionProvider);

  const updateDraft = (patch: Partial<typeof providerDraft>): void => {
    setJustSavedProvider(false);
    setProviderDraft((prev) => ({ ...prev, ...patch }));
  };

  const resetProviderDraft = (): void => {
    setJustSavedProvider(false);
    setProviderDraft(buildProviderDraft(routing.decisionProvider));
  };

  const selectSkillTool = (tool: DiscoveredDecisionTool): void => {
    setJustSavedProvider(false);
    setProviderDraft((prev) => ({
      ...prev,
      mode: "skill",
      skillName: tool.name,
      skillPath: tool.skillDir,
      endpointUrl: "",
      tokenEnvVar: ""
    }));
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

  const historicalPairCount = useMemo(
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

  const updateTopModelsPerProvider = async (topModelsPerProvider: number): Promise<void> => {
    if (routing.topModelsPerProvider === topModelsPerProvider) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, topModelsPerProvider }
    });
  };

  const updatePruneInferiorEfforts = async (pruneInferiorEfforts: boolean): Promise<void> => {
    if (routing.pruneInferiorEfforts === pruneInferiorEfforts) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, pruneInferiorEfforts }
    });
  };

  const poolCustomCount =
    (routing.topModelsPerProvider !== DEFAULT_TOP_MODELS_PER_PROVIDER ? 1 : 0) +
    (routing.pruneInferiorEfforts !== DEFAULT_PRUNE_INFERIOR_EFFORTS ? 1 : 0) +
    routing.disabledBackends.length +
    Object.keys(routing.modelOverrides).length;

  const resetCandidatePoolDefaults = async (): Promise<void> => {
    await onSaveConfig({
      ...config,
      routing: {
        ...routing,
        topModelsPerProvider: DEFAULT_TOP_MODELS_PER_PROVIDER,
        pruneInferiorEfforts: DEFAULT_PRUNE_INFERIOR_EFFORTS,
        disabledBackends: [],
        modelOverrides: {}
      }
    });
  };

  const saveProviderConfig = async (modeOverride?: DecisionProviderMode): Promise<void> => {
    const nextProvider = normalizeProviderDraft(providerDraft, modeOverride);
    setSavingProvider(true);
    try {
      const ok = await onSaveConfig({
        ...config,
        routing: {
          ...routing,
          decisionProvider: nextProvider
        }
      });
      if (ok && nextProvider.mode !== "rules") {
        setJustSavedProvider(true);
        if (savedFlashTimerRef.current) {
          clearTimeout(savedFlashTimerRef.current);
        }
        savedFlashTimerRef.current = setTimeout(() => {
          setJustSavedProvider(false);
          savedFlashTimerRef.current = null;
        }, 2800);
      }
    } finally {
      setSavingProvider(false);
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

  // Ready Agent backends available for multi-Agent routing and profile binding.
  const readyBackendIds = useMemo(
    () =>
      Object.entries(backends)
        .filter(([, probe]) => probe.available && probe.models.length > 0)
        .map(([id]) => id),
    [backends]
  );

  // Map locally installed models across ALL ready Agent backends using canonical lookup keys
  // so `google-ai-ultra/gemini-4-neon` (Pi/OMP) matches `gemini-4-neon` on public leaderboards.
  const installedModelToAgents = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const [backendId, probe] of Object.entries(backends)) {
      if (!probe.available) continue;
      const label = formatAgentLabel(backendId);
      for (const m of probe.models) {
        for (const key of buildUiModelMatchKeys(m.slug)) {
          const existing = map.get(key) ?? [];
          if (!existing.includes(label)) {
            existing.push(label);
            map.set(key, existing);
          }
        }
      }
    }
    return map;
  }, [backends]);

  const candidatePool = useMemo(
    () =>
      buildSmartCandidatePool({
        backends,
        routing,
        defaultEffort: config.defaults.reasoningEffort,
        resolveCapability: (slug) =>
          resolveCapabilityFromSnapshot(slug, capabilities, routing.modelOverrides),
        lookupOverride: (slug) => lookupModelOverride(slug, routing.modelOverrides)
      }),
    [backends, capabilities, config.defaults.reasoningEffort, routing]
  );

  // Installed models ranking: clean dimension ranking (overall / coding / review / research / testing)
  // across all ready Agents, showing real per-effort scores (low..max) whenever the synced board has them.
  const allInstalledRankings = useMemo<InstalledRankingRow[]>(() => {
    const candMap = new Map(
      candidatePool.candidates.map((c) => [`${c.backend}\0${c.slug.toLowerCase()}`, c])
    );

    const statsByModel = new Map<string, { total: number; completed: number }>();
    for (const row of telemetry?.byModelEffort ?? []) {
      const key = `${row.backend}\0${row.model.toLowerCase()}`;
      const agg = statsByModel.get(key) ?? { total: 0, completed: 0 };
      agg.total += row.totalRuns;
      agg.completed += row.completedRuns;
      statsByModel.set(key, agg);
    }

    const scoreForSort = (
      scores: { coding: number; review: number; research: number; testing: number },
      sortKey: InstalledBoardSort
    ): number => {
      if (sortKey === "overall") {
        return Number(
          ((scores.coding + scores.review + scores.research + scores.testing) / 4).toFixed(1)
        );
      }
      return Number(scores[sortKey].toFixed(1));
    };

    const grouped = new Map<string, InstalledRankingRow>();
    const activeFilter =
      installedAgentFilter !== "all" && readyBackendIds.includes(installedAgentFilter)
        ? installedAgentFilter
        : "all";

    for (const [backendId, probe] of Object.entries(backends)) {
      if (!probe.available || probe.models.length === 0) continue;
      if (activeFilter !== "all" && backendId !== activeFilter) continue;
      const agentLabel = formatAgentLabel(backendId);

      for (const m of probe.models) {
        const cand = candMap.get(`${backendId}\0${m.slug.toLowerCase()}`);
        const cap =
          cand?.capability ??
          resolveCapabilityFromSnapshot(m.slug, capabilities, routing.modelOverrides);
        if (cap.disabledForAuto && cand?.status !== "pinned_on") continue;

        const inActivePool = Boolean(cand?.eligible);
        const activeEffortSet = new Set(
          (cand?.activeEfforts ?? m.supportedReasoningEfforts).map((e) => e.toLowerCase())
        );

        const canonicalKey =
          activeFilter === "all"
            ? cand
              ? `${cand.vendorId}\0${cand.canonicalSlug}`
              : stripProviderPrefixUi(m.slug).toLowerCase()
            : `${backendId}\0${m.slug.toLowerCase()}`;
        const displayModel =
          activeFilter === "all" ? stripProviderPrefixUi(m.slug) : m.slug;

        const effMap = cap.effortScores ?? {};
        const rawEfforts = Object.entries(effMap)
          .map(([effort, effScores]) => {
            const merged = {
              coding: effScores.coding ?? cap.scores.coding,
              review: effScores.review ?? cap.scores.review,
              research: effScores.research ?? cap.scores.research,
              testing: effScores.testing ?? cap.scores.testing
            };
            return {
              effort,
              score: scoreForSort(merged, installedSort),
              isEnabled: activeEffortSet.has(effort.toLowerCase()),
              ...(effScores.costUsd !== undefined ? { costUsd: effScores.costUsd } : {})
            };
          })
          .sort((a, b) => getReasoningEffortRank(a.effort) - getReasoningEffortRank(b.effort));

        const enabledEffortsForPeak = rawEfforts.filter((e) => e.isEnabled);
        const peakSource = enabledEffortsForPeak.length > 0 ? enabledEffortsForPeak : rawEfforts;
        const peakEffortScore =
          peakSource.length > 0 ? Math.max(...peakSource.map((e) => e.score)) : undefined;
        const baseScore = scoreForSort(cap.scores, installedSort);
        const activeScore = peakEffortScore !== undefined ? Math.max(baseScore, peakEffortScore) : baseScore;

        const effortEntries = rawEfforts.map((e) => ({
          ...e,
          isPeak: peakEffortScore !== undefined && e.isEnabled && e.score === peakEffortScore
        }));

        const localStat = statsByModel.get(`${backendId}\0${m.slug.toLowerCase()}`);
        const existing = grouped.get(canonicalKey);
        if (!existing) {
          grouped.set(canonicalKey, {
            canonicalKey,
            displayModel,
            agentLabels: inActivePool ? [agentLabel] : [agentLabel],
            backends: [backendId],
            capability: cap,
            activeScore,
            inActivePool,
            effortEntries,
            sampleRuns: localStat?.total ?? 0,
            ...(localStat && localStat.total > 0
              ? { successRate: localStat.completed / localStat.total }
              : {})
          });
        } else {
          if (inActivePool) {
            existing.inActivePool = true;
          }
          if (!existing.agentLabels.includes(agentLabel)) {
            existing.agentLabels.push(agentLabel);
            existing.backends.push(backendId);
          }
          if (localStat && localStat.total > 0) {
            const prevCompleted = Math.round((existing.successRate ?? 0) * existing.sampleRuns);
            const nextTotal = existing.sampleRuns + localStat.total;
            existing.sampleRuns = nextTotal;
            existing.successRate = (prevCompleted + localStat.completed) / nextTotal;
          }
          if (
            activeScore > existing.activeScore ||
            (cap.source === "synced" && existing.capability.source !== "synced")
          ) {
            existing.capability = cap;
            existing.activeScore = activeScore;
            existing.effortEntries = effortEntries;
          }
        }
      }
    }

    const rows = Array.from(grouped.values());
    rows.sort(
      (a, b) =>
        b.activeScore - a.activeScore ||
        Number(b.capability.source === "synced") - Number(a.capability.source === "synced") ||
        a.displayModel.localeCompare(b.displayModel)
    );
    return rows;
  }, [
    backends,
    candidatePool.candidates,
    capabilities,
    installedAgentFilter,
    installedSort,
    readyBackendIds,
    routing.modelOverrides,
    telemetry
  ]);

  const poolInstalledRankings = useMemo(
    () => allInstalledRankings.filter((r) => r.inActivePool),
    [allInstalledRankings]
  );

  const installedRankings = installedPoolOnly ? poolInstalledRankings : allInstalledRankings;

  const fullLeaderboardRows = useMemo<BenchmarkLeaderboardRow[]>(() => {
    const rows = [...(capabilities?.leaderboard ?? [])];
    if (fullBoardSort === "overall") {
      rows.sort((a, b) => a.rank - b.rank || b.headlineScore - a.headlineScore);
    } else {
      rows.sort((a, b) => b.scores[fullBoardSort] - a.scores[fullBoardSort] || a.rank - b.rank);
    }
    return rows;
  }, [capabilities?.leaderboard, fullBoardSort]);

  const activeTier = TIER_PROFILES[routing.strategy] ?? TIER_PROFILES.balanced;
  const activeWeights = STRATEGY_WEIGHTS[routing.strategy] ?? STRATEGY_WEIGHTS.balanced;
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

  const updateRoutingMode = async (mode: RoutingMode): Promise<void> => {
    if (routing.mode === mode) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, mode }
    });
  };

  const updateUnmatchedPolicy = async (unmatchedPolicy: UnmatchedPolicy): Promise<void> => {
    if (routing.unmatchedPolicy === unmatchedPolicy) return;
    await onSaveConfig({
      ...config,
      routing: { ...routing, unmatchedPolicy }
    });
  };

  const updateDefaultsTarget = async (
    patch: Partial<Pick<SubmuxConfig["defaults"], "backend" | "model" | "reasoningEffort">>
  ): Promise<void> => {
    await onSaveConfig({
      ...config,
      defaults: { ...config.defaults, ...patch }
    });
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
    setProfileBase(profile);
    setEditingProfile({ ...profile });
  };

  const saveModalProfile = async (): Promise<void> => {
    if (!editingProfile || profileChanged) return;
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

  const totalInstalledPages = Math.max(1, Math.ceil(installedRankings.length / RANKING_PAGE_SIZE));
  const safeInstalledPage = Math.min(installedPage, totalInstalledPages);
  const installedStartIdx = (safeInstalledPage - 1) * RANKING_PAGE_SIZE;
  const displayedInstalledRows = installedRankings.slice(
    installedStartIdx,
    installedStartIdx + RANKING_PAGE_SIZE
  );

  const totalFullPages = Math.max(1, Math.ceil(fullLeaderboardRows.length / RANKING_PAGE_SIZE));
  const safeFullPage = Math.min(fullPage, totalFullPages);
  const fullStartIdx = (safeFullPage - 1) * RANKING_PAGE_SIZE;
  const displayedFullRows = fullLeaderboardRows.slice(
    fullStartIdx,
    fullStartIdx + RANKING_PAGE_SIZE
  );

  const activeSavedProviderLabel =
    routing.decisionProvider.mode === "skill" && routing.decisionProvider.skillName
      ? `/${routing.decisionProvider.skillName}`
      : routing.decisionProvider.mode === "http" && routing.decisionProvider.endpointUrl
        ? formatEndpointShort(routing.decisionProvider.endpointUrl)
        : routing.decisionProvider.mode === "command" && routing.decisionProvider.command
          ? routing.decisionProvider.command
          : undefined;

  const smartFallbackSourceLabel = capabilities?.syncSource
    ? capabilities.syncSource in BENCHMARK_PRESET_META
      ? BENCHMARK_PRESET_META[capabilities.syncSource as BenchmarkPreset].shortLabel
      : capabilities.syncSourceLabel ?? capabilities.syncSource
    : pm.rankingUnsyncedChip;

  const defaultModels = getModelChoices(config.defaults.backend, config.defaults.model, backends);
  const selectedDefaultModel =
    defaultModels.find((m) => m.slug === config.defaults.model) ?? defaultModels[0];
  const defaultEfforts = selectedDefaultModel?.efforts.includes(config.defaults.reasoningEffort)
    ? selectedDefaultModel.efforts
    : [config.defaults.reasoningEffort, ...(selectedDefaultModel?.efforts ?? FALLBACK_EFFORTS)];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <section className="smx-panel" id="panel-dispatch-policy">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{pm.dispatchTitle}</h2>
          {saving && <span className="smx-badge smx-badge-info">{pm.saving}</span>}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div>
            <div className="smx-label" style={{ marginBottom: "6px" }}>
              {pm.triggerTitle}
            </div>
            <div className="smx-grid-2">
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
          </div>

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
        </div>
      </section>

      <section className="smx-panel" id="panel-routing-mode">
        <div className="smx-section-head">
          <h2 className="smx-section-title">{pm.routingModeTitle}</h2>
          {routing.mode === "smart" ? (
            <button
              type="button"
              id="btn-run-replay"
              className="smx-btn"
              title={pm.replayButtonTitle}
              disabled={replaying}
              onClick={() => void handleRunReplay()}
            >
              {replaying ? pm.replayingButton : pm.replayButton}
            </button>
          ) : (
            <button
              type="button"
              id="btn-new-profile"
              className="smx-btn smx-btn-primary"
              onClick={openCreateModal}
            >
              {pm.newProfile}
            </button>
          )}
        </div>

        <div className="smx-grid-2" style={{ marginBottom: "14px" }}>
          {ROUTING_MODES_ORDER.map((mode) => {
            const item = pm.routingModes[mode];
            return (
              <button
                key={mode}
                type="button"
                id={`routing-mode-${mode}`}
                className={`smx-mode-card${routing.mode === mode ? " is-selected" : ""}`}
                onClick={() => void updateRoutingMode(mode)}
              >
                <strong style={{ fontSize: "12.5px" }}>{item.label}</strong>
                <span className="smx-muted">{item.desc}</span>
              </button>
            );
          })}
        </div>

        {routing.mode === "smart" && (
          <div id="panel-auto-routing" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {replayReport && (
              <ReplayResults
                report={replayReport}
                messages={messages}
                onDismiss={() => setReplayReport(null)}
              />
            )}

            {/* Cost-Performance 5-Tier row */}
            <div className="smx-setting-row" style={{ paddingTop: 0, borderBottom: "none", paddingBottom: "4px" }}>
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

            <div className="smx-tier-quant-strip" id="tier-quant-strip">
              <span className="smx-badge smx-mono">
                {pm.tierQuantWeights(
                  Math.round(activeWeights.capability * 100),
                  Math.round(activeWeights.effortFit * 100),
                  Math.round(activeWeights.speed * 100),
                  Math.round(activeWeights.cost * 100)
                )}
              </span>
              <span className="smx-badge smx-badge-info smx-mono">
                {pm.tierQuantBudget(activeTier.budgetUsd)}
              </span>
              <span className="smx-badge smx-mono">
                {pm.tierQuantFloor(activeTier.capabilityFloors)}
              </span>
            </div>

            {/* 3-Layer Candidate Pool Governance row */}
            <div className="smx-setting-row" id="candidate-pool-row" style={{ paddingTop: "2px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12.5px" }}>{pm.poolTitle}</strong>
                <span
                  className={`smx-badge smx-mono${
                    candidatePool.summary.activeCombinations > 0
                      ? " smx-badge-success"
                      : " smx-badge-warning"
                  }`}
                  id="badge-candidate-pool-summary"
                >
                  {pm.poolSummaryBadge(
                    candidatePool.summary.activeAgents,
                    candidatePool.summary.totalReadyAgents,
                    candidatePool.summary.activeUniqueModels,
                    candidatePool.summary.activeCombinations,
                    candidatePool.summary.totalRawCombinations
                  )}
                </span>
              </div>
              <div className="smx-pool-controls">
                <select
                  id="select-top-models-per-provider"
                  className="smx-select"
                  style={{ width: "auto", maxWidth: "100%" }}
                  value={routing.topModelsPerProvider}
                  onChange={(e) =>
                    void updateTopModelsPerProvider(Number.parseInt(e.target.value, 10) || 0)
                  }
                >
                  {pm.poolTopNOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <label className="smx-switch" title={pm.poolPruneEffortsTitle}>
                  <input
                    id="toggle-prune-efforts"
                    type="checkbox"
                    checked={routing.pruneInferiorEfforts}
                    onChange={(e) => void updatePruneInferiorEfforts(e.target.checked)}
                  />
                  <span className="smx-switch-track" />
                  <span style={{ fontSize: "12px" }}>{pm.poolPruneEffortsLabel}</span>
                </label>
                {poolCustomCount > 0 && (
                  <button
                    type="button"
                    id="btn-routing-reset-pool"
                    className="smx-btn"
                    disabled={saving}
                    onClick={() => void resetCandidatePoolDefaults()}
                  >
                    {pm.poolResetButton} ({poolCustomCount})
                  </button>
                )}
              </div>
            </div>

            {/* Empirical Calibration toggle */}
            <div className="smx-setting-row" style={{ paddingTop: "4px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12.5px" }}>{pm.autoEmpiricalTitle}</strong>
                <span
                  className={`smx-badge${
                    routing.enableEmpiricalCalibration && historicalPairCount > 0
                      ? " smx-badge-success"
                      : ""
                  }`}
                >
                  {!routing.enableEmpiricalCalibration
                    ? pm.autoEmpiricalBadgeOff
                    : historicalPairCount > 0
                      ? pm.autoEmpiricalBadgeActive(historicalPairCount)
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
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12.5px" }}>{pm.autoProviderLabel}</strong>
                {activeSavedProviderLabel && (
                  <span
                    className="smx-badge smx-badge-success smx-mono"
                    id="badge-active-decision-provider"
                  >
                    <span className="smx-dot" />
                    {activeSavedProviderLabel}
                  </span>
                )}
              </div>
              <select
                id="select-decision-provider"
                className="smx-select"
                style={{ width: "260px", maxWidth: "100%" }}
                value={providerDraft.mode}
                onChange={(e) => {
                  const nextMode = e.target.value as DecisionProviderMode;
                  setJustSavedProvider(false);
                  if (nextMode === "rules") {
                    setProviderDraft((prev) => ({ ...prev, mode: "rules" }));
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
                      const selected =
                        providerDraft.skillName.trim().toLowerCase() === tool.name.toLowerCase();
                      const isActiveSaved =
                        routing.decisionProvider.mode === "skill" &&
                        (routing.decisionProvider.skillName ?? "").trim().toLowerCase() ===
                          tool.name.toLowerCase();
                      const rowClass = [
                        "smx-skill-item",
                        selected && isActiveSaved
                          ? "is-active"
                          : selected
                            ? "is-selected"
                            : ""
                      ]
                        .filter(Boolean)
                        .join(" ");

                      return (
                        <button
                          key={tool.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={rowClass}
                          data-decision-skill={tool.name}
                          onClick={() => selectSkillTool(tool)}
                        >
                          <div className="smx-skill-item-top">
                            <code className="smx-mono" style={{ fontWeight: 650 }}>
                              /{tool.name}
                            </code>
                            {isActiveSaved && (
                              <span className="smx-badge smx-badge-success">
                                ✓ {pm.autoSkillActiveBadge}
                              </span>
                            )}
                            {selected && !isActiveSaved && (
                              <span className="smx-badge smx-badge-warning">
                                {pm.autoSkillPendingBadge}
                              </span>
                            )}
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
                    {trimmedSkillQuery && !hasExactSkillMatch && (() => {
                      const isCustomSelected =
                        providerDraft.skillName.trim().toLowerCase() ===
                        trimmedSkillQuery.toLowerCase();
                      const isCustomActive =
                        routing.decisionProvider.mode === "skill" &&
                        (routing.decisionProvider.skillName ?? "").trim().toLowerCase() ===
                          trimmedSkillQuery.toLowerCase();
                      return (
                        <button
                          type="button"
                          id="btn-use-custom-skill"
                          role="option"
                          aria-selected={isCustomSelected}
                          className={`smx-skill-item${
                            isCustomSelected && isCustomActive
                              ? " is-active"
                              : isCustomSelected
                                ? " is-selected"
                                : ""
                          }`}
                          onClick={() =>
                            updateDraft({
                              mode: "skill",
                              skillName: trimmedSkillQuery,
                              skillPath: ""
                            })
                          }
                        >
                          <div className="smx-skill-item-top">
                            <code className="smx-mono" style={{ fontWeight: 650 }}>
                              {pm.autoSkillUseCustom(trimmedSkillQuery)}
                            </code>
                            {isCustomActive && (
                              <span className="smx-badge smx-badge-success">
                                ✓ {pm.autoSkillActiveBadge}
                              </span>
                            )}
                            {isCustomSelected && !isCustomActive && (
                              <span className="smx-badge smx-badge-warning">
                                {pm.autoSkillPendingBadge}
                              </span>
                            )}
                            <span className="smx-badge">{pm.autoSkillHostDelegatedBadge}</span>
                          </div>
                        </button>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="smx-muted" style={{ fontSize: "11.5px" }}>
                    {pm.autoSkillEmpty}
                  </div>
                )}

                <div className="smx-provider-footer">
                  {providerDraft.skillName.trim() ? (
                    <div
                      id="decision-provider-status-pill"
                      className={`smx-provider-status ${
                        isProviderModified
                          ? "is-pending"
                          : `is-saved${justSavedProvider ? " is-just-saved" : ""}`
                      }`}
                      title={pm.autoSkillHostNote}
                    >
                      <span>
                        {isProviderModified
                          ? pm.autoProviderStatusPending
                          : justSavedProvider
                            ? `✓ ${pm.autoProviderStatusJustSaved}`
                            : `✓ ${pm.autoProviderStatusActive}`}
                      </span>
                      <code className="smx-provider-target">
                        /{providerDraft.skillName.trim()}
                      </code>
                    </div>
                  ) : (
                    <span />
                  )}
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    {isProviderModified && (
                      <button type="button" className="smx-btn" onClick={resetProviderDraft}>
                        {pm.autoCancelDraft}
                      </button>
                    )}
                    <button
                      type="button"
                      id="btn-save-decision-provider"
                      className={`smx-btn ${
                        !isProviderModified && providerDraft.skillName.trim()
                          ? `smx-btn-saved${justSavedProvider ? " is-just-saved" : ""}`
                          : "smx-btn-primary"
                      }`}
                      disabled={
                        saving ||
                        savingProvider ||
                        !providerDraft.skillName.trim() ||
                        !isProviderModified
                      }
                      onClick={() => void saveProviderConfig("skill")}
                    >
                      {savingProvider
                        ? pm.autoSavingProvider
                        : !isProviderModified && providerDraft.skillName.trim()
                          ? `✓ ${pm.autoSavedProvider}`
                          : pm.autoSaveProvider}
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
                <div className="smx-provider-footer">
                  {providerDraft.endpointUrl.trim() ? (
                    <div
                      id="decision-provider-status-pill"
                      className={`smx-provider-status ${
                        isProviderModified
                          ? "is-pending"
                          : `is-saved${justSavedProvider ? " is-just-saved" : ""}`
                      }`}
                    >
                      <span>
                        {isProviderModified
                          ? pm.autoProviderStatusPending
                          : justSavedProvider
                            ? `✓ ${pm.autoProviderStatusJustSaved}`
                            : `✓ ${pm.autoProviderStatusActive}`}
                      </span>
                      <code className="smx-provider-target">
                        {formatEndpointShort(providerDraft.endpointUrl.trim())}
                      </code>
                    </div>
                  ) : (
                    <span />
                  )}
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    {isProviderModified && (
                      <button type="button" className="smx-btn" onClick={resetProviderDraft}>
                        {pm.autoCancelDraft}
                      </button>
                    )}
                    <button
                      type="button"
                      id="btn-save-decision-provider"
                      className={`smx-btn ${
                        !isProviderModified && providerDraft.endpointUrl.trim()
                          ? `smx-btn-saved${justSavedProvider ? " is-just-saved" : ""}`
                          : "smx-btn-primary"
                      }`}
                      disabled={
                        saving ||
                        savingProvider ||
                        !providerDraft.endpointUrl.trim() ||
                        !isProviderModified
                      }
                      onClick={() => void saveProviderConfig("http")}
                    >
                      {savingProvider
                        ? pm.autoSavingProvider
                        : !isProviderModified && providerDraft.endpointUrl.trim()
                          ? `✓ ${pm.autoSavedProvider}`
                          : pm.autoSaveProvider}
                    </button>
                  </div>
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
                <div className="smx-provider-footer">
                  {providerDraft.command.trim() ? (
                    <div
                      id="decision-provider-status-pill"
                      className={`smx-provider-status ${
                        isProviderModified
                          ? "is-pending"
                          : `is-saved${justSavedProvider ? " is-just-saved" : ""}`
                      }`}
                    >
                      <span>
                        {isProviderModified
                          ? pm.autoProviderStatusPending
                          : justSavedProvider
                            ? `✓ ${pm.autoProviderStatusJustSaved}`
                            : `✓ ${pm.autoProviderStatusActive}`}
                      </span>
                      <code className="smx-provider-target">
                        {providerDraft.command.trim()}
                      </code>
                    </div>
                  ) : (
                    <span />
                  )}
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    {isProviderModified && (
                      <button type="button" className="smx-btn" onClick={resetProviderDraft}>
                        {pm.autoCancelDraft}
                      </button>
                    )}
                    <button
                      type="button"
                      id="btn-save-decision-provider"
                      className={`smx-btn ${
                        !isProviderModified && providerDraft.command.trim()
                          ? `smx-btn-saved${justSavedProvider ? " is-just-saved" : ""}`
                          : "smx-btn-primary"
                      }`}
                      disabled={
                        saving ||
                        savingProvider ||
                        !providerDraft.command.trim() ||
                        !isProviderModified
                      }
                      onClick={() => void saveProviderConfig("command")}
                    >
                      {savingProvider
                        ? pm.autoSavingProvider
                        : !isProviderModified && providerDraft.command.trim()
                          ? `✓ ${pm.autoSavedProvider}`
                          : pm.autoSaveProvider}
                    </button>
                  </div>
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
                      {simResult.decision.crossVendorApplied &&
                        simResult.decision.preferDifferentVendorFrom && (
                          <span className="smx-badge smx-badge-success smx-mono">
                            {messages.queue.repoFactsCrossVendor(
                              simResult.decision.preferDifferentVendorFrom
                            )}
                          </span>
                        )}
                    </div>
                  )}

                  {simResult.decision.candidates.length > 1 && (
                    <div className="smx-candidate-list">
                      <span className="smx-muted">{messages.queue.decisionCandidatesLabel}</span>
                      {simResult.decision.candidates.slice(0, 3).map((cand, idx) => (
                        <span
                          key={`${cand.backend}-${cand.model}-${cand.reasoningEffort}-${idx}`}
                          className={`smx-badge smx-mono${cand.selected ? " smx-badge-info" : ""}`}
                          title={cand.reason}
                        >
                          {formatAgentLabel(cand.backend)} · {cand.model} · {cand.reasoningEffort}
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
                    {syncingBench ? pm.rankingSyncing : pm.rankingSyncNow}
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
                    <button
                      type="button"
                      id="filter-ranking-pool-only"
                      className={`smx-chip${installedPoolOnly ? " is-selected" : ""}`}
                      onClick={() => {
                        setInstalledPoolOnly(true);
                        setInstalledPage(1);
                      }}
                    >
                      {pm.rankingPoolFilterOnly(poolInstalledRankings.length)}
                    </button>
                    <button
                      type="button"
                      id="filter-ranking-all-probed"
                      className={`smx-chip${!installedPoolOnly ? " is-selected" : ""}`}
                      onClick={() => {
                        setInstalledPoolOnly(false);
                        setInstalledPage(1);
                      }}
                    >
                      {pm.rankingPoolFilterAll(allInstalledRankings.length)}
                    </button>
                    {readyBackendIds.length >= 2 && (
                      <select
                        id="select-ranking-agent-filter"
                        className="smx-select"
                        style={{ width: "auto", padding: "3px 8px", fontSize: "11.5px" }}
                        value={installedAgentFilter}
                        onChange={(e) => {
                          setInstalledAgentFilter(e.target.value);
                          setInstalledPage(1);
                        }}
                      >
                        <option value="all">{pm.rankingAllAgentsOption}</option>
                        {readyBackendIds.map((id) => (
                          <option key={id} value={id}>
                            {formatAgentLabel(id)}
                          </option>
                        ))}
                      </select>
                    )}
                    {(["overall", ...SCENARIOS_ORDER] as const).map((sortKey) => (
                      <button
                        key={sortKey}
                        type="button"
                        data-rank-scenario={sortKey}
                        className={`smx-chip${installedSort === sortKey ? " is-selected" : ""}`}
                        onClick={() => {
                          setInstalledSort(sortKey);
                          setInstalledPage(1);
                        }}
                      >
                        {sortKey === "overall"
                          ? pm.rankingSortOverall
                          : messages.agents.scenarioLabels[sortKey]}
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
                        onClick={() => {
                          setFullBoardSort(sortKey);
                          setFullPage(1);
                        }}
                      >
                        {sortKey === "overall"
                          ? pm.rankingSortOverall
                          : messages.agents.scenarioLabels[sortKey]}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* View 1: Installed Agent Models (Routable Now across all ready Agents) */}
              {rankingScope === "installed" &&
                (displayedInstalledRows.length > 0 ? (
                  <>
                    <div className="smx-ranking-table" id="smx-auto-ranking" role="table">
                      <div className="smx-ranking-head is-installed-grid" role="row">
                        <span role="columnheader">{pm.rankingColModel}</span>
                        <span role="columnheader">{pm.rankingColEffort}</span>
                        <span role="columnheader">{pm.rankingColScore}</span>
                        <span role="columnheader">{pm.rankingColSource}</span>
                        <span role="columnheader" className="smx-col-right">{pm.rankingColEmpirical}</span>
                      </div>
                      {displayedInstalledRows.map((item, idx) => {
                        const globalRank = installedStartIdx + idx + 1;
                        const peakEffort =
                          item.effortEntries.find((e) => e.isPeak) ??
                          item.effortEntries.find((e) => e.isEnabled) ??
                          item.effortEntries[0];
                        const extraEffortCount = Math.max(0, item.effortEntries.length - 1);
                        const isEffortsExpanded =
                          extraEffortCount > 0 && expandedRankingKey === item.canonicalKey;
                        const scorePct = Math.max(4, Math.min(100, Math.round(item.activeScore)));
                        const refText = item.capability.benchmarkRefs[0];
                        return (
                          <div key={item.canonicalKey} className="smx-ranking-entry">
                            <div
                              className={`smx-ranking-row is-installed-grid${globalRank === 1 ? " is-top" : ""}${
                                isEffortsExpanded ? " is-expanded" : ""
                              }`}
                              role="row"
                              data-ranking-model={item.displayModel}
                            >
                              <div className="smx-rank-cell" role="cell">
                                <div className="smx-rank-model-top">
                                  <span
                                    className={`smx-badge smx-mono smx-rank-num${
                                      globalRank === 1 ? " smx-badge-info" : ""
                                    }`}
                                  >
                                    #{globalRank}
                                  </span>
                                  <code
                                    className="smx-mono smx-rank-model-name smx-truncate"
                                    title={item.displayModel}
                                  >
                                    {item.displayModel}
                                  </code>
                                </div>
                                <span
                                  className="smx-muted smx-rank-subline smx-rank-agent-sub smx-truncate"
                                  title={item.agentLabels.join(" · ")}
                                >
                                  {item.agentLabels.join(" · ")}
                                </span>
                              </div>

                              <div className="smx-rank-effort-cell" role="cell">
                                <span className="smx-mobile-label">{pm.rankingColEffort}:</span>
                                {peakEffort ? (
                                  <div className="smx-rank-effort-inline">
                                    <span
                                      className={`smx-effort-pill${peakEffort.isPeak ? " is-peak" : ""}${
                                        !peakEffort.isEnabled ? " is-pruned" : ""
                                      }`}
                                      title={
                                        peakEffort.costUsd !== undefined
                                          ? `${peakEffort.effort} · ${peakEffort.score.toFixed(1)} · $${peakEffort.costUsd.toFixed(2)}`
                                          : `${peakEffort.effort} · ${peakEffort.score.toFixed(1)}`
                                      }
                                    >
                                      {peakEffort.effort} {Math.round(peakEffort.score)}
                                      {peakEffort.costUsd !== undefined
                                        ? ` · $${peakEffort.costUsd.toFixed(1)}`
                                        : ""}
                                    </span>
                                    {extraEffortCount > 0 && (
                                      <button
                                        type="button"
                                        className={`smx-effort-more-btn smx-mono${
                                          isEffortsExpanded ? " is-open" : ""
                                        }`}
                                        data-action="toggle-ranking-efforts"
                                        aria-expanded={isEffortsExpanded}
                                        title={pm.rankingEffortExpandTitle(item.effortEntries.length)}
                                        onClick={() =>
                                          setExpandedRankingKey((prev) =>
                                            prev === item.canonicalKey ? null : item.canonicalKey
                                          )
                                        }
                                      >
                                        {isEffortsExpanded
                                          ? pm.rankingEffortCollapse
                                          : pm.rankingEffortMore(extraEffortCount)}
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <span className="smx-muted smx-mono">—</span>
                                )}
                              </div>

                              <div className="smx-rank-cell smx-mono" role="cell">
                                <div className="smx-rank-score-top">
                                  <span className="smx-mobile-label">{pm.rankingColScore}:</span>
                                  <strong className="smx-rank-score-val">
                                    {item.activeScore.toFixed(1)}
                                  </strong>
                                  <span className="smx-score-bar" aria-hidden="true">
                                    <span
                                      className={`smx-score-bar-fill${globalRank === 1 ? " is-top" : ""}`}
                                      style={{ width: `${scorePct}%` }}
                                    />
                                  </span>
                                </div>
                                <span className="smx-muted smx-rank-subline smx-rank-axes">
                                  {messages.agents.scoreShort.coding} {Math.round(item.capability.scores.coding)} ·{" "}
                                  {messages.agents.scoreShort.review} {Math.round(item.capability.scores.review)} ·{" "}
                                  {messages.agents.scoreShort.research} {Math.round(item.capability.scores.research)} ·{" "}
                                  {messages.agents.scoreShort.testing} {Math.round(item.capability.scores.testing)}
                                </span>
                              </div>

                              <div className="smx-rank-cell" role="cell">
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
                                <span
                                  className="smx-muted smx-mono smx-rank-subline smx-truncate"
                                  title={refText || item.capability.sourceLabel}
                                >
                                  {refText || item.capability.sourceLabel}
                                </span>
                              </div>

                              <div className="smx-rank-empirical smx-mono smx-mobile-inline" role="cell">
                                <span className="smx-mobile-label">{pm.rankingColEmpirical}:</span>
                                {item.sampleRuns > 0 ? (
                                  <span className="smx-badge smx-badge-success smx-mono">
                                    {pm.rankingLocalRuns(
                                      item.sampleRuns,
                                      Math.round((item.successRate ?? 0) * 100)
                                    )}
                                  </span>
                                ) : (
                                  <span className="smx-muted">{pm.rankingNoLocalRuns}</span>
                                )}
                              </div>
                            </div>

                            {isEffortsExpanded && (
                              <div
                                className="smx-ranking-effort-drawer"
                                data-ranking-drawer={item.displayModel}
                              >
                                {item.effortEntries.map((eff) => (
                                  <span
                                    key={eff.effort}
                                    className={`smx-effort-pill${eff.isPeak ? " is-peak" : ""}${
                                      !eff.isEnabled ? " is-pruned" : ""
                                    }`}
                                    title={
                                      eff.costUsd !== undefined ? `$${eff.costUsd.toFixed(2)}` : undefined
                                    }
                                  >
                                    {eff.effort} {Math.round(eff.score)}
                                    {eff.costUsd !== undefined ? ` · $${eff.costUsd.toFixed(1)}` : ""}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {totalInstalledPages > 1 && (
                      <div className="smx-pagination" id="pagination-installed">
                        <span className="smx-muted smx-mono">
                          {pm.paginationRange(
                            installedStartIdx + 1,
                            Math.min(installedStartIdx + RANKING_PAGE_SIZE, installedRankings.length),
                            installedRankings.length
                          )}
                        </span>
                        <div className="smx-pagination-controls">
                          <button
                            type="button"
                            className="smx-page-btn"
                            disabled={safeInstalledPage <= 1}
                            onClick={() => setInstalledPage((p) => Math.max(1, p - 1))}
                          >
                            {pm.paginationPrev}
                          </button>
                          {buildPaginationItems(safeInstalledPage, totalInstalledPages).map(
                            (entry, i) =>
                              entry === "ellipsis" ? (
                                <span key={`ie-${i}`} className="smx-muted" style={{ padding: "0 3px" }}>
                                  …
                                </span>
                              ) : (
                                <button
                                  key={entry}
                                  type="button"
                                  aria-current={entry === safeInstalledPage ? "page" : undefined}
                                  className={`smx-page-btn smx-mono${
                                    entry === safeInstalledPage ? " is-active" : ""
                                  }`}
                                  onClick={() => setInstalledPage(entry)}
                                >
                                  {entry}
                                </button>
                              )
                          )}
                          <button
                            type="button"
                            className="smx-page-btn"
                            disabled={safeInstalledPage >= totalInstalledPages}
                            onClick={() =>
                              setInstalledPage((p) => Math.min(totalInstalledPages, p + 1))
                            }
                          >
                            {pm.paginationNext}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="smx-muted">{pm.rankingNoProbedModels}</div>
                ))}

              {/* View 2: Full Public Leaderboard (All Agents & Models) */}
              {rankingScope === "full" &&
                (displayedFullRows.length > 0 ? (
                  <>
                    <div className="smx-ranking-table" id="smx-full-leaderboard" role="table">
                      <div className="smx-ranking-head is-full-grid" role="row">
                        <span role="columnheader">{pm.rankingColModel}</span>
                        <span role="columnheader">{pm.rankingColBoardScore}</span>
                        <span role="columnheader">{pm.rankingColMetrics}</span>
                        <span role="columnheader" className="smx-col-right">{pm.rankingColStatus}</span>
                      </div>
                      {displayedFullRows.map((row, idx) => {
                        const globalRank = fullStartIdx + idx + 1;
                        let matchedAgents: string[] | undefined;
                        for (const key of buildUiModelMatchKeys(row.model)) {
                          matchedAgents = installedModelToAgents.get(key);
                          if (matchedAgents && matchedAgents.length > 0) break;
                        }
                        const isInstalled = Boolean(matchedAgents && matchedAgents.length > 0);
                        const dur = formatDurationSec(row.wallTimeSec);
                        return (
                          <div
                            key={`${row.rank}-${row.model}-${row.effort ?? ""}-${row.agent ?? ""}-${idx}`}
                            className="smx-ranking-entry"
                          >
                            <div
                              className={`smx-ranking-row is-full-grid${isInstalled ? " is-installed" : ""}`}
                              role="row"
                            >
                              <div className="smx-rank-cell" role="cell">
                                <div className="smx-rank-model-top">
                                  <span
                                    className={`smx-badge smx-mono smx-rank-num${
                                      globalRank === 1 ? " smx-badge-info" : ""
                                    }`}
                                  >
                                    #{globalRank}
                                  </span>
                                  <span
                                    className="smx-rank-model-name smx-truncate"
                                    title={row.displayName}
                                  >
                                    {row.displayName}
                                  </span>
                                  {row.effort && (
                                    <span className="smx-badge smx-mono">{row.effort}</span>
                                  )}
                                </div>
                                <span
                                  className="smx-muted smx-rank-subline smx-rank-agent-sub smx-truncate"
                                  title={row.agent || ""}
                                >
                                  {row.agent || "—"}
                                </span>
                              </div>

                              <div className="smx-rank-cell smx-mono" role="cell">
                                <div className="smx-mobile-inline">
                                  <span className="smx-mobile-label">{pm.rankingColBoardScore}:</span>
                                  <strong className="smx-rank-score-val">
                                    {row.headlineScore}
                                    {row.headlineUnit === "%" ? "%" : ` ${row.headlineUnit}`}
                                  </strong>
                                </div>
                              </div>

                              <div className="smx-rank-cell smx-mono" role="cell">
                                <span className="smx-rank-axes" style={{ fontSize: "11px" }}>
                                  {messages.agents.scoreShort.coding} {Math.round(row.scores.coding)} ·{" "}
                                  {messages.agents.scoreShort.research} {Math.round(row.scores.research)} ·{" "}
                                  {messages.agents.scoreShort.testing} {Math.round(row.scores.testing)}
                                </span>
                                <span className="smx-muted smx-rank-subline smx-truncate">
                                  {[dur, row.costUsd !== undefined ? `$${row.costUsd.toFixed(2)}` : undefined]
                                    .filter(Boolean)
                                    .join(" · ") || "—"}
                                </span>
                              </div>

                              <div className="smx-rank-empirical smx-mobile-inline" role="cell">
                                <span className="smx-mobile-label">{pm.rankingColStatus}:</span>
                                {isInstalled ? (
                                  <span
                                    className="smx-badge smx-badge-success smx-truncate"
                                    title={matchedAgents!.join(" · ")}
                                  >
                                    {pm.rankingInstalledBadge(
                                      matchedAgents!.length > 2
                                        ? `${matchedAgents![0]} +${matchedAgents!.length - 1}`
                                        : matchedAgents!.join(" / ")
                                    )}
                                  </span>
                                ) : (
                                  <span className="smx-badge">{pm.rankingNotInstalledBadge}</span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {totalFullPages > 1 && (
                      <div className="smx-pagination" id="pagination-full">
                        <span className="smx-muted smx-mono">
                          {pm.paginationRange(
                            fullStartIdx + 1,
                            Math.min(fullStartIdx + RANKING_PAGE_SIZE, fullLeaderboardRows.length),
                            fullLeaderboardRows.length
                          )}
                        </span>
                        <div className="smx-pagination-controls">
                          <button
                            type="button"
                            className="smx-page-btn"
                            disabled={safeFullPage <= 1}
                            onClick={() => setFullPage((p) => Math.max(1, p - 1))}
                          >
                            {pm.paginationPrev}
                          </button>
                          {buildPaginationItems(safeFullPage, totalFullPages).map((entry, i) =>
                            entry === "ellipsis" ? (
                              <span key={`fe-${i}`} className="smx-muted" style={{ padding: "0 3px" }}>
                                …
                              </span>
                            ) : (
                              <button
                                key={entry}
                                type="button"
                                aria-current={entry === safeFullPage ? "page" : undefined}
                                className={`smx-page-btn smx-mono${
                                  entry === safeFullPage ? " is-active" : ""
                                }`}
                                onClick={() => setFullPage(entry)}
                              >
                                {entry}
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            className="smx-page-btn"
                            disabled={safeFullPage >= totalFullPages}
                            onClick={() => setFullPage((p) => Math.min(totalFullPages, p + 1))}
                          >
                            {pm.paginationNext}
                          </button>
                        </div>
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
                      {syncingBench ? pm.rankingSyncing : pm.rankingSyncNow}
                    </button>
                  </div>
                ))}
            </div>
          </div>
        )}

        {routing.mode === "rules" && (
          <div id="panel-routing-rules" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div className="smx-obs-box" id="unmatched-policy-section">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "12px" }}>{pm.unmatchedTitle}</strong>
                {routing.unmatchedPolicy === "smart" && (
                  <span className="smx-badge">
                    {pm.unmatchedSmartSummary(
                      pm.autoStrategies[routing.strategy].label,
                      smartFallbackSourceLabel
                    )}
                  </span>
                )}
              </div>
              <div className="smx-grid-3">
                {UNMATCHED_POLICIES_ORDER.map((pol) => (
                  <button
                    key={pol}
                    type="button"
                    id={`unmatched-policy-${pol}`}
                    className={`smx-mode-card${routing.unmatchedPolicy === pol ? " is-selected" : ""}`}
                    onClick={() => void updateUnmatchedPolicy(pol)}
                  >
                    <strong style={{ fontSize: "12px" }}>{pm.unmatchedPolicies[pol].label}</strong>
                    <span className="smx-muted">{pm.unmatchedPolicies[pol].desc}</span>
                  </button>
                ))}
              </div>

              {routing.unmatchedPolicy === "default" && (
                <div
                  id="defaults-fallback-editor"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    paddingTop: "6px",
                    borderTop: "1px solid var(--smx-border-subtle)"
                  }}
                >
                  <span className="smx-muted" style={{ fontSize: "11.5px" }}>
                    {pm.unmatchedDefaultTitle}
                  </span>
                  <div className="smx-grid-3">
                    <label className="smx-label">
                      {pm.backendPrefix}
                      <select
                        id="select-default-backend"
                        className="smx-select"
                        value={config.defaults.backend}
                        onChange={(e) => {
                          const nextBackend = e.target.value;
                          const nextChoices = getModelChoices(nextBackend, "", backends).filter(
                            (m) => m.slug.length > 0
                          );
                          const first = nextChoices[0];
                          void updateDefaultsTarget({
                            backend: nextBackend,
                            ...(first
                              ? {
                                  model: first.slug,
                                  reasoningEffort: first.efforts[0] ?? "medium"
                                }
                              : {})
                          });
                        }}
                      >
                        {Array.from(new Set([config.defaults.backend, ...readyBackendIds])).map((bid) => (
                          <option key={bid} value={bid}>
                            {formatAgentLabel(bid)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="smx-label">
                      {pm.modelLabel}
                      <select
                        id="select-default-model"
                        className="smx-select smx-mono"
                        value={config.defaults.model}
                        onChange={(e) => {
                          const nextSlug = e.target.value;
                          const nextModel = defaultModels.find((m) => m.slug === nextSlug);
                          const nextEffort =
                            nextModel && !nextModel.efforts.includes(config.defaults.reasoningEffort)
                              ? (nextModel.efforts[0] ?? config.defaults.reasoningEffort)
                              : config.defaults.reasoningEffort;
                          void updateDefaultsTarget({
                            model: nextSlug,
                            reasoningEffort: nextEffort
                          });
                        }}
                      >
                        {defaultModels.map((m) => (
                          <option key={m.slug} value={m.slug}>
                            {m.slug}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="smx-label">
                      {pm.effortLabel}
                      <select
                        id="select-default-effort"
                        className="smx-select smx-mono"
                        value={config.defaults.reasoningEffort}
                        onChange={(e) =>
                          void updateDefaultsTarget({ reasoningEffort: e.target.value })
                        }
                      >
                        {defaultEfforts.map((eff) => (
                          <option key={eff} value={eff}>
                            {eff}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="smx-label">{pm.profilesTitle(config.profiles.length)}</div>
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

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <span className="smx-muted">{pm.backendPrefix}</span>
                    <select
                      className="smx-select"
                      style={{ width: "auto", padding: "3px 8px", fontSize: "11.5px" }}
                      value={profile.backend}
                      onChange={(e) => {
                        const nextBackend = e.target.value;
                        const nextChoices = getModelChoices(nextBackend, "", backends).filter(
                          (m) => m.slug.length > 0
                        );
                        const firstModel = nextChoices[0];
                        void updateProfile(profile.id, {
                          backend: nextBackend,
                          ...(firstModel
                            ? {
                                model: firstModel.slug,
                                reasoningEffort: firstModel.efforts[0] ?? "medium"
                              }
                            : {})
                        });
                      }}
                    >
                      {Array.from(new Set([profile.backend, ...readyBackendIds])).map((bid) => (
                        <option key={bid} value={bid}>
                          {formatAgentLabel(bid)}
                        </option>
                      ))}
                    </select>
                  </label>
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
          </div>
        )}
      </section>

      {editingProfile && (
        <div className="smx-modal-backdrop" role="dialog" aria-modal="true">
          <div className="smx-modal">
            <h3 className="smx-section-title">
              {isNewProfile ? pm.modalCreateTitle : pm.modalEditTitle(editingProfile.name)}
            </h3>
            {profileChanged && <div role="alert" className="smx-banner smx-banner-error">{messages.app.draftConflict}</div>}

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

            <label className="smx-label">
              {pm.backendPrefix}
              <select
                id="modal-profile-backend"
                className="smx-select"
                value={editingProfile.backend}
                onChange={(e) => {
                  const nextBackend = e.target.value;
                  const nextChoices = getModelChoices(nextBackend, "", backends).filter(
                    (m) => m.slug.length > 0
                  );
                  const first = nextChoices[0];
                  setEditingProfile({
                    ...editingProfile,
                    backend: nextBackend,
                    ...(first
                      ? {
                          model: first.slug,
                          reasoningEffort: first.efforts[0] ?? "medium"
                        }
                      : {})
                  });
                }}
              >
                {Array.from(new Set([editingProfile.backend, ...readyBackendIds])).map((bid) => (
                  <option key={bid} value={bid}>
                    {formatAgentLabel(bid)}
                  </option>
                ))}
              </select>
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
                disabled={!editingProfile.name.trim() || saving || profileChanged}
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
