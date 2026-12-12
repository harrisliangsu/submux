import fs from "node:fs";
import path from "node:path";
import { TelemetryRecordSchema } from "../shared/schema.js";
import type {
  ModelPerformanceStats,
  RoutingDecision,
  RunFeedback,
  RunRecord,
  TelemetryRecord,
  TelemetrySummary
} from "../shared/types.js";

/**
 * Strips free-text notes/reasons that could contain user prompts, stderr,
 * or sensitive tokens while retaining all structured routing metrics.
 */
function sanitizeRoutingDecisionForTelemetry(decision: RoutingDecision): RoutingDecision {
  return {
    triggerMode: decision.triggerMode,
    ...(decision.routingMode ? { routingMode: decision.routingMode } : {}),
    source: decision.source,
    decisionMs: decision.decisionMs,
    ...(decision.scenario ? { scenario: decision.scenario } : {}),
    ...(decision.complexity ? { complexity: decision.complexity } : {}),
    ...(decision.confidence !== undefined ? { confidence: decision.confidence } : {}),
    callerOverrodeModel: decision.callerOverrodeModel,
    callerOverrodeEffort: decision.callerOverrodeEffort,
    ...(decision.permissionClampedFrom ? { permissionClampedFrom: decision.permissionClampedFrom } : {}),
    permissionClampedTo: decision.permissionClampedTo,
    ...(decision.fallbackReason ? { fallbackReason: "fallback" } : {}),
    reason: `${decision.source}:${decision.scenario ?? "default"}/${decision.complexity ?? "medium"}`,
    candidates: decision.candidates.map((c) => ({
      ...(c.profileId ? { profileId: c.profileId } : {}),
      backend: c.backend,
      model: c.model,
      reasoningEffort: c.reasoningEffort,
      ...(c.score !== undefined ? { score: c.score } : {}),
      selected: c.selected
    }))
  };
}

