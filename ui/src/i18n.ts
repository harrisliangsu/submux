import type {
  CandidateEligibilityStatus,
  EffortPruneReason
} from "../../src/shared/candidate-pool.js";
import type {
  AutoRoutingStrategy,
  CapabilitySource,
  DecisionHttpFormat,
  DecisionProviderMode,
  FeedbackTag,
  HostRole,
  LockIsolationMode,
  PermissionLevel,
  PlanArchetype,
  PlanRevisionTrigger,
  PlanStepStatus,
  ReplayMetricBucket,
  RoutingDecisionSource,
  RoutingMode,
  RunStatus,
  ScopeEnforcementLevel,
  TaskComplexity,
  TaskScenario,
  TriggerMode,
  UiLocale,
  UnmatchedPolicy,
  WaitReasonCode
} from "../../src/shared/types.js";

export type ResolvedLocale = "zh-CN" | "en";

function replayFitPercent(metrics: ReplayMetricBucket): number {
  const fit = metrics.effortPermissionMatchRate ?? metrics.scenarioMatchRate;
  return Number((fit * 100).toFixed(2));
}

function isZhTag(tag: string | undefined): boolean {
  return typeof tag === "string" && tag.trim().toLowerCase().startsWith("zh");
}

function detectBrowserLocale(): ResolvedLocale {
  const nav = (globalThis as { navigator?: { language?: string; languages?: readonly string[] } })
    .navigator;
  if (!nav) return "zh-CN";
  if (isZhTag(nav.language)) return "zh-CN";
  if (Array.isArray(nav.languages) && nav.languages.some((lang) => isZhTag(lang))) {
    return "zh-CN";
  }
  return "en";
}

export function resolveUiLocale(configured?: UiLocale, hostLocale?: string): ResolvedLocale {
  if (configured === "zh-CN") return "zh-CN";
  if (configured === "en") return "en";
  if (configured === "auto") {
    if (hostLocale && hostLocale.trim()) {
      return isZhTag(hostLocale) ? "zh-CN" : "en";
    }
    return detectBrowserLocale();
  }
  if (hostLocale && hostLocale.trim()) {
    return isZhTag(hostLocale) ? "zh-CN" : "en";
  }
  return detectBrowserLocale();
}

function timestamp(locale: ResolvedLocale) {
  const format = new Intl.DateTimeFormat(locale, { month:"short", day:"numeric", hour:"2-digit", minute:"2-digit", second:"2-digit" });
  return (iso: string) => Number.isFinite(Date.parse(iso)) ? format.format(new Date(iso)) : "—";
}

const performanceZh = {
  date: timestamp("zh-CN"),
  title: "性能", overview: "运行耗时", latest: "最近", runs: "次运行", duration: "接收到完成",
  admissionMs: "入队前", decisionMs: "路由决策", queuedMs: "排队", runningMs: "执行", totalMs: "入队到完成",
  probeMs: "后端探测", routingMs: "路由",
  processStartMs: "进程注册", firstEventMs: "首个事件", samples: "样本", phases: "各阶段分布", selected: "单次时间线",
  milestones: "进程注册和首个事件从执行开始计时。路由决策包含在入队前，缺失值不参与分位数。",
  completed: "完成率", empty: "还没有结束的运行。首个结果返回后，时间线将显示在这里。",
  local: "本地历史", indexed: "已入库事件", pending: "待落盘", errors: "写入异常", failure: "历史读取失败",
  ready: "已同步", unavailable: "索引暂不可用，保留本地记录", syncing: "正在同步", fresh: "暂无记录",
  evolution: "自进化", interval: "复盘周期", minimum: "最少匹配批次", last: "上次复盘", batches: "批次", changes: "建议调整",
  planFeedback: "自动采集计划验收", planHelp: "复用主 Agent 对已完成步骤的验收或退回。关闭后停止采集和使用这些记录，保留手动评价。",
  verdictTitle: "主 Agent 验收", accepted: "已验收", failedReview: "未通过", revoked: "已撤回", unverified: "未确认",
  verdictHelp: "按当前区间内已完成的执行统计。未确认包括没有验收记录的任务。用户评分单独保留。",
  crossTask: "同项目跨任务建议", comparisons: "可比任务", transfers: "跨任务建议", withdrawn: "跨任务撤回", next: "下次检查",
  crossTaskHelp: "按路由档位权衡同项目实测耗时和 Token。失败或负反馈会撤回建议，主 Agent 决定是否采纳。",
  comparisonTitle: "单人执行与双人分组对照", comparisonNote: "显示当前建议的历史变化。负数表示减少，Token 包含缓存。正向反馈不代表最终验收。",
  positive: "正向反馈", unknown: "暂无评价", tradeoffs: "指标冲突或收益不足", qualityHolds: "缺少质量反馈",
  durationLabel: (n: number) => n % 86400 === 0 ? n / 86400 + " 天" : n % 3600 === 0 ? n / 3600 + " 小时" :
    n % 60 === 0 ? n / 60 + " 分钟" : n + " 秒",
  about: "定期复盘本机记录。重复分工经常排队或消耗大量输入时，可建议合并。关闭后立即恢复原建议。",
  live: "进行中", select: "选择一次运行", history: "已结束的运行，按完成时间排列。选择柱形查看详情。",
  legacy: "缺少入队前计时，仅显示入队后的耗时", batch: "可见批次跨度", inputs: "输入", cached: "缓存", outputs: "输出",
  wait: "等待复盘", count: "次", tools: "工具调用", stage: "阶段", details: "每列代表一次运行，左侧最早", older: "上一条", newer: "下一条",
  followups: "后续观察", reverted: "资源未改善撤回", queueHeavy: "排队过长", inputHeavy: "输入占比高", incomplete: "未完成"
};

