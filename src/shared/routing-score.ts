import type {
  AutoRoutingStrategy,
  HostRole,
  ModelCapabilityEntry,
  ModelCapabilityScores,
  ModelPerformanceStats,
  TaskComplexity,
  TaskScenario,
  TelemetryRecord,
  TelemetrySummary
} from "./types.js";

export interface CostPerformanceTierProfile {
  weights: { capability: number; effortFit: number; speed: number; cost: number };
  budgetUsd?: number;
  effortShift: number;
  capabilityFloors: Record<TaskComplexity, number>;
}

export const TIER_PROFILES: Record<AutoRoutingStrategy, CostPerformanceTierProfile> = {
  economy: {
    weights: { capability: 0.28, effortFit: 0.20, speed: 0.18, cost: 0.34 },
    budgetUsd: 2.0,
    effortShift: -0.75,
    capabilityFloors: { low: 66, medium: 73, high: 78, extreme: 82 }
  },
  fast: {
    weights: { capability: 0.30, effortFit: 0.20, speed: 0.36, cost: 0.14 },
    budgetUsd: 5.0,
    effortShift: -0.60,
    capabilityFloors: { low: 66, medium: 74, high: 79, extreme: 83 }
  },
  balanced: {
    weights: { capability: 0.44, effortFit: 0.24, speed: 0.16, cost: 0.16 },
    budgetUsd: 8.0,
    effortShift: 0,
    capabilityFloors: { low: 70, medium: 78, high: 83, extreme: 86 }
  },
  quality: {
    weights: { capability: 0.58, effortFit: 0.24, speed: 0.10, cost: 0.08 },
    budgetUsd: 16.0,
    effortShift: 0.35,
    capabilityFloors: { low: 75, medium: 81, high: 86, extreme: 88 }
  },
  flagship: {
    weights: { capability: 0.72, effortFit: 0.22, speed: 0.04, cost: 0.02 },
    effortShift: 0.75,
    capabilityFloors: { low: 78, medium: 83, high: 87, extreme: 89 }
  }
};

export const STRATEGY_WEIGHTS: Record<
  AutoRoutingStrategy,
  { capability: number; effortFit: number; speed: number; cost: number }
> = {
  economy: TIER_PROFILES.economy.weights,
  fast: TIER_PROFILES.fast.weights,
  balanced: TIER_PROFILES.balanced.weights,
  quality: TIER_PROFILES.quality.weights,
  flagship: TIER_PROFILES.flagship.weights
};

