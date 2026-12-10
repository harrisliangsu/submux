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

export const STRATEGY_WEIGHTS: Record<
  AutoRoutingStrategy,
  { capability: number; effortFit: number; speed: number; cost: number }
> = {
  balanced: { capability: 0.46, effortFit: 0.28, speed: 0.18, cost: 0.08 },
  quality: { capability: 0.62, effortFit: 0.26, speed: 0.08, cost: 0.04 },
  fast: { capability: 0.28, effortFit: 0.22, speed: 0.36, cost: 0.14 }
};

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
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

export function applyReasoningEffortCurve(
  base: ModelCapabilityScores,
  effort: string
): ModelCapabilityScores {
  const rank = getReasoningEffortRank(effort);
  const deltas: Record<
    number,
    { coding: number; review: number; research: number; testing: number; speed: number; cost: number }
  > = {
    0: { coding: -11, review: -15, research: -3, testing: -8, speed: 16, cost: 16 },
    1: { coding: -6, review: -10, research: 2, testing: -3, speed: 12, cost: 12 },
    2: { coding: -2, review: -4, research: 1, testing: 1, speed: 5, cost: 5 },
    3: { coding: 2, review: 1, research: 0, testing: 2, speed: -4, cost: -4 },
    4: { coding: 4, review: 4, research: -1, testing: 1, speed: -11, cost: -10 },
    5: { coding: 5, review: 6, research: -2, testing: 0, speed: -17, cost: -16 },
    6: { coding: 5.5, review: 7, research: -3, testing: -1, speed: -24, cost: -22 }
  };
  const d = deltas[rank] ?? deltas[2]!;
  return {
    coding: clampScore(base.coding + d.coding),
    review: clampScore(base.review + d.review),
    research: clampScore(base.research + d.research),
    testing: clampScore(base.testing + d.testing),
    speed: clampScore(base.speed + d.speed),
    costEfficiency: clampScore(base.costEfficiency + d.cost)
  };
}

export function targetEffortRankFor(
  scenario: TaskScenario,
  complexity: TaskComplexity,
  hostRole: HostRole = "sub-full"
): number {
  let base: number;
  if (complexity === "low") {
    base = scenario === "research" ? 1 : 1.3;
  } else if (complexity === "medium") {
    if (scenario === "research") base = 1.5;
    else if (scenario === "review") base = 2.8;
    else base = 2.2;
  } else if (complexity === "high") {
    if (scenario === "review") base = 4.2;
    else if (scenario === "research") base = 2.5;
    else base = 3.2;
  } else {
    if (scenario === "review") base = 5.0;
    else if (scenario === "research") base = 3.2;
    else base = 4.3;
  }

  // Adjust subagent target reasoning effort based on host/subagent division of labor:
  // - host-plan-sub-exec: host already planned/reasoned -> subagent executes with lighter thinking
  // - collaborative: shared load -> slight reduction on heavy execution turns
  // - sub-full: subagent owns both thinking & execution -> full effort target
  if (hostRole === "host-plan-sub-exec") {
    const reduction = scenario === "review" ? 0.5 : 1.0;
    return Math.max(1.0, Number((base - reduction).toFixed(2)));
  }
  if (hostRole === "collaborative") {
    const reduction = complexity === "high" || complexity === "extreme" ? 0.35 : 0.15;
    return Math.max(1.0, Number((base - reduction).toFixed(2)));
  }
  return base;
}

export function computeEffortFit(
  effort: string,
  scenario: TaskScenario,
  complexity: TaskComplexity,
  hostRole: HostRole = "sub-full"
): number {
  const rank = getReasoningEffortRank(effort);
  const target = targetEffortRankFor(scenario, complexity, hostRole);
  const dist = Math.abs(rank - target);
  const asymmetry = complexity === "low" && rank > target ? 1.35 : 1.0;
  return Math.max(0.15, Number((1 - Math.min(0.85, dist * 0.24 * asymmetry)).toFixed(4)));
}

export interface EmpiricalLookup {
  stats?: ModelPerformanceStats;
  tooSlowCount: number;
  overthinkingCount: number;
  lowQualityCount: number;
  wrongModelCount: number;
}