export interface UiMessages {
  performance: typeof performanceZh;
  app: {
    modeMcpApp: string;
    modeLocalhost: string;
    globalSwitchTitle: string;
    enabled: string;
    paused: string;
    openWebButton: string;
    openWebTitle: string;
    noticeWebOpened: string;
    noticeWebFallback: string;
    switchLangLabel: string;
    switchLangTitle: string;
    tabQueue: string;
    tabProfiles: string;
    tabAgents: string;
    tabSettings: string;
    tabsAriaLabel: string;
    dismiss: string;
    connecting: string;
    catalogFailed: string;
    snapshotFailedBeforeCode: string;
    snapshotFailedAfterCode: string;
    retry: string;
    noticeSaved: string;
    draftConflict: string;
    configConflict: string;
    partialConfig: string;
    noticeProbeUpdated: string;
    noticeStopped: (runId: string) => string;
    noticeCleared: (count: number) => string;
    noticeFeedbackSaved: string;
    noticeTelemetryReset: (count: number) => string;
    noticeBenchmarksSynced: (count: number, source: string) => string;
    transportDisconnected: string;
    authTitle: string;
    authDescPart1: string;
    authDescPart2: string;
    authDescPart3: string;
    authTokenLabel: string;
    authTokenPlaceholder: string;
    authConnectButton: string;
  };
  permissions: Record<PermissionLevel, string>;
  queue: {
    summaryAriaLabel: string;
    poolTitle: string;
    poolStats: (
      running: number,
      maxConcurrent: number,
      queued: number,
      serializeWrites: boolean,
      activeLockCount: number,
      activePlanCount?: number
    ) => string;
    refresh: string;
    clearing: string;
    clearFinished: (count: number) => string;
    clearFinishedTitle: string;
    filtersAriaLabel: string;
    filterAll: (count: number) => string;
    filterActive: (count: number) => string;
    filterCompleted: (count: number) => string;
    filterIssues: (count: number) => string;
    searchPlaceholder: string;
    emptySearch: string;
    emptyBeforeCode: string;
    emptyAfterCode: string;
    statusLabel: (status: RunStatus, queuePosition?: number) => string;
    turnLabel: (turnIndex: number) => string;
    stop: string;
    stopping: string;
    inspect: string;
    hideDetail: string;
    runIdLabel: string;
    sessionIdLabel: string;
    threadLabel: string;
    tokensLabel: string;
    resultHeading: string;
    errorHeading: (code?: string) => string;
    diffHeading: string;
    eventsHeading: (count: number) => string;
    loading: string;
    reloadLogs: string;
    fetchingEvents: string;
    noEvents: string;
    chatDelegatedByHost: string;
    chatSubagentRole: string;
    chatReadOnlyHint: string;
    chatStepsSummary: (thoughts: number, tools: number, files: number) => string;
    chatQueuedWaiting: string;
    chatStreamingReply: string;
    showRawEvents: (count: number) => string;
    hideRawEvents: string;
    kpiRuns: (count: number) => string;
    kpiSuccessRate: (pct: number) => string;
    kpiMedianDuration: (label: string) => string;
    kpiCacheHit: (pct: number) => string;
    kpiFeedback: (pos: number, neg: number) => string;
    decisionHeading: string;
    decisionSources: Record<RoutingDecisionSource, string>;
    smartScenarioBadge: (scenario: string) => string;
    complexityLabels: Record<TaskComplexity, string>;
    complexityShort: Record<TaskComplexity, string>;
    decisionConfidence: (pct: number) => string;
    decisionLatency: (ms: number) => string;
    decisionOverrideBadge: string;
    decisionPermissionClamped: (from: string, to: string) => string;
    decisionFallbackLabel: string;
    decisionCandidatesLabel: string;
    metricsHeading: string;
    metricQueueWait: (label: string) => string;
    metricFirstEvent: (label: string) => string;
    metricRunDuration: (label: string) => string;
    metricTools: (count: number) => string;
    metricThinking: (count: number) => string;
    metricFiles: (count: number) => string;
    metricCacheHit: (pct: number) => string;
    feedbackHeading: string;
    feedbackRecorded: string;
    feedbackOptions: Array<{
      id: string;
      label: string;
      rating: "positive" | "negative";
      tags: FeedbackTag[];
    }>;
    feedbackTagLabels: Record<FeedbackTag, string>;
    planArchetypeLabels: Record<PlanArchetype, string>;
    planStepStatusLabels: Record<PlanStepStatus, string>;
    planRevisionTriggers: Record<PlanRevisionTrigger, string>;
    planProgressLabel: (completed: number, accepted: number, total: number) => string;
    planWaveLabel: (wave: number, stage?: string) => string;
    planRollingTail: (nextWave: number) => string;
    planHostDirectBadge: string;
    planSubmuxDelegatedBadge: string;
    planDependsOn: (steps: string) => string;
    planRevBadge: (rev: number, trigger: string) => string;
    planRevSummaryToggle: (rev: number, trigger: string, summary: string) => string;
    planObsoleteToggle: (count: number) => string;
    planCancelledObsoleteRuns: (count: number) => string;
    planAttemptLabel: (attempt: number) => string;
    planUnassignedRunsHeading: (count: number) => string;
    batchCardTitle: (batchId: string, done: number, total: number) => string;
    scopeHeading: string;
    lockModeLabels: Record<LockIsolationMode, string>;
    enforcementLabels: Record<ScopeEnforcementLevel, string>;
    writePathsLabel: string;
    targetPathsLabel: string;
    scopeAuditClean: (modifiedCount: number) => string;
    scopeAuditUnverified: string;
    scopeAuditViolation: (paths: string) => string;
    scopeAuditBadgeShort: string;
    scopeAuditConcurrentHint: string;
    repoFactsFilesLines: (files: number, lines: number) => string;
    repoFactsDiff: (source: string, ins: number, del: number, filtered: number) => string;
    repoFactsSensitive: (pathStr: string) => string;
    repoFactsCrossVendor: (from: string) => string;
    repoFactsCompositeUnsplit: string;
    waitHeading: string;
    waitShortLabels: Record<WaitReasonCode, string>;
    waitDetailText: (params: {
      code: WaitReasonCode;
      backendName?: string;
      limit?: number;
      conflictScope?: string;
    }) => string;
    waitBlockersLabel: string;
  };
  profiles: {
    dispatchTitle: string;
    triggerTitle: string;
    routingModeTitle: string;
    routingModes: Record<RoutingMode, { label: string; desc: string }>;
    unmatchedTitle: string;
    unmatchedPolicies: Record<UnmatchedPolicy, { label: string; desc: string }>;
    unmatchedDefaultTitle: string;
    unmatchedSmartSummary: (strategy: string, source: string) => string;
    unmatchedSmartConfigureBtn: string;
    saving: string;
    triggerModes: Record<TriggerMode, { label: string; desc: string }>;
    profilesTitle: (count: number) => string;
    newProfile: string;
    builtinBadge: string;
    toggleProfileTitle: string;
    modelLabel: string;
    effortLabel: string;
    permissionLabel: string;
    backendPrefix: string;
    edit: string;
    delete: string;
    modalCreateTitle: string;
    modalEditTitle: (name: string) => string;
    modalNameLabel: string;
    modalNamePlaceholder: string;
    modalWhenLabel: string;
    modalWhenPlaceholder: string;
    modalPermissionLabel: string;
    cancel: string;
    saveProfile: string;
    autoTitle: string;
    autoStrategyLabel: string;
    autoStrategies: Record<AutoRoutingStrategy, { label: string; title: string }>;
    tierQuantWeights: (capPct: number, fitPct: number, spdPct: number, costPct: number) => string;
    tierQuantBudget: (budgetUsd?: number) => string;
    tierQuantFloor: (floors: { low: number; medium: number; high: number; extreme: number }) => string;
    poolTitle: string;
    poolTopNOptions: Array<{ value: number; label: string }>;
    poolPruneEffortsLabel: string;
    poolPruneEffortsTitle: string;
    poolSummaryBadge: (
      activeAgents: number,
      totalAgents: number,
      activeModels: number,
      activeCombos: number,
      totalCombos: number
    ) => string;
    poolResetButton: string;
    poolResetCustomCount: (count: number) => string;
    autoHostRoleLabel: string;
    autoHostRoles: Record<HostRole, { label: string; desc: string }>;
    autoEmpiricalTitle: string;
    autoEmpiricalBadgeOff: string;
    autoEmpiricalBadgeActive: (pairs: number) => string;
    autoEmpiricalBadgeWarmup: (min: number) => string;
    autoProviderLabel: string;
    autoProviderModes: Record<DecisionProviderMode, string>;
    autoEndpointLabel: string;
    autoEndpointPlaceholder: string;
    autoHttpFormatLabel: string;
    autoHttpFormats: Record<DecisionHttpFormat, string>;
    autoTokenEnvLabel: string;
    autoTokenEnvPlaceholder: string;
    autoCommandLabel: string;
    autoCommandPlaceholder: string;
    autoArgsLabel: string;
    autoArgsPlaceholder: string;
    autoTimeoutLabel: string;
    autoSaveProvider: string;
    autoSavingProvider: string;
    autoSavedProvider: string;
    autoCancelDraft: string;
    autoProviderStatusActive: string;
    autoProviderStatusJustSaved: string;
    autoProviderStatusPending: string;
    autoSkillSearchPlaceholder: string;
    autoSkillRefresh: string;
    autoSkillEmpty: string;
    autoSkillRecommendedBadge: string;
    autoSkillHostDelegatedBadge: string;
    autoSkillActiveBadge: string;
    autoSkillPendingBadge: string;
    autoSkillHostNote: string;
    autoSkillUseCustom: (name: string) => string;
    autoSkillSelectedSummary: (name: string) => string;
    previewTitle: string;
    previewPlaceholder: string;
    previewRunButton: string;
    previewRunningButton: string;
    previewTagLabel: string;
    previewAssignLabel: string;
    previewSignalsLabel: string;
    rankingTitle: string;
    rankingSyncNow: string;
    rankingSyncing: string;
    rankingCustomUrlOption: string;
    rankingCustomUrlPlaceholder: string;
    rankingScopeInstalled: (count: number) => string;
    rankingScopeFull: (count: number) => string;
    rankingPoolFilterOnly: (count: number) => string;
    rankingPoolFilterAll: (count: number) => string;
    rankingAllAgentsOption: string;
    rankingSortOverall: string;
    rankingSyncedChip: (source: string, count: number, dateStr: string) => string;
    rankingUnsyncedChip: string;
    rankingColModel: string;
    rankingColEffort: string;
    rankingColScore: string;
    rankingColSource: string;
    rankingColEmpirical: string;
    rankingColBoardScore: string;
    rankingColMetrics: string;
    rankingColStatus: string;
    rankingEffortMore: (extraCount: number) => string;
    rankingEffortCollapse: string;
    rankingEffortExpandTitle: (totalCount: number) => string;
    rankingInstalledBadge: (agent: string) => string;
    rankingNotInstalledBadge: string;
    rankingCredibility: Record<CapabilitySource, string>;
    rankingCredibilityTitle: Record<CapabilitySource, string>;
    rankingNoProbedModels: string;
    rankingNoLeaderboard: string;
    rankingNoLocalRuns: string;
    rankingLocalRuns: (runs: number, successPct: number) => string;
    paginationRange: (start: number, end: number, total: number) => string;
    paginationPrev: string;
    paginationNext: string;
    replayButton: string;
    replayButtonTitle: string;
    replayingButton: string;
    replayHeading: (cases: number) => string;
    replayCasesToggle: (cases: number) => string;
    replayBeforeLabel: string;
    replayAfterLabel: string;
    replayMatchRate: (before: ReplayMetricBucket, after: ReplayMetricBucket) => string;
    replayClassification: string;
    replayScenario: string;
    replayComplexity: string;
    replayJoint: string;
    replayExpected: string;
    replayPredicted: string;
    replayFits: string;
    replayMisses: string;
    replayUnavailable: (before: number, after: number) => string;
    replayError: (code: string) => string;
    replayOverthinkRate: (beforePct: number, afterPct: number) => string;
    replayUnderProvisionRate: (beforePct: number, afterPct: number) => string;
    replayRelLatency: (beforeX: string, afterX: string) => string;
    replayRelCost: (beforeX: string, afterX: string) => string;
    replayInvalidRate: (pct: number) => string;
    replayHistorical: (negRerouted: number, negTotal: number, posKept: number, posTotal: number) => string;
    replayHistoricalSkipped: (count: number) => string;
  };
  agents: {
    title: string;
    loading: string;
    checking: (count: number, name: string) => string;
    probing: string;
    refreshProbe: string;
    refreshDue: string;
    rechecking: string;
    checked: string;
    freshness: string;
    refreshHelp: string;
    refreshNotice: (n: number) => string;
    refreshOne: (name: string) => string;
    refreshLabel: string;
    available: string;
    unavailable: string;
    unauthenticated: string;
    notInstalled: string;
    errorStatus: string;
    readyCountBadge: (ready: number, total: number) => string;
    loginHintPrefix: string;
    notProbed: string;
    modelCountSummary: (count: number) => string;
    boundProfilesSummary: (count: number) => string;
    showModels: (count: number) => string;
    hideModels: string;
    modelColHeader: string;
    capabilityColHeader: string;
    perfColHeader: string;
    capabilitySources: Record<CapabilitySource, string>;
    scenarioLabels: Record<TaskScenario, string>;
    scoreShort: { coding: string; review: string; research: string; testing: string; speed: string };
    agentAutoToggleLabel: string;
    agentAutoToggleTitle: string;
    agentPoolCountBadge: (active: number, total: number) => string;
    agentAutoOffBadge: string;
    modelAutoSwitchTitle: (agentEnabled: boolean, modelEnabled: boolean) => string;
    modelPoolStatuses: Record<CandidateEligibilityStatus, string>;
    effortPruneReasons: Record<EffortPruneReason, string>;
    effortToggleHint: (enabled: boolean, reasonLabel?: string) => string;
    autoExcludedBadge: string;
    tuneButton: string;
    tuneModalTitle: (model: string) => string;
    tuneAllowAuto: string;
    tuneScenariosLabel: string;
    tuneScoresLabel: string;
    tuneResetDefault: string;
    tuneSave: string;
    resetPoolButton: string;
    resetPoolCustomBadge: (count: number) => string;
    resetModelInline: string;
    perfRunsSummary: (runs: number, successPct: number) => string;
    perfCacheLabel: (pct: number) => string;
    noModelsCatalog: string;
  };
  settings: {
    schedulingTitle: string;
    poolSettingsTitle: string;
    poolTopNTitle: string;
    poolTopNDesc: string;
    poolPruneTitle: string;
    poolPruneDesc: string;
    poolResetTitle: string;
    poolResetDesc: (customCount: number) => string;
    poolResetButton: string;
    poolAtDefaultBadge: string;
    preferencesTitle: string;
    saving: string;
    languageTitle: string;
    languageOptions: Record<UiLocale, string>;
    maxConcurrentTitle: string;
    serializeWritesTitle: string;
    serializeWritesDesc: string;
    permissionCeilingTitle: string;
    permissionCeilingDesc: string;
    callerOverrideTitle: string;
    supervisionTitle: string;
    steeringTitle: string;
    steeringDesc: string;
    steeringModes: { off: string; on_request: string; always: string };
    allowInterruptTitle: string;
    allowInterruptDesc: string;
    intervalTitle: string;
    intervalDesc: string;
    manual: string;
    seconds: (value: number) => string;
    excerptTitle: string;
    excerptDesc: string;
    checkSourceTitle: string;
    checkSourceDesc: string;
    nativeTitle: string;
    resumeTitle: string;
    idleExitTitle: string;
    idleExitOptions: Array<{ label: string; ms: number }>;
    idleExitCustom: (seconds: number) => string;
    telemetryTitle: string;
    telemetryDescBeforeCode: string;
    telemetryDescAfterCode: (runs: number) => string;
    resetTelemetry: string;
    resettingTelemetry: string;
    hostsTitle: string;
    hostSelectLabel: string;
    hostCliCommandLabel: string;
    hostConfigLabel: (configPath: string) => string;
    copyButton: string;
    copiedButton: string;
    webUiCardTitle: string;
    webUiAlreadyInBrowser: string;
    webUiOpenButton: string;
    hostItems: Array<{
      id: string;
      host: string;
      modeTag: string;
      configPath: string;
      cmd?: string;
      snippet?: string;
    }>;
  };
}