// Unitless, bounded and symmetric when the two alternatives are swapped.
// A token is a volume measure. There is no inferred price or acceptance here.
export function weightedSaving(strategy: AutoRoutingStrategy,
  baseline: { wallMs: number; totalTokens: number }, alternative: { wallMs: number; totalTokens: number }) {
  const weights = STRATEGY_WEIGHTS[strategy];
  const relative = (a: number, b: number) => (a - b) / Math.max(a, b);
  return weights.speed * relative(baseline.wallMs, alternative.wallMs) +
    weights.cost * relative(baseline.totalTokens, alternative.totalTokens);
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function isFirstPartyCliForModel(backend: string, modelSlug: string): boolean {
  const slashIdx = modelSlug.lastIndexOf("/");
  const prefix = slashIdx >= 0 ? modelSlug.slice(0, slashIdx).toLowerCase() : "";
  const bare = (slashIdx >= 0 ? modelSlug.slice(slashIdx + 1) : modelSlug).toLowerCase();
  switch (backend) {
    case "agy":
      return bare.startsWith("gemini-") || prefix.includes("google");
    case "codex":
      return /^(gpt-|o1\b|o3\b|o4\b|codex-)/.test(bare) || prefix.includes("openai");
    case "kimi":
      return bare.startsWith("kimi-") || /^k\d/.test(bare) || prefix.includes("kimi");
    case "grok":
      return bare.startsWith("grok-") || prefix.includes("xai") || prefix.includes("grok");
    default:
      return false;
  }
}

function isLightweightModelEntry(capability: ModelCapabilityEntry): boolean {
  if (
    capability.family === "fast-lightweight" ||
    capability.family === "mini" ||
    capability.family === "luna"
  ) {
    return true;
  }
  const slashIdx = capability.model.lastIndexOf("/");
  const bare = (slashIdx >= 0 ? capability.model.slice(slashIdx + 1) : capability.model).toLowerCase();
  return /(flash-lite|nano|\blite\b|haiku|\bmini\b|\bluna\b|\bair\b)/.test(bare);
}

// Empirically calibrated against multi-effort Artificial Analysis curves (anchored at `high` = 1.0)
// so extrapolating unmeasured efforts from a single `max`-only benchmark never hallucinates
// unrealistic 7x cost drops or beats directly measured newer-generation models.
const EFFORT_COST_MULTIPLIERS: Record<number, number> = {
  0: 0.32,
  1: 0.45,
  2: 0.72,
  3: 1.0,
  4: 1.28,
  5: 1.75,
  6: 2.35
};

const EFFORT_TIME_MULTIPLIERS: Record<number, number> = {
  0: 0.55,
  1: 0.66,
  2: 0.80,
  3: 1.0,
  4: 1.22,
  5: 1.65,
  6: 2.15
};

export function estimateBenchmarkCostUsd(
  capability: ModelCapabilityEntry,
  effort: string
): number {
  const lower = effort.toLowerCase();
  const measured = capability.effortScores?.[lower]?.costUsd;
  if (measured !== undefined && measured > 0) {
    return Number(measured.toFixed(2));
  }
  const rank = getReasoningEffortRank(lower);
  const mult = EFFORT_COST_MULTIPLIERS[rank] ?? 1.0;

  // Anchor to the nearest measured effort's costUsd when available so scaling is strictly
  // monotonic across effort ranks (prevents e.g. xhigh estimating higher than a measured max).
  if (capability.effortScores) {
    let bestAnchor: { rank: number; costUsd: number; dist: number } | undefined;
    for (const [k, v] of Object.entries(capability.effortScores)) {
      if (v.costUsd !== undefined && v.costUsd > 0) {
        const aRank = getReasoningEffortRank(k);
        const dist = Math.abs(aRank - rank);
        if (!bestAnchor || dist < bestAnchor.dist) {
          bestAnchor = { rank: aRank, costUsd: v.costUsd, dist };
        }
      }
    }
    if (bestAnchor) {
      const anchorMult = EFFORT_COST_MULTIPLIERS[bestAnchor.rank] ?? 1.0;
      return Number(Math.max(0.05, bestAnchor.costUsd * (mult / anchorMult)).toFixed(2));
    }
  }

  if (capability.costUsd !== undefined && capability.costUsd > 0) {
    return Number((capability.costUsd * (mult / 1.3)).toFixed(2));
  }
  const baseAtHigh = 0.28 * Math.pow(2, (94 - capability.scores.costEfficiency) / 11.5);
  return Number(Math.max(0.05, baseAtHigh * mult).toFixed(2));
}

export function estimateBenchmarkWallSec(
  capability: ModelCapabilityEntry,
  effort: string
): number {
  const lower = effort.toLowerCase();
  const measured = capability.effortScores?.[lower]?.wallTimeSec;
  if (measured !== undefined && measured > 0) {
    return Math.round(measured);
  }
  const rank = getReasoningEffortRank(lower);
  const mult = EFFORT_TIME_MULTIPLIERS[rank] ?? 1.0;

  if (capability.effortScores) {
    let bestAnchor: { rank: number; wallTimeSec: number; dist: number } | undefined;
    for (const [k, v] of Object.entries(capability.effortScores)) {
      if (v.wallTimeSec !== undefined && v.wallTimeSec > 0) {
        const aRank = getReasoningEffortRank(k);
        const dist = Math.abs(aRank - rank);
        if (!bestAnchor || dist < bestAnchor.dist) {
          bestAnchor = { rank: aRank, wallTimeSec: v.wallTimeSec, dist };
        }
      }
    }
    if (bestAnchor) {
      const anchorMult = EFFORT_TIME_MULTIPLIERS[bestAnchor.rank] ?? 1.0;
      return Math.max(15, Math.round(bestAnchor.wallTimeSec * (mult / anchorMult)));
    }
  }

  if (capability.wallTimeSec !== undefined && capability.wallTimeSec > 0) {
    return Math.max(15, Math.round(capability.wallTimeSec * (mult / 1.2)));
  }
  const baseAtHigh = 240 * Math.pow(2, (92 - capability.scores.speed) / 13);
  return Math.max(15, Math.round(baseAtHigh * mult));
}

export function getReasoningEffortRank(effort: string): number {
  switch (effort.toLowerCase()) {
    case "minimal":
      return 0;
    case "low":
      return 1;
    case "medium":
      return 2;
    case "high":
      return 3;
    case "xhigh":
      return 4;
    case "max":
      return 5;
    case "ultra":
      return 6;
    default:
      return 2;
  }
}

// Empirically calibrated relative to `high` (rank 3 = 0) from multi-effort benchmark curves.
const EFFORT_CURVE_DELTAS: Record<
  number,
  { coding: number; review: number; research: number; testing: number; speed: number; cost: number }
> = {
  0: { coding: -16, review: -18, research: -10, testing: -13, speed: 12, cost: 13 },
  1: { coding: -11, review: -13, research: -6, testing: -9, speed: 8, cost: 9 },
  2: { coding: -2.5, review: -3, research: -0.5, testing: -3, speed: 4, cost: 4 },
  3: { coding: 0, review: 0, research: 0, testing: 0, speed: 0, cost: 0 },
  4: { coding: 2, review: 2.5, research: 0, testing: 2, speed: -3, cost: -3 },
  5: { coding: 3, review: 3, research: -1, testing: 3, speed: -8, cost: -7 },
  6: { coding: 3.5, review: 3.5, research: -2, testing: 3, speed: -13, cost: -12 }
};

export function applyReasoningEffortCurve(
  base: ModelCapabilityScores,
  effort: string
): ModelCapabilityScores {
  const rank = getReasoningEffortRank(effort);
  const d = EFFORT_CURVE_DELTAS[rank] ?? EFFORT_CURVE_DELTAS[2]!;
  return {
    coding: clampScore(base.coding + d.coding),
    review: clampScore(base.review + d.review),
    research: clampScore(base.research + d.research),
    testing: clampScore(base.testing + d.testing),
    speed: clampScore(base.speed + d.speed),
    costEfficiency: clampScore(base.costEfficiency + d.cost)
  };
}

function resolveEffortAdjustedScores(
  capability: ModelCapabilityEntry,
  effort: string
): ModelCapabilityScores {
  const lower = effort.toLowerCase();
  const effMap = capability.effortScores;
  if (!effMap || Object.keys(effMap).length === 0) {
    return applyReasoningEffortCurve(capability.scores, effort);
  }
  const exact = effMap[lower];
  if (exact) {
    const curvedFallback = applyReasoningEffortCurve(capability.scores, effort);
    return {
      coding: exact.coding ?? curvedFallback.coding,
      review: exact.review ?? curvedFallback.review,
      research: exact.research ?? curvedFallback.research,
      testing: exact.testing ?? curvedFallback.testing,
      speed: exact.speed ?? curvedFallback.speed,
      costEfficiency: exact.costEfficiency ?? curvedFallback.costEfficiency
    };
  }

  // Anchor unmeasured efforts to the nearest measured effort using relative curve deltas
  // so peak `capability.scores` (often measured at high/xhigh/max) never double-counts effort boosts.
  const targetRank = getReasoningEffortRank(lower);
  let nearestKey = Object.keys(effMap)[0]!;
  let nearestDist = Infinity;
  for (const k of Object.keys(effMap)) {
    const dist = Math.abs(getReasoningEffortRank(k) - targetRank);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestKey = k;
    }
  }
  const anchor = effMap[nearestKey]!;
  const anchorRank = getReasoningEffortRank(nearestKey);
  const dTarget = EFFORT_CURVE_DELTAS[targetRank] ?? EFFORT_CURVE_DELTAS[2]!;
  const dAnchor = EFFORT_CURVE_DELTAS[anchorRank] ?? EFFORT_CURVE_DELTAS[2]!;

  return {
    coding: clampScore((anchor.coding ?? capability.scores.coding) + (dTarget.coding - dAnchor.coding)),
    review: clampScore((anchor.review ?? capability.scores.review) + (dTarget.review - dAnchor.review)),
    research: clampScore(
      (anchor.research ?? capability.scores.research) + (dTarget.research - dAnchor.research)
    ),
    testing: clampScore(
      (anchor.testing ?? capability.scores.testing) + (dTarget.testing - dAnchor.testing)
    ),
    speed: clampScore((anchor.speed ?? capability.scores.speed) + (dTarget.speed - dAnchor.speed)),
    costEfficiency: clampScore(
      (anchor.costEfficiency ?? capability.scores.costEfficiency) + (dTarget.cost - dAnchor.cost)
    )
  };
}

