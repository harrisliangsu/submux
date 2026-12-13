import { batchSpan } from "../shared/performance.js";
import { weightedSaving } from "../shared/routing-score.js";
import type { AutoRoutingStrategy, ObjectiveEvidence, TelemetryRecord } from "../shared/types.js";

type Measure = { wallMs: number; totalTokens: number };
type Comparison = { groups: Measure; single: Measure; rated: number; accepted?: number; workers: number };

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.ceil(xs.length / 2) - 1]!;

// Give each distinct scope one vote. Use a conservative lower median for its
// batches and the worst measured follow-up per metric. Never impute a zero.
export function compareScope(history: TelemetryRecord[][], later: TelemetryRecord[]): Comparison | undefined {
  if (!later.length) return;
  const rows = [...history.flat(), ...later];
  if (rows.some(r => !positive(r.timing?.totalMs ?? NaN) || !positive(r.usage?.totalTokens ?? NaN))) return;
  const times = history.map(pair => batchSpan(pair, pair[0]!) ?? NaN);
  const tokens = history.map(pair => pair.reduce((sum, r) => sum + r.usage!.totalTokens!, 0));
  if (!times.every(positive) || !tokens.every(positive)) return;
  return {
    groups: { wallMs: median(times), totalTokens: median(tokens) },
    single: { wallMs: Math.max(...later.map(r => r.timing!.totalMs!)),
      totalTokens: Math.max(...later.map(r => r.usage!.totalTokens!)) },
    rated: rows.filter(r => r.feedback?.rating === "positive").length,
    accepted: rows.filter(r => !r.feedback && r.planVerdict?.status === "accepted").length,
    workers: rows.length
  };
}

// Operational failures, drift and negative feedback are filtered before scoring.
// Keep user ratings and host decisions distinct. Each worker contributes at most once.
export function assessObjectives(pairs: Comparison[], strategy: AutoRoutingStrategy) {
  const sum = (f: (p: Comparison) => number) => pairs.reduce((n, p) => n + f(p), 0);
  const saved = (key: keyof Measure) => 1 - sum(p => p.single[key]) / sum(p => p.groups[key]);
  const time = saved("wallMs"), volume = saved("totalTokens");
  const rated = sum(p => p.rated), workers = sum(p => p.workers);
  const accepted = sum(p => p.accepted ?? 0);
  const covered = rated + accepted;
  const evidence: ObjectiveEvidence = {
    strategy, timeSavedPct: Math.round(time * 1000) / 10, tokensSavedPct: Math.round(volume * 1000) / 10,
    rated, ...(accepted ? { accepted } : {}), workers, quality: !covered ? "unknown" : covered === workers ? "positive" : "partial"
  };
  const qualityFirst = strategy === "quality" || strategy === "flagship";
  if (qualityFirst && covered !== workers) return { evidence, hold: "quality" as const };
  const scores = pairs.map(p => weightedSaving(strategy, p.groups, p.single));
  const consistent = scores.filter(x => x > 0).length > pairs.length / 2 &&
    scores.reduce((a, b) => a + b, 0) > 0;
  const improves = strategy === "economy" ? pairs.every(p => p.single.totalTokens < p.groups.totalTokens)
    : strategy === "fast" ? pairs.every(p => p.single.wallMs < p.groups.wallMs)
    : time >= 0 && volume >= 0 && (time > 0 || volume > 0);
  if (!consistent || !improves) return { evidence, hold: "tradeoff" as const };
  return { evidence };
}
