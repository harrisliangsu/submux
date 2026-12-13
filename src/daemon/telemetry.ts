import fs from "node:fs";
import path from "node:path";
import { TelemetryRecordSchema } from "../shared/schema.js";
import { acceptedClosure } from "../shared/plan-evidence.js";
import { Evolution } from "./evolution.js";
import { HistoryIndex } from "./history-index.js";
import { HistoryWriter } from "./history-writer.js";
import type {
  SubmuxConfig,
  HistoryHealth,
  PlanRecord,
  SyncPlanRequest,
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

  private index?: HistoryIndex;
  private writer?: HistoryWriter;
  private reviewAt?: number;
  private planFeedback = false;
  private evolution = new Evolution(() => this.listRecent(200), report => {
    this.reviewAt = Date.parse(report.at);
    if (this.writer) this.writer.recordReview(report);
    else fs.writeFileSync(this.filePath + ".review", report.at, { mode: 0o600 });
  }, () => {
    if (this.reviewAt !== undefined) return this.reviewAt;
    try { return Date.parse(fs.readFileSync(this.filePath + ".review", "utf8")); }
    catch { return undefined; }
  });

  constructor(dataDir: string, opts: { background?: boolean } = {}) {
    const resolvedDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(resolvedDir, "telemetry.ndjson");
    if (opts.background) {
      this.writer = new HistoryWriter(this.filePath);
      this.current();
    }
  }

  public configure(config: SubmuxConfig, plans?: () => PlanRecord[]) {
    const wasEnabled = this.planFeedback;
    this.planFeedback = config.evolution.enabled && config.evolution.planFeedback !== false;
    // On restart or opt-in, reconsider prior evidence against still-open plans.
    // No explicit input here, so this can only withdraw obsolete decisions.
    if (!wasEnabled && this.planFeedback && plans && this.listRecent(200).some(r => r.planVerdict)) {
      try {
        for (const plan of plans()) this.recordPlan(plan);
      } catch { /* Unavailable history must not block startup or configuration. */ }
    }
    this.evolution.configure(config);
  }

  public adjustments() { return this.evolution.active(); }

  public health(): HistoryHealth {
    return {
      ...(this.writer?.health() ?? { index: "empty", indexedEvents: 0, pendingEvents: 0, writeErrors: 0 }),
      review: this.evolution.summary
    };
  }

  private current() {
    if (!this.index) {
      this.index = new HistoryIndex();
      try {
        for (const row of this.readAllEntries()) this.index.add(row);
      } catch {
        // Local analytics must not prevent daemon startup or stale-run recovery.
      }
    }
    return this.index;
  }

  public recordRunOutcome(run: RunRecord): TelemetryRecord {
    const entry = TelemetryRecordSchema.parse({
      schemaVersion: 1,
      recordedAt: run.finishedAt ?? new Date().toISOString(),
      kind: "run_outcome",
      ...this.evolution.fields(run),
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
      ...this.evolution.fields(run),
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

  // Called only after a plan transaction commits. Neither a successful process
  // nor text in a worker's output supplies a host decision.
  public recordPlan(plan: PlanRecord, input?: SyncPlanRequest) {
    if (!this.planFeedback) return;
    const declared = new Map([...(input?.plan?.steps ?? []), ...(input?.planPatch?.updateSteps ?? [])]
      .filter(s => s.status !== undefined).map(s => [s.stepId, s.status]));
    const valid = acceptedClosure(plan.steps);
    const submittedAt = new Date().toISOString();
    for (const step of plan.steps) {
      for (const runId of step.runIds) {
        const row = this.current().get(runId);
        if (!row || row.kind !== "run_outcome" || row.status !== "completed" || !row.executionStarted) continue;
        const prior = row.planVerdict?.status;
        const latest = step.executor === "submux" && step.latestRunId === runId;
        const explicit = latest && declared.get(step.stepId) === step.status;
        const accepted = latest && valid.has(step.stepId);
        const status = explicit && accepted ? "accepted"
          : explicit && step.status === "failed" ? "failed"
          : (prior === "accepted" && !accepted) || (prior === "failed" && latest && step.status !== "failed")
            ? "withdrawn" : undefined;
        if (!status || status === prior) continue;
        this.appendLine(TelemetryRecordSchema.parse({
          kind:"plan_verdict", recordedAt:submittedAt, runId, sessionId:row.sessionId, turnIndex:row.turnIndex,
          backend:row.backend, model:row.model, reasoningEffort:row.reasoningEffort,
          permission:row.permission, status:row.status, planVerdict:{status, submittedAt, revision:plan.revision}
        }));
      }
    }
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
    return this.current().list(limit, opts.executedOnly);
  }

  public getSummary(): TelemetrySummary {
    return this.current().summary();
  }

  public reset(): { clearedEntries: number } {
    if (this.writer) throw Error("Use clearHistory() for a background ledger");
    return this.removeJournal();
  }

  private removeJournal() {
    const count = this.current().entries;
    fs.rmSync(this.filePath, { force: true });
    for (const ext of [".review", ".review.tmp"]) fs.rmSync(this.filePath + ext, { force: true });
    this.index = new HistoryIndex();
    this.reviewAt = undefined;
    this.evolution.reset();
    return { clearedEntries: count };
  }

  public async clearHistory() {
    if (!this.writer) return this.reset();
    let result!: { clearedEntries: number };
    await this.writer.clear(() => { result = this.removeJournal(); });
    return result;
  }

  public async close() {
    this.evolution.stop();
    await this.writer?.close();
  }

  private appendLine(entry: TelemetryRecord) {
    const index = this.current();
    const line = JSON.stringify(entry) + "\n";
    if (this.writer) this.writer.append(line);
    else fs.appendFileSync(this.filePath, line, { encoding: "utf8", mode: 0o600 });
    index.add(entry);
    if (entry.kind === "plan_verdict") {
      const row = index.get(entry.runId);
      if (row) this.evolution.changed({ ...row, kind: "plan_verdict" });
    } else this.evolution.changed(entry);
  }
}
