import { routeAutoTask } from "./auto-router.js";
import { getReasoningEffortRank, type CapabilityCatalog } from "./capability-catalog.js";
import { classifyPromptByRules } from "./decision-engine.js";
import { resolveRunPolicy, type ResolvedRunPolicy } from "./policy.js";
import { estimateBenchmarkCostUsd } from "../shared/routing-score.js";
import { SubmuxError } from "../shared/types.js";
import type {
  AutoRoutingStrategy,
  BackendProbeResult,
  HistoricalReplayCase,
  ReplayAssignment,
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

type ReplayRoute = ResolvedRunPolicy | { errorCode: SubmuxError["code"] };

async function tryRoute(choose: () => ResolvedRunPolicy | Promise<ResolvedRunPolicy>): Promise<ReplayRoute> {
  try {
    return await choose();
  } catch (error) {
    // Preserve expected routing failures per case, without exposing probe stderr or swallowing bugs.
    if (error instanceof SubmuxError && [
      "BACKEND_UNAVAILABLE", "PERMISSION_DENIED", "INVALID_MODEL", "INVALID_REASONING_EFFORT"
    ].includes(error.code)) {
      return { errorCode: error.code };
    }
    throw error;
  }
}

function assignmentFor(
  test: Pick<GoldenRoutingEvalCase, "acceptableEffortRank" | "expectReadOnly">,
  route: ReplayRoute
): ReplayAssignment {
  if ("errorCode" in route) return { errorCode: route.errorCode, matched: false };
  const { model, reasoningEffort, permission } = route;
  const rank = getReasoningEffortRank(reasoningEffort);
  const [min, max] = test.acceptableEffortRank;
  const matched = rank >= min && rank <= max && (Boolean(test.expectReadOnly) === (permission === "read-only"));
  return { model, reasoningEffort, permission, matched };
}

function ratio(count: number, total: number): number {
  return Number((count / total).toFixed(4));
}

type EvaluatedCase = ReplayCaseDiff & Pick<GoldenRoutingEvalCase, "acceptableEffortRank">;

function summarize(
  cases: EvaluatedCase[],
  arm: "before" | "after",
  catalog: CapabilityCatalog,
  overrides: SubmuxConfig["routing"]["modelOverrides"]
) {
  const low = cases.filter((c) => c.expectedComplexity === "low");
  const high = cases.filter((c) => c.expectedComplexity === "high" || c.expectedComplexity === "extreme");
  const fit = ratio(cases.filter((c) => c[arm].matched).length, cases.length);
  const invalid = cases.filter((c) =>
    c[arm].errorCode === "INVALID_MODEL" || c[arm].errorCode === "INVALID_REASONING_EFFORT"
  );
  const over = low.filter((c) => {
    const effort = c[arm].reasoningEffort;
    return effort && getReasoningEffortRank(effort) >= 3;
  });
  const under = high.filter((c) => {
    const effort = c[arm].reasoningEffort;
    return effort && getReasoningEffortRank(effort) < c.acceptableEffortRank[0];
  });
  const metrics: ReplayMetricBucket = {
    effortPermissionMatchRate: fit,
    scenarioMatchRate: fit,
    unroutableCases: cases.filter((c) => c[arm].errorCode).length,
    overthinkingWasteRate: ratio(over.length, low.length),
    underProvisionRate: ratio(under.length, high.length),
    invalidModelRate: ratio(invalid.length, cases.length)
  };

  let latency = 0;
  let cost = 0;
  for (const c of cases) {
    const target = c[arm];
    if (target.errorCode) continue;
    latency += estimateRelativeLatency(target.model, target.reasoningEffort, catalog, overrides);
    cost += estimateBenchmarkCostUsd(catalog.resolveModel(target.model, overrides), target.reasoningEffort);
  }
  return { metrics, latency, cost };
}

export interface RunRoutingReplayInput {
  config: SubmuxConfig;
  catalog: CapabilityCatalog;
  probe?: BackendProbeResult;
  allProbes?: Record<string, BackendProbeResult>;
  /** @deprecated Retained for older callers. Task-specific calibration uses telemetryRecords. */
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

  // Evaluate both arms against the same inventory, including the single-probe path.
  // An absent inventory must not turn into a successful config-only simulation.
  const inventory = input.allProbes ?? (input.probe ? { [input.probe.backend]: input.probe } : {});
  const probes = Object.fromEntries(Object.entries(inventory).filter(([, probe]) =>
    probe.available && (!probe.status || probe.status === "ready") && probe.models.length > 0
  ));
  const getBackendProbe = (id: string) => probes[id];
  const smartRoute = (
    prompt: string, classification: ReturnType<typeof classifyPromptByRules>, permission?: TelemetryRecord["permission"]
  ) =>
    tryRoute(() => routeAutoTask({
      config: evalConfig,
      request: { prompt, cwd: ".", permission },
      catalog: input.catalog,
      getBackendProbe,
      getAllBackendProbes: () => probes,
      classificationOverride: classification,
      skipRepoFacts: true,
      ...(useEmpirical && input.telemetryRecords ? { telemetryRecords: input.telemetryRecords } : {})
    }));

  const baseline = await tryRoute(() =>
    resolveRunPolicy(evalConfig, { prompt: "default", cwd: "." }, { getBackendProbe })
  );
  const caseDiffs: EvaluatedCase[] = [];
  for (const { prompt, ...test } of GOLDEN_ROUTING_EVAL_CASES) {
    // Classification remains observable even when a backend cannot accept the task.
    const classification = classifyPromptByRules(prompt);
    const routed = await smartRoute(prompt, classification);
    caseDiffs.push({
      ...test,
      before: assignmentFor(test, baseline),
      after: {
        ...assignmentFor(test, routed),
        classifiedScenario: classification.scenario,
        classifiedComplexity: classification.complexity
      }
    });
  }

  const total = caseDiffs.length;
  const before = summarize(caseDiffs, "before", input.catalog, evalConfig.routing.modelOverrides);
  const after = summarize(caseDiffs, "after", input.catalog, evalConfig.routing.modelOverrides);
  const scenario = caseDiffs.filter((c) => c.after.classifiedScenario === c.expectedScenario);
  const complexityMatches = (c: ReplayCaseDiff) => c.after.classifiedComplexity === c.expectedComplexity;
  after.metrics.scenarioAccuracy = ratio(scenario.length, total);
  after.metrics.complexityAccuracy = ratio(caseDiffs.filter(complexityMatches).length, total);
  after.metrics.jointClassificationAccuracy = ratio(scenario.filter(complexityMatches).length, total);

  // Missing routes cannot be treated as zero latency or free work.
  if (!before.metrics.unroutableCases && !after.metrics.unroutableCases) {
    if (before.latency > 0) {
      before.metrics.estimatedRelativeLatency = 1;
      after.metrics.estimatedRelativeLatency = ratio(after.latency, before.latency);
    }
    if (before.cost > 0) {
      before.metrics.estimatedRelativeCost = 1;
      after.metrics.estimatedRelativeCost = ratio(after.cost, before.cost);
    }
  }

  if (before.metrics.unroutableCases || after.metrics.unroutableCases) {
    for (const bucket of [before.metrics, after.metrics]) {
      delete bucket.overthinkingWasteRate;
      delete bucket.underProvisionRate;
    }
  }

  // Historical feedback replay over real ~/.submux/telemetry.ndjson entries.
  const feedbackRuns = (input.telemetryRecords ?? []).filter(
    (r) => r.executionStarted !== false && r.feedback
  );
  let negativeRuns = 0;
  let positiveRuns = 0;
  let negativeRerouted = 0;
  let positivePreserved = 0;
  const historicalCases: HistoricalReplayCase[] = [];

  const evaluatedFeedback = feedbackRuns.slice(0, 50);
  for (const rec of evaluatedFeedback) {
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

    const replayed = await smartRoute(`historical:${rec.runId}`, syntheticClassification, rec.permission);
    if ("errorCode" in replayed) continue;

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
      before: before.metrics,
      after: after.metrics,
      cases: caseDiffs
    },
    historical: {
      totalFeedbackRuns: feedbackRuns.length,
      unroutableCases: evaluatedFeedback.length - historicalCases.length,
      negativeRuns,
      positiveRuns,
      negativeRerouted,
      positivePreserved,
      cases: historicalCases
    }
  };
}