export function targetEffortRankFor(
  scenario: TaskScenario,
  complexity: TaskComplexity,
  hostRole: HostRole = "sub-full",
  strategy: AutoRoutingStrategy = "balanced"
): number {
  let base: number;
  if (complexity === "low") {
    base = scenario === "research" ? 1 : 1.3;
  } else if (complexity === "medium") {
    if (scenario === "research") base = 1.5;
    else if (scenario === "review") base = 2.8;
    else base = 2.2;
  } else if (complexity === "high") {
    if (scenario === "review") base = 3.6;
    else if (scenario === "research") base = 2.5;
    else base = 3.2;
  } else {
    if (scenario === "review") base = 4.2;
    else if (scenario === "research") base = 3.2;
    else base = 4.0;
  }

  let roleAdjusted = base;
  if (hostRole === "host-plan-sub-exec") {
    const reduction = scenario === "review" ? 0.85 : 1.0;
    roleAdjusted = Math.max(1.0, base - reduction);
  } else if (hostRole === "collaborative") {
    const reduction = complexity === "high" || complexity === "extreme" ? 0.35 : 0.15;
    roleAdjusted = Math.max(1.0, base - reduction);
  }

  const tierShift = TIER_PROFILES[strategy]?.effortShift ?? 0;
  return Math.max(1.0, Math.min(5.2, Number((roleAdjusted + tierShift).toFixed(2))));
}

