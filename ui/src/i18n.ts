import type {
  AutoRoutingStrategy,
  CapabilitySource,
  DecisionHttpFormat,
  DecisionProviderMode,
  FeedbackTag,
  PermissionLevel,
  RoutingDecisionSource,
  RunStatus,
  TaskComplexity,
  TaskScenario,
  TriggerMode,
  UiLocale
} from "../../src/shared/types.js";

export type ResolvedLocale = "zh-CN" | "en";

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
  // Before config snapshot finishes loading, prefer host/browser zh or zh-CN default.
  if (hostLocale && hostLocale.trim()) {
    return isZhTag(hostLocale) ? "zh-CN" : "en";
  }
  return detectBrowserLocale();
}

export interface UiMessages {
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
    snapshotFailedBeforeCode: string;
    snapshotFailedAfterCode: string;
    retry: string;
    noticeSaved: string;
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
      activeLockCount: number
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
    complexityLabels: Record<TaskComplexity, string>;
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
  };
  profiles: {
    triggerTitle: string;
    triggerDesc: string;
    saving: string;
    triggerModes: Record<TriggerMode, { label: string; desc: string }>;
    profilesTitle: (count: number) => string;
    profilesDesc: string;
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
    autoDesc: string;
    autoStrategyLabel: string;
    autoStrategies: Record<AutoRoutingStrategy, { label: string; desc: string }>;
    autoEmpiricalTitle: string;
    autoEmpiricalDesc: string;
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
    autoCancelDraft: string;
    autoSkillSelectLabel: string;
    autoSkillRefresh: string;
    autoSkillEmpty: string;
    autoSkillReadyBadge: string;
    autoSkillNeedsScriptBadge: string;
    autoSkillCredReadyBadge: string;
    autoSkillCredEnvHint: (envVar: string) => string;
    autoSkillEndpointLabel: string;
    autoSkillEndpointPlaceholder: string;
    transparencyTitle: string;
    transparencySyncNow: string;
    transparencyTuneAgents: string;
    transparencySourceBenchmarkSynced: (source: string, count: number, dateStr: string) => string;
    transparencySourceBenchmarkUnsynced: string;
    transparencySourceTelemetryActive: (runs: number) => string;
    transparencySourceTelemetryWarmup: (runs: number, min: number) => string;
    transparencyFormula: (capPct: number, fitPct: number, spdPct: number, costPct: number) => string;
    transparencyScenarioLabel: string;
    transparencyComplexityLabel: string;
    transparencyColModel: string;
    transparencyColScore: string;
    transparencyColProvenance: string;
    transparencyColEmpirical: string;
    transparencyCredibility: Record<CapabilitySource, string>;
    transparencyNoProbedModels: string;
    transparencyNoLocalRuns: string;
    transparencyLocalRuns: (runs: number, successPct: number) => string;
    replayButton: string;
    replayingButton: string;
    replayHeading: (cases: number) => string;
    replayMatchRate: (beforePct: number, afterPct: number) => string;
    replayOverthinkRate: (beforePct: number, afterPct: number) => string;
    replayUnderProvisionRate: (beforePct: number, afterPct: number) => string;
    replayRelLatency: (beforeX: string, afterX: string) => string;
    replayInvalidRate: (pct: number) => string;
    replayHistorical: (negRerouted: number, negTotal: number, posKept: number, posTotal: number) => string;
  };
  agents: {
    title: string;
    desc: string;
    probing: string;
    refreshProbe: string;
    syncBenchmarks: string;
    syncingBenchmarks: string;
    syncedBadge: (source: string) => string;
    available: string;
    unavailable: string;
    plannedBadge: string;
    notProbed: string;
    modelCountSummary: (count: number) => string;
    boundProfilesSummary: (count: number) => string;
    showModels: (count: number) => string;
    hideModels: string;
    modelColHeader: string;
    effortColHeader: string;
    capabilityColHeader: string;
    perfColHeader: string;
    capabilitySources: Record<CapabilitySource, string>;
    scenarioLabels: Record<TaskScenario, string>;
    scoreShort: { coding: string; review: string; research: string; testing: string; speed: string };
    autoExcludedBadge: string;
    tuneButton: string;
    tuneModalTitle: (model: string) => string;
    tuneAllowAuto: string;
    tuneScenariosLabel: string;
    tuneScoresLabel: string;
    tuneResetDefault: string;
    tuneSave: string;
    perfRunsSummary: (runs: number, successPct: number) => string;
    perfCacheLabel: (pct: number) => string;
    noModelsCatalog: string;
    codexDesc: string;
    claudePlannedDesc: string;
    directApiPlannedDesc: string;
  };
  settings: {
    policyTitle: string;
    policyDescBeforeCode: string;
    policyDescAfterCode: string;
    saving: string;
    languageTitle: string;
    languageDesc: string;
    languageOptions: Record<UiLocale, string>;
    maxConcurrentTitle: string;
    maxConcurrentDesc: string;
    serializeWritesTitle: string;
    serializeWritesDesc: string;
    permissionCeilingTitle: string;
    permissionCeilingDesc: string;
    callerOverrideTitle: string;
    callerOverrideDesc: string;
    idleExitTitle: string;
    idleExitDesc: string;
    idleExitOptions: Array<{ label: string; ms: number }>;
    idleExitCustom: (seconds: number) => string;
    telemetryTitle: string;
    telemetryDescBeforeCode: string;
    telemetryDescAfterCode: (runs: number) => string;
    resetTelemetry: string;
    resettingTelemetry: string;
    hostsTitle: string;
    hostsDesc: string;
    webUiCardTitle: string;
    webUiCardDesc: string;
    webUiAlreadyInBrowser: string;
    webUiOpenButton: string;
    hostItems: Array<{ host: string; cmd: string }>;
  };
}

