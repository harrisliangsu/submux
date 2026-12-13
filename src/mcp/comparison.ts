import { z } from "zod";
import { STRATEGY_WEIGHTS } from "../shared/routing-score.js";
import { isTerminalRunStatus, type RunRecord, type SubmuxConfig } from "../shared/types.js";

const Outcome = z.object({
  accepted: z.boolean(),
  wallMs: z.number().int().positive(),
  totalTokens: z.number().int().positive().optional(),
  reworked: z.boolean().optional()
});

export const ComparisonSchema = z.object({
  groups: z.array(z.array(z.number().int().nonnegative().max(63)).min(1).max(64)).min(2).max(64),
  pairs: z.array(z.object({
    id: z.string().trim().min(1).max(96),
    direct: Outcome,
    delegated: Outcome
  })).min(1).max(50)
}).describe("Optional observed direct vs delegated trials for these exact path index groups. Match tasks, checks, model, permissions and timing boundaries. Include failures. Never invent samples.");

const partition = (groups: number[][]) =>
  groups.map(g => [...g].sort((a, b) => a - b).join(",")).sort().join("|");

// Require both a strict majority and a net gain. One slow outlier must not
// decide an otherwise faster option, or hide an aggregate regression.
function advantage(savings: number[]) {
  const total = savings.reduce((a, b) => a + b, 0);
  const direction = Math.sign(total);
  const wins = savings.filter(n => Math.sign(n) === direction).length;
  return direction && wins > savings.length / 2 ? direction : 0;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i]! : sorted[i - 1]! / 2 + sorted[i]! / 2;
}

// Express both differences on the same bounded scale. Swapping the arms
// changes the sign, and a very long run cannot outweigh the rest by itself.
const relative = (a: number, b: number) => (a - b) / Math.max(a, b);

export function compareOutcomes(input: z.infer<typeof ComparisonSchema>, groups: number[][],
  routing: SubmuxConfig["routing"]) {
  const { pairs } = input;
  const { strategy, empiricalMinSamples: minimum } = routing;
  const info = { strategy, samples: pairs.length, minimum };
  const neutral = { ...info, prefer: "neutral" };
  if (partition(input.groups) !== partition(groups)) return { ...neutral, reason: "different_groups" };
  if (new Set(pairs.map(p => p.id)).size !== pairs.length) return { ...neutral, reason: "duplicate_pair" };
  if (pairs.length < minimum) return { ...neutral, reason: "few_pairs" };

  const counts = (arm: "direct" | "delegated") => ({
    accepted: pairs.filter(p => p[arm].accepted).length,
    reworked: pairs.filter(p => p[arm].reworked).length,
    reworkKnown: pairs.filter(p => p[arm].reworked !== undefined).length
  });
  const direct = counts("direct"), delegated = counts("delegated");
  const quality = { ...info, direct, delegated };
  // Never count fast failures as savings. Do not drop rejected pairs.
  if (direct.accepted < pairs.length || delegated.accepted < pairs.length) {
    const prefer = direct.accepted === pairs.length ? "direct" :
      delegated.accepted === pairs.length ? "delegated" : "neutral";
    return { ...quality, prefer, reason: "acceptance" };
  }

  const time = pairs.map(p => p.direct.wallMs - p.delegated.wallMs);
  const tokens = pairs.flatMap(({ direct: a, delegated: b }) =>
    a.totalTokens !== undefined && b.totalTokens !== undefined ? [a.totalTokens - b.totalTokens] : []);
  const known = tokens.length === pairs.length;
  const summary = { ...quality, medianSavedMs: median(time), tokenPairs: tokens.length,
    ...(known ? { medianSavedTokens: median(tokens) } : {}) };
  if (direct.reworkKnown || delegated.reworkKnown) {
    if (direct.reworkKnown !== pairs.length || delegated.reworkKnown !== pairs.length) {
      return { ...summary, prefer: "neutral", reason: "partial_rework" };
    }
    if (direct.reworked !== delegated.reworked) {
      return { ...summary, prefer: direct.reworked < delegated.reworked ? "direct" : "delegated", reason: "rework" };
    }
  }
  if (strategy === "quality" || strategy === "flagship") {
    return { ...summary, prefer: "neutral", reason: "same_quality" };
  }
  if (!known && strategy !== "fast") return { ...summary, prefer: "neutral", reason: "partial_usage" };

  const speed = advantage(time), volume = known ? advantage(tokens) : 0;
  const gain = strategy === "fast" ? speed : strategy === "economy" ? volume :
    speed === volume ? speed : 0;
  if (gain && known && strategy !== "balanced") {
    const weights = STRATEGY_WEIGHTS[strategy];
    const weighted = pairs.map(({ direct: a, delegated: b }) =>
      weights.speed * relative(a.wallMs, b.wallMs) +
      weights.cost * relative(a.totalTokens!, b.totalTokens!));
    // A small win on the primary metric can come with a much larger loss
    // on the other. Keep the existing scope advice when they disagree.
    if (advantage(weighted) !== gain) return { ...summary, prefer: "neutral", reason: "tradeoff" };
  }
  return { ...summary, prefer: gain > 0 ? "delegated" : gain < 0 ? "direct" : "neutral",
    reason: gain ? strategy : speed * volume < 0 ? "tradeoff" : "inconclusive" };
}

// A wait can contain several parallel workers and earlier attempts. Count each
// ID once. These observations stop at worker completion, before host acceptance.
export function executionSummary(rows: RunRecord[]) {
  const runs = [...new Map(rows.map(r => [r.runId, r])).values()];
  if (!runs.length || runs.some(r => !isTerminalRunStatus(r.status))) return;
  let start = Infinity, end = -Infinity, tokenRuns = 0, sum = 0;
  for (const run of runs) {
    const queued = Date.parse(run.enqueuedAt), finished = Date.parse(run.finishedAt ?? "");
    start = Math.min(start, queued);
    end = finished < queued ? NaN : Math.max(end, finished);
    const tokens = run.usage?.totalTokens;
    if (tokens !== undefined) {
      tokenRuns++;
      sum += tokens;
    }
  }
  return { runs: runs.length, completed: runs.filter(r => r.status === "completed").length,
    ...(Number.isFinite(end - start) ? { queueToFinishMs: end - start } : {}),
    tokenRuns, ...(tokenRuns === runs.length && Number.isSafeInteger(sum) ? { totalTokens: sum } : {}) };
}
