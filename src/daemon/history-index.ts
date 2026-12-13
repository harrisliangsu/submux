import { ExecutionMetrics, executionKey, isExecutionSample } from "../shared/routing-score.js";
import type { TelemetryRecord, TelemetrySummary } from "../shared/types.js";

// Always filter before windowing. Cancelling a queued job must not evict a routing sample.
function insert(window: TelemetryRecord[], row: TelemetryRecord) {
  let lo = 0, hi = window.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (window[mid]!.recordedAt >= row.recordedAt) lo = mid + 1;
    else hi = mid;
  }
  if (lo < 500) window.splice(lo, 0, row);
  if (window.length > 500) window.pop();
}

export class HistoryIndex {
  entries = 0;
  private runs = new Map<string, TelemetryRecord>();
  private executions = new ExecutionMetrics();
  private models = new Map<string, { metrics: ExecutionMetrics; backend: string; model: string; reasoningEffort: string }>();
  private recent: TelemetryRecord[] = [];
  private executed: TelemetryRecord[] = [];
  private cached?: TelemetrySummary;
  private counts = { completedRuns: 0, unstartedRuns: 0, positiveFeedback: 0, negativeFeedback: 0 };

  get(id: string) { return this.runs.get(id); }

  add(row: TelemetryRecord) {
    this.entries++;
    const prior = this.runs.get(row.runId);
    if (row.kind === "plan_verdict") {
      // Host decisions never increment execution counts or substitute for user ratings.
      if (!prior || !row.planVerdict) return;
      const next = { ...prior, planVerdict: row.planVerdict };
      this.runs.set(row.runId, next);
      for (const list of [this.recent, this.executed]) {
        const i = list.indexOf(prior);
        if (i >= 0) list[i] = next;
      }
      return;
    }
    this.cached = undefined;
    if (prior) {
      this.change(prior, -1);
      const next = row.kind === "run_feedback" ? { ...prior, feedback: row.feedback }
        : { ...row, feedback: row.feedback ?? prior.feedback };
      this.runs.set(row.runId, next);
      this.change(next, 1);
      if (row.kind === "run_feedback") {
        for (const list of [this.recent, this.executed]) {
          const index = list.indexOf(prior);
          if (index >= 0) list[index] = next;
        }
      } else {
        // A replaced outcome (e.g. crash repair) may change its timestamp or eligibility.
        this.recent = [];
        this.executed = [];
        for (const r of this.runs.values()) this.insert(r);
      }
    } else {
      this.runs.set(row.runId, row);
      this.change(row, 1);
      this.insert(row);
    }
  }

  private insert(row: TelemetryRecord) {
    insert(this.recent, row);
    if (isExecutionSample(row)) insert(this.executed, row);
  }

  private change(row: TelemetryRecord, delta: 1 | -1) {
    if (row.status === "completed") this.counts.completedRuns += delta;
    if (row.executionStarted === false) this.counts.unstartedRuns += delta;
    if (row.feedback?.rating === "positive") this.counts.positiveFeedback += delta;
    if (row.feedback?.rating === "negative") this.counts.negativeFeedback += delta;
    if (!isExecutionSample(row)) return;
    this.executions.change(row, delta);
    const key = executionKey(row);
    const { backend, model, reasoningEffort } = row;
    const group = this.models.get(key) ?? { backend, model, reasoningEffort, metrics: new ExecutionMetrics() };
    group.metrics.change(row, delta);
    this.models.set(key, group);
  }

  list(limit: number, executedOnly = false) {
    return (executedOnly ? this.executed : this.recent).slice(0, Math.max(1, Math.min(limit, 500)));
  }

  summary(): TelemetrySummary {
    if (this.cached) return this.cached;
    const { medianRunningMs, avgCacheHitRate } = this.executions.snapshot();
    const totalRuns = this.runs.size;
    return this.cached = {
      totalRuns, ...this.counts,
      successRate: totalRuns ? Number((this.counts.completedRuns / totalRuns).toFixed(4)) : 0,
      medianRunningMs, avgCacheHitRate,
      byModelEffort: Array.from(this.models.values(), ({ metrics, ...identity }) => ({
        ...identity, ...metrics.snapshot()
      })).filter(m => m.totalRuns).sort((a, b) => b.totalRuns - a.totalRuns || a.model.localeCompare(b.model))
    };
  }
}
