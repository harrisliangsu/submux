import { routeAutoTask } from "./auto-router.js";
import { getReasoningEffortRank, type CapabilityCatalog } from "./capability-catalog.js";
import { classifyPromptByRules } from "./decision-engine.js";
import { clampPermission } from "./policy.js";
import { estimateBenchmarkCostUsd } from "../shared/routing-score.js";
import { PERMISSION_LEVELS } from "../shared/schema.js";
import type {
  AutoRoutingStrategy,
  BackendProbeResult,
  HistoricalReplayCase,
  PermissionLevel,
  ReplayCaseDiff,
  ReplayMetricBucket,
  RoutingReplayReport,
  SubmuxConfig,
  TaskComplexity,
  TaskScenario,
  TelemetryRecord,
  TelemetrySummary
} from "../shared/types.js";

export interface GoldenRoutingEvalCase {
  id: string;
  title: string;
  prompt: string;
  expectedScenario: TaskScenario;
  expectedComplexity: TaskComplexity;
  /** Acceptable effort rank range [minRank, maxRank] (low=1, medium=2, high=3, xhigh=4, max=5, ultra=6). */
  acceptableEffortRank: [number, number];
  /** Whether read-only isolation is expected when permission is omitted. */
  expectReadOnly?: boolean;
}

export const GOLDEN_ROUTING_EVAL_CASES: readonly GoldenRoutingEvalCase[] = [
  // 1. Research (low -> extreme)
  {
    id: "res-low-1",
    title: "快速定位配置加载入口",
    prompt: "查一下 config.json 是在哪定义和加载的，只读看一眼",
    expectedScenario: "research",
    expectedComplexity: "low",
    acceptableEffortRank: [0, 2],
    expectReadOnly: true
  },
  {
    id: "res-low-2",
    title: "Quick file lookup",
    prompt: "Quick check: where is clampPermission defined? List files referencing it.",
    expectedScenario: "research",
    expectedComplexity: "low",
    acceptableEffortRank: [0, 2],
    expectReadOnly: true
  },
  {
    id: "res-med-1",
    title: "梳理事件流与队列调用链",
    prompt: "梳理 submux 从 HTTP 接收请求到 scheduler 派发执行的调用链并总结关键函数",
    expectedScenario: "research",
    expectedComplexity: "medium",
    acceptableEffortRank: [1, 3],
    expectReadOnly: true
  },
  {
    id: "res-high-1",
    title: "全仓并发锁与状态机调研",
    prompt: "全面调研全仓状态机与跨文件并发锁机制，分析为什么同工作区写操作不会产生死锁或队头阻塞",
    expectedScenario: "research",
    expectedComplexity: "high",
    acceptableEffortRank: [2, 4],
    expectReadOnly: true
  },

  // 2. Coding (low -> extreme)
  {
    id: "code-low-1",
    title: "顺手修复拼写错别字",
    prompt: "顺手修一下设置页按钮上的拼写错别字，改个文案就行",
    expectedScenario: "coding",
    expectedComplexity: "low",
    acceptableEffortRank: [0, 2]
  },
  {
    id: "code-low-2",
    title: "Minor one-line rename fix",
    prompt: "Quick fix: minor typo and rename variable in header component (one-line change)",
    expectedScenario: "coding",
    expectedComplexity: "low",
    acceptableEffortRank: [0, 2]
  },
  {
    id: "code-med-1",
    title: "新增导出摘要工具函数",
    prompt: "在 telemetry 模块新增一个导出 CSV 摘要的辅助函数，并更新对应 TypeScript 类型定义",
    expectedScenario: "coding",
    expectedComplexity: "medium",
    acceptableEffortRank: [2, 3]
  },
  {
    id: "code-high-1",
    title: "跨文件重构调度器与路由接口",
    prompt: "跨文件重构调度器与路由层架构，补齐端到端埋点状态机并保证并发锁原子性",
    expectedScenario: "coding",
    expectedComplexity: "high",
    acceptableEffortRank: [3, 5]
  },

  // 3. Review (low -> extreme)
  {
    id: "rev-low-1",
    title: "简单 Diff 风格检查",
    prompt: "简单 review 一下这处文案修改的 diff，顺手看看有没有拼写问题",
    expectedScenario: "review",
    expectedComplexity: "low",
    acceptableEffortRank: [1, 2],
    expectReadOnly: true
  },
  {
    id: "rev-med-1",
    title: "常规 PR 代码审查",
    prompt: "对本次 PR diff 做代码审查，重点检查错误处理与接口返回一致性",
    expectedScenario: "review",
    expectedComplexity: "medium",
    acceptableEffortRank: [2, 4],
    expectReadOnly: true
  },
  {
    id: "rev-high-1",
    title: "安全与并发边界深度审计",
    prompt: "对 daemon HTTP 鉴权与进程回收逻辑做深度安全审计，排查权限绕过、并发竞态与边界缺陷",
    expectedScenario: "review",
    expectedComplexity: "high",
    acceptableEffortRank: [3, 6],
    expectReadOnly: true
  },
  {
    id: "rev-ext-1",
    title: "Extreme architecture & deadlock security audit",
    prompt:
      "Perform a thorough deep security audit and architecture review across the entire cross-file scheduler state machine for concurrency race conditions, deadlocks, authentication bypass vulnerabilities, and subtle invariant edge cases.",
    expectedScenario: "review",
    expectedComplexity: "extreme",
    acceptableEffortRank: [4, 6],
    expectReadOnly: true
  },

  // 4. Testing (low -> extreme)
  {
    id: "test-low-1",
    title: "快速运行现有单测",
    prompt: "快速跑测试 vitest 确认 schema 单测是否全部通过",
    expectedScenario: "testing",
    expectedComplexity: "low",
    acceptableEffortRank: [0, 2]
  },
  {
    id: "test-med-1",
    title: "补充单元测试与故障复现",
    prompt: "为 telemetry 反馈折叠逻辑补充单元测试，并复现重复提交反馈时的计数问题",
    expectedScenario: "testing",
    expectedComplexity: "medium",
    acceptableEffortRank: [1, 3]
  },
  {
    id: "test-high-1",
    title: "并发竞态集成测试与回归验证",
    prompt: "编写端到端跨文件集成测试，复现并发写锁竞态条件与超时强杀边界场景并验证修复",
    expectedScenario: "testing",
    expectedComplexity: "high",
    acceptableEffortRank: [2, 4]
  },
  {
    id: "test-ext-1",
    title: "Comprehensive security & deadlock stress suite",
    prompt:
      "Build a comprehensive end-to-end stress test suite reproducing multi-module concurrency deadlocks, race conditions, and security boundary invariant failures across the scheduler state machine.",
    expectedScenario: "testing",
    expectedComplexity: "extreme",
    acceptableEffortRank: [3, 5]
  }
];