export function computeEffortFit(
  effort: string,
  scenario: TaskScenario,
  complexity: TaskComplexity,
  hostRole: HostRole = "sub-full",
  strategy: AutoRoutingStrategy = "balanced"
): number {
  const rank = getReasoningEffortRank(effort);
  const target = targetEffortRankFor(scenario, complexity, hostRole, strategy);
  const dist = Math.abs(rank - target);
  const asymmetry = complexity === "low" && rank > target ? 1.35 : 1.0;
  return Math.max(0.15, Number((1 - Math.min(0.85, dist * 0.24 * asymmetry)).toFixed(4)));
}

function medianInt(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]!);
  }
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function computeCacheHitRate(usage?: TelemetryRecord["usage"]): number | undefined {
  if (!usage || usage.inputTokens === undefined || usage.inputTokens <= 0) {
    return undefined;
  }
  if (usage.cachedInputTokens === undefined || usage.cachedInputTokens < 0) {
    return undefined;
  }
  return Math.min(1, usage.cachedInputTokens / usage.inputTokens);
}

function averageRate(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  return Number((values.reduce((sum, rate) => sum + rate, 0) / values.length).toFixed(4));
}

export function isExecutionSample(record: TelemetryRecord): boolean {
  return record.executionStarted !== false && record.status !== "queued" && record.status !== "running";
}

// Updating a live ledger must not re-parse and sort all past executions.
// Keep exact timings (including 0 ms) and support replacing a run after feedback.
class Timings {
  private values: number[] = [];

  change(value: number | undefined, delta: 1 | -1) {
    if (value === undefined) return;
    let lo = 0, hi = this.values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.values[mid]! <= value) lo = mid + 1;
      else hi = mid;
    }
    if (delta === 1) this.values.splice(lo, 0, value);
    else this.values.splice(lo - 1, 1);
  }

  median() {
    const n = this.values.length;
    if (!n) return;
    return Math.round((this.values[(n - 1) >> 1]! + this.values[n >> 1]!) / 2);
  }
}

export class ExecutionMetrics {
  private running = new Timings();
  private queued = new Timings();
  private cacheSum = 0;
  private cacheCount = 0;
  private counts = {
    totalRuns: 0, completedRuns: 0, failedRuns: 0, cancelledRuns: 0, timedOutRuns: 0,
    positiveFeedback: 0, negativeFeedback: 0, tooSlowCount: 0, overthinkingCount: 0,
    lowQualityCount: 0, wrongModelCount: 0
  };

