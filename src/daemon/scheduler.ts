import crypto from "node:crypto";
import { terminateProcessGroup } from "./process-kill.js";
import type { RunStore } from "./store.js";
import type { TelemetryLedger } from "./telemetry.js";
import {
  WorkspaceLockManager,
  pathsConflict,
  resolveWorkspaceKey
} from "./workspace-lock.js";
import {
  SubmuxError,
  isTerminalRunStatus,
  requiresWriteLock,
  type DaemonSnapshot,
  type PermissionLevel,
  type RoutingDecision,
  type RunActivitySummary,
  type RunExecutionContext,
  type RunExecutionResult,
  type RunExecutor,
  type RunFeedback,
  type RunRecord,
  type RunStatus,
  type RunStreamEvent,
  type RunTiming,
  type SchedulerNotification,
  type SessionRecord,
  type SubmitFeedbackRequest,
  type SubmuxConfig,
  type SubmuxErrorCode
} from "../shared/types.js";

export interface EnqueueSchedulerInput {
  prompt: string;
  cwd: string;
  workspaceKey?: string;
  profileId?: string;
  backend: string;
  model: string;
  reasoningEffort: string;
  permission: PermissionLevel;
  routingDecision?: RoutingDecision;
  sessionId?: string;
  batchId?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface WaitOptions {
  runIds?: string[];
  batchId?: string;
  until?: "all" | "any";
  waitMs?: number;
  signal?: AbortSignal;
}

export interface WaitResult {
  done: boolean;
  timedOut: boolean;
  aborted: boolean;
  runs: RunRecord[];
}

export interface CancelResult {
  run: RunRecord;
  cancelled: boolean;
  alreadyTerminal: boolean;
}

export interface RunSchedulerOptions {
  store: RunStore;
  config: SubmuxConfig;
  executor: RunExecutor;
  telemetry?: TelemetryLedger;
  platform?: NodeJS.Platform;
  onActivity?: () => void;
}

interface QueuedEntry {
  runId: string;
  sessionId: string;
  turnIndex: number;
  enqueuedAtMs: number;
  prompt: string;
  cwd: string;
  workspaceKey: string;
  profileId?: string;
  backend: string;
  model: string;
  reasoningEffort: string;
  permission: PermissionLevel;
  routingDecision?: RoutingDecision;
  requiresWriteLock: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}

interface TerminationReason {
  status: Extract<RunStatus, "cancelled" | "timed_out">;
  errorCode: SubmuxErrorCode;
  errorMessage: string;
}

interface ActiveRun {
  entry: QueuedEntry;
  startedAtMs: number;
  firstEventAtMs?: number;
  activity: RunActivitySummary;
  observedUsage?: RunRecord["usage"];
  abortController: AbortController;
  childPids: Set<number>;
  execTimer?: ReturnType<typeof setTimeout>;
  idleTimer?: ReturnType<typeof setTimeout>;
  forceFinalizeTimer?: ReturnType<typeof setTimeout>;
  terminationReason?: TerminationReason;
  finished: boolean;
  completionPromise: Promise<void>;
  resolveCompletion: () => void;
}

function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export class RunScheduler {
  private readonly store: RunStore;
  private config: SubmuxConfig;
  private readonly executor: RunExecutor;
  private readonly telemetry?: TelemetryLedger;
  private readonly workspaceLocks: WorkspaceLockManager;
  private readonly platform: NodeJS.Platform;
  private readonly onActivity?: () => void;

  private readonly queue: QueuedEntry[] = [];
  private readonly running = new Map<string, ActiveRun>();
  private readonly activeSessions = new Set<string>();
  private readonly listeners = new Set<(notification: SchedulerNotification) => void>();

  constructor(options: RunSchedulerOptions) {
    this.store = options.store;
    this.config = options.config;
    this.executor = options.executor;
    this.telemetry = options.telemetry;
    this.platform = options.platform ?? process.platform;
    this.workspaceLocks = new WorkspaceLockManager(this.platform);
    this.onActivity = options.onActivity;
  }

  public getConfig(): SubmuxConfig {
    return structuredClone(this.config);
  }

  public updateConfig(nextConfig: SubmuxConfig): void {
    this.config = structuredClone(nextConfig);
    this.notify({
      type: "config_updated",
      timestamp: new Date().toISOString()
    });
    this.pump();
  }

  public getRunningCount(): number {
    return this.running.size;
  }

  public getQueuedCount(): number {
    return this.queue.length;
  }

  public getActiveCount(): number {
    return this.running.size + this.queue.length;
  }

  public subscribe(listener: (notification: SchedulerNotification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public enqueue(input: EnqueueSchedulerInput): { run: RunRecord; session: SessionRecord } {
    let sessionId: string;
    let turnIndex: number;

    if (input.sessionId !== undefined) {
      const existingSession = this.store.getSession(input.sessionId);
      if (!existingSession) {
        throw new SubmuxError(
          "SESSION_NOT_FOUND",
          `Session '${input.sessionId}' does not exist.`,
          404,
          { sessionId: input.sessionId }
        );
      }
      sessionId = existingSession.sessionId;
      turnIndex = existingSession.runIds.length + 1;
    } else {
      sessionId = generateId("sess");
      turnIndex = 1;
    }

    // Invariant 1: allocate immutable (sessionId, runId) once on enqueue.
    const runId = generateId("run");
    const workspaceKey = input.workspaceKey ?? resolveWorkspaceKey(input.cwd).workspaceKey;
    const enqueuedAtMs = Date.now();
    const enqueuedAt = new Date(enqueuedAtMs).toISOString();

    const record: RunRecord = {
      runId,
      sessionId,
      turnIndex,
      ...(input.batchId !== undefined ? { batchId: input.batchId } : {}),
      status: "queued",
      prompt: input.prompt,
      cwd: input.cwd,
      workspaceKey,
      ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
      backend: input.backend,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      permission: input.permission,
      ...(input.routingDecision !== undefined ? { routingDecision: input.routingDecision } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
      enqueuedAt,
      eventCount: 0
    };

    const { session } = this.store.createRun(record);

    const entry: QueuedEntry = {
      runId,
      sessionId,
      turnIndex,
      enqueuedAtMs,
      prompt: input.prompt,
      cwd: input.cwd,
      workspaceKey,
      ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
      backend: input.backend,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      permission: input.permission,
      ...(input.routingDecision !== undefined ? { routingDecision: input.routingDecision } : {}),
      requiresWriteLock: requiresWriteLock(input.permission),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {})
    };

    this.queue.push(entry);
    this.onActivity?.();

    this.notify({
      type: "run_enqueued",
      timestamp: enqueuedAt,
      runId,
      sessionId,
      run: this.decorateRun(record)
    });

    this.pump();

    const currentRun = this.getRun(runId)!;
    const currentSession = this.store.getSession(sessionId) ?? session;
    return { run: currentRun, session: currentSession };
  }

  public getRun(runId: string): RunRecord | undefined {
    const run = this.store.getRun(runId);
    return run ? this.decorateRun(run) : undefined;
  }

  public getSession(sessionId: string): SessionRecord | undefined {
    return this.store.getSession(sessionId);
  }

  public getSessionRuns(sessionId: string): RunRecord[] {
    return this.store.getSessionRuns(sessionId).map((r) => this.decorateRun(r));
  }

  public getEvents(
    runId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): RunStreamEvent[] {
    return this.store.getEvents(runId, opts);
  }

  public listRuns(): RunRecord[] {
    return this.store.listRuns().map((r) => this.decorateRun(r));
  }

  public getSnapshot(): DaemonSnapshot {
    return {
      config: this.getConfig(),
      concurrency: {
        running: this.running.size,
        queued: this.queue.length,
        maxConcurrent: this.config.concurrency.maxConcurrent,
        serializeSameWorkspaceWrites: this.config.concurrency.serializeSameWorkspaceWrites,
        activeLocks: this.workspaceLocks.getActiveLocks()
      },
      runs: this.listRuns(),
      sessions: this.store.listSessions(),
      ...(this.telemetry ? { telemetry: this.telemetry.getSummary() } : {})
    };
  }

  public submitFeedback(runId: string, input: SubmitFeedbackRequest): RunRecord {
    const existing = this.store.getRun(runId);
    if (!existing) {
      throw new SubmuxError("RUN_NOT_FOUND", `Run '${runId}' not found.`, 404, { runId });
    }
    if (!isTerminalRunStatus(existing.status)) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        "Feedback can only be submitted after a run reaches a terminal status.",
        400,
        { runId, status: existing.status }
      );
    }

    const feedback: RunFeedback = {
      rating: input.rating,
      tags: input.tags ? [...new Set(input.tags)] : [],
      ...(input.note ? { note: input.note } : {}),
      submittedAt: new Date().toISOString()
    };

    const updated = this.store.updateRun(runId, { feedback });
    try {
      this.telemetry?.recordFeedback(updated, feedback);
    } catch {
      // Telemetry write failure must not block user feedback persistence.
    }

    this.onActivity?.();
    this.notify({
      type: "run_feedback",
      timestamp: feedback.submittedAt,
      runId,
      sessionId: updated.sessionId,
      run: updated
    });

    return updated;
  }

  public resetTelemetry(): { clearedEntries: number } {
    const result = this.telemetry ? this.telemetry.reset() : { clearedEntries: 0 };
    this.onActivity?.();
    this.notify({
      type: "telemetry_updated",
      timestamp: new Date().toISOString()
    });
    return result;
  }

  /**
   * Pure observation wait—never acquires a concurrency slot or write lock
   * (Invariant 2). Aborting `signal` or hitting `waitMs` stops ONLY this wait
   * and never affects background runs (Invariant 5).
   */
  public async wait(options: WaitOptions): Promise<WaitResult> {
    this.onActivity?.();

    const targetRunIds = this.resolveWaitTargetRunIds(options);
    const until = options.until ?? "all";
    const waitMs = options.waitMs ?? 0;
    const signal = options.signal;

    const readCurrentRuns = (): RunRecord[] => {
      const result: RunRecord[] = [];
      for (const id of targetRunIds) {
        const run = this.getRun(id);
        if (run) {
          result.push(run);
        }
      }
      return result;
    };

    const isSatisfied = (runs: RunRecord[]): boolean => {
      if (runs.length === 0) return true;
      if (until === "any") {
        return runs.some((r) => isTerminalRunStatus(r.status));
      }
      return runs.every((r) => isTerminalRunStatus(r.status));
    };

    const initialRuns = readCurrentRuns();
    if (isSatisfied(initialRuns)) {
      return { done: true, timedOut: false, aborted: false, runs: initialRuns };
    }
    if (signal?.aborted) {
      return { done: false, timedOut: false, aborted: true, runs: initialRuns };
    }
    if (waitMs <= 0) {
      return { done: false, timedOut: false, aborted: false, runs: initialRuns };
    }

    const targetSet = new Set(targetRunIds);

    return new Promise<WaitResult>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined;

      const finish = (outcome: { done: boolean; timedOut: boolean; aborted: boolean }): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        unsubscribe?.();
        signal?.removeEventListener("abort", onAbort);
        resolve({
          ...outcome,
          runs: readCurrentRuns()
        });
      };

      const onAbort = (): void => {
        finish({ done: false, timedOut: false, aborted: true });
      };

      unsubscribe = this.subscribe((notification) => {
        if (
          notification.type === "run_finished" &&
          notification.runId &&
          targetSet.has(notification.runId)
        ) {
          const runs = readCurrentRuns();
          if (isSatisfied(runs)) {
            finish({ done: true, timedOut: false, aborted: false });
          }
        }
      });

      signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        const runs = readCurrentRuns();
        const done = isSatisfied(runs);
        finish({ done, timedOut: !done, aborted: false });
      }, waitMs);

      // Re-check once after subscribing to prevent any lost wakeup window.
      const rechecked = readCurrentRuns();
      if (isSatisfied(rechecked)) {
        finish({ done: true, timedOut: false, aborted: false });
      }
    });
  }

  /**
   * Atomically cancels either a `queued` run (guaranteed 0 execution starts) or
   * a `running` run (SIGTERM -> grace -> SIGKILL process group) (Invariant 5).
   */
  public async cancel(runId: string): Promise<CancelResult> {
    this.onActivity?.();

    // 1. Queued run: atomic synchronous dequeue -> 0 execution starts guaranteed.
    const queueIndex = this.queue.findIndex((item) => item.runId === runId);
    if (queueIndex !== -1) {
      const [dequeued] = this.queue.splice(queueIndex, 1);
      const finishedAtMs = Date.now();
      const finishedAt = new Date(finishedAtMs).toISOString();
      const queuedMs = dequeued ? Math.max(0, finishedAtMs - dequeued.enqueuedAtMs) : 0;
      const timing: RunTiming = {
        ...(dequeued?.routingDecision ? { decisionMs: dequeued.routingDecision.decisionMs } : {}),
        queuedMs,
        totalMs: queuedMs
      };
      const updated = this.store.updateRun(runId, {
        status: "cancelled",
        finishedAt,
        queuePosition: undefined,
        timing,
        errorCode: "CANCELLED",
        errorMessage: "Run cancelled while queued."
      });
      try {
        this.telemetry?.recordRunOutcome(updated);
      } catch {
        // Never allow telemetry failure to interrupt cancellation.
      }
      const ev = this.store.appendEvent(runId, {
        type: "error",
        message: "Run cancelled while queued.",
        data: { code: "CANCELLED", phase: "queued" }
      });

      this.notify({
        type: "run_event",
        timestamp: ev.timestamp,
        runId,
        sessionId: updated.sessionId,
        event: ev
      });
      this.notify({
        type: "run_finished",
        timestamp: finishedAt,
        runId,
        sessionId: updated.sessionId,
        run: updated
      });

      // Cancelling a queued write run might unblock a later queued write on a conflicting root.
      this.pump();

      return { run: updated, cancelled: true, alreadyTerminal: false };
    }

    // 2. Running run: abort signal + SIGTERM -> grace -> SIGKILL process group.
    const active = this.running.get(runId);
    if (active) {
      this.triggerTermination(active, {
        status: "cancelled",
        errorCode: "CANCELLED",
        errorMessage: "Run cancelled by caller."
      });
      await active.completionPromise;
      const updated = this.getRun(runId)!;
      return { run: updated, cancelled: updated.status === "cancelled", alreadyTerminal: false };
    }

    // 3. Already terminal or unknown.
    const existing = this.getRun(runId);
    if (!existing) {
      throw new SubmuxError("RUN_NOT_FOUND", `Run '${runId}' not found.`, 404, { runId });
    }

    return {
      run: existing,
      cancelled: false,
      alreadyTerminal: isTerminalRunStatus(existing.status)
    };
  }

  public async cancelAllActive(): Promise<void> {
    const queuedIds = this.queue.map((q) => q.runId);
    for (const runId of queuedIds) {
      await this.cancel(runId);
    }
    const runningIds = Array.from(this.running.keys());
    await Promise.all(runningIds.map((runId) => this.cancel(runId)));
  }

  /**
   * Head-of-line-free dispatch scan:
   * - Acquires concurrency slot + workspace write lock atomically (waiting for a
   *   write lock never holds a concurrency slot).
   * - Dispatches earliest runnable task while preserving FIFO order among
   *   conflicting write roots.
   * - `read-only` tasks never acquire write locks and run freely up to maxConcurrent.
   */
  private pump(): void {
    const maxConcurrent = this.config.concurrency.maxConcurrent;
    const serializeWrites = this.config.concurrency.serializeSameWorkspaceWrites;

    while (this.running.size < maxConcurrent) {
      let dispatched = false;
      const blockedWriteKeys: string[] = [];
      const blockedSessionIds = new Set<string>();

      for (let i = 0; i < this.queue.length; i++) {
        const candidate = this.queue[i]!;

        // Preserve strict per-session turn order: never overlap an active turn OR leapfrog an earlier queued turn of the same sessionId.
        if (this.activeSessions.has(candidate.sessionId) || blockedSessionIds.has(candidate.sessionId)) {
          blockedSessionIds.add(candidate.sessionId);
          if (serializeWrites && candidate.requiresWriteLock) {
            blockedWriteKeys.push(candidate.workspaceKey);
          }
          continue;
        }

        // Enforce optional per-backend concurrency limit.
        const backendLimit = this.config.concurrency.backendLimits[candidate.backend];
        if (backendLimit !== undefined && this.getBackendRunningCount(candidate.backend) >= backendLimit) {
          blockedSessionIds.add(candidate.sessionId);
          if (serializeWrites && candidate.requiresWriteLock) {
            blockedWriteKeys.push(candidate.workspaceKey);
          }
          continue;
        }

        // Enforce workspace write serialization only for write-capable runs.
        if (serializeWrites && candidate.requiresWriteLock) {
          const conflictsWithRunning = !this.workspaceLocks.canAcquireWrite(
            candidate.workspaceKey
          );
          const conflictsWithEarlierQueued = blockedWriteKeys.some((blockedKey) =>
            pathsConflict(blockedKey, candidate.workspaceKey, this.platform)
          );
          if (conflictsWithRunning || conflictsWithEarlierQueued) {
            blockedSessionIds.add(candidate.sessionId);
            blockedWriteKeys.push(candidate.workspaceKey);
            continue;
          }
        }

        // Atomic acquisition of queue removal + write lock + concurrency slot.
        this.queue.splice(i, 1);
        if (candidate.requiresWriteLock) {
          if (serializeWrites) {
            const acquired = this.workspaceLocks.tryAcquireWrite(
              candidate.runId,
              candidate.workspaceKey
            );
            if (!acquired) {
              this.queue.splice(i, 0, candidate);
              blockedWriteKeys.push(candidate.workspaceKey);
              continue;
            }
          } else {
            this.workspaceLocks.recordWriteUnchecked(
              candidate.runId,
              candidate.workspaceKey
            );
          }
        }

        this.startRun(candidate);
        dispatched = true;
        break;
      }

      if (!dispatched) {
        break;
      }
    }
  }

  private startRun(entry: QueuedEntry): void {
    const abortController = new AbortController();
    let resolveCompletion!: () => void;
    const completionPromise = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });

    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const queuedMs = Math.max(0, startedAtMs - entry.enqueuedAtMs);

    const activeRun: ActiveRun = {
      entry,
      startedAtMs,
      activity: {
        thinkingEvents: 0,
        toolCalls: 0,
        fileChanges: 0
      },
      abortController,
      childPids: new Set<number>(),
      finished: false,
      completionPromise,
      resolveCompletion
    };

    this.running.set(entry.runId, activeRun);
    this.activeSessions.add(entry.sessionId);

    const updatedRun = this.store.updateRun(entry.runId, {
      status: "running",
      startedAt,
      queuePosition: undefined,
      timing: {
        ...(entry.routingDecision ? { decisionMs: entry.routingDecision.decisionMs } : {}),
        queuedMs
      }
    });

    this.onActivity?.();
    this.notify({
      type: "run_started",
      timestamp: startedAt,
      runId: entry.runId,
      sessionId: entry.sessionId,
      run: updatedRun
    });

    // Invariant 5: execution timeoutMs & idleTimeoutMs start ONLY on queued -> running.
    const execTimeoutMs = entry.timeoutMs ?? this.config.daemon.defaultTimeoutMs;
    const idleTimeoutMs = entry.idleTimeoutMs ?? this.config.daemon.defaultIdleTimeoutMs;

    const resetIdleTimer = (): void => {
      if (activeRun.finished) return;
      if (activeRun.idleTimer) {
        clearTimeout(activeRun.idleTimer);
      }
      if (idleTimeoutMs > 0) {
        activeRun.idleTimer = setTimeout(() => {
          this.triggerTermination(activeRun, {
            status: "timed_out",
            errorCode: "RUN_IDLE_TIMED_OUT",
            errorMessage: `Run produced no output for ${idleTimeoutMs}ms.`
          });
        }, idleTimeoutMs);
      }
    };

    if (execTimeoutMs > 0) {
      activeRun.execTimer = setTimeout(() => {
        this.triggerTermination(activeRun, {
          status: "timed_out",
          errorCode: "RUN_TIMED_OUT",
          errorMessage: `Run exceeded execution timeout of ${execTimeoutMs}ms.`
        });
      }, execTimeoutMs);
    }

    resetIdleTimer();

    // Fetch latest session threadId right as execution starts (supports queued follow-ups).
    const latestSession = this.store.getSession(entry.sessionId);

    const ctx: RunExecutionContext = {
      runId: entry.runId,
      sessionId: entry.sessionId,
      turnIndex: entry.turnIndex,
      prompt: entry.prompt,
      cwd: entry.cwd,
      workspaceKey: entry.workspaceKey,
      backend: entry.backend,
      model: entry.model,
      reasoningEffort: entry.reasoningEffort,
      permission: entry.permission,
      ...(latestSession?.backendThreadId
        ? { backendThreadId: latestSession.backendThreadId }
        : {}),
      ...(entry.profileId !== undefined ? { profileId: entry.profileId } : {}),
      signal: abortController.signal,
      emitEvent: (ev) => {
        if (activeRun.finished) return;
        resetIdleTimer();
        if (activeRun.firstEventAtMs === undefined) {
          activeRun.firstEventAtMs = Date.now();
        }
        if (ev.type === "thinking") {
          activeRun.activity.thinkingEvents += 1;
        } else if (ev.type === "tool_start") {
          activeRun.activity.toolCalls += 1;
        } else if (ev.type === "diff_summary") {
          const changes = ev.data && Array.isArray(ev.data.changes) ? ev.data.changes.length : 1;
          activeRun.activity.fileChanges += Math.max(1, changes);
        } else if (ev.type === "usage" && ev.data && typeof ev.data === "object") {
          const d = ev.data as Record<string, unknown>;
          const prev = activeRun.observedUsage ?? {};
          const inTok = typeof d.inputTokens === "number" ? d.inputTokens : prev.inputTokens;
          const outTok = typeof d.outputTokens === "number" ? d.outputTokens : prev.outputTokens;
          const cachedTok =
            typeof d.cachedInputTokens === "number"
              ? d.cachedInputTokens
              : prev.cachedInputTokens;
          const totTok =
            typeof d.totalTokens === "number"
              ? d.totalTokens
              : inTok !== undefined || outTok !== undefined
                ? (inTok ?? 0) + (outTok ?? 0)
                : prev.totalTokens;
          activeRun.observedUsage = {
            ...(inTok !== undefined ? { inputTokens: inTok } : {}),
            ...(outTok !== undefined ? { outputTokens: outTok } : {}),
            ...(cachedTok !== undefined ? { cachedInputTokens: cachedTok } : {}),
            ...(totTok !== undefined ? { totalTokens: totTok } : {})
          };
        }
        // Invariant 1: never let progress events overwrite immutable (runId, sessionId).
        const persisted = this.store.appendEvent(entry.runId, {
          type: ev.type,
          ...(ev.message !== undefined ? { message: ev.message } : {}),
          ...(ev.data !== undefined ? { data: ev.data } : {})
        });
        this.notify({
          type: "run_event",
          timestamp: persisted.timestamp,
          runId: entry.runId,
          sessionId: entry.sessionId,
          event: persisted
        });
      },
      registerChildPid: (pid: number) => {
        if (!Number.isInteger(pid) || pid <= 0) return;
        activeRun.childPids.add(pid);
        if (activeRun.terminationReason || activeRun.finished) {
          void terminateProcessGroup(pid, this.config.daemon.cancelGraceMs);
        }
      }
    };

    // Launch executor asynchronously so startRun finishes synchronously within pump().
    Promise.resolve()
      .then(() => this.executor(ctx))
      .then(
        (result: RunExecutionResult) => {
          if (activeRun.terminationReason) {
            this.finalizeRun(activeRun, {
              status: activeRun.terminationReason.status,
              errorCode: activeRun.terminationReason.errorCode,
              errorMessage: activeRun.terminationReason.errorMessage
            });
            return;
          }
          this.finalizeRun(activeRun, {
            status: "completed",
            ...(result.resultText !== undefined ? { resultText: result.resultText } : {}),
            ...(result.backendThreadId !== undefined
              ? { backendThreadId: result.backendThreadId }
              : {}),
            ...(result.diffSummary !== undefined ? { diffSummary: result.diffSummary } : {}),
            ...(result.usage !== undefined ? { usage: result.usage } : {})
          });
        },
        (err: unknown) => {
          if (activeRun.terminationReason) {
            this.finalizeRun(activeRun, {
              status: activeRun.terminationReason.status,
              errorCode: activeRun.terminationReason.errorCode,
              errorMessage: activeRun.terminationReason.errorMessage
            });
            return;
          }
          const submuxErr = err instanceof SubmuxError ? err : undefined;
          const message =
            err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown execution error";
          this.finalizeRun(activeRun, {
            status: "failed",
            errorCode: submuxErr?.code ?? "INTERNAL_ERROR",
            errorMessage: message
          });
        }
      );
  }

  private triggerTermination(activeRun: ActiveRun, reason: TerminationReason): void {
    if (activeRun.finished || activeRun.terminationReason) {
      return;
    }

    activeRun.terminationReason = reason;
    activeRun.abortController.abort(reason.errorCode);

    const graceMs = this.config.daemon.cancelGraceMs;
    for (const pid of activeRun.childPids) {
      void terminateProcessGroup(pid, graceMs);
    }

    // Safety net: ensure a non-cooperative executor cannot leak a concurrency slot forever.
    activeRun.forceFinalizeTimer = setTimeout(() => {
      if (!activeRun.finished) {
        this.finalizeRun(activeRun, {
          status: reason.status,
          errorCode: reason.errorCode,
          errorMessage: reason.errorMessage
        });
      }
    }, graceMs + 1_000);
    activeRun.forceFinalizeTimer.unref();
  }

  private finalizeRun(
    activeRun: ActiveRun,
    patch: {
      status: RunStatus;
      resultText?: string;
      backendThreadId?: string;
      diffSummary?: string;
      usage?: RunRecord["usage"];
      errorCode?: SubmuxErrorCode;
      errorMessage?: string;
    }
  ): void {
    if (activeRun.finished) {
      return;
    }
    activeRun.finished = true;

    if (activeRun.execTimer) clearTimeout(activeRun.execTimer);
    if (activeRun.idleTimer) clearTimeout(activeRun.idleTimer);
    if (activeRun.forceFinalizeTimer) clearTimeout(activeRun.forceFinalizeTimer);

    const { runId, sessionId } = activeRun.entry;
    const finishedAtMs = Date.now();
    const finishedAt = new Date(finishedAtMs).toISOString();
    const timing: RunTiming = {
      ...(activeRun.entry.routingDecision
        ? { decisionMs: activeRun.entry.routingDecision.decisionMs }
        : {}),
      queuedMs: Math.max(0, activeRun.startedAtMs - activeRun.entry.enqueuedAtMs),
      ...(activeRun.firstEventAtMs !== undefined
        ? { firstEventMs: Math.max(0, activeRun.firstEventAtMs - activeRun.startedAtMs) }
        : {}),
      runningMs: Math.max(0, finishedAtMs - activeRun.startedAtMs),
      totalMs: Math.max(0, finishedAtMs - activeRun.entry.enqueuedAtMs)
    };
    const activity: RunActivitySummary = { ...activeRun.activity };

    // Release ALL slots and locks BEFORE notifying listeners or pumping the queue
    // so immediate follow-up turns at maxConcurrent=1 never self-deadlock (Invariant 2).
    this.running.delete(runId);
    this.activeSessions.delete(sessionId);
    this.workspaceLocks.release(runId);

    const effectiveUsage = patch.usage ?? activeRun.observedUsage;
    const updated = this.store.updateRun(runId, {
      ...patch,
      ...(effectiveUsage !== undefined ? { usage: effectiveUsage } : {}),
      finishedAt,
      queuePosition: undefined,
      timing,
      activity
    });

    try {
      this.telemetry?.recordRunOutcome(updated);
    } catch {
      // Telemetry persistence failure must never break run finalization or slot release.
    }

    const terminalEvent = this.store.appendEvent(runId, {
      type: patch.status === "completed" ? "done" : "error",
      message: patch.errorMessage ?? patch.resultText ?? patch.status,
      data: {
        status: patch.status,
        ...(patch.errorCode ? { code: patch.errorCode } : {})
      }
    });

    this.onActivity?.();

    this.notify({
      type: "run_event",
      timestamp: terminalEvent.timestamp,
      runId,
      sessionId,
      event: terminalEvent
    });
    this.notify({
      type: "run_finished",
      timestamp: finishedAt,
      runId,
      sessionId,
      run: updated
    });

    activeRun.resolveCompletion();

    // Dispatch next eligible queued tasks now that slots and locks are released.
    this.pump();
  }

  private resolveWaitTargetRunIds(options: WaitOptions): string[] {
    if (options.runIds && options.runIds.length > 0) {
      for (const id of options.runIds) {
        if (!this.store.getRun(id)) {
          throw new SubmuxError("RUN_NOT_FOUND", `Run '${id}' not found.`, 404, { runId: id });
        }
      }
      return [...new Set(options.runIds)];
    }

    if (options.batchId) {
      const batchRuns = this.store.getRunsByBatch(options.batchId);
      if (batchRuns.length === 0) {
        throw new SubmuxError(
          "RUN_NOT_FOUND",
          `No runs found for batchId '${options.batchId}'.`,
          404,
          { batchId: options.batchId }
        );
      }
      return batchRuns.map((r) => r.runId);
    }

    throw new SubmuxError(
      "INVALID_REQUEST",
      "Either runIds or batchId must be provided to wait().",
      400
    );
  }

  private getBackendRunningCount(backend: string): number {
    let count = 0;
    for (const active of this.running.values()) {
      if (active.entry.backend === backend) {
        count++;
      }
    }
    return count;
  }

  private decorateRun(run: RunRecord): RunRecord {
    if (run.status === "queued") {
      const idx = this.queue.findIndex((item) => item.runId === run.runId);
      if (idx !== -1) {
        return { ...run, queuePosition: idx + 1 };
      }
    }
    const copy = { ...run };
    delete copy.queuePosition;
    return copy;
  }

  private notify(notification: SchedulerNotification): void {
    for (const listener of this.listeners) {
      try {
        listener(notification);
      } catch {
        // Never allow an observer failure to break scheduler state transitions.
      }
    }
  }
}