const ZH_CN: UiMessages = {
  app: {
    modeMcpApp: "MCP App",
    modeLocalhost: "本地控制台",
    globalSwitchTitle: "全局启用或暂停 submux",
    enabled: "已启用",
    paused: "已暂停",
    openWebButton: "Web 版 ↗",
    openWebTitle: "在独立浏览器窗口打开 Localhost Web 控制台",
    noticeWebOpened: "已在浏览器打开 Web 控制台",
    noticeWebFallback: "请在终端运行 submux ui 打开 Web 控制台",
    switchLangLabel: "EN",
    switchLangTitle: "Switch to English",
    tabQueue: "任务队列",
    tabProfiles: "角色路由",
    tabAgents: "Agents",
    tabSettings: "设置",
    tabsAriaLabel: "Submux 视图切换",
    dismiss: "关闭",
    connecting: "正在连接 submux 守护进程...",
    snapshotFailedBeforeCode: "无法加载守护进程快照，请确认 ",
    snapshotFailedAfterCode: " 正在运行。",
    retry: "重试",
    noticeSaved: "配置已保存",
    noticeProbeUpdated: "后端探测已更新",
    noticeStopped: (runId) => `已停止 ${runId}`,
    noticeCleared: (count) => `已清理 ${count} 条已完成记录`,
    noticeFeedbackSaved: "结果反馈已写入埋点账本",
    noticeTelemetryReset: (count) => `已清空 ${count} 条埋点记录`,
    noticeBenchmarksSynced: (count, source) => `已同步 ${count} 条基准先验（${source}）`,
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
    poolStats: (running, maxConcurrent, queued, serializeWrites, activeLockCount) =>
      `运行中 ${running} / ${maxConcurrent} · 排队 ${queued} · ${
        serializeWrites ? `写锁 ${activeLockCount}` : "并行写"
      }`,
    refresh: "刷新",
    clearing: "清理中...",
    clearFinished: (count) => `清空已完成 (${count})`,
    clearFinishedTitle: "仅清理终态记录，保留排队中与运行中的会话",
    filtersAriaLabel: "按状态筛选任务",
    filterAll: (count) => `全部 (${count})`,
    filterActive: (count) => `进行中 (${count})`,
    filterCompleted: (count) => `已完成 (${count})`,
    filterIssues: (count) => `已停止 / 异常 (${count})`,
    emptyBeforeCode: "当前视图暂无任务。通过 ",
    emptyAfterCode: " 派发任务后，可在此实时查看并发、流式日志与文件变更。",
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
    chatSubagentRole: "Subagent 回复",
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
      explicit: "显式默认",
      profile: "角色路由",
      session_inherit: "会话继承",
      auto_rules: "自动规则",
      auto_decision: "决策模型",
      fallback: "安全兜底"
    },
    complexityLabels: {
      low: "低复杂度",
      medium: "中等复杂度",
      high: "高复杂度",
      extreme: "极高复杂度"
    },
    decisionConfidence: (pct) => `置信度 ${pct}%`,
    decisionLatency: (ms) => `决策 ${ms}ms`,
    decisionOverrideBadge: "调用方覆盖",
    decisionPermissionClamped: (from, to) => `权限收紧 ${from} → ${to}`,
    decisionFallbackLabel: "兜底原因",
    decisionCandidatesLabel: "候选对比",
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
    }
  },
  profiles: {
    triggerTitle: "触发模式",
    triggerDesc: "控制宿主 Agent 何时允许通过 submux 委派子任务。",
    saving: "保存中...",
    triggerModes: {
      explicit: {
        label: "仅显式触发",
        desc: "仅在用户明确要求调用外部子智能体时委派。"
      },
      profile: {
        label: "按角色路由（推荐）",
        desc: "仅允许已启用的角色运行；已禁用角色会被硬拒绝（PROFILE_DISABLED）。"
      },
      auto: {
        label: "智能自动路由",
        desc: "自动识别任务场景与复杂度，结合能力先验矩阵与本机埋点选择最优模型与思考深度。"
      }
    },
    profilesTitle: (count) => `路由角色 (${count})`,
    profilesDesc: "每个角色固定后端、模型、思考深度与权限上限，绝不静默降级。",
    newProfile: "+ 新建角色",
    builtinBadge: "内置",
    toggleProfileTitle: "启用或禁用该角色",
    modelLabel: "模型",
    effortLabel: "思考深度",
    permissionLabel: "权限级别",
    backendPrefix: "Agent",
    edit: "编辑",
    delete: "删除",
    modalCreateTitle: "新建自定义角色",
    modalEditTitle: (name) => `编辑角色：${name}`,
    modalNameLabel: "角色名称",
    modalNamePlaceholder: "例如 文档与发布说明",
    modalWhenLabel: "适用场景",
    modalWhenPlaceholder: "展示给宿主 Agent，用于判断何时选用该角色",
    modalPermissionLabel: "权限级别",
    cancel: "取消",
    saveProfile: "保存角色",
    autoTitle: "智能自动路由引擎",
    autoDesc: "在「智能自动路由」模式下，未指定角色（或传 auto）时自动打标、评分选型并受本机埋点自校准。",
    autoStrategyLabel: "路由偏好",
    autoStrategies: {
      balanced: { label: "均衡（推荐）", desc: "兼顾质量、思考深度匹配与响应速度" },
      quality: { label: "质量优先", desc: "优先高能力模型与更深推理" },
      fast: { label: "速度优先", desc: "优先快速低成本模型与轻量思考" }
    },
    autoEmpiricalTitle: "本机埋点贝叶斯自校准",
    autoEmpiricalDesc: "根据 ~/.submux/telemetry.ndjson 的实测成功率与用户反馈动态微调候选分数。",
    autoProviderLabel: "任务打标决策源",
    autoProviderModes: {
      rules: "内置确定性规则（默认，零延迟）",
      skill: "本机 Agent 决策技能 / 工具（推荐）",
      http: "外部决策服务（HTTP / System One）",
      command: "本地命令 Hook（stdio JSON）"
    },
    autoEndpointLabel: "决策服务 URL",
    autoEndpointPlaceholder: "https://hmba-claw.alibaba-inc.com/api/openapi/decision/systemone",
    autoHttpFormatLabel: "协议格式",
    autoHttpFormats: {
      generic: "通用 JSON ({ prompt } -> { scenario, complexity })",
      "servo-decision": "System One / servo-decision (state + questions)",
      "typesafe-ai": "TypeSafe Jev System One (state + questions)"
    },
    autoTokenEnvLabel: "Token 环境变量名（不存明文）",
    autoTokenEnvPlaceholder: "HMBA_PROD_TOKEN",
    autoCommandLabel: "本地可执行命令",
    autoCommandPlaceholder: "node",
    autoArgsLabel: "命令参数（空格分隔）",
    autoArgsPlaceholder: "/path/to/classifier.mjs",
    autoTimeoutLabel: "决策超时 (ms)",
    autoSaveProvider: "保存决策源",
    autoCancelDraft: "取消",
    autoSkillSelectLabel: "选择当前本机 Agent 已安装的决策技能 / 工具",
    autoSkillRefresh: "刷新本机技能",
    autoSkillEmpty:
      "未在 ~/.gemini/config/skills、~/.codex/skills、~/.claude/skills 或 ~/.cursor/skills 发现决策类技能。",
    autoSkillReadyBadge: "可执行",
    autoSkillNeedsScriptBadge: "仅指引（无脚本）",
    autoSkillCredReadyBadge: "本机凭证就绪",
    autoSkillCredEnvHint: (envVar) => `需配置环境变量 ${envVar}`,
    autoSkillEndpointLabel: "服务地址（可选，留空走技能默认）",
    autoSkillEndpointPlaceholder: "https://hmba-claw.alibaba-inc.com",
    transparencyTitle: "模型排行与数据源透明视图",
    transparencySyncNow: "同步公开基准",
    transparencyTuneAgents: "去 Agents 调优 →",
    transparencySourceBenchmarkSynced: (source, count, dateStr) =>
      `公开基准：${source}（已同步 ${count} 个模型 · ${dateStr}）`,
    transparencySourceBenchmarkUnsynced: "公开基准：尚未同步外部榜单（当前仅使用内置经验先验）",
    transparencySourceTelemetryActive: (runs) =>
      `本机埋点：已累计 ${runs} 次实测（贝叶斯自校准已生效）`,
    transparencySourceTelemetryWarmup: (runs, min) =>
      `本机埋点：已累计 ${runs} 次（同组合达到 ${min} 次后自动参与校准）`,
    transparencyFormula: (capPct, fitPct, spdPct, costPct) =>
      `当前权重公式：能力先验 ${capPct}% + 深度契合 ${fitPct}% + 速度 ${spdPct}% + 成本 ${costPct}% + 本机埋点校准 (±0.22)`,
    transparencyScenarioLabel: "场景",
    transparencyComplexityLabel: "复杂度",
    transparencyColModel: "排名 / 模型与推荐深度",
    transparencyColScore: "综合分与拆解",
    transparencyColProvenance: "数据来源与可信度",
    transparencyColEmpirical: "本机实测",
    transparencyCredibility: {
      synced: "官方榜单实测 · 高可信",
      override: "用户手动调优",
      curated: "内置经验先验 · 非实时榜单",
      inferred: "家族曲线推断 · 低置信"
    },
    transparencyNoProbedModels: "尚未探测到可用模型，请先到 Agents 页点击「重新探测」。",
    transparencyNoLocalRuns: "暂无实测",
    transparencyLocalRuns: (runs, successPct) => `${runs} 次 · ${successPct}%`,
    replayButton: "运行回放评测",
    replayingButton: "评测中...",
    replayHeading: (cases) => `量化回放对比（${cases} 条基准用例 · 静态默认 → 智能 auto）`,
    replayMatchRate: (b, a) => `场景匹配率 ${b}% → ${a}%`,
    replayOverthinkRate: (b, a) => `过度思考浪费 ${b}% → ${a}%`,
    replayUnderProvisionRate: (b, a) => `欠配风险 ${b}% → ${a}%`,
    replayRelLatency: (b, a) => `预估耗时 ${b}x → ${a}x`,
    replayInvalidRate: (p) => `无效模型 ${p}%`,
    replayHistorical: (nr, nt, pk, pt) =>
      `历史反馈回放：负反馈重路由 ${nr}/${nt} · 正反馈保持 ${pk}/${pt}`
  },
  agents: {
    title: "Agent CLI 后端",
    desc: "守护进程在干净环境中探测本机 Agent 与可用模型，配置绝不保存明文密钥。",
    probing: "探测中...",
    refreshProbe: "重新探测",
    syncBenchmarks: "同步基准",
    syncingBenchmarks: "同步中...",
    syncedBadge: (source) => `已同步基准 · ${source}`,
    available: "已就绪",
    unavailable: "不可用",
    plannedBadge: "规划中",
    notProbed: "未探测",
    modelCountSummary: (count) => `${count} 个模型`,
    boundProfilesSummary: (count) => `已绑定 ${count} 个角色`,
    showModels: (count) => `模型目录 (${count})`,
    hideModels: "收起目录",
    modelColHeader: "模型与思考深度",
    effortColHeader: "支持思考深度",
    capabilityColHeader: "能力先验",
    perfColHeader: "本机实测",
    capabilitySources: {
      curated: "内置基准",
      synced: "已同步",
      inferred: "家族推断",
      override: "自定义"
    },
    scenarioLabels: {
      coding: "编码",
      review: "审查",
      research: "调研",
      testing: "测试"
    },
    scoreShort: { coding: "编", review: "审", research: "研", testing: "测", speed: "速" },
    autoExcludedBadge: "不参与 auto",
    tuneButton: "调优",
    tuneModalTitle: (model) => `能力先验调优：${model}`,
    tuneAllowAuto: "允许智能 auto 自动选用此模型",
    tuneScenariosLabel: "推荐适用场景",
    tuneScoresLabel: "场景能力与速度评分（0–100）",
    tuneResetDefault: "恢复默认",
    tuneSave: "保存覆盖",
    perfRunsSummary: (runs, successPct) => `实测 ${runs} 次 · 成功率 ${successPct}%`,
    perfCacheLabel: (pct) => `缓存 ${pct}%`,
    noModelsCatalog: "未探测到模型目录，将在执行时由后端校验。",
    codexDesc: "本机 Codex CLI 非交互执行与多轮续写后端",
    claudePlannedDesc: "本机 Claude Code CLI 执行后端",
    directApiPlannedDesc: "OpenAI / Anthropic / Gemini / Ollama 直连后端"
  },
  settings: {
    policyTitle: "通用与并发策略",
    policyDescBeforeCode: "修改后自动保存到 ",
    policyDescAfterCode: "。",
    saving: "保存中...",
    languageTitle: "界面语言",
    languageDesc: "控制面板显示语言，随配置持久保存。",
    languageOptions: {
      "zh-CN": "简体中文",
      en: "English",
      auto: "跟随宿主（自动）"
    },
    maxConcurrentTitle: "最大并发子智能体数",
    maxConcurrentDesc: "所有已连接 IDE 与终端窗口共享的全局执行槽位上限。",
    serializeWritesTitle: "同工作区写操作串行化",
    serializeWritesDesc: "按真实路径与最近 .git 根目录归一化，阻止父子目录并发写冲突；只读任务免锁并行。",
    permissionCeilingTitle: "全局权限上限",
    permissionCeilingDesc: "跨所有角色的硬上限；省略权限启动时默认最高仍为工作区写入。",
    callerOverrideTitle: "允许调用方覆盖模型/思考深度",
    callerOverrideDesc: "关闭时调用方必须使用角色固定的模型与思考深度。",
    idleExitTitle: "守护进程空闲自动退出",
    idleExitDesc: "无运行/排队任务且无活跃 MCP/UI 连接超过设定时间后自动停止 submuxd。",
    idleExitOptions: [
      { label: "1 分钟", ms: 60_000 },
      { label: "5 分钟", ms: 300_000 },
      { label: "10 分钟（默认）", ms: 600_000 },
      { label: "30 分钟", ms: 1_800_000 },
      { label: "60 分钟", ms: 3_600_000 }
    ],
    idleExitCustom: (seconds) => `${seconds} 秒（自定义）`,
    telemetryTitle: "决策与执行埋点账本",
    telemetryDescBeforeCode: "以脱敏指标持久化至 ",
    telemetryDescAfterCode: (runs) =>
      `（不含提示词与密钥），清理任务列表不会删除历史实测；当前已累计 ${runs} 次任务。`,
    resetTelemetry: "清空埋点",
    resettingTelemetry: "清空中...",
    hostsTitle: "独立 Web 控制台与多宿主接入",
    hostsDesc: "Codex CLI、Claude Code、Cursor 等不支持内嵌 UI 的宿主可直接打开同款本地 Web 控制台；安装器自动合并配置不覆盖已有项。",
    webUiCardTitle: "独立浏览器 Web 控制台",
    webUiCardDesc: "与内嵌面板共用同一个本地 submuxd 守护进程，在任意浏览器打开管理全部任务与配置。",
    webUiAlreadyInBrowser: "当前已在浏览器打开",
    webUiOpenButton: "打开 Web 控制台 ↗",
    hostItems: [
      { host: "Antigravity（原生 MCP App 插件）", cmd: "npx submux init --target antigravity" },
      { host: "Codex CLI（MCP + SKILL.md）", cmd: "npx submux init --target codex" },
      { host: "Claude Code（MCP + SKILL.md）", cmd: "npx submux init --target claude" },
      { host: "Cursor（MCP + Rules）", cmd: "npx submux init --target cursor" }
    ]
  }
};