  change({ status, feedback, timing, usage }: TelemetryRecord, delta: 1 | -1) {
    const c = this.counts;
    c.totalRuns += delta;
    if (status === "completed") c.completedRuns += delta;
    else if (status === "failed" || status === "stale") c.failedRuns += delta;
    else if (status === "cancelled") c.cancelledRuns += delta;
    else if (status === "timed_out") c.timedOutRuns += delta;
    this.running.change(timing?.runningMs, delta);
    this.queued.change(timing?.queuedMs, delta);
    const rate = computeCacheHitRate(usage);
    if (rate !== undefined) {
      this.cacheSum += rate * delta;
      this.cacheCount += delta;
    }
    if (feedback?.rating === "positive") c.positiveFeedback += delta;
    if (feedback?.rating === "negative") c.negativeFeedback += delta;
    if (!feedback) return;
    for (const tag of new Set(feedback.tags)) {
      if (tag === "too_slow") c.tooSlowCount += delta;
      else if (tag === "overthinking") c.overthinkingCount += delta;
      else if (tag === "low_quality") c.lowQualityCount += delta;
      else if (tag === "wrong_model") c.wrongModelCount += delta;
    }
  }

  snapshot() {
    const c = this.counts;
    return {
      ...c,
      successRate: c.totalRuns ? Number((c.completedRuns / c.totalRuns).toFixed(4)) : 0,
      medianRunningMs: this.running.median(),
      medianQueuedMs: this.queued.median(),
      avgCacheHitRate: this.cacheCount ? Number((this.cacheSum / this.cacheCount).toFixed(4)) : undefined
    };
  }
}

export function executionKey(record: TelemetryRecord) {
  return [record.backend, record.model, record.reasoningEffort].join("\0");
}

/** Both the ledger and task-specific calibration consume one merged record per run. */
export function summarizeModelExecutions(records: readonly TelemetryRecord[]) {
  const all = new ExecutionMetrics();
  const byPair = new Map<string, { rows: TelemetryRecord[]; metrics: ExecutionMetrics }>();
  for (const record of records) {
    if (!isExecutionSample(record)) continue;
    const key = executionKey(record);
    const group = byPair.get(key) ?? { rows: [], metrics: new ExecutionMetrics() };
    group.rows.push(record);
    group.metrics.change(record, 1);
    all.change(record, 1);
    byPair.set(key, group);
  }
  const groups = Array.from(byPair, ([key, { rows, metrics }]) => {
    const { backend, model, reasoningEffort } = rows[0]!;
    const stats: ModelPerformanceStats = { backend, model, reasoningEffort, ...metrics.snapshot() };
    return { key, rows, stats };
  });
  const { medianRunningMs, avgCacheHitRate } = all.snapshot();
  return { groups, medianRunningMs, avgCacheHitRate };
}

export interface EmpiricalLookup {
  stats?: ModelPerformanceStats;
  tooSlowCount: number;
  overthinkingCount: number;
  lowQualityCount: number;
  wrongModelCount: number;
  timeAdvantage?: number;
  tokenAdvantage?: number;
}

interface CalibrationTask {
  scenario: TaskScenario;
  complexity: TaskComplexity;
  minSamples: number;
}

const SUCCESS_PRIOR = 0.85;

function measuredTokens(usage: TelemetryRecord["usage"]): number | undefined {
  if (usage?.totalTokens) return usage.totalTokens;
  if (usage?.inputTokens === undefined || usage.outputTokens === undefined) return undefined;
  return usage.inputTokens + usage.outputTokens || undefined;
}

function relativeAdvantage(value?: number, reference?: number): number {
  if (value === undefined || reference === undefined) return 0;
  return (reference - value) / Math.max(1, value, reference);
}