const ZH_CN: UiMessages = {
  performance: performanceZh,
  app: {
    modeMcpApp: "MCP App",
    modeLocalhost: "本地控制台",
    globalSwitchTitle: "全局启用或暂停 submux",
    enabled: "已启用",
    paused: "已暂停",
    openWebButton: "Web 版 ↗",
    openWebTitle: "在独立浏览器打开本地控制台",
    noticeWebOpened: "已在浏览器打开 Web 控制台",
    noticeWebFallback: "请在终端运行 submux ui 打开 Web 控制台",
    switchLangLabel: "EN",
    switchLangTitle: "Switch to English",
    tabQueue: "任务队列",
    tabProfiles: "路由策略",
    tabAgents: "Agents",
    tabSettings: "设置",
    tabsAriaLabel: "Submux 视图切换",
    dismiss: "关闭",
    connecting: "正在连接 submux 守护进程...",
    catalogFailed: "Agent 列表更新失败。可在 Agents 页重新检测。",
    snapshotFailedBeforeCode: "无法加载守护进程快照，请确认 ",
    snapshotFailedAfterCode: " 正在运行。",
    retry: "重试",
    noticeSaved: "配置已保存",
    draftConflict: "其他窗口已更改此项。请复制要保留的内容，关闭并重新打开编辑框。",
    configConflict: "其他窗口已更改配置。本次未保存，请核对最新设置后重试。",
    partialConfig: "这里只显示了部分配置，请在本地 Web 控制台保存更改。",
    noticeProbeUpdated: "后端探测已更新",
    noticeStopped: (runId) => `已停止 ${runId}`,
    noticeCleared: (count) => `已清理 ${count} 条已完成记录`,
    noticeFeedbackSaved: "反馈已记录",
    noticeTelemetryReset: (count) => `已清空 ${count} 条埋点记录`,
    noticeBenchmarksSynced: (count, source) => `已同步 ${count} 条榜单数据（${source}）`,
    transportDisconnected: "传输连接尚未建立。",
    authTitle: "Submux 本地控制台",
    authDescPart1: "通过 ",
    authDescPart2: " 打开可自动鉴权，或从 ",
    authDescPart3: " 粘贴 Bearer Token。",
    authTokenLabel: "守护进程 Bearer Token",
    authTokenPlaceholder: "64 位十六进制 Token",
    authConnectButton: "连接本地守护进程"
  },
  permissions: {
    "read-only": "只读",
    "workspace-write": "工作区写入",
    "workspace-exec": "工作区执行",
    "full-access": "完全访问"
  },
  queue: {
    summaryAriaLabel: "并发池概览",
    poolTitle: "并发池",
    poolStats: (running, maxConcurrent, queued, serializeWrites, activeLockCount, activePlanCount) =>
      `运行中 ${running} / ${maxConcurrent} · 排队 ${queued} · ${
        serializeWrites ? `写锁 ${activeLockCount}` : "并行写"
      }${activePlanCount && activePlanCount > 0 ? ` · 活跃计划 ${activePlanCount}` : ""}`,
    refresh: "刷新",
    clearing: "清理中...",
    clearFinished: (count) => `清空已完成 (${count})`,
    clearFinishedTitle: "仅清理终态记录，保留排队中与运行中的会话",
    filtersAriaLabel: "按状态筛选任务",
    filterAll: (count) => `全部 (${count})`,
    filterActive: (count) => `进行中 (${count})`,
    filterCompleted: (count) => `已完成 (${count})`,
    filterIssues: (count) => `已停止 / 异常 (${count})`,
    emptyBeforeCode: "暂无任务，通过 ",
    emptyAfterCode: " 派发后可在此查看进度、对话记录与变更。",
    searchPlaceholder: "搜索任务、模型或目录…",
    emptySearch: "没有匹配的任务记录。",
    statusLabel: (status, queuePosition) => {
      switch (status) {
        case "running":
          return "运行中";
        case "queued":
          return queuePosition ? `排队 #${queuePosition}` : "排队中";
        case "completed":
          return "已完成";
        case "failed":
          return "失败";
        case "cancelled":
          return "已取消";
        case "timed_out":
          return "超时";
        case "stale":
          return "已失效";
      }
    },
    turnLabel: (turnIndex) => `第 ${turnIndex} 轮`,
    stop: "停止",
    stopping: "停止中...",
    inspect: "详情",
    hideDetail: "收起",
    runIdLabel: "任务",
    sessionIdLabel: "会话",
    threadLabel: "线程",
    tokensLabel: "Token",
    resultHeading: "执行结果",
    errorHeading: (code) => `错误信息 (${code ?? "ERROR"})`,
    diffHeading: "文件变更摘要",
    eventsHeading: (count) => `流式事件 (${count})`,
    loading: "加载中...",
    reloadLogs: "刷新日志",
    fetchingEvents: "正在拉取事件流...",
    noEvents: "暂无事件记录。",
    chatDelegatedByHost: "宿主委派",
    chatSubagentRole: "子 Agent 回复",
    chatReadOnlyHint: "只读对话记录",
    chatStepsSummary: (thoughts, tools, files) => {
      const parts: string[] = [];
      if (thoughts > 0) parts.push(`思考 ${thoughts}`);
      if (tools > 0) parts.push(`工具调用 ${tools}`);
      if (files > 0) parts.push(`改文件 ${files}`);
      return `执行步骤（${parts.join(" · ")}）`;
    },
    chatQueuedWaiting: "任务排队中，等待槽位分配...",
    chatStreamingReply: "子智能体正在执行中...",
    showRawEvents: (count) => `原始事件与调试 ID (${count})`,
    hideRawEvents: "收起原始事件",
    kpiRuns: (count) => `累计 ${count} 次`,
    kpiSuccessRate: (pct) => `成功率 ${pct}%`,
    kpiMedianDuration: (label) => `中位执行 ${label}`,
    kpiCacheHit: (pct) => `缓存命中 ${pct}%`,
    kpiFeedback: (pos, neg) => `反馈 +${pos} / -${neg}`,
    decisionHeading: "路由决策",
    decisionSources: {
      explicit: "默认回退",
      profile: "路由表",
      session_inherit: "会话续接",
      auto_rules: "智能路由 · 规则",
      auto_decision: "智能路由 · 分类器",
      fallback: "安全兜底"
    },
    smartScenarioBadge: (scenario) => `智能路由 · ${scenario}`,
    complexityLabels: {
      low: "低复杂度",
      medium: "中等复杂度",
      high: "高复杂度",
      extreme: "极高复杂度"
    },
    complexityShort: {
      low: "低",
      medium: "中",
      high: "高",
      extreme: "极高"
    },
    decisionConfidence: (pct) => `置信度 ${pct}%`,
    decisionLatency: (ms) => `${ms}ms`,
    decisionOverrideBadge: "调用方覆盖",
    decisionPermissionClamped: (from, to) => `权限收紧 ${from} → ${to}`,
    decisionFallbackLabel: "兜底",
    decisionCandidatesLabel: "候选",
    metricsHeading: "耗时与活动",
    metricQueueWait: (label) => `排队 ${label}`,
    metricFirstEvent: (label) => `首事件 ${label}`,
    metricRunDuration: (label) => `执行 ${label}`,
    metricTools: (count) => `工具 ${count}`,
    metricThinking: (count) => `思考 ${count}`,
    metricFiles: (count) => `改文件 ${count}`,
    metricCacheHit: (pct) => `缓存 ${pct}%`,
    feedbackHeading: "结果反馈",
    feedbackRecorded: "已记录",
    feedbackOptions: [
      { id: "accurate", label: "满意", rating: "positive", tags: ["accurate"] },
      { id: "too_slow", label: "过慢", rating: "negative", tags: ["too_slow"] },
      { id: "low_quality", label: "质量不够", rating: "negative", tags: ["low_quality"] },
      { id: "overthinking", label: "过度思考", rating: "negative", tags: ["overthinking"] },
      { id: "wrong_model", label: "选错模型", rating: "negative", tags: ["wrong_model"] }
    ],
    feedbackTagLabels: {
      accurate: "满意",
      fast: "快速",
      too_slow: "过慢",
      low_quality: "质量不够",
      overthinking: "过度思考",
      wrong_model: "选错模型"
    },
    planArchetypeLabels: {
      direct: "直做",
      fanout_readonly: "并行只读扇出",
      scout_then_edit: "先探后改",
      disjoint_writes: "互斥写集并行",
      custom: "任务拆解"
    },
    planStepStatusLabels: {
      planned: "待派发",
      queued: "排队中",
      running: "运行中",
      completed: "已完成",
      accepted: "已验收",
      failed: "失败",
      cancelled: "已取消",
      skipped: "已跳过",
      superseded: "已替代"
    },
    planRevisionTriggers: {
      initial: "初始规划",
      discovery: "探查增补",
      user_steer: "用户纠偏",
      review_fix: "审查整改",
      scope_fallback: "范围降级",
      status_sync: "状态同步"
    },
    planProgressLabel: (completed, accepted, total) =>
      accepted > 0
        ? `已完成 ${completed}/${total} · 已验收 ${accepted}`
        : `已完成 ${completed}/${total}`,
    planWaveLabel: (wave, stage) => (stage ? `波次 ${wave} · ${stage}` : `波次 ${wave}`),
    planRollingTail: (nextWave) => `波次 ${nextWave} · 滚动规划中（待当前探查返回后动态续编）`,
    planHostDirectBadge: "Host 直做",
    planSubmuxDelegatedBadge: "Submux 委派",
    planDependsOn: (steps) => `前置 ${steps}`,
    planRevBadge: (rev, trigger) => `Rev ${rev} · ${trigger}`,
    planRevSummaryToggle: (rev, trigger, summary) =>
      `动态演进 · Rev ${rev}（${trigger}：${summary}）`,
    planObsoleteToggle: (count) => `已跳过 / 已替代步骤 (${count})`,
    planCancelledObsoleteRuns: (count) => `已自动终止 ${count} 个过时在途任务`,
    planAttemptLabel: (attempt) => `第 ${attempt} 次`,
    planUnassignedRunsHeading: (count) => `关联任务（未绑定步骤 · ${count}）`,
    batchCardTitle: (batchId, done, total) => `并行批次 · ${batchId}（${done}/${total} 完成）`,
    scopeHeading: "分工与隔离范围",
    lockModeLabels: {
      "read-only": "只读无锁",
      "repo-exclusive": "整仓独占锁",
      "shared-cooperative": "共享树写集锁",
      "worktree-isolated": "独立 Worktree"
    },
    enforcementLabels: {
      none: "只读沙箱",
      "repo-exclusive": "整仓串行保护",
      "os-worktree": "OS 目录级隔离",
      "tool-restricted": "强制范围（禁 Shell）",
      "cooperative-prompt": "协作范围 + 哈希审计"
    },
    writePathsLabel: "声明写集",
    targetPathsLabel: "探查范围",
    scopeAuditClean: (modifiedCount) =>
      `✓ 写集审计通过（改动声明内 ${modifiedCount} 个文件，0 越界）`,
    scopeAuditUnverified: "写集哈希审计未覆盖（非 Git 目录或快照超限）",
    scopeAuditViolation: (paths) => `⚠ 检测到声明写集外变更：${paths}`,
    scopeAuditBadgeShort: "⚠ 越界",
    scopeAuditConcurrentHint: "同树并行窗口",
    repoFactsFilesLines: (files, lines) =>
      lines > 0 ? `${files} 文件 · ${lines} 行` : `${files} 文件`,
    repoFactsDiff: (source, ins, del, filtered) =>
      `Diff(${source}) +${ins}/-${del}${filtered > 0 ? ` · 过滤噪音 ${filtered}` : ""}`,
    repoFactsSensitive: (pathStr) => `高敏路径 ${pathStr}`,
    repoFactsCrossVendor: (from) => `异构交叉审查 (≠ ${from})`,
    repoFactsCompositeUnsplit: "多阶段复合单任务",
    waitHeading: "排队阻塞归因",
    waitShortLabels: {
      paused: "全局已暂停",
      session_fifo: "等会话前序轮次",
      global_slot_full: "等全局并发槽",
      backend_limit: "等后端并发限额",
      write_lock_active: "等写锁释放",
      write_lock_starvation_guard: "防饥饿排队"
    },
    waitDetailText: ({ code, backendName, limit, conflictScope }) => {
      switch (code) {
        case "write_lock_active":
          return conflictScope
            ? `正在等待冲突路径写锁释放（${conflictScope}）`
            : "正在等待同工作区写锁释放";
        case "write_lock_starvation_guard":
          return conflictScope
            ? `排在更早入队的冲突写任务之后，防止写饥饿（${conflictScope}）`
            : "排在更早入队的同工作区写任务之后";
        case "backend_limit":
          return `${backendName ?? "目标后端"} 已达单后端并发上限（${limit ?? 1}/${limit ?? 1}）`;
        case "global_slot_full":
          return `全局并发池已满（${limit ?? 1}/${limit ?? 1}）`;
        case "session_fifo":
          return "同一会话内严格保序，等待上一轮任务完成";
        case "paused":
          return "全局调度开关处于暂停状态";
      }
    },
    waitBlockersLabel: "阻塞占用者"
  },
  profiles: {
    dispatchTitle: "触发与协作",
    triggerTitle: "触发方式",
    routingModeTitle: "路由方式",
    routingModes: {
      rules: {
        label: "路由表",
        desc: "按场景规则静态映射 Agent、模型、深度与权限"
      },
      smart: {
        label: "智能路由",
        desc: "自动识别场景与复杂度，按榜单与实测动态选型"
      }
    },
    unmatchedTitle: "未命中规则时",
    unmatchedPolicies: {
      smart: {
        label: "兜底走智能路由",
        desc: "未命中静态规则的任务交由智能路由动态选型"
      },
      default: {
        label: "回退默认模型",
        desc: "使用下方配置的默认 Agent、模型与思考深度"
      },
      reject: {
        label: "不委派（主 Agent 处理）",
        desc: "严格白名单；仅执行已启用规则，未命中则拒单"
      }
    },
    unmatchedDefaultTitle: "默认回退配置",
    unmatchedSmartSummary: (strategy, source) => `兜底策略：${strategy} · ${source}`,
    unmatchedSmartConfigureBtn: "调整智能路由",
    saving: "保存中...",
    triggerModes: {
      explicit: {
        label: "显式触发",
        desc: "仅当用户明确要求调用外部 Agent 时委派"
      },
      auto: {
        label: "自动触发",
        desc: "宿主 Agent 可按场景自主委派合适子任务"
      }
    },
    profilesTitle: (count) => `路由规则 (${count})`,
    newProfile: "+ 新建规则",
    builtinBadge: "内置",
    toggleProfileTitle: "启用或禁用该规则",
    modelLabel: "模型",
    effortLabel: "思考深度",
    permissionLabel: "权限级别",
    backendPrefix: "Agent",
    edit: "编辑",
    delete: "删除",
    modalCreateTitle: "新建路由规则",
    modalEditTitle: (name) => `编辑规则：${name}`,
    modalNameLabel: "规则名称",
    modalNamePlaceholder: "例如 文档与发布说明",
    modalWhenLabel: "适用场景",
    modalWhenPlaceholder: "宿主 Agent 匹配该规则的场景说明",
    modalPermissionLabel: "权限级别",
    cancel: "取消",
    saveProfile: "保存规则",
    autoTitle: "智能路由",
    autoStrategyLabel: "性价比档位",
    autoStrategies: {
      economy: {
        label: "省钱优先",
        title: "能力 28% · 深度契合 20% · 速度 18% · 成本 34% · 参考预算 ≤ $2"
      },
      fast: {
        label: "速度优先",
        title: "能力 30% · 深度契合 20% · 速度 36% · 成本 14% · 参考预算 ≤ $5"
      },
      balanced: {
        label: "均衡性价比",
        title: "能力 44% · 深度契合 24% · 速度 16% · 成本 16% · 参考预算 ≤ $8"
      },
      quality: {
        label: "效果优先",
        title: "能力 58% · 深度契合 24% · 速度 10% · 成本 8% · 参考预算 ≤ $16"
      },
      flagship: {
        label: "旗舰拉满",
        title: "能力 72% · 深度契合 22% · 速度 4% · 成本 2% · 预算不限"
      }
    },
    tierQuantWeights: (capPct, fitPct, spdPct, costPct) =>
      `权重：能力 ${capPct}% · 深度 ${fitPct}% · 速度 ${spdPct}% · 成本 ${costPct}%`,
    tierQuantBudget: (budgetUsd) =>
      budgetUsd !== undefined ? `基准参考预算 ≤ $${budgetUsd}` : "基准参考预算：不限",
    tierQuantFloor: (f) =>
      `复杂度门槛：低 ${f.low} / 中 ${f.medium} / 高 ${f.high} / 极高 ${f.extreme}`,
    poolTitle: "候选池精选",
    poolTopNOptions: [
      { value: 1, label: "同供应商 Top 1" },
      { value: 2, label: "同供应商 Top 2" },
      { value: 3, label: "同供应商 Top 3" },
      { value: 4, label: "同供应商 Top 4（默认）" },
      { value: 5, label: "同供应商 Top 5" },
      { value: 6, label: "同供应商 Top 6" },
      { value: 0, label: "全部模型（不限）" }
    ],
    poolPruneEffortsLabel: "Pareto 深度裁剪",
    poolPruneEffortsTitle: "依据评测耗时、花费与得分，自动剔除高成本低收益或被支配的思考深度",
    poolSummaryBadge: (activeAgents, totalAgents, activeModels, activeCombos, totalCombos) =>
      `${activeAgents}/${totalAgents} Agent · ${activeModels} 模型 · ${activeCombos}/${totalCombos} 组合`,
    poolResetButton: "重置默认",
    poolResetCustomCount: (count) => `已自定义 ${count} 项`,
    autoHostRoleLabel: "主 / 子协作分工",
    autoHostRoles: {
      "host-plan-sub-exec": {
        label: "主思考 · 子执行",
        desc: "主 Agent 拆解方案，子 Agent 轻量执行"
      },
      "sub-full": {
        label: "主分派 · 子全权",
        desc: "主 Agent 仅分派，子 Agent 负责思考与执行"
      },
      collaborative: {
        label: "协同参与",
        desc: "主子共同参与，按需并行与复核"
      }
    },
    autoEmpiricalTitle: "历史实测自校准",
    autoEmpiricalBadgeOff: "已关闭",
    autoEmpiricalBadgeActive: (pairs) => `历史达样本量 · ${pairs} 组合`,
    autoEmpiricalBadgeWarmup: (min) => `历史样本门槛 · 每组合 ${min} 次`,
    autoProviderLabel: "任务分类器",
    autoProviderModes: {
      rules: "内置规则（0ms）",
      skill: "本机 Agent 技能 / 工具",
      http: "外部 HTTP 决策服务",
      command: "本地命令 Hook（stdio JSON）"
    },
    autoEndpointLabel: "决策服务 URL",
    autoEndpointPlaceholder: "https://decision.example.com/classify",
    autoHttpFormatLabel: "协议格式",
    autoHttpFormats: {
      generic: "通用 JSON ({ prompt } -> { scenario, complexity })",
      systemone: "System One (state + questions)"
    },
    autoTokenEnvLabel: "Token 环境变量名",
    autoTokenEnvPlaceholder: "DECISION_API_TOKEN",
    autoCommandLabel: "可执行命令",
    autoCommandPlaceholder: "node",
    autoArgsLabel: "命令参数",
    autoArgsPlaceholder: "/path/to/classifier.mjs",
    autoTimeoutLabel: "超时 (ms)",
    autoSaveProvider: "保存",
    autoSavingProvider: "保存中...",
    autoSavedProvider: "已保存",
    autoCancelDraft: "取消",
    autoProviderStatusActive: "当前生效",
    autoProviderStatusJustSaved: "已保存生效",
    autoProviderStatusPending: "待保存",
    autoSkillSearchPlaceholder: "搜索本机已安装技能，或输入自定义技能名...",
    autoSkillRefresh: "刷新",
    autoSkillEmpty: "未找到匹配的本机技能。",
    autoSkillRecommendedBadge: "推荐",
    autoSkillHostDelegatedBadge: "宿主调用",
    autoSkillActiveBadge: "当前生效",
    autoSkillPendingBadge: "已选 · 待保存",
    autoSkillHostNote: "由宿主 Agent 按其 SKILL.md 调用执行",
    autoSkillUseCustom: (name) => `使用自定义技能 /${name}`,
    autoSkillSelectedSummary: (name) => `/${name}`,
    previewTitle: "路由试测",
    previewPlaceholder: "输入一段提示词或需求，测试打标与模型分配（不实际执行）...",
    previewRunButton: "试测",
    previewRunningButton: "计算中...",
    previewTagLabel: "打标",
    previewAssignLabel: "分配",
    previewSignalsLabel: "信号",
    rankingTitle: "模型排行",
    rankingSyncNow: "同步",
    rankingSyncing: "同步中...",
    rankingCustomUrlOption: "自定义 URL...",
    rankingCustomUrlPlaceholder: "https://example.com/leaderboard.json",
    rankingScopeInstalled: (count) => `仅已接入 (${count})`,
    rankingScopeFull: (count) => `完整榜单 (${count})`,
    rankingPoolFilterOnly: (count) => `候选池 (${count})`,
    rankingPoolFilterAll: (count) => `全部探测 (${count})`,
    rankingAllAgentsOption: "全部已接入 Agent",
    rankingSortOverall: "综合",
    rankingSyncedChip: (source, count, dateStr) => `${source} · ${count} 条 · ${dateStr}`,
    rankingUnsyncedChip: "内置先验",
    rankingColModel: "模型",
    rankingColEffort: "最优深度",
    rankingColScore: "综合分",
    rankingColSource: "来源",
    rankingColEmpirical: "实测",
    rankingColBoardScore: "榜单分",
    rankingColMetrics: "细分 · 耗时 / 成本",
    rankingColStatus: "状态",
    rankingEffortMore: (extraCount) => `+${extraCount}`,
    rankingEffortCollapse: "收起",
    rankingEffortExpandTitle: (totalCount) => `查看全部 ${totalCount} 档思考深度评测`,
    rankingInstalledBadge: (agent) => `已接入 · ${agent}`,
    rankingNotInstalledBadge: "未接入",
    rankingCredibility: {
      synced: "实时榜单",
      override: "已调优",
      curated: "内置先验",
      inferred: "家族推断"
    },
    rankingCredibilityTitle: {
      synced: "已命中当前同步的公开评测榜单实测数据",
      override: "用户在 Agents 页手动覆盖的能力分",
      curated: "当前榜单未收录该模型，使用内置基准先验",
      inferred: "未知模型，按模型家族曲线推断"
    },
    rankingNoProbedModels: "未探测到可用模型，请到 Agents 页刷新探测。",
    rankingNoLeaderboard: "尚未同步公开榜单，点击上方「同步」拉取完整排行。",
    rankingNoLocalRuns: "—",
    rankingLocalRuns: (runs, successPct) => `${runs}次 · ${successPct}%`,
    paginationRange: (start, end, total) => `第 ${start}–${end} / 共 ${total} 条`,
    paginationPrev: "上一页",
    paginationNext: "下一页",
    replayButton: "回放评测",
    replayButtonTitle: "用 16 个典型任务与历史反馈离线对比：默认模型 vs 当前智能路由策略",
    replayingButton: "评测中...",
    replayHeading: (cases) => `回放对比（${cases} 用例 · 默认模型 → 智能路由）`,
    replayCasesToggle: (cases) => `查看 ${cases} 条用例分配明细`,
    replayBeforeLabel: "默认模型",
    replayAfterLabel: "智能路由",
    replayMatchRate: (b, a) => `档位与权限满足率 ${replayFitPercent(b)}% → ${replayFitPercent(a)}%`,
    replayClassification: "内置规则分类命中率",
    replayScenario: "场景",
    replayComplexity: "复杂度",
    replayJoint: "两项都对",
    replayExpected: "预期",
    replayPredicted: "分类结果",
    replayFits: "档位与权限符合",
    replayMisses: "档位或权限不符",
    replayUnavailable: (b, a) => `无法分配 ${b} → ${a} 题，整组耗时与成本无法估算`,
    replayError: (code) => code === "PERMISSION_DENIED" ? "不支持所需权限"
      : code === "BACKEND_UNAVAILABLE" ? "无可用后端" : "模型或档位不可用",
    replayOverthinkRate: (b, a) => `低复杂度题选高档及以上 ${b}% → ${a}%`,
    replayUnderProvisionRate: (b, a) => `高及极高复杂度题低于最低档位 ${b}% → ${a}%`,
    replayRelLatency: (b, a) => `估算耗时 ${b}× → ${a}×`,
    replayRelCost: (b, a) => `估算成本 ${b}× → ${a}×`,
    replayInvalidRate: (p) => `智能路由无效模型或档位 ${p}%`,
    replayHistorical: (nr, nt, pk, pt) =>
      ["历史反馈", nt && `负反馈重路由 ${nr}/${nt}`, pt && `正反馈保持 ${pk}/${pt}`].filter(Boolean).join(" · "),
    replayHistoricalSkipped: (count) => `${count} 条无法分配`
  },
  agents: {
    title: "Agent 后端",
    loading: "正在加载 Agent 目录",
    checking: (n, name) => n === 1 ? "正在检查 " + name : "正在检查 " + n + " 个 Agent",
    probing: "探测中...",
    refreshProbe: "强制刷新全部",
    refreshDue: "增量刷新", rechecking: "复查中 · 上次结果", checked: "上次探测",
    freshness: "Agent 目录缓存时间",
    refreshHelp: "增量刷新只检查过期、缺失或不可用的 Agent。执行前仍会检查可用性。",
    refreshNotice: n => n ? "正在后台检查 " + n + " 个 Agent" : "目录仍在有效期内，已复用现有记录",
    refreshOne: name => "仅刷新 " + name,
    refreshLabel: "刷新",
    available: "已就绪",
    unavailable: "不可用",
    unauthenticated: "未登录供应商",
    notInstalled: "未安装",
    errorStatus: "运行异常",
    readyCountBadge: (ready, total) => `已就绪 ${ready} / ${total}`,
    loginHintPrefix: "登录命令",
    notProbed: "未探测",
    modelCountSummary: (count) => `${count} 个模型`,
    boundProfilesSummary: (count) => `路由表引用 ${count} 条`,
    showModels: (count) => `模型目录 (${count})`,
    hideModels: "收起目录",
    modelColHeader: "模型与支持深度",
    capabilityColHeader: "能力分",
    perfColHeader: "本机实测",
    capabilitySources: {
      curated: "内置先验",
      synced: "实时榜单",
      inferred: "家族推断",
      override: "自定义评分"
    },
    scenarioLabels: {
      coding: "编码",
      review: "审查",
      research: "调研",
      testing: "测试"
    },
    scoreShort: { coding: "编", review: "审", research: "研", testing: "测", speed: "速" },
    agentAutoToggleLabel: "智能路由",
    agentAutoToggleTitle: "开启或关闭该 Agent 参与智能路由候选池",
    agentPoolCountBadge: (active, total) => `候选 ${active}/${total}`,
    agentAutoOffBadge: "智能路由已关",
    modelAutoSwitchTitle: (agentEnabled, modelEnabled) =>
      !agentEnabled
        ? "请先开启所属 Agent 的智能路由开关"
        : modelEnabled
          ? "点击从智能路由候选池中移除该模型"
          : "点击强制将该模型加入智能路由候选池",
    modelPoolStatuses: {
      selected_top_n: "Top-N 入选",
      pinned_on: "手动开启",
      fallback_only_available: "兜底入选",
      excluded_agent_off: "Agent 已关",
      excluded_permission: "权限受限",
      excluded_manual_off: "手动关闭",
      excluded_unverified: "未上榜过滤",
      excluded_superseded_gen: "旧代已过滤",
      excluded_not_top_n: "非 Top-N"
    },
    effortPruneReasons: {
      manual_disabled: "手动关闭",
      extreme_minimal: "极浅思考易丢工具调用",
      extreme_ultra: "超高耗时边际收益低",
      lightweight_cap: "轻量模型限制高深度空转",
      non_deep_max: "常规模型裁剪无评测支撑的 max",
      pareto_dominated: "评测 Pareto 劣势（更贵更慢但分更低）",
      diminishing_roi: "评测边际性价比过低（花费/耗时跃升 ≥1.55x 但提分 <0.85）"
    },
    effortToggleHint: (enabled, reasonLabel) =>
      enabled
        ? "当前参与智能路由（点击可关闭该思考深度）"
        : `已裁剪${reasonLabel ? `：${reasonLabel}` : ""}（点击可手动启用）`,
    autoExcludedBadge: "禁用智能路由",
    tuneButton: "自定义评分",
    tuneModalTitle: (model) => `自定义评分：${model}`,
    tuneAllowAuto: "允许智能路由选用此模型",
    tuneScenariosLabel: "推荐场景",
    tuneScoresLabel: "评分（0–100）",
    tuneResetDefault: "恢复默认",
    tuneSave: "保存",
    resetPoolButton: "重置候选池默认",
    resetPoolCustomBadge: (count) => `已自定义 ${count} 项`,
    resetModelInline: "恢复默认",
    perfRunsSummary: (runs, successPct) => `实测 ${runs} 次 · ${successPct}%`,
    perfCacheLabel: (pct) => `缓存 ${pct}%`,
    noModelsCatalog: "未探测到模型目录。"
  },
  settings: {
    schedulingTitle: "调度与安全",
    poolSettingsTitle: "候选池与默认筛选",
    poolTopNTitle: "同供应商默认 Top-N 模型",
    poolTopNDesc: "按公开评测为每家供应商默认启用前 N 个模型（默认 Top 4，自动涵盖最新与次新代如 gpt-6.2 / gpt-6.1）。",
    poolPruneTitle: "思考深度 Pareto 自动裁剪",
    poolPruneDesc: "依据评测花费、耗时与得分自动裁剪劣势思考档；仍可在 Agents 页手动点击单个深度胶囊覆盖。",
    poolResetTitle: "重置候选池回默认",
    poolResetDesc: (customCount) =>
      customCount > 0
        ? `当前已有 ${customCount} 项自定义（Top-N / 裁剪开关 / Agent 禁用 / 单模型或深度覆盖），点击恢复默认。`
        : "当前候选池、模型启停与思考深度均为默认配置。",
    poolResetButton: "重置为默认",
    poolAtDefaultBadge: "已是默认",
    preferencesTitle: "偏好与运行环境",
    saving: "保存中...",
    languageTitle: "界面语言",
    languageOptions: {
      "zh-CN": "简体中文",
      en: "English",
      auto: "跟随宿主（自动）"
    },
    maxConcurrentTitle: "最大并发子智能体数",
    serializeWritesTitle: "同工作区写操作串行化",
    serializeWritesDesc: "按 .git 根目录串行化写任务；只读任务并行免锁。",
    permissionCeilingTitle: "全局权限上限",
    permissionCeilingDesc: "省略权限启动时最高仍默认为工作区写入。",
    callerOverrideTitle: "允许宿主临时指定模型与深度",
    supervisionTitle: "子任务引导与进度",
    steeringTitle: "实时引导",
    steeringDesc: "主 Agent 可在任务执行中补充要求。默认选项对新任务生效，关闭后进行中的任务也不再接收引导。",
    steeringModes: { off: "关闭", on_request: "按任务开启", always: "默认开启" },
    allowInterruptTitle: "允许中断后继续",
    allowInterruptDesc: "没有原生引导时，先停止当前轮次，再带着新要求从原会话继续。已执行的操作会保留。",
    intervalTitle: "进度检查间隔",
    intervalDesc: "主 Agent 查看进度时默认等待的时长。手动模式只返回当前进度。",
    manual: "手动检查",
    seconds: value => `${value} 秒`,
    checkSourceTitle: "核对只读协助中的源码引用（实验性）",
    checkSourceDesc: "对新发起的协助，在领取结果时比对本地源码，最多 4 行。只核对文字，可能增加主 Agent 用量。",
    excerptTitle: "在进度中显示最近的输出片段",
    excerptDesc: "关闭后，主 Agent 仍可看到耗时、工具调用次数和范围提醒。",
    nativeTitle: "原生引导",
    resumeTitle: "中断后继续",
    idleExitTitle: "守护进程空闲自动退出",
    idleExitOptions: [
      { label: "1 分钟", ms: 60_000 },
      { label: "5 分钟", ms: 300_000 },
      { label: "10 分钟（默认）", ms: 600_000 },
      { label: "30 分钟", ms: 1_800_000 },
      { label: "60 分钟", ms: 3_600_000 }
    ],
    idleExitCustom: (seconds) => `${seconds} 秒（自定义）`,
    telemetryTitle: "本机实测记录",
    telemetryDescBeforeCode: "脱敏实测数据存于 ",
    telemetryDescAfterCode: (runs) => ` 和同目录下的 history.sqlite，已累计 ${runs} 次。清空将同时重置复盘结果。`,
    resetTelemetry: "清空记录",
    resettingTelemetry: "清空中...",
    hostsTitle: "Web 控制台与宿主接入",
    hostSelectLabel: "选择宿主 Agent",
    hostCliCommandLabel: "先运行 npm install -g submux",
    hostConfigLabel: (configPath) => `手动使用 npx（${configPath}）`,
    copyButton: "复制",
    copiedButton: "已复制",
    webUiCardTitle: "浏览器 Web 控制台",
    webUiAlreadyInBrowser: "已在浏览器打开",
    webUiOpenButton: "打开 Web 版 ↗",
    hostItems: [
      {
        id: "antigravity",
        host: "Antigravity / agy CLI",
        modeTag: "原生 MCP App + Skill",
        configPath: "~/.gemini/config/plugins/submux/",
        cmd: "submux init --target antigravity"
      },
      {
        id: "codex",
        host: "Codex / Codex CLI",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.codex/config.toml",
        cmd: "submux init --target codex",
        snippet: `[mcp_servers.submux]\ncommand = "npx"\nargs = ["-y", "submux", "mcp"]`
      },
      {
        id: "kimi",
        host: "Kimi Code / Kimi Code CLI",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.kimi-code/mcp.json",
        cmd: "submux init --target kimi",
        snippet: `{\n  "mcpServers": {\n    "submux": {\n      "transport": "stdio",\n      "command": "npx",\n      "args": ["-y", "submux", "mcp"]\n    }\n  }\n}`
      },
      {
        id: "grok",
        host: "Grok Build",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.grok/config.toml",
        cmd: "submux init --target grok",
        snippet: `[mcp_servers.submux]\ncommand = "npx"\nargs = ["-y", "submux", "mcp"]`
      },
      {
        id: "opencode",
        host: "OpenCode",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.config/opencode/opencode.json",
        cmd: "submux init --target opencode",
        snippet: `{\n  "mcp": {\n    "servers": {\n      "submux": {\n        "type": "local",\n        "command": ["npx", "-y", "submux", "mcp"]\n      }\n    }\n  }\n}`
      },
      {
        id: "generic-mcp",
        host: "其他 MCP 客户端（通用 stdio）",
        modeTag: "标准 stdio MCP",
        configPath: "mcpServers.submux",
        snippet: `{\n  "command": "npx",\n  "args": ["-y", "submux", "mcp"]\n}`
      }
    ]
  }
};