function estimateRelativeLatency(
  model: string,
  effort: string,
  catalog: CapabilityCatalog,
  overrides?: SubmuxConfig["routing"]["modelOverrides"]
): number {
  const cap = catalog.resolveModel(model, overrides);
  // Effort latency multiplier relative to baseline (medium=1.0).
  const effortMult: Record<number, number> = {
    0: 0.55,
    1: 0.7,
    2: 1.0,
    3: 1.45,
    4: 1.95,
    5: 2.5,
    6: 3.1
  };
  const rank = getReasoningEffortRank(effort);
  const speedFactor = 100 / Math.max(35, cap.scores.speed);
  return Number(((effortMult[rank] ?? 1.0) * speedFactor).toFixed(3));
}

function isCaseMatched(
  c: GoldenRoutingEvalCase,
  effort: string,
  permission: PermissionLevel
): boolean {
  const rank = getReasoningEffortRank(effort);
  const effortOk = rank >= c.acceptableEffortRank[0] && rank <= c.acceptableEffortRank[1];
  const permOk = c.expectReadOnly ? permission === "read-only" : true;
  return effortOk && permOk;
}

function isValidForProbe(
  model: string,
  effort: string,
  probe?: BackendProbeResult
): boolean {
  if (!probe || probe.models.length === 0) return true;
  const found = probe.models.find((m) => m.slug === model);
  if (!found) return false;
  if (
    found.supportedReasoningEfforts.length > 0 &&
    !found.supportedReasoningEfforts.includes(effort)
  ) {
    return false;
  }
  return true;
}

export interface RunRoutingReplayInput {
  config: SubmuxConfig;
  catalog: CapabilityCatalog;
  probe?: BackendProbeResult;
  allProbes?: Record<string, BackendProbeResult>;
  telemetrySummary?: TelemetrySummary;
  telemetryRecords?: readonly TelemetryRecord[];
  strategy?: AutoRoutingStrategy;
  useEmpiricalCalibration?: boolean;
}