const EN: UiMessages = {
  app: {
    modeMcpApp: "MCP App",
    modeLocalhost: "Localhost UI",
    globalSwitchTitle: "Global submux enable switch",
    enabled: "Enabled",
    paused: "Paused",
    openWebButton: "Web UI ↗",
    openWebTitle: "Open Localhost Web UI in your default browser",
    noticeWebOpened: "Opened Web UI in browser",
    noticeWebFallback: "Run `submux ui` in your terminal to open the Web UI",
    switchLangLabel: "中文",
    switchLangTitle: "切换到简体中文",
    tabQueue: "Queue",
    tabProfiles: "Profiles",
    tabAgents: "Agents",
    tabSettings: "Settings",
    tabsAriaLabel: "Submux views",
    dismiss: "Dismiss",
    connecting: "Connecting to submux daemon...",
    snapshotFailedBeforeCode: "Unable to load daemon snapshot. Ensure ",
    snapshotFailedAfterCode: " is running.",
    retry: "Retry",
    noticeSaved: "Configuration saved",
    noticeProbeUpdated: "Backend probe updated",
    noticeStopped: (runId) => `Stopped ${runId}`,
    noticeCleared: (count) => `Cleared ${count} finished run(s)`,
    noticeFeedbackSaved: "Feedback saved to telemetry ledger",
    noticeTelemetryReset: (count) => `Cleared ${count} telemetry record(s)`,
    noticeBenchmarksSynced: (count, source) => `Synced ${count} benchmark prior(s) (${source})`,
    transportDisconnected: "Transport not connected.",
    authTitle: "Submux Local Console",
    authDescPart1: "Open via ",
    authDescPart2: " to authenticate automatically, or paste the Bearer token from ",
    authDescPart3: ".",
    authTokenLabel: "Daemon Bearer Token",
    authTokenPlaceholder: "64-character hex token",
    authConnectButton: "Connect to Local Daemon"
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
    poolStats: (running, maxConcurrent, queued, serializeWrites, activeLockCount) =>
      `Running ${running} / ${maxConcurrent} · Queued ${queued} · ${
        serializeWrites ? `Write Locks ${activeLockCount}` : "Parallel Writes"
      }`,
    refresh: "Refresh",
    clearing: "Clearing...",
    clearFinished: (count) => `Clear Finished (${count})`,
    clearFinishedTitle: "Removes finished sessions while preserving queued and running sessions",
    filtersAriaLabel: "Filter runs",
    filterAll: (count) => `All (${count})`,
    filterActive: (count) => `Active (${count})`,
    filterCompleted: (count) => `Completed (${count})`,
    filterIssues: (count) => `Stopped / Issues (${count})`,
    emptyBeforeCode: "No runs in this view yet. Delegate a task via ",
    emptyAfterCode: " to monitor concurrency, streaming logs, and diffs here.",
    statusLabel: (status, queuePosition) =>
      status === "queued" && queuePosition ? `queued #${queuePosition}` : status,
    turnLabel: (turnIndex) => `turn ${turnIndex}`,
    stop: "Stop",
    stopping: "Stopping...",
    inspect: "Inspect",
    hideDetail: "Hide Detail",
    runIdLabel: "runId",
    sessionIdLabel: "sessionId",
    threadLabel: "thread",
    tokensLabel: "tokens",
    resultHeading: "Result",
    errorHeading: (code) => `Error (${code ?? "ERROR"})`,
    diffHeading: "File Diff Summary",
    eventsHeading: (count) => `Streaming Events (${count})`,
    loading: "Loading...",
    reloadLogs: "Reload Logs",
    fetchingEvents: "Fetching event stream...",
    noEvents: "No events recorded yet.",
    chatDelegatedByHost: "Delegated Prompt",
    chatSubagentRole: "Subagent Reply",
    chatReadOnlyHint: "Read-only transcript",
    chatStepsSummary: (thoughts, tools, files) => {
      const parts: string[] = [];
      if (thoughts > 0) parts.push(`${thoughts} thoughts`);
      if (tools > 0) parts.push(`${tools} tool calls`);
      if (files > 0) parts.push(`${files} file changes`);
      return `Execution steps (${parts.join(" · ")})`;
    },
    chatQueuedWaiting: "Queued, waiting for an execution slot...",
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
      explicit: "Default Policy",
      profile: "Profile Route",
      session_inherit: "Session Inherit",
      auto_rules: "Auto Rules",
      auto_decision: "Decision Model",
      fallback: "Safe Fallback"
    },
    complexityLabels: {
      low: "Low complexity",
      medium: "Medium complexity",
      high: "High complexity",
      extreme: "Extreme complexity"
    },
    decisionConfidence: (pct) => `conf ${pct}%`,
    decisionLatency: (ms) => `route ${ms}ms`,
    decisionOverrideBadge: "Caller override",
    decisionPermissionClamped: (from, to) => `Permission clamped ${from} → ${to}`,
    decisionFallbackLabel: "Fallback",
    decisionCandidatesLabel: "Candidates",
    metricsHeading: "Timing & Activity",
    metricQueueWait: (label) => `queue ${label}`,
    metricFirstEvent: (label) => `first event ${label}`,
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
    }
  },
  profiles: {
    triggerTitle: "Trigger Mode",
    triggerDesc: "Controls when host agents are permitted to delegate tasks through submux.",
    saving: "Saving...",
    triggerModes: {
      explicit: {
        label: "Explicit Only",
        desc: "Delegate only when the user explicitly requests an external subagent."
      },
      profile: {
        label: "Profile Routing (Recommended)",
        desc: "Only enabled profiles may run; disabled profiles are hard-rejected with PROFILE_DISABLED."
      },
      auto: {
        label: "Smart Auto Routing",
        desc: "Classifies task scenario & complexity and selects optimal (model, reasoningEffort) via capability priors and local telemetry."
      }
    },
    profilesTitle: (count) => `Routing Profiles (${count})`,
    profilesDesc:
      "Each Profile pins backend, model, reasoning effort, and permission ceiling with zero silent fallback.",
    newProfile: "+ New Profile",
    builtinBadge: "Built-in",
    toggleProfileTitle: "Enable or disable this profile",
    modelLabel: "Model",
    effortLabel: "Reasoning Effort",
    permissionLabel: "Permission",
    backendPrefix: "Agent",
    edit: "Edit",
    delete: "Delete",
    modalCreateTitle: "Create Custom Profile",
    modalEditTitle: (name) => `Edit Profile: ${name}`,
    modalNameLabel: "Name",
    modalNamePlaceholder: "e.g. Documentation & Release Notes",
    modalWhenLabel: "When To Use",
    modalWhenPlaceholder: "Guidance shown to host agents when selecting this profile",
    modalPermissionLabel: "Permission Level",
    cancel: "Cancel",
    saveProfile: "Save Profile",
    autoTitle: "Smart Auto Routing Engine",
    autoDesc: "When triggerMode is 'auto' and profile is omitted (or 'auto'), submux classifies tasks, scores available (model, effort) pairs, and calibrates from local telemetry.",
    autoStrategyLabel: "Routing Preference",
    autoStrategies: {
      balanced: { label: "Balanced (Default)", desc: "Balances capability, effort alignment, and speed" },
      quality: { label: "Quality First", desc: "Favors top reasoning models and deeper effort" },
      fast: { label: "Speed First", desc: "Favors fast, lightweight models and lower latency" }
    },
    autoEmpiricalTitle: "Local Telemetry Bayesian Calibration",
    autoEmpiricalDesc: "Continuously adjusts candidate scores using empirical success rates and feedback in ~/.submux/telemetry.ndjson.",
    autoProviderLabel: "Task Decision Provider",
    autoProviderModes: {
      rules: "Built-in Deterministic Rules (Default, 0ms)",
      skill: "Local Agent Decision Skill / Tool (Recommended)",
      http: "External Decision Service (HTTP / System One)",
      command: "Local CLI Command Hook (stdio JSON)"
    },
    autoEndpointLabel: "Decision Endpoint URL",
    autoEndpointPlaceholder: "https://hmba-claw.alibaba-inc.com/api/openapi/decision/systemone",
    autoHttpFormatLabel: "Protocol Format",
    autoHttpFormats: {
      generic: "Generic JSON ({ prompt } -> { scenario, complexity })",
      "servo-decision": "System One / servo-decision (state + questions)",
      "typesafe-ai": "TypeSafe Jev System One (state + questions)"
    },
    autoTokenEnvLabel: "Token Env Var Name (no plaintext secret)",
    autoTokenEnvPlaceholder: "HMBA_PROD_TOKEN",
    autoCommandLabel: "Executable Command",
    autoCommandPlaceholder: "node",
    autoArgsLabel: "Arguments (space-separated)",
    autoArgsPlaceholder: "/path/to/classifier.mjs",
    autoTimeoutLabel: "Timeout (ms)",
    autoSaveProvider: "Save Provider",
    autoCancelDraft: "Cancel",
    autoSkillSelectLabel: "Select a locally installed Agent decision skill / tool",
    autoSkillRefresh: "Refresh Local Skills",
    autoSkillEmpty:
      "No decision skills found under ~/.gemini/config/skills, ~/.codex/skills, ~/.claude/skills, or ~/.cursor/skills.",
    autoSkillReadyBadge: "Runnable",
    autoSkillNeedsScriptBadge: "Guidance Only",
    autoSkillCredReadyBadge: "Credentials Ready",
    autoSkillCredEnvHint: (envVar) => `Set env ${envVar}`,
    autoSkillEndpointLabel: "Service Base URL (optional, defaults to skill setting)",
    autoSkillEndpointPlaceholder: "https://hmba-claw.alibaba-inc.com",
    transparencyTitle: "Model Ranking & Data Provenance",
    transparencySyncNow: "Sync Public Benchmarks",
    transparencyTuneAgents: "Tune in Agents →",
    transparencySourceBenchmarkSynced: (source, count, dateStr) =>
      `Public Benchmark: ${source} (${count} models synced · ${dateStr})`,
    transparencySourceBenchmarkUnsynced:
      "Public Benchmark: Not synced yet (using built-in heuristic priors only)",
    transparencySourceTelemetryActive: (runs) =>
      `Local Telemetry: ${runs} run(s) recorded (Bayesian calibration active)`,
    transparencySourceTelemetryWarmup: (runs, min) =>
      `Local Telemetry: ${runs} run(s) recorded (calibrates once a pair reaches ${min} runs)`,
    transparencyFormula: (capPct, fitPct, spdPct, costPct) =>
      `Active weights: Capability ${capPct}% + Effort Fit ${fitPct}% + Speed ${spdPct}% + Cost ${costPct}% + Local Calibration (±0.22)`,
    transparencyScenarioLabel: "Scenario",
    transparencyComplexityLabel: "Complexity",
    transparencyColModel: "Rank / Model & Best Effort",
    transparencyColScore: "Score Breakdown",
    transparencyColProvenance: "Source & Credibility",
    transparencyColEmpirical: "Local Runs",
    transparencyCredibility: {
      synced: "Synced Leaderboard · High",
      override: "Custom Override",
      curated: "Built-in Prior · Heuristic",
      inferred: "Family Curve · Low Confidence"
    },
    transparencyNoProbedModels: "No probed models yet. Run Refresh Probe in Agents first.",
    transparencyNoLocalRuns: "No runs yet",
    transparencyLocalRuns: (runs, successPct) => `${runs}x · ${successPct}%`,
    replayButton: "Run Replay Eval",
    replayingButton: "Evaluating...",
    replayHeading: (cases) => `Before → After Replay (${cases} golden cases · Static Default → Smart Auto)`,
    replayMatchRate: (b, a) => `Match ${b}% → ${a}%`,
    replayOverthinkRate: (b, a) => `Overthink ${b}% → ${a}%`,
    replayUnderProvisionRate: (b, a) => `Under-provision ${b}% → ${a}%`,
    replayRelLatency: (b, a) => `Est. latency ${b}x → ${a}x`,
    replayInvalidRate: (p) => `Invalid model ${p}%`,
    replayHistorical: (nr, nt, pk, pt) =>
      `Historical feedback: negative rerouted ${nr}/${nt} · positive kept ${pk}/${pt}`
  },
  agents: {
    title: "Agent CLI Backends",
    desc: "Daemon probes local agent binaries and model catalogs in a clean environment without storing plaintext secrets.",
    probing: "Probing...",
    refreshProbe: "Refresh Probe",
    syncBenchmarks: "Sync Benchmarks",
    syncingBenchmarks: "Syncing...",
    syncedBadge: (source) => `Benchmarks synced · ${source}`,
    available: "Ready",
    unavailable: "Unavailable",
    plannedBadge: "Planned",
    notProbed: "Not probed",
    modelCountSummary: (count) => `${count} models`,
    boundProfilesSummary: (count) => `${count} profile${count === 1 ? "" : "s"}`,
    showModels: (count) => `Models (${count})`,
    hideModels: "Hide",
    modelColHeader: "Model & Efforts",
    effortColHeader: "Reasoning Efforts",
    capabilityColHeader: "Capability Prior",
    perfColHeader: "Local Metrics",
    capabilitySources: {
      curated: "Built-in",
      synced: "Synced",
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
    autoExcludedBadge: "Excluded from auto",
    tuneButton: "Tune",
    tuneModalTitle: (model) => `Tune Capability Prior: ${model}`,
    tuneAllowAuto: "Allow Smart Auto to select this model",
    tuneScenariosLabel: "Recommended Scenarios",
    tuneScoresLabel: "Capability & Speed Scores (0–100)",
    tuneResetDefault: "Reset Default",
    tuneSave: "Save Override",
    perfRunsSummary: (runs, successPct) => `${runs} runs · ${successPct}% ok`,
    perfCacheLabel: (pct) => `cache ${pct}%`,
    noModelsCatalog: "No model catalog discovered yet.",
    codexDesc: "Local Codex CLI non-interactive execution & session resume",
    claudePlannedDesc: "Local Claude Code CLI execution adapter",
    directApiPlannedDesc: "Direct OpenAI / Anthropic / Gemini / Ollama API adapter"
  },
  settings: {
    policyTitle: "General & Concurrency Policies",
    policyDescBeforeCode: "Changes are persisted eagerly to ",
    policyDescAfterCode: ".",
    saving: "Saving...",
    languageTitle: "Interface Language",
    languageDesc: "Display language for the Submux console, persisted in config.",
    languageOptions: {
      "zh-CN": "简体中文",
      en: "English",
      auto: "Follow Host (Auto)"
    },
    maxConcurrentTitle: "Max Concurrent Subagents",
    maxConcurrentDesc: "Global execution slot cap shared across all connected IDE and CLI windows.",
    serializeWritesTitle: "Serialize Same-Workspace Writes",
    serializeWritesDesc:
      "Normalizes paths via realpath + nearest .git root and prevents overlapping parent/child writes while letting read-only runs bypass locks.",
    permissionCeilingTitle: "Global Permission Ceiling",
    permissionCeilingDesc:
      "Hard upper bound across all profiles. Omitting permission on launch always defaults to workspace-write even when set to full-access.",
    callerOverrideTitle: "Allow Caller Model/Effort Override",
    callerOverrideDesc:
      "When disabled, callers must use each Profile's pinned model and reasoning effort.",
    idleExitTitle: "Daemon Idle Auto-Exit",
    idleExitDesc:
      "Automatically stops submuxd once no queued/running tasks or connected MCP/UI sessions remain.",
    idleExitOptions: [
      { label: "1 minute", ms: 60_000 },
      { label: "5 minutes", ms: 300_000 },
      { label: "10 minutes (Default)", ms: 600_000 },
      { label: "30 minutes", ms: 1_800_000 },
      { label: "60 minutes", ms: 3_600_000 }
    ],
    idleExitCustom: (seconds) => `${seconds}s (Custom)`,
    telemetryTitle: "Decision & Execution Telemetry",
    telemetryDescBeforeCode: "Stored locally in ",
    telemetryDescAfterCode: (runs) =>
      ` (metrics only, no prompts or secrets). Clearing finished runs keeps telemetry intact; ${runs} run(s) recorded.`,
    resetTelemetry: "Reset Telemetry",
    resettingTelemetry: "Resetting...",
    hostsTitle: "Standalone Web UI & Multi-Host Setup",
    hostsDesc:
      "Terminal hosts without embedded MCP Apps (Codex CLI, Claude Code, Cursor) can open the exact same console in any browser; installers merge cleanly without overwriting existing MCP entries.",
    webUiCardTitle: "Standalone Browser Web UI",
    webUiCardDesc:
      "Shares the exact same local submuxd daemon and opens in your default browser.",
    webUiAlreadyInBrowser: "Active in browser",
    webUiOpenButton: "Open Web UI ↗",
    hostItems: [
      { host: "Antigravity (Native MCP App Plugin)", cmd: "npx submux init --target antigravity" },
      { host: "Codex CLI (MCP + SKILL.md)", cmd: "npx submux init --target codex" },
      { host: "Claude Code (MCP + SKILL.md)", cmd: "npx submux init --target claude" },
      { host: "Cursor (MCP + Rules)", cmd: "npx submux init --target cursor" }
    ]
  }
};

export function getUiMessages(locale: ResolvedLocale): UiMessages {
  return locale === "zh-CN" ? ZH_CN : EN;
}