const EN: UiMessages = {
  performance: {
    date: timestamp("en"),
    title: "Performance", overview: "Run duration", latest: "Last", runs: "runs", duration: "Receipt to finish",
    admissionMs: "Before queue", decisionMs: "Routing", queuedMs: "Queue", runningMs: "Execution", totalMs: "Queue to finish",
    probeMs: "Backend probes", routingMs: "Routing",
    processStartMs: "PID registered", firstEventMs: "First event", samples: "Samples", phases: "Stage distribution", selected: "Run timeline",
    milestones: "PID and first event are offsets from execution start. Routing is part of admission. Percentiles exclude unknowns.",
    completed: "Completion", empty: "No finished runs yet. The first result will appear here.",
    local: "Local history", indexed: "Events indexed", pending: "Pending writes", errors: "Write errors", failure: "History unavailable",
    ready: "In sync", unavailable: "Index unavailable. Local journal retained", syncing: "Syncing", fresh: "No history",
    evolution: "Self-evolution", interval: "Review interval", minimum: "Minimum matching batches",
    planFeedback: "Capture plan decisions", planHelp: "Use the host's existing decisions on completed steps. Turn off to stop collection and use. Manual ratings remain available.",
    verdictTitle: "Host verification", accepted: "Accepted", failedReview: "Failed", revoked: "Withdrawn", unverified: "Unconfirmed",
    verdictHelp: "Completed runs in the selected window. Unconfirmed includes runs without a recorded decision. User ratings are separate.",
    crossTask: "Cross-task advice in this project", comparisons: "Comparable tasks", transfers: "Cross-task suggestions",
    withdrawn: "Cross-task withdrawals", next: "Next check",
    crossTaskHelp: "Weigh time and tokens in this project using your routing strategy. Failures or negative feedback withdraw advice. The host decides.",
    comparisonTitle: "One worker vs two", comparisonNote: "Past changes for current suggestions. Negative values mean reductions. Tokens include cache. Positive feedback cannot establish acceptance.",
    positive: "Positive feedback", unknown: "Unrated", tradeoffs: "Mixed or insufficient gains", qualityHolds: "Missing quality feedback",
    durationLabel: n => {
      const [scale, unit] = n % 86400 === 0 ? [86400,"day"] : n % 3600 === 0 ? [3600,"hour"] :
        n % 60 === 0 ? [60,"minute"] : [1,"second"];
      return n / scale + " " + unit + (n === scale ? "" : "s");
    },
    last: "Last review", batches: "Batches", changes: "Adjustments",
    about: "Review recent local runs periodically. Repeated queue delays or heavy input use on the same write scopes may suggest a single owner. Turn off to restore standard advice immediately.",
    live: "Live", select: "Select a run", history: "Finished runs by completion time. Select a bar to inspect it.",
    legacy: "Missing admission timing. Showing queue to finish only", batch: "Visible batch span",
    inputs: "Input", cached: "Cached", outputs: "Output", wait: "Awaiting review", count: "runs", tools: "Tool calls",
    stage: "Stage", details: "One bar per run, oldest first", older: "Previous", newer: "Next",
    followups: "Follow-ups", reverted: "No gain, withdrawn", queueHeavy: "Queue delays", inputHeavy: "High input", incomplete: "Not completed"
  },
  app: {
    modeMcpApp: "MCP App",
    modeLocalhost: "Localhost UI",
    globalSwitchTitle: "Global submux enable switch",
    enabled: "Enabled",
    paused: "Paused",
    openWebButton: "Web UI ↗",
    openWebTitle: "Open Localhost Web UI in your browser",
    noticeWebOpened: "Opened Web UI in browser",
    noticeWebFallback: "Run `submux ui` in your terminal to open the Web UI",
    switchLangLabel: "中文",
    switchLangTitle: "切换到简体中文",
    tabQueue: "Queue",
    tabProfiles: "Routing",
    tabAgents: "Agents",
    tabSettings: "Settings",
    tabsAriaLabel: "Submux views",
    dismiss: "Dismiss",
    connecting: "Connecting to submux daemon...",
    catalogFailed: "Could not refresh the catalog. Try scanning again in Agents.",
    snapshotFailedBeforeCode: "Unable to load daemon snapshot. Ensure ",
    snapshotFailedAfterCode: " is running.",
    retry: "Retry",
    noticeSaved: "Saved",
    draftConflict: "This item changed in another window. Copy any edits you want to keep, then close and reopen the editor.",
    configConflict: "Settings changed in another window. Review the latest settings and try saving again.",
    partialConfig: "Only part of the configuration is shown. Save changes in the local web console.",
    noticeProbeUpdated: "Backend probe updated",
    noticeStopped: (runId) => `Stopped ${runId}`,
    noticeCleared: (count) => `Cleared ${count} finished run(s)`,
    noticeFeedbackSaved: "Feedback saved",
    noticeTelemetryReset: (count) => `Cleared ${count} telemetry record(s)`,
    noticeBenchmarksSynced: (count, source) => `Synced ${count} entries (${source})`,
    transportDisconnected: "Transport not connected.",
    authTitle: "Submux Local Console",
    authDescPart1: "Open via ",
    authDescPart2: " to authenticate automatically, or paste the Bearer token from ",
    authDescPart3: ".",
    authTokenLabel: "Daemon Bearer Token",
    authTokenPlaceholder: "64-character hex token",
    authConnectButton: "Connect"
  },
  permissions: {
    "read-only": "read-only",
    "workspace-write": "workspace-write",
    "workspace-exec": "workspace-exec",
    "full-access": "full-access"
  },
  queue: {
    summaryAriaLabel: "Concurrency summary",
    poolTitle: "Concurrency Pool",
    poolStats: (running, maxConcurrent, queued, serializeWrites, activeLockCount, activePlanCount) =>
      `Running ${running} / ${maxConcurrent} · Queued ${queued} · ${
        serializeWrites ? `Write Locks ${activeLockCount}` : "Parallel Writes"
      }${activePlanCount && activePlanCount > 0 ? ` · Plans ${activePlanCount}` : ""}`,
    refresh: "Refresh",
    clearing: "Clearing...",
    clearFinished: (count) => `Clear Finished (${count})`,
    clearFinishedTitle: "Removes finished sessions while preserving active sessions",
    filtersAriaLabel: "Filter runs",
    filterAll: (count) => `All (${count})`,
    filterActive: (count) => `Active (${count})`,
    filterCompleted: (count) => `Completed (${count})`,
    filterIssues: (count) => `Stopped / Issues (${count})`,
    emptyBeforeCode: "No runs yet. Delegate via ",
    emptyAfterCode: " to inspect transcripts, progress, and diffs.",
    searchPlaceholder: "Search prompt, model, workspace…",
    emptySearch: "No matching runs found.",
    statusLabel: (status, queuePosition) =>
      status === "queued" && queuePosition ? `queued #${queuePosition}` : status,
    turnLabel: (turnIndex) => `turn ${turnIndex}`,
    stop: "Stop",
    stopping: "Stopping...",
    inspect: "Inspect",
    hideDetail: "Hide",
    runIdLabel: "runId",
    sessionIdLabel: "sessionId",
    threadLabel: "thread",
    tokensLabel: "tokens",
    resultHeading: "Result",
    errorHeading: (code) => `Error (${code ?? "ERROR"})`,
    diffHeading: "File Diff Summary",
    eventsHeading: (count) => `Events (${count})`,
    loading: "Loading...",
    reloadLogs: "Reload",
    fetchingEvents: "Fetching events...",
    noEvents: "No events recorded.",
    chatDelegatedByHost: "Delegated Prompt",
    chatSubagentRole: "Subagent Reply",
    chatReadOnlyHint: "Read-only transcript",
    chatStepsSummary: (thoughts, tools, files) => {
      const parts: string[] = [];
      if (thoughts > 0) parts.push(`${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}`);
      if (tools > 0) parts.push(`${tools} ${tools === 1 ? "tool" : "tools"}`);
      if (files > 0) parts.push(`${files} ${files === 1 ? "file" : "files"}`);
      return `Execution steps (${parts.join(" · ")})`;
    },
    chatQueuedWaiting: "Queued, waiting for a slot...",
    chatStreamingReply: "Subagent is running...",
    showRawEvents: (count) => `Raw Events & Debug IDs (${count})`,
    hideRawEvents: "Hide Raw Events",
    kpiRuns: (count) => `${count} runs`,
    kpiSuccessRate: (pct) => `${pct}% ok`,
    kpiMedianDuration: (label) => `median ${label}`,
    kpiCacheHit: (pct) => `cache ${pct}%`,
    kpiFeedback: (pos, neg) => `feedback +${pos} / -${neg}`,
    decisionHeading: "Routing Decision",
    decisionSources: {
      explicit: "Default Fallback",
      profile: "Routing Rule",
      session_inherit: "Session Resume",
      auto_rules: "Smart · Rules",
      auto_decision: "Smart · Classifier",
      fallback: "Safe Fallback"
    },
    smartScenarioBadge: (scenario) => `Smart · ${scenario}`,
    complexityLabels: {
      low: "Low complexity",
      medium: "Medium complexity",
      high: "High complexity",
      extreme: "Extreme complexity"
    },
    complexityShort: {
      low: "Low",
      medium: "Med",
      high: "High",
      extreme: "Max"
    },
    decisionConfidence: (pct) => `${pct}%`,
    decisionLatency: (ms) => `${ms}ms`,
    decisionOverrideBadge: "Override",
    decisionPermissionClamped: (from, to) => `${from} → ${to}`,
    decisionFallbackLabel: "Fallback",
    decisionCandidatesLabel: "Candidates",
    metricsHeading: "Timing & Activity",
    metricQueueWait: (label) => `queue ${label}`,
    metricFirstEvent: (label) => `first ${label}`,
    metricRunDuration: (label) => `run ${label}`,
    metricTools: (count) => `tools ${count}`,
    metricThinking: (count) => `thinking ${count}`,
    metricFiles: (count) => `files ${count}`,
    metricCacheHit: (pct) => `cache ${pct}%`,
    feedbackHeading: "Feedback",
    feedbackRecorded: "Saved",
    feedbackOptions: [
      { id: "accurate", label: "Good", rating: "positive", tags: ["accurate"] },
      { id: "too_slow", label: "Too Slow", rating: "negative", tags: ["too_slow"] },
      { id: "low_quality", label: "Low Quality", rating: "negative", tags: ["low_quality"] },
      { id: "overthinking", label: "Overthinking", rating: "negative", tags: ["overthinking"] },
      { id: "wrong_model", label: "Wrong Model", rating: "negative", tags: ["wrong_model"] }
    ],
    feedbackTagLabels: {
      accurate: "Good",
      fast: "Fast",
      too_slow: "Too Slow",
      low_quality: "Low Quality",
      overthinking: "Overthinking",
      wrong_model: "Wrong Model"
    },
    planArchetypeLabels: {
      direct: "Direct",
      fanout_readonly: "Parallel Read-Only",
      scout_then_edit: "Scout → Edit",
      disjoint_writes: "Disjoint Writes",
      custom: "Task Plan"
    },
    planStepStatusLabels: {
      planned: "Planned",
      queued: "Queued",
      running: "Running",
      completed: "Completed",
      accepted: "Accepted",
      failed: "Failed",
      cancelled: "Cancelled",
      skipped: "Skipped",
      superseded: "Superseded"
    },
    planRevisionTriggers: {
      initial: "Initial",
      discovery: "Discovery",
      user_steer: "User Steer",
      review_fix: "Review Fix",
      scope_fallback: "Scope Fallback",
      status_sync: "Status Sync"
    },
    planProgressLabel: (completed, accepted, total) =>
      accepted > 0
        ? `${completed}/${total} done · ${accepted} accepted`
        : `${completed}/${total} done`,
    planWaveLabel: (wave, stage) => (stage ? `Wave ${wave} · ${stage}` : `Wave ${wave}`),
    planRollingTail: (nextWave) =>
      `Wave ${nextWave} · Rolling horizon (next wave planned after discovery)`,
    planHostDirectBadge: "Host Direct",
    planSubmuxDelegatedBadge: "Submux Worker",
    planDependsOn: (steps) => `after ${steps}`,
    planRevBadge: (rev, trigger) => `Rev ${rev} · ${trigger}`,
    planRevSummaryToggle: (rev, trigger, summary) =>
      `Plan Evolution · Rev ${rev} (${trigger}: ${summary})`,
    planObsoleteToggle: (count) => `Skipped / Superseded Steps (${count})`,
    planCancelledObsoleteRuns: (count) => `Auto-cancelled ${count} obsolete active run(s)`,
    planAttemptLabel: (attempt) => `Attempt ${attempt}`,
    planUnassignedRunsHeading: (count) => `Unassigned Plan Runs (${count})`,
    batchCardTitle: (batchId, done, total) => `Parallel Batch · ${batchId} (${done}/${total} done)`,
    scopeHeading: "Decomposition & Scope Isolation",
    lockModeLabels: {
      "read-only": "Read-Only (Lock-Free)",
      "repo-exclusive": "Repo-Exclusive Lock",
      "shared-cooperative": "Shared-Tree Write-Set Lock",
      "worktree-isolated": "Isolated Git Worktree"
    },
    enforcementLabels: {
      none: "Read-Only Sandbox",
      "repo-exclusive": "Whole-Repo Serialized",
      "os-worktree": "OS Filesystem Isolation",
      "tool-restricted": "Enforced Scope (Shell Disabled)",
      "cooperative-prompt": "Cooperative Scope + Hash Audit"
    },
    writePathsLabel: "Declared writePaths",
    targetPathsLabel: "Target Paths",
    scopeAuditClean: (modifiedCount) =>
      `✓ Scope audit clean (${modifiedCount} declared file(s) modified, 0 out-of-scope)`,
    scopeAuditUnverified: "Scope hash audit unverified (non-Git directory or snapshot cap reached)",
    scopeAuditViolation: (paths) => `⚠ Out-of-scope dirty paths detected: ${paths}`,
    scopeAuditBadgeShort: "⚠ Out-of-scope",
    scopeAuditConcurrentHint: "Concurrent sibling window",
    repoFactsFilesLines: (files, lines) =>
      lines > 0 ? `${files} files · ${lines} lines` : `${files} files`,
    repoFactsDiff: (source, ins, del, filtered) =>
      `Diff(${source}) +${ins}/-${del}${filtered > 0 ? ` · ${filtered} noise filtered` : ""}`,
    repoFactsSensitive: (pathStr) => `Sensitive: ${pathStr}`,
    repoFactsCrossVendor: (from) => `Cross-vendor review (≠ ${from})`,
    repoFactsCompositeUnsplit: "Multi-phase unsplit prompt",
    waitHeading: "Queue Wait Attribution",
    waitShortLabels: {
      paused: "Paused",
      session_fifo: "Session FIFO",
      global_slot_full: "Global pool full",
      backend_limit: "Backend limit",
      write_lock_active: "Write lock active",
      write_lock_starvation_guard: "Write FIFO guard"
    },
    waitDetailText: ({ code, backendName, limit, conflictScope }) => {
      switch (code) {
        case "write_lock_active":
          return conflictScope
            ? `Waiting for active write lock on '${conflictScope}' to release`
            : "Waiting for active workspace write lock to release";
        case "write_lock_starvation_guard":
          return conflictScope
            ? `Ordered behind an earlier queued write task on '${conflictScope}'`
            : "Ordered behind an earlier queued workspace write task";
        case "backend_limit":
          return `${backendName ?? "Backend"} reached its concurrency limit (${limit ?? 1}/${limit ?? 1})`;
        case "global_slot_full":
          return `Global concurrency pool is full (${limit ?? 1}/${limit ?? 1})`;
        case "session_fifo":
          return "Waiting for earlier turn in the same session to finish";
        case "paused":
          return "Global scheduler is paused";
      }
    },
    waitBlockersLabel: "Blocked by"
  },
  profiles: {
    dispatchTitle: "Trigger & Collaboration",
    triggerTitle: "Trigger Mode",
    routingModeTitle: "Routing Strategy",
    routingModes: {
      rules: {
        label: "Routing Table",
        desc: "Static scene-to-Agent, model, effort & permission rules"
      },
      smart: {
        label: "Smart Routing",
        desc: "Classify scenario & complexity and pick the best model dynamically"
      }
    },
    unmatchedTitle: "When No Rule Matches",
    unmatchedPolicies: {
      smart: {
        label: "Fall back to Smart Routing",
        desc: "Route unmatched tasks dynamically via Smart Routing"
      },
      default: {
        label: "Fall back to Default Model",
        desc: "Use the default Agent, model, and effort below"
      },
      reject: {
        label: "Reject (Host Handles)",
        desc: "Strict allowlist; reject unmatched tasks so host handles them"
      }
    },
    unmatchedDefaultTitle: "Default Fallback Target",
    unmatchedSmartSummary: (strategy, source) => `Fallback: ${strategy} · ${source}`,
    unmatchedSmartConfigureBtn: "Tune Smart Routing",
    saving: "Saving...",
    triggerModes: {
      explicit: {
        label: "Explicit Only",
        desc: "Delegate only when explicitly requested by the user"
      },
      auto: {
        label: "Auto Trigger",
        desc: "Host Agent may autonomously delegate suitable subtasks"
      }
    },
    profilesTitle: (count) => `Routing Rules (${count})`,
    newProfile: "+ New Rule",
    builtinBadge: "Built-in",
    toggleProfileTitle: "Enable or disable this rule",
    modelLabel: "Model",
    effortLabel: "Reasoning Effort",
    permissionLabel: "Permission",
    backendPrefix: "Agent",
    edit: "Edit",
    delete: "Delete",
    modalCreateTitle: "Create Routing Rule",
    modalEditTitle: (name) => `Edit Rule: ${name}`,
    modalNameLabel: "Rule Name",
    modalNamePlaceholder: "e.g. Documentation & Release Notes",
    modalWhenLabel: "When To Use",
    modalWhenPlaceholder: "When the host Agent should select this rule",
    modalPermissionLabel: "Permission Level",
    cancel: "Cancel",
    saveProfile: "Save Rule",
    autoTitle: "Smart Routing",
    autoStrategyLabel: "Cost-Performance Tier",
    autoStrategies: {
      economy: {
        label: "Cost Saver",
        title: "Cap 28% · Fit 20% · Speed 18% · Cost 34% · Ref Budget ≤ $2"
      },
      fast: {
        label: "Fast",
        title: "Cap 30% · Fit 20% · Speed 36% · Cost 14% · Ref Budget ≤ $5"
      },
      balanced: {
        label: "Balanced",
        title: "Cap 44% · Fit 24% · Speed 16% · Cost 16% · Ref Budget ≤ $8"
      },
      quality: {
        label: "Quality",
        title: "Cap 58% · Fit 24% · Speed 10% · Cost 8% · Ref Budget ≤ $16"
      },
      flagship: {
        label: "Flagship",
        title: "Cap 72% · Fit 22% · Speed 4% · Cost 2% · No Budget Cap"
      }
    },
    tierQuantWeights: (capPct, fitPct, spdPct, costPct) =>
      `Weights: Cap ${capPct}% · Fit ${fitPct}% · Speed ${spdPct}% · Cost ${costPct}%`,
    tierQuantBudget: (budgetUsd) =>
      budgetUsd !== undefined ? `Ref Budget ≤ $${budgetUsd}` : "Ref Budget: Unlimited",
    tierQuantFloor: (f) =>
      `Min Floor: Low ${f.low} / Med ${f.medium} / High ${f.high} / Max ${f.extreme}`,
    poolTitle: "Candidate Pool",
    poolTopNOptions: [
      { value: 1, label: "Top 1 / Provider" },
      { value: 2, label: "Top 2 / Provider" },
      { value: 3, label: "Top 3 / Provider" },
      { value: 4, label: "Top 4 / Provider (Default)" },
      { value: 5, label: "Top 5 / Provider" },
      { value: 6, label: "Top 6 / Provider" },
      { value: 0, label: "All Models (No Limit)" }
    ],
    poolPruneEffortsLabel: "Pareto Effort Pruning",
    poolPruneEffortsTitle:
      "Automatically prune Pareto-dominated or diminishing-ROI reasoning efforts based on benchmark data",
    poolSummaryBadge: (activeAgents, totalAgents, activeModels, activeCombos, totalCombos) =>
      `${activeAgents}/${totalAgents} Agents · ${activeModels} Models · ${activeCombos}/${totalCombos} Combos`,
    poolResetButton: "Reset Defaults",
    poolResetCustomCount: (count) => `${count} custom`,
    autoHostRoleLabel: "Host / Subagent Role",
    autoHostRoles: {
      "host-plan-sub-exec": {
        label: "Host Plans · Sub Executes",
        desc: "Host reasons & specs; subagent runs lighter"
      },
      "sub-full": {
        label: "Host Dispatches · Sub Full",
        desc: "Subagent handles both reasoning & execution"
      },
      collaborative: {
        label: "Collaborative",
        desc: "Host & subagents co-develop and cross-check"
      }
    },
    autoEmpiricalTitle: "Empirical Self-Calibration",
    autoEmpiricalBadgeOff: "Off",
    autoEmpiricalBadgeActive: (pairs) => `Historical minimum met · ${pairs} pair${pairs === 1 ? "" : "s"}`,
    autoEmpiricalBadgeWarmup: (min) => `Historical minimum · ${min} runs per pair`,
    autoProviderLabel: "Task Classifier",
    autoProviderModes: {
      rules: "Built-in Rules (0ms)",
      skill: "Local Agent Skill / Tool",
      http: "External HTTP Endpoint",
      command: "Local Command Hook (stdio JSON)"
    },
    autoEndpointLabel: "Endpoint URL",
    autoEndpointPlaceholder: "https://decision.example.com/classify",
    autoHttpFormatLabel: "Protocol Format",
    autoHttpFormats: {
      generic: "Generic JSON ({ prompt } -> { scenario, complexity })",
      systemone: "System One (state + questions)"
    },
    autoTokenEnvLabel: "Token Env Var",
    autoTokenEnvPlaceholder: "DECISION_API_TOKEN",
    autoCommandLabel: "Command",
    autoCommandPlaceholder: "node",
    autoArgsLabel: "Arguments",
    autoArgsPlaceholder: "/path/to/classifier.mjs",
    autoTimeoutLabel: "Timeout (ms)",
    autoSaveProvider: "Save",
    autoSavingProvider: "Saving...",
    autoSavedProvider: "Saved",
    autoCancelDraft: "Cancel",
    autoProviderStatusActive: "Active",
    autoProviderStatusJustSaved: "Saved & Active",
    autoProviderStatusPending: "Unsaved",
    autoSkillSearchPlaceholder: "Search installed skills or enter a custom name...",
    autoSkillRefresh: "Refresh",
    autoSkillEmpty: "No matching local skills.",
    autoSkillRecommendedBadge: "Recommended",
    autoSkillHostDelegatedBadge: "Host Skill",
    autoSkillActiveBadge: "Active",
    autoSkillPendingBadge: "Selected · Unsaved",
    autoSkillHostNote: "Invoked by host Agent per SKILL.md",
    autoSkillUseCustom: (name) => `Use custom skill /${name}`,
    autoSkillSelectedSummary: (name) => `/${name}`,
    previewTitle: "Route Simulator",
    previewPlaceholder: "Type any prompt or task to test tagging and model assignment (dry-run)...",
    previewRunButton: "Test",
    previewRunningButton: "Testing...",
    previewTagLabel: "Tags",
    previewAssignLabel: "Route",
    previewSignalsLabel: "Signals",
    rankingTitle: "Model Rankings",
    rankingSyncNow: "Sync",
    rankingSyncing: "Syncing...",
    rankingCustomUrlOption: "Custom URL...",
    rankingCustomUrlPlaceholder: "https://example.com/leaderboard.json",
    rankingScopeInstalled: (count) => `Installed (${count})`,
    rankingScopeFull: (count) => `Full Board (${count})`,
    rankingPoolFilterOnly: (count) => `Active Pool (${count})`,
    rankingPoolFilterAll: (count) => `All Probed (${count})`,
    rankingAllAgentsOption: "All Ready Agents",
    rankingSortOverall: "Overall",
    rankingSyncedChip: (source, count, dateStr) => `${source} · ${count} · ${dateStr}`,
    rankingUnsyncedChip: "Built-in Prior",
    rankingColModel: "Model",
    rankingColEffort: "Peak Effort",
    rankingColScore: "Score",
    rankingColSource: "Source",
    rankingColEmpirical: "Local",
    rankingColBoardScore: "Board",
    rankingColMetrics: "Breakdown · Time / Cost",
    rankingColStatus: "Status",
    rankingEffortMore: (extraCount) => `+${extraCount}`,
    rankingEffortCollapse: "Hide",
    rankingEffortExpandTitle: (totalCount) => `Inspect all ${totalCount} measured reasoning efforts`,
    rankingInstalledBadge: (agent) => `Installed · ${agent}`,
    rankingNotInstalledBadge: "Not Installed",
    rankingCredibility: {
      synced: "Live Board",
      override: "Custom",
      curated: "Built-in",
      inferred: "Inferred"
    },
    rankingCredibilityTitle: {
      synced: "Matched against the synced live benchmark leaderboard",
      override: "Manually overridden in Agents",
      curated: "Model not present on current board; using built-in prior",
      inferred: "Unknown model inferred from family curve"
    },
    rankingNoProbedModels: "No probed models yet. Refresh Probe in Agents.",
    rankingNoLeaderboard: "Not synced yet. Click Sync to load the full leaderboard.",
    rankingNoLocalRuns: "—",
    rankingLocalRuns: (runs, successPct) => `${runs}x · ${successPct}%`,
    paginationRange: (start, end, total) => `${start}–${end} of ${total}`,
    paginationPrev: "Prev",
    paginationNext: "Next",
    replayButton: "Replay Eval",
    replayButtonTitle: "Dry-run 16 benchmark cases + local feedback: Default Model vs Smart Routing",
    replayingButton: "Evaluating...",
    replayHeading: (cases) => `Replay (${cases} golden cases · Default → Smart)`,
    replayCasesToggle: (cases) => `Inspect ${cases} case assignments`,
    replayBeforeLabel: "Default",
    replayAfterLabel: "Smart",
    replayMatchRate: (b, a) => `Effort & permission fit ${replayFitPercent(b)}% → ${replayFitPercent(a)}%`,
    replayClassification: "Rule classifier accuracy",
    replayScenario: "Scenario",
    replayComplexity: "Complexity",
    replayJoint: "Both correct",
    replayExpected: "Expected",
    replayPredicted: "Classified",
    replayFits: "Effort & permission fit",
    replayMisses: "Effort or permission mismatch",
    replayUnavailable: (b, a) => `Unroutable cases ${b} → ${a}. Full comparison estimates unavailable.`,
    replayError: (code) => code === "PERMISSION_DENIED" ? "Permission unsupported"
      : code === "BACKEND_UNAVAILABLE" ? "No ready backend" : "Model or effort unavailable",
    replayOverthinkRate: (b, a) => `High effort or above on easy cases ${b}% → ${a}%`,
    replayUnderProvisionRate: (b, a) => `Below minimum effort on hard cases ${b}% → ${a}%`,
    replayRelLatency: (b, a) => `Estimated latency ${b}× → ${a}×`,
    replayRelCost: (b, a) => `Estimated cost ${b}× → ${a}×`,
    replayInvalidRate: (p) => `Smart · invalid model or effort ${p}%`,
    replayHistorical: (nr, nt, pk, pt) =>
      ["Feedback", nt && `negative rerouted ${nr}/${nt}`, pt && `positive kept ${pk}/${pt}`].filter(Boolean).join(" · "),
    replayHistoricalSkipped: (count) => `${count} unroutable`
  },
  agents: {
    title: "Agent Backends",
    loading: "Loading agent catalog",
    checking: (n, name) => n === 1 ? "Checking " + name : "Checking " + n + " agents",
    probing: "Probing...",
    refreshProbe: "Force refresh all",
    refreshDue: "Refresh changes", rechecking: "Checking · last result", checked: "Last check",
    freshness: "Agent catalog cache duration",
    refreshHelp: "Refresh changes checks expired, missing or unavailable agents. Execution still checks availability.",
    refreshNotice: n => n ? "Checking agents in the background · " + n : "Reused current catalog entries",
    refreshOne: name => "Refresh " + name + " only",
    refreshLabel: "Refresh",
    available: "Ready",
    unavailable: "Unavailable",
    unauthenticated: "Not Signed In",
    notInstalled: "Not Installed",
    errorStatus: "Error",
    readyCountBadge: (ready, total) => `${ready} / ${total} Ready`,
    loginHintPrefix: "Sign in",
    notProbed: "Not probed",
    modelCountSummary: (count) => `${count} models`,
    boundProfilesSummary: (count) => `${count} routing rule${count === 1 ? "" : "s"}`,
    showModels: (count) => `Models (${count})`,
    hideModels: "Hide",
    modelColHeader: "Model & Efforts",
    capabilityColHeader: "Scores",
    perfColHeader: "Local Metrics",
    capabilitySources: {
      curated: "Built-in",
      synced: "Live Board",
      inferred: "Inferred",
      override: "Custom"
    },
    scenarioLabels: {
      coding: "Coding",
      review: "Review",
      research: "Research",
      testing: "Testing"
    },
    scoreShort: { coding: "Code", review: "Rev", research: "Res", testing: "Test", speed: "Spd" },
    agentAutoToggleLabel: "Smart Routing",
    agentAutoToggleTitle: "Include or exclude this Agent from Smart Routing",
    agentPoolCountBadge: (active, total) => `Pool ${active}/${total}`,
    agentAutoOffBadge: "Smart Off",
    modelAutoSwitchTitle: (agentEnabled, modelEnabled) =>
      !agentEnabled
        ? "Enable Smart Routing on this Agent first"
        : modelEnabled
          ? "Click to exclude this model from Smart Routing"
          : "Click to pin this model into Smart Routing",
    modelPoolStatuses: {
      selected_top_n: "Top-N Active",
      pinned_on: "Pinned On",
      fallback_only_available: "Fallback Active",
      excluded_agent_off: "Agent Off",
      excluded_permission: "Perm Restricted",
      excluded_manual_off: "Manual Off",
      excluded_unverified: "Unranked Filtered",
      excluded_superseded_gen: "Older Gen Filtered",
      excluded_not_top_n: "Outside Top-N"
    },
    effortPruneReasons: {
      manual_disabled: "Manually disabled",
      extreme_minimal: "Minimal effort risks skipping tool calls",
      extreme_ultra: "Extreme latency with low marginal return",
      lightweight_cap: "Capped on lightweight model to avoid waste",
      non_deep_max: "Unverified max effort pruned on standard model",
      pareto_dominated: "Pareto-dominated on benchmark (higher cost, lower score)",
      diminishing_roi: "Low marginal ROI (≥1.55x cost/time jump for <0.85pt gain)"
    },
    effortToggleHint: (enabled, reasonLabel) =>
      enabled
        ? "Active in Smart Routing (click to disable this effort)"
        : `Pruned${reasonLabel ? `: ${reasonLabel}` : ""} (click to enable)`,
    autoExcludedBadge: "Excluded from Smart",
    tuneButton: "Customize",
    tuneModalTitle: (model) => `Model Score Override: ${model}`,
    tuneAllowAuto: "Allow Smart Routing selection",
    tuneScenariosLabel: "Recommended Scenarios",
    tuneScoresLabel: "Scores (0–100)",
    tuneResetDefault: "Reset",
    tuneSave: "Save",
    resetPoolButton: "Reset Pool Defaults",
    resetPoolCustomBadge: (count) => `${count} custom`,
    resetModelInline: "Reset",
    perfRunsSummary: (runs, successPct) => `${runs} runs · ${successPct}%`,
    perfCacheLabel: (pct) => `cache ${pct}%`,
    noModelsCatalog: "No models discovered."
  },
  settings: {
    schedulingTitle: "Scheduling & Safety",
    poolSettingsTitle: "Candidate Pool & Default Filters",
    poolTopNTitle: "Default Top-N Models per Provider",
    poolTopNDesc: "Enables the top N benchmark-ranked models per vendor by default (Top 4 includes both flagship and previous-gen models like gpt-6.2 & gpt-6.1).",
    poolPruneTitle: "Pareto Effort Pruning",
    poolPruneDesc: "Automatically prunes dominated or low-ROI reasoning efforts; individual effort pills can still be toggled in Agents.",
    poolResetTitle: "Reset Candidate Pool to Defaults",
    poolResetDesc: (customCount) =>
      customCount > 0
        ? `${customCount} custom change${customCount === 1 ? "" : "s"} active (Top-N, pruning, Agent toggles, or model/effort overrides).`
        : "Candidate pool, model selections, and reasoning efforts are all at default settings.",
    poolResetButton: "Reset to Defaults",
    poolAtDefaultBadge: "Default",
    preferencesTitle: "Preferences & Runtime",
    saving: "Saving...",
    languageTitle: "Language",
    languageOptions: {
      "zh-CN": "简体中文",
      en: "English",
      auto: "Follow Host (Auto)"
    },
    maxConcurrentTitle: "Max Concurrent Subagents",
    serializeWritesTitle: "Serialize Same-Workspace Writes",
    serializeWritesDesc: "Serializes writes per .git root; read-only runs execute in parallel.",
    permissionCeilingTitle: "Global Permission Ceiling",
    permissionCeilingDesc: "Omitting permission on launch still defaults to workspace-write.",
    callerOverrideTitle: "Allow Host Model / Effort Override",
    supervisionTitle: "Subtask steering and progress",
    steeringTitle: "Live steering",
    steeringDesc: "Let the host redirect work in progress. The default applies to new runs. Turning it off also blocks new input to active runs.",
    steeringModes: { off: "Off", on_request: "On request", always: "On by default" },
    allowInterruptTitle: "Allow interrupt and resume",
    allowInterruptDesc: "When native steering is unavailable, stop the turn and continue in the same session. Previous actions remain in effect.",
    intervalTitle: "Progress check interval",
    intervalDesc: "Default wait for each host progress check. Manual checks return immediately.",
    manual: "Manual",
    seconds: value => `${value} seconds`,
    checkSourceTitle: "Check source quotes in read-only assists (experimental)",
    checkSourceDesc: "Compare up to four quoted lines locally when collecting new assists. This checks text only and may increase host usage.",
    excerptTitle: "Include recent output in progress",
    excerptDesc: "When off, the host still sees timing, tool counts and scope warnings.",
    nativeTitle: "Native steering",
    resumeTitle: "Interrupt and resume",
    idleExitTitle: "Daemon Idle Auto-Exit",
    idleExitOptions: [
      { label: "1 minute", ms: 60_000 },
      { label: "5 minutes", ms: 300_000 },
      { label: "10 minutes (Default)", ms: 600_000 },
      { label: "30 minutes", ms: 1_800_000 },
      { label: "60 minutes", ms: 3_600_000 }
    ],
    idleExitCustom: (seconds) => `${seconds}s (Custom)`,
    telemetryTitle: "Local Telemetry Records",
    telemetryDescBeforeCode: "Anonymized metrics in ",
    telemetryDescAfterCode: (runs) => ` and history.sqlite in the same directory. Clearing the ${runs} run(s) also resets learned advice.`,
    resetTelemetry: "Clear Records",
    resettingTelemetry: "Clearing...",
    hostsTitle: "Web UI & Host Setup",
    hostSelectLabel: "Select Host Agent",
    hostCliCommandLabel: "First run npm install -g submux",
    hostConfigLabel: (configPath) => `Manual npx setup (${configPath})`,
    copyButton: "Copy",
    copiedButton: "Copied",
    webUiCardTitle: "Browser Web Console",
    webUiAlreadyInBrowser: "Active",
    webUiOpenButton: "Open Web UI ↗",
    hostItems: [
      {
        id: "antigravity",
        host: "Antigravity / agy CLI",
        modeTag: "Native MCP App + Skill",
        configPath: "~/.gemini/config/plugins/submux/",
        cmd: "submux init --target antigravity"
      },
      {
        id: "codex",
        host: "Codex / Codex CLI",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.codex/config.toml",
        cmd: "submux init --target codex",
        snippet: `[mcp_servers.submux]\ncommand = "npx"\nargs = ["-y", "submux", "mcp"]`
      },
      {
        id: "kimi",
        host: "Kimi Code / Kimi Code CLI",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.kimi-code/mcp.json",
        cmd: "submux init --target kimi",
        snippet: `{\n  "mcpServers": {\n    "submux": {\n      "transport": "stdio",\n      "command": "npx",\n      "args": ["-y", "submux", "mcp"]\n    }\n  }\n}`
      },
      {
        id: "grok",
        host: "Grok Build",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.grok/config.toml",
        cmd: "submux init --target grok",
        snippet: `[mcp_servers.submux]\ncommand = "npx"\nargs = ["-y", "submux", "mcp"]`
      },
      {
        id: "opencode",
        host: "OpenCode",
        modeTag: "MCP + SKILL.md",
        configPath: "~/.config/opencode/opencode.json",
        cmd: "submux init --target opencode",
        snippet: `{\n  "mcp": {\n    "servers": {\n      "submux": {\n        "type": "local",\n        "command": ["npx", "-y", "submux", "mcp"]\n      }\n    }\n  }\n}`
      },
      {
        id: "generic-mcp",
        host: "Other MCP Client (stdio)",
        modeTag: "Standard stdio MCP",
        configPath: "mcpServers.submux",
        snippet: `{\n  "command": "npx",\n  "args": ["-y", "submux", "mcp"]\n}`
      }
    ]
  }
};

export function getUiMessages(locale: ResolvedLocale): UiMessages {
  return locale === "zh-CN" ? ZH_CN : EN;
}