function taskEmpiricalIndex(records: readonly TelemetryRecord[], task: CalibrationTask) {
  // The all-time summary mixes tasks. A sparse task should use its capability prior.
  const matching = records.filter(({ routingDecision: decision, profileId }) =>
    (decision?.scenario ?? profileId) === task.scenario &&
    (decision?.complexity === undefined || decision.complexity === task.complexity)
  );
  const { groups } = summarizeModelExecutions(matching);
  const times: number[] = [];
  const tokens: number[] = [];
  const pairs = groups.map(({ key, rows, stats }) => {
    // Only successful runs at the same difficulty are comparable. A fast failure
    // or an incomplete usage report must never create a resource advantage.
    const completed = rows.filter(row =>
      row.status === "completed" && row.routingDecision?.complexity === task.complexity
    );
    const duration = completed.flatMap(row => row.timing?.runningMs ?? []);
    const volume = completed.flatMap(row => measuredTokens(row.usage) ?? []);
    const rates = completed.flatMap(row => computeCacheHitRate(row.usage) ?? []);
    stats.avgCacheHitRate = rates.length >= task.minSamples ? averageRate(rates) : undefined;
    // Reuse the completion prior so short, unreliable runs cannot lower the peer baseline.
    const reliable = stats.successRate >= SUCCESS_PRIOR;
    const time = reliable && duration.length >= task.minSamples ? medianInt(duration) : undefined;
    const usage = reliable && volume.length >= task.minSamples ? medianInt(volume) : undefined;
    if (time !== undefined) times.push(time);
    if (usage !== undefined) tokens.push(usage);
    return { key, stats, time, usage };
  });
  // One median per pair avoids giving the most frequently used model extra votes.
  const timeRef = medianInt(times);
  const tokenRef = medianInt(tokens);
  const index = new Map<string, EmpiricalLookup>();
  for (const { key, stats, time, usage } of pairs) {
    const { tooSlowCount, overthinkingCount, lowQualityCount, wrongModelCount } = stats;
    index.set(key, {
      stats, tooSlowCount, overthinkingCount, lowQualityCount, wrongModelCount,
      timeAdvantage: relativeAdvantage(time, timeRef),
      tokenAdvantage: relativeAdvantage(usage, tokenRef)
    });
  }
  return index;
}

export function buildEmpiricalIndex(
  summary?: TelemetrySummary,
  recentRecords?: readonly TelemetryRecord[],
  task?: CalibrationTask
): Map<string, EmpiricalLookup> {
  if (task) return taskEmpiricalIndex(recentRecords ?? [], task);
  const map = new Map<string, EmpiricalLookup>();
  let summaryHasTagCounts = false;
  for (const stat of summary?.byModelEffort ?? []) {
    const key = `${stat.backend}\0${stat.model}\0${stat.reasoningEffort}`;
    const tooSlow = stat.tooSlowCount ?? 0;
    const overthinking = stat.overthinkingCount ?? 0;
    const lowQuality = stat.lowQualityCount ?? 0;
    const wrongModel = stat.wrongModelCount ?? 0;
    if (tooSlow + overthinking + lowQuality + wrongModel > 0) {
      summaryHasTagCounts = true;
    }
    map.set(key, {
      stats: stat,
      tooSlowCount: tooSlow,
      overthinkingCount: overthinking,
      lowQualityCount: lowQuality,
      wrongModelCount: wrongModel
    });
  }

  // Fallback for legacy summaries without per-tag aggregates
  if (!summaryHasTagCounts) {
    for (const rec of recentRecords ?? []) {
      if (!rec.feedback || rec.executionStarted === false) continue;
      const key = `${rec.backend}\0${rec.model}\0${rec.reasoningEffort}`;
      const entry = map.get(key) ?? {
        tooSlowCount: 0,
        overthinkingCount: 0,
        lowQualityCount: 0,
        wrongModelCount: 0
      };
      for (const tag of rec.feedback.tags) {
        if (tag === "too_slow") entry.tooSlowCount += 1;
        else if (tag === "overthinking") entry.overthinkingCount += 1;
        else if (tag === "low_quality") entry.lowQualityCount += 1;
        else if (tag === "wrong_model") entry.wrongModelCount += 1;
      }
      map.set(key, entry);
    }
  }

  return map;
}

