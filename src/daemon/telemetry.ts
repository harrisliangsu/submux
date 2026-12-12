import fs from "node:fs";
import path from "node:path";
import { TelemetryRecordSchema } from "../shared/schema.js";
import { isExecutionSample, summarizeModelExecutions } from "../shared/routing-score.js";
import type {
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

  public listRecent(limit = 50, opts: { executedOnly?: boolean } = {}): TelemetryRecord[] {
    const records = this.collapseByRunId();
    // Filter before taking the window. Queue cancellations must not evict useful history.
    const list = opts.executedOnly ? records.filter(isExecutionSample) : records;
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
    for (const outcome of merged) {
      totalRuns++;
      if (outcome.status === "completed") completedRuns++;
      if (outcome.feedback?.rating === "positive") positiveFeedback++;
      if (outcome.feedback?.rating === "negative") negativeFeedback++;
      if (outcome.executionStarted === false) unstartedRuns++;
    }

    // Workload totals include queue outcomes. The scoring and performance groups do not.
    const { groups, medianRunningMs, avgCacheHitRate } = summarizeModelExecutions(merged);
    const byModelEffort = groups.map(({ stats }) => stats)
      .sort((a, b) => b.totalRuns - a.totalRuns || a.model.localeCompare(b.model));

    return {
      totalRuns,
      unstartedRuns,
      completedRuns,
      successRate: totalRuns > 0 ? Number((completedRuns / totalRuns).toFixed(4)) : 0,
      ...(medianRunningMs !== undefined ? { medianRunningMs } : {}),
      ...(avgCacheHitRate !== undefined ? { avgCacheHitRate } : {}),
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

  private collapseByRunId(): TelemetryRecord[] {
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
    return Array.from(byRun.values(), ({ outcome, feedback }) =>
      feedback ? { ...outcome, feedback } : outcome
    );
  }

  private appendLine(entry: TelemetryRecord): void {
    fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
  }
}