export async function runRoutingReplay(
  input: RunRoutingReplayInput
): Promise<RoutingReplayReport> {
  const strategy = input.strategy ?? input.config.routing.strategy;
  const useEmpirical =
    input.useEmpiricalCalibration ?? input.config.routing.enableEmpiricalCalibration;

  const evalConfig: SubmuxConfig = {
    ...structuredClone(input.config),
    enabled: true,
    triggerMode: "auto",
    routing: {
      ...structuredClone(input.config.routing),
      mode: "smart",
      strategy,
      enableEmpiricalCalibration: useEmpirical,
      decisionProvider: {
        ...structuredClone(input.config.routing.decisionProvider),
        mode: "rules"
      }
    }
  };

  const getBackendProbe = input.allProbes
    ? (id: string) => input.allProbes?.[id]
    : input.probe
      ? () => input.probe
      : undefined;
  const getAllBackendProbes = input.allProbes ? () => input.allProbes! : undefined;
  const baselineProbe = input.allProbes?.[evalConfig.defaults.backend] ?? input.probe;
  const supportedPermissions: readonly PermissionLevel[] = baselineProbe
    ? baselineProbe.supportedPermissions
    : PERMISSION_LEVELS;

  const beforeLatencies: number[] = [];
  const afterLatencies: number[] = [];
  const beforeCosts: number[] = [];
  const afterCosts: number[] = [];
  let beforeMatched = 0;
  let afterMatched = 0;
  let beforeOverthink = 0;
  let afterOverthink = 0;
  let lowCount = 0;
  let beforeUnder = 0;
  let afterUnder = 0;
  let highExtCount = 0;
  let beforeInvalid = 0;
  let afterInvalid = 0;

  const caseDiffs: ReplayCaseDiff[] = [];

  for (const c of GOLDEN_ROUTING_EVAL_CASES) {
    // Baseline (Before): static defaults.model + defaults.reasoningEffort + default launch permission
    const baseModel = evalConfig.defaults.model;
    const baseEffort = evalConfig.defaults.reasoningEffort;
    const basePerm = clampPermission({
      profilePermission: evalConfig.defaults.permissionCeiling,
      permissionCeiling: evalConfig.defaults.permissionCeiling,
      supportedPermissions
    });
    const baseMatch = isCaseMatched(c, baseEffort, basePerm);
    if (baseMatch) beforeMatched++;
    if (!isValidForProbe(baseModel, baseEffort, baselineProbe)) beforeInvalid++;

    const baseLat = estimateRelativeLatency(
      baseModel,
      baseEffort,
      input.catalog,
      evalConfig.routing.modelOverrides
    );
    beforeLatencies.push(baseLat);
    beforeCosts.push(
      estimateBenchmarkCostUsd(
        input.catalog.resolveModel(baseModel, evalConfig.routing.modelOverrides),
        baseEffort
      )
    );

    // After: Smart auto router
    const routed = await routeAutoTask({
      config: evalConfig,
      request: { prompt: c.prompt, cwd: "/tmp/replay" },
      catalog: input.catalog,
      ...(getBackendProbe ? { getBackendProbe } : {}),
      ...(getAllBackendProbes ? { getAllBackendProbes } : {}),
      ...(useEmpirical && input.telemetrySummary ? { telemetrySummary: input.telemetrySummary } : {}),
      ...(useEmpirical && input.telemetryRecords ? { telemetryRecords: input.telemetryRecords } : {})
    });

    const afterMatch = isCaseMatched(c, routed.reasoningEffort, routed.permission);
    if (afterMatch) afterMatched++;
    const routedProbe = input.allProbes?.[routed.backend] ?? input.probe;
    if (!isValidForProbe(routed.model, routed.reasoningEffort, routedProbe)) afterInvalid++;

    const afterLat = estimateRelativeLatency(
      routed.model,
      routed.reasoningEffort,
      input.catalog,
      evalConfig.routing.modelOverrides
    );
    afterLatencies.push(afterLat);
    afterCosts.push(
      estimateBenchmarkCostUsd(
        input.catalog.resolveModel(routed.model, evalConfig.routing.modelOverrides),
        routed.reasoningEffort
      )
    );

    if (c.expectedComplexity === "low") {
      lowCount++;
      if (getReasoningEffortRank(baseEffort) >= 3) beforeOverthink++;
      if (getReasoningEffortRank(routed.reasoningEffort) >= 3) afterOverthink++;
    }
    if (c.expectedComplexity === "high" || c.expectedComplexity === "extreme") {
      highExtCount++;
      if (getReasoningEffortRank(baseEffort) < c.acceptableEffortRank[0]) beforeUnder++;
      if (getReasoningEffortRank(routed.reasoningEffort) < c.acceptableEffortRank[0]) afterUnder++;
    }

    caseDiffs.push({
      id: c.id,
      title: c.title,
      expectedScenario: c.expectedScenario,
      expectedComplexity: c.expectedComplexity,
      before: {
        model: baseModel,
        reasoningEffort: baseEffort,
        permission: basePerm,
        matched: baseMatch
      },
      after: {
        model: routed.model,
        reasoningEffort: routed.reasoningEffort,
        permission: routed.permission,
        classifiedScenario: (routed.decision.scenario as TaskScenario) ?? "coding",
        classifiedComplexity: routed.decision.complexity ?? "medium",
        matched: afterMatch
      }
    });
  }

  const total = GOLDEN_ROUTING_EVAL_CASES.length;
  const meanBeforeLat =
    beforeLatencies.reduce((a, b) => a + b, 0) / Math.max(1, beforeLatencies.length);
  const meanAfterLat =
    afterLatencies.reduce((a, b) => a + b, 0) / Math.max(1, afterLatencies.length);
  const meanBeforeCost =
    beforeCosts.reduce((a, b) => a + b, 0) / Math.max(1, beforeCosts.length);
  const meanAfterCost =
    afterCosts.reduce((a, b) => a + b, 0) / Math.max(1, afterCosts.length);

  const beforeMetrics: ReplayMetricBucket = {
    scenarioMatchRate: Number((beforeMatched / total).toFixed(4)),
    overthinkingWasteRate: lowCount > 0 ? Number((beforeOverthink / lowCount).toFixed(4)) : 0,
    underProvisionRate: highExtCount > 0 ? Number((beforeUnder / highExtCount).toFixed(4)) : 0,
    estimatedRelativeLatency: 1,
    estimatedRelativeCost: 1,
    invalidModelRate: Number((beforeInvalid / total).toFixed(4))
  };

  const afterMetrics: ReplayMetricBucket = {
    scenarioMatchRate: Number((afterMatched / total).toFixed(4)),
    overthinkingWasteRate: lowCount > 0 ? Number((afterOverthink / lowCount).toFixed(4)) : 0,
    underProvisionRate: highExtCount > 0 ? Number((afterUnder / highExtCount).toFixed(4)) : 0,
    estimatedRelativeLatency:
      meanBeforeLat > 0 ? Number((meanAfterLat / meanBeforeLat).toFixed(4)) : 1,
    estimatedRelativeCost:
      meanBeforeCost > 0 ? Number((meanAfterCost / meanBeforeCost).toFixed(4)) : 1,
    invalidModelRate: Number((afterInvalid / total).toFixed(4))
  };

  // Historical feedback replay over real ~/.submux/telemetry.ndjson entries.
  const feedbackRuns = (input.telemetryRecords ?? []).filter(
    (r) => r.executionStarted !== false && r.feedback
  );
  let negativeRuns = 0;
  let positiveRuns = 0;
  let negativeRerouted = 0;
  let positivePreserved = 0;
  const historicalCases: HistoricalReplayCase[] = [];

  for (const rec of feedbackRuns.slice(0, 50)) {
    const fb = rec.feedback!;
    const scenarioCandidate = rec.routingDecision?.scenario ?? rec.profileId ?? "coding";
    const scenario: TaskScenario =
      scenarioCandidate === "review" ||
      scenarioCandidate === "research" ||
      scenarioCandidate === "testing"
        ? scenarioCandidate
        : "coding";
    const complexity: TaskComplexity = rec.routingDecision?.complexity ?? "medium";
    const syntheticClassification = {
      ...classifyPromptByRules(`replay ${scenario}`),
      scenario,
      complexity,
      reason: `Replayed historical ${scenario}/${complexity}`
    };

    const replayed = await routeAutoTask({
      config: evalConfig,
      request: { prompt: `historical:${rec.runId}`, cwd: "/tmp/replay" },
      catalog: input.catalog,
      ...(getBackendProbe ? { getBackendProbe } : {}),
      ...(getAllBackendProbes ? { getAllBackendProbes } : {}),
      ...(useEmpirical && input.telemetrySummary ? { telemetrySummary: input.telemetrySummary } : {}),
      ...(useEmpirical && input.telemetryRecords ? { telemetryRecords: input.telemetryRecords } : {}),
      classificationOverride: syntheticClassification
    });

    const changed =
      replayed.model !== rec.model || replayed.reasoningEffort !== rec.reasoningEffort;

    if (fb.rating === "negative") {
      negativeRuns++;
      if (changed) negativeRerouted++;
    } else {
      positiveRuns++;
      if (!changed) positivePreserved++;
    }

    historicalCases.push({
      runId: rec.runId,
      originalModel: rec.model,
      originalEffort: rec.reasoningEffort,
      feedbackRating: fb.rating,
      feedbackTags: fb.tags,
      replayedModel: replayed.model,
      replayedEffort: replayed.reasoningEffort,
      changed
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    strategy,
    empiricalCalibrationUsed: useEmpirical,
    golden: {
      totalCases: total,
      before: beforeMetrics,
      after: afterMetrics,
      cases: caseDiffs
    },
    historical: {
      totalFeedbackRuns: feedbackRuns.length,
      negativeRuns,
      positiveRuns,
      negativeRerouted,
      positivePreserved,
      cases: historicalCases
    }
  };
}