export function computeEmpiricalDelta(
  lookup: EmpiricalLookup | undefined,
  minSamples: number,
  strategy: AutoRoutingStrategy
): { delta: number; note?: string } {
  if (!lookup?.stats || lookup.stats.totalRuns < Math.max(1, minSamples)) {
    return { delta: 0 };
  }
  const s = lookup.stats;
  const shrinkage = s.totalRuns / (s.totalRuns + 4);
  const successTerm = (s.successRate - SUCCESS_PRIOR) * 0.25;
  // Timeouts already lower the completion rate. Avoid a permanent fixed surcharge.
  const timeoutPenalty = (s.timedOutRuns / s.totalRuns) * 0.04;

  let cacheBonus = 0;
  if (s.avgCacheHitRate !== undefined && s.completedRuns >= 1) {
    if (s.avgCacheHitRate >= 0.7) {
      cacheBonus = strategy === "economy" || strategy === "fast" ? 0.022 : 0.015;
    } else if (s.avgCacheHitRate <= 0.05) {
      cacheBonus = -0.02;
    }
  }

  // Measure feedback prevalence per execution so a single noisy rating fades with evidence.
  const feedbackTerm = ((s.positiveFeedback - s.negativeFeedback) / (s.totalRuns + 1.5)) * 0.16;
  const speedWeight = strategy === "fast" || strategy === "economy"
    ? 0.08 : strategy === "balanced" ? 0.055 : 0.025;
  const qualityWeight = strategy === "quality" || strategy === "flagship" ? 0.09 : 0.065;
  const tagPenalty =
    Math.min(1, (lookup.tooSlowCount + lookup.overthinkingCount) / s.totalRuns) * speedWeight +
    Math.min(1, (lookup.lowQualityCount + lookup.wrongModelCount) / s.totalRuns) * qualityWeight;
  const { speed, cost } = TIER_PROFILES[strategy].weights;
  // Limit local resource evidence to 15% of the tier's existing speed and cost weights.
  const resourceTerm = 0.15 * (
    speed * (lookup.timeAdvantage ?? 0) + cost * (lookup.tokenAdvantage ?? 0)
  );
  const raw = shrinkage * (
    successTerm + feedbackTerm + resourceTerm + cacheBonus - timeoutPenalty - tagPenalty
  );
  const clamped = Math.max(-0.26, Math.min(0.16, Number(raw.toFixed(4))));

  if (Math.abs(clamped) < 0.005) {
    return { delta: 0 };
  }
  return {
    delta: clamped,
    note: `emp=${clamped >= 0 ? "+" : ""}${clamped.toFixed(2)} n=${s.totalRuns}`
  };
}

export interface CandidateScoreBreakdown {
  backend: string;
  model: string;
  reasoningEffort: string;
  score: number;
  priorScore: number;
  capabilityFloor: number;
  meetsCapabilityFloor: boolean;
  effortFit: number;
  speedScore: number;
  costScore: number;
  estCostUsd: number;
  estWallTimeSec: number;
  withinTierBudget: boolean;
  empiricalDelta: number;
  sampleRuns: number;
  successRate?: number;
  reason: string;
  capability: ModelCapabilityEntry;
}