export function buildEmpiricalIndex(
  summary?: TelemetrySummary,
  recentRecords?: readonly TelemetryRecord[]
): Map<string, EmpiricalLookup> {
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
      if (!rec.feedback) continue;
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
  if (!lookup?.stats || lookup.stats.totalRuns < minSamples) {
    return { delta: 0 };
  }
  const s = lookup.stats;
  const shrinkage = s.totalRuns / (s.totalRuns + 4);
  const successTerm = (s.successRate - 0.85) * 0.25;
  const totalFb = s.positiveFeedback + s.negativeFeedback;
  const feedbackTerm =
    totalFb > 0 ? ((s.positiveFeedback - s.negativeFeedback) / (totalFb + 1.5)) * 0.16 : 0;

  const speedPenaltyWeight = strategy === "fast" ? 0.08 : strategy === "balanced" ? 0.055 : 0.025;
  const qualityPenaltyWeight = strategy === "quality" ? 0.09 : 0.065;
  const tagPenalty =
    (lookup.tooSlowCount + lookup.overthinkingCount) * speedPenaltyWeight +
    (lookup.lowQualityCount + lookup.wrongModelCount) * qualityPenaltyWeight;

  const raw = shrinkage * (successTerm + feedbackTerm) - Math.min(0.18, tagPenalty);
  const clamped = Math.max(-0.22, Math.min(0.16, Number(raw.toFixed(4))));

  if (Math.abs(clamped) < 0.005) {
    return { delta: 0 };
  }
  return {
    delta: clamped,
    note: `emp=${clamped >= 0 ? "+" : ""}${clamped.toFixed(2)}`
  };
}

export interface CandidateScoreBreakdown {
  backend: string;
  model: string;
  reasoningEffort: string;
  score: number;
  priorScore: number;
  effortFit: number;
  speedScore: number;
  costScore: number;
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

  const weights = STRATEGY_WEIGHTS[strategy];
  const curvedScores = applyReasoningEffortCurve(capability.scores, effort);
  const measuredEffort = capability.effortScores?.[effort.toLowerCase()];
  const effScores: ModelCapabilityScores = measuredEffort
    ? {
        coding: measuredEffort.coding ?? curvedScores.coding,
        review: measuredEffort.review ?? curvedScores.review,
        research: measuredEffort.research ?? curvedScores.research,
        testing: measuredEffort.testing ?? curvedScores.testing,
        speed: measuredEffort.speed ?? curvedScores.speed,
        costEfficiency: measuredEffort.costEfficiency ?? curvedScores.costEfficiency
      }
    : curvedScores;
  const scenarioRaw = effScores[scenario];
  const effortFit = computeEffortFit(effort, scenario, complexity, hostRole);
  const scenarioBonus = capability.recommendedScenarios.includes(scenario) ? 0.035 : 0;

  const emp = enableEmpiricalCalibration
    ? computeEmpiricalDelta(empiricalLookup, empiricalMinSamples, strategy)
    : { delta: 0 };

  const totalScore = Number(
    (
      (scenarioRaw / 100) * weights.capability +
      effortFit * weights.effortFit +
      (effScores.speed / 100) * weights.speed +
      (effScores.costEfficiency / 100) * weights.cost +
      scenarioBonus +
      emp.delta
    ).toFixed(4)
  );

  const parts = [
    `prior=${Math.round(scenarioRaw)}`,
    `fit=${effortFit.toFixed(2)}`,
    `spd=${Math.round(effScores.speed)}`
  ];
  if (emp.note) parts.push(emp.note);

  return {
    backend,
    model: capability.model,
    reasoningEffort: effort,
    score: totalScore,
    priorScore: Math.round(scenarioRaw),
    effortFit,
    speedScore: Math.round(effScores.speed),
    costScore: Math.round(effScores.costEfficiency),
    empiricalDelta: emp.delta,
    sampleRuns: empiricalLookup?.stats?.totalRuns ?? 0,
    ...(empiricalLookup?.stats ? { successRate: empiricalLookup.stats.successRate } : {}),
    reason: parts.join(" "),
    capability
  };
}