function sanitizeFeedbackForTelemetry(feedback: RunFeedback): RunFeedback {
  return {
    rating: feedback.rating,
    tags: [...feedback.tags],
    submittedAt: feedback.submittedAt
  };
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

function computeCacheHitRate(usage?: RunRecord["usage"]): number | undefined {
  if (!usage || usage.inputTokens === undefined || usage.inputTokens <= 0) {
    return undefined;
  }
  if (usage.cachedInputTokens === undefined || usage.cachedInputTokens < 0) {
    return undefined;
  }
  return Math.min(1, usage.cachedInputTokens / usage.inputTokens);
}

interface AggregatedRunOutcome {
  outcome: TelemetryRecord;
  feedback?: RunFeedback;
}

/** Older ledgers omitted startedAt. Only exclude recognizable queue outcomes. */
function isLegacyQueueOutcome(record: TelemetryRecord): boolean {
  const { timing } = record;
  if (record.usage || record.activity || timing?.runningMs !== undefined || timing?.firstEventMs !== undefined) {
    return false;
  }
  if (record.status === "cancelled") {
    return timing?.queuedMs !== undefined && timing.totalMs === timing.queuedMs;
  }
  // On crash recovery, a run that reached "running" already has queuedMs.
  return record.status === "stale" && record.errorCode === "STALE_AFTER_CRASH" && !timing;
}

/**
 * Append-only local decision & execution telemetry ledger (`~/.submux/telemetry.ndjson`).
 *
 * Intentionally decoupled from `state.json` and `events/*.ndjson` so clicking
 * "Clear Finished" in the Queue UI does not erase historical calibration data,
 * while strictly omitting raw prompts, code diffs, and secrets.
 */
export class TelemetryLedger {
  public readonly filePath: string;

  constructor(dataDir: string) {
    const resolvedDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(resolvedDir, "telemetry.ndjson");
  }

  public recordRunOutcome(run: RunRecord): TelemetryRecord {
    const entry = TelemetryRecordSchema.parse({
      schemaVersion: 1,
      recordedAt: run.finishedAt ?? new Date().toISOString(),
      kind: "run_outcome",
      executionStarted: run.startedAt !== undefined,
      runId: run.runId,
      sessionId: run.sessionId,
      turnIndex: run.turnIndex,
      ...(run.profileId ? { profileId: run.profileId } : {}),
      backend: run.backend,
      model: run.model,
      reasoningEffort: run.reasoningEffort,
      permission: run.permission,
      status: run.status,
      ...(run.errorCode ? { errorCode: run.errorCode } : {}),
      ...(run.routingDecision
        ? { routingDecision: sanitizeRoutingDecisionForTelemetry(run.routingDecision) }
        : {}),
      ...(run.timing ? { timing: run.timing } : {}),
      ...(run.usage ? { usage: run.usage } : {}),
      ...(run.activity ? { activity: run.activity } : {}),
      ...(run.feedback ? { feedback: sanitizeFeedbackForTelemetry(run.feedback) } : {})
    });
    this.appendLine(entry);
    return entry;
  }

  public recordFeedback(run: RunRecord, feedback: RunFeedback): TelemetryRecord {
    const entry = TelemetryRecordSchema.parse({
      schemaVersion: 1,
      recordedAt: feedback.submittedAt,
      kind: "run_feedback",
      executionStarted: run.startedAt !== undefined,
      runId: run.runId,
      sessionId: run.sessionId,
      turnIndex: run.turnIndex,
      ...(run.profileId ? { profileId: run.profileId } : {}),
      backend: run.backend,
      model: run.model,
      reasoningEffort: run.reasoningEffort,
      permission: run.permission,
      status: run.status,
      ...(run.errorCode ? { errorCode: run.errorCode } : {}),
      ...(run.routingDecision
        ? { routingDecision: sanitizeRoutingDecisionForTelemetry(run.routingDecision) }
        : {}),
      ...(run.timing ? { timing: run.timing } : {}),
      ...(run.usage ? { usage: run.usage } : {}),
      ...(run.activity ? { activity: run.activity } : {}),
      feedback: sanitizeFeedbackForTelemetry(feedback)
    });
    this.appendLine(entry);
    return entry;
  }

  public readAllEntries(): TelemetryRecord[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const content = fs.readFileSync(this.filePath, "utf8");
    const entries: TelemetryRecord[] = [];
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = TelemetryRecordSchema.parse(JSON.parse(trimmed));
        if (entry.executionStarted === undefined && isLegacyQueueOutcome(entry)) {
          entry.executionStarted = false;
        }
        entries.push(entry);
      } catch {
        // Ignore truncated or corrupt lines from abrupt crashes.
      }
    }
    return entries;
  }

  public listRecent(limit = 50): TelemetryRecord[] {
    const merged = this.collapseByRunId();
    const list = merged.map((item) => ({
      ...item.outcome,
      ...(item.feedback ? { feedback: item.feedback } : {})
    }));
    list.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    return list.slice(0, Math.max(1, Math.min(limit, 500)));
  }

  public getSummary(): TelemetrySummary {
    const merged = this.collapseByRunId();

    let totalRuns = 0;
    let unstartedRuns = 0;
    let completedRuns = 0;
    let positiveFeedback = 0;
    let negativeFeedback = 0;
    const allRunningMs: number[] = [];
    const allCacheRates: number[] = [];

    const groups = new Map<
      string,
      {
        backend: string;
        model: string;
        reasoningEffort: string;
        totalRuns: number;
        completedRuns: number;
        failedRuns: number;
        cancelledRuns: number;
        timedOutRuns: number;
        runningMs: number[];
        queuedMs: number[];
        cacheRates: number[];
        positiveFeedback: number;
        negativeFeedback: number;
        tooSlowCount: number;
        overthinkingCount: number;
        lowQualityCount: number;
        wrongModelCount: number;
      }
    >();

    for (const { outcome, feedback } of merged) {
      totalRuns++;
      if (outcome.status === "completed") completedRuns++;
      if (feedback?.rating === "positive") positiveFeedback++;
      if (feedback?.rating === "negative") negativeFeedback++;

      // Workload totals include queue cancellations. Calibration measures execution only.
      if (outcome.executionStarted === false) {
        unstartedRuns++;
        continue;
      }

      if (outcome.timing?.runningMs !== undefined) {
        allRunningMs.push(outcome.timing.runningMs);
      }
      const cacheRate = computeCacheHitRate(outcome.usage);
      if (cacheRate !== undefined) {
        allCacheRates.push(cacheRate);
      }

      const key = `${outcome.backend}\0${outcome.model}\0${outcome.reasoningEffort}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          backend: outcome.backend,
          model: outcome.model,
          reasoningEffort: outcome.reasoningEffort,
          totalRuns: 0,
          completedRuns: 0,
          failedRuns: 0,
          cancelledRuns: 0,
          timedOutRuns: 0,
          runningMs: [],
          queuedMs: [],
          cacheRates: [],
          positiveFeedback: 0,
          negativeFeedback: 0,
          tooSlowCount: 0,
          overthinkingCount: 0,
          lowQualityCount: 0,
          wrongModelCount: 0
        };
        groups.set(key, group);
      }

      group.totalRuns++;
      if (outcome.status === "completed") group.completedRuns++;
      else if (outcome.status === "failed" || outcome.status === "stale") group.failedRuns++;
      else if (outcome.status === "cancelled") group.cancelledRuns++;
      else if (outcome.status === "timed_out") group.timedOutRuns++;

      if (outcome.timing?.runningMs !== undefined) {
        group.runningMs.push(outcome.timing.runningMs);
      }
      if (outcome.timing?.queuedMs !== undefined) {
        group.queuedMs.push(outcome.timing.queuedMs);
      }
      if (cacheRate !== undefined) {
        group.cacheRates.push(cacheRate);
      }
      if (feedback?.rating === "positive") group.positiveFeedback++;
      if (feedback?.rating === "negative") group.negativeFeedback++;
      for (const tag of feedback?.tags ?? []) {
        if (tag === "too_slow") group.tooSlowCount++;
        else if (tag === "overthinking") group.overthinkingCount++;
        else if (tag === "low_quality") group.lowQualityCount++;
        else if (tag === "wrong_model") group.wrongModelCount++;
      }
    }

    const byModelEffort: ModelPerformanceStats[] = Array.from(groups.values())
      .map((g) => {
        const medRun = medianInt(g.runningMs);
        const medQueue = medianInt(g.queuedMs);
        const avgCache =
          g.cacheRates.length > 0
            ? Number(
                (g.cacheRates.reduce((acc, v) => acc + v, 0) / g.cacheRates.length).toFixed(4)
              )
            : undefined;
        return {
          backend: g.backend,
          model: g.model,
          reasoningEffort: g.reasoningEffort,
          totalRuns: g.totalRuns,
          completedRuns: g.completedRuns,
          failedRuns: g.failedRuns,
          cancelledRuns: g.cancelledRuns,
          timedOutRuns: g.timedOutRuns,
          successRate: g.totalRuns > 0 ? Number((g.completedRuns / g.totalRuns).toFixed(4)) : 0,
          ...(medRun !== undefined ? { medianRunningMs: medRun } : {}),
          ...(medQueue !== undefined ? { medianQueuedMs: medQueue } : {}),
          ...(avgCache !== undefined ? { avgCacheHitRate: avgCache } : {}),
          positiveFeedback: g.positiveFeedback,
          negativeFeedback: g.negativeFeedback,
          tooSlowCount: g.tooSlowCount,
          overthinkingCount: g.overthinkingCount,
          lowQualityCount: g.lowQualityCount,
          wrongModelCount: g.wrongModelCount
        };
      })
      .sort((a, b) => b.totalRuns - a.totalRuns || a.model.localeCompare(b.model));

    const medAllRun = medianInt(allRunningMs);
    const avgAllCache =
      allCacheRates.length > 0
        ? Number((allCacheRates.reduce((a, b) => a + b, 0) / allCacheRates.length).toFixed(4))
        : undefined;

    return {
      totalRuns,
      unstartedRuns,
      completedRuns,
      successRate: totalRuns > 0 ? Number((completedRuns / totalRuns).toFixed(4)) : 0,
      ...(medAllRun !== undefined ? { medianRunningMs: medAllRun } : {}),
      ...(avgAllCache !== undefined ? { avgCacheHitRate: avgAllCache } : {}),
      positiveFeedback,
      negativeFeedback,
      byModelEffort
    };
  }

  public reset(): { clearedEntries: number } {
    const count = this.readAllEntries().length;
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      // Ignore if file already absent.
    }
    return { clearedEntries: count };
  }

  private collapseByRunId(): AggregatedRunOutcome[] {
    const byRun = new Map<string, AggregatedRunOutcome>();
    for (const entry of this.readAllEntries()) {
      const existing = byRun.get(entry.runId);
      if (entry.kind === "run_outcome") {
        byRun.set(entry.runId, {
          outcome: entry,
          feedback: entry.feedback ?? existing?.feedback
        });
      } else if (entry.kind === "run_feedback") {
        if (existing) {
          existing.feedback = entry.feedback;
        } else {
          byRun.set(entry.runId, {
            outcome: entry,
            feedback: entry.feedback
          });
        }
      }
    }
    return Array.from(byRun.values());
  }

  private appendLine(entry: TelemetryRecord): void {
    fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
  }
}