export function scoreCandidateCombination(params: {
  backend: string;
  capability: ModelCapabilityEntry;
  effort: string;
  scenario: TaskScenario;
  complexity: TaskComplexity;
  strategy: AutoRoutingStrategy;
  hostRole?: HostRole;
  enableEmpiricalCalibration: boolean;
  empiricalMinSamples: number;
  empiricalLookup?: EmpiricalLookup;
}): CandidateScoreBreakdown {
  const {
    backend,
    capability,
    effort,
    scenario,
    complexity,
    strategy,
    hostRole = "sub-full",
    enableEmpiricalCalibration,
    empiricalMinSamples,
    empiricalLookup
  } = params;

  const tier = TIER_PROFILES[strategy] ?? TIER_PROFILES.balanced;
  const baseWeights = tier.weights;
  // Complexity-coupled weight modulation: shift weight from speed/cost toward capability on high/extreme tasks,
  // and toward speed/cost on trivial low-complexity lookups while preserving sum(weights) === 1.0.
  const capShiftRaw =
    complexity === "extreme"
      ? 0.12
      : complexity === "high"
        ? 0.06
        : complexity === "low"
          ? -0.06
          : 0;
  const maxDrain = baseWeights.speed + baseWeights.cost - 0.02;
  const capShift =
    capShiftRaw > 0
      ? Math.min(capShiftRaw, Math.max(0, maxDrain))
      : Math.max(capShiftRaw, -(baseWeights.capability - 0.18));
  const drainRatio =
    baseWeights.speed + baseWeights.cost > 0
      ? baseWeights.speed / (baseWeights.speed + baseWeights.cost)
      : 0.5;
  const weights = {
    capability: baseWeights.capability + capShift,
    effortFit: baseWeights.effortFit,
    speed: Math.max(0.01, baseWeights.speed - capShift * drainRatio),
    cost: Math.max(0.01, baseWeights.cost - capShift * (1 - drainRatio))
  };
  const effScores = resolveEffortAdjustedScores(capability, effort);
  const scenarioRaw = effScores[scenario];
  const effortFit = computeEffortFit(effort, scenario, complexity, hostRole, strategy);
  const scenarioBonus = capability.recommendedScenarios.includes(scenario) ? 0.03 : 0;
  const nativeBonus = isFirstPartyCliForModel(backend, capability.model) ? 0.018 : 0;

  // 1. Quantitative complexity capability floor gate.
  const capabilityFloor = tier.capabilityFloors[complexity];
  const floorGap = Math.max(0, capabilityFloor - scenarioRaw);
  const floorPenalty = floorGap > 0 ? Math.min(0.32, floorGap * 0.018) : 0;
  const lightweightHighComplexityPenalty =
    (complexity === "high" || complexity === "extreme") && isLightweightModelEntry(capability)
      ? 0.1
      : 0;
  const meetsCapabilityFloor = floorGap === 0 && lightweightHighComplexityPenalty === 0;

  // 2. Quantitative benchmark cost & tier budget ceiling.
  const estCostUsd = estimateBenchmarkCostUsd(capability, effort);
  const estWallTimeSec = estimateBenchmarkWallSec(capability, effort);
  const withinTierBudget =
    tier.budgetUsd === undefined || estCostUsd <= tier.budgetUsd;
  const budgetPenalty =
    tier.budgetUsd !== undefined && estCostUsd > tier.budgetUsd
      ? Math.min(
          0.22,
          Math.log2(estCostUsd / tier.budgetUsd) * (strategy === "economy" ? 0.11 : 0.06)
        )
      : 0;

  const emp = enableEmpiricalCalibration
    ? computeEmpiricalDelta(empiricalLookup, empiricalMinSamples, strategy)
    : { delta: 0 };

  const effMap = capability.effortScores;
  const lowerEff = effort.toLowerCase();
  const hasDirectEffortMeasurement = Boolean(effMap && effMap[lowerEff]);
  let extrapolationPenalty = 0;
  if (effMap && Object.keys(effMap).length > 0 && !hasDirectEffortMeasurement) {
    const targetRank = getReasoningEffortRank(lowerEff);
    let minDist = Infinity;
    for (const k of Object.keys(effMap)) {
      minDist = Math.min(minDist, Math.abs(getReasoningEffortRank(k) - targetRank));
    }
    // Pessimism under uncertainty: penalize distant extrapolation from single-effort data
    // (e.g. max-only models extrapolated 3–4 ranks down to low/medium).
    extrapolationPenalty = Math.min(0.05, Math.max(0, minDist - 1) * 0.015);
  }
  const directEffortBonus = hasDirectEffortMeasurement ? 0.012 : 0;

  const totalScore = Number(
    (
      (scenarioRaw / 100) * weights.capability +
      effortFit * weights.effortFit +
      (effScores.speed / 100) * weights.speed +
      (effScores.costEfficiency / 100) * weights.cost +
      scenarioBonus +
      nativeBonus +
      directEffortBonus -
      extrapolationPenalty -
      floorPenalty -
      lightweightHighComplexityPenalty -
      budgetPenalty +
      emp.delta
    ).toFixed(4)
  );

  const parts = [
    `Q=${Math.round(scenarioRaw)}${meetsCapabilityFloor ? "" : `<${capabilityFloor}`}`,
    `fit=${effortFit.toFixed(2)}`,
    `spd=${Math.round(effScores.speed)}`,
    `~$${estCostUsd.toFixed(2)}`
  ];
  if (emp.note) parts.push(emp.note);

  return {
    backend,
    model: capability.model,
    reasoningEffort: effort,
    score: totalScore,
    priorScore: Math.round(scenarioRaw),
    capabilityFloor,
    meetsCapabilityFloor,
    effortFit,
    speedScore: Math.round(effScores.speed),
    costScore: Math.round(effScores.costEfficiency),
    estCostUsd,
    estWallTimeSec,
    withinTierBudget,
    empiricalDelta: emp.delta,
    sampleRuns: enableEmpiricalCalibration ? empiricalLookup?.stats?.totalRuns ?? 0 : 0,
    ...(enableEmpiricalCalibration && empiricalLookup?.stats
      ? { successRate: empiricalLookup.stats.successRate }
      : {}),
    reason: parts.join(" "),
    capability
  };
}
