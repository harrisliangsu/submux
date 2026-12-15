import { steeringAllowed } from "../shared/supervision.js";
import { backendInstance } from "../shared/backend-instance.js";
import crypto from "node:crypto";
import { lookupModelOverride } from "../shared/candidate-pool.js";
import { PERMISSION_LEVELS } from "../shared/schema.js";
import { clampPermission } from "./policy.js";
import { terminateProcessGroup } from "./process-kill.js";
import { MAX_PLAN_STEPS, type RunStore } from "./store.js";
import type { TelemetryLedger } from "./telemetry.js";
import {
  WorkspaceLockManager,
  describeClaimConflict,
  resolveWorkspaceKey,
  resolveWriteLockClaim,
  type WriteLockClaim
} from "./workspace-lock.js";
import { RunControl } from "./run-control.js";
import { WriteSetLedger } from "./write-set-ledger.js";
import {
  SubmuxError,
  isTerminalRunStatus,
  requiresWriteLock,
  type BackendProbeResult,
  type DaemonSnapshot,
  type PermissionLevel,
  type PlanRecord,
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
  type RunWaitReason,
  type SchedulerNotification,
  type SessionRecord,
  type SubmitFeedbackRequest,
  type SteeringMethod,
  type SubmuxConfig,
  type SubmuxErrorCode,
  type SyncPlanRequest
} from "../shared/types.js";

export interface EnqueueSchedulerInput {
  assist?: true;
  receivedAtMs?: number;
  probeMs?: number;
  routingMs?: number;
  steerable?: boolean;
  steeringMethod?: SteeringMethod;
  requestFingerprint?: RunRecord["requestFingerprint"];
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
  planId?: string;
  stepId?: string;
  requireExistingPlan?: boolean;
  targetPaths?: string[];
  writePaths?: string[];
  writePathsBaseDir?: string;
  usedInheritedStepWritePaths?: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface WaitOptions {
  watch?: boolean;
  runIds?: string[];
  batchId?: string;
  planId?: string;
  until?: "all" | "any";
  waitMs?: number;
  signal?: AbortSignal;
}

type ObservedRun = RunRecord & { progress?: ReturnType<RunControl["snapshot"]> };

export interface WaitResult {
  watchIntervalMs?: number;
  done: boolean;
  timedOut: boolean;
  aborted: boolean;
  runs: ObservedRun[];
  plans?: PlanRecord[];
}

export interface CancelResult {
  run: RunRecord;
  cancelled: boolean;
  alreadyTerminal: boolean;
}

export interface RunSchedulerOptions {
  getBackendProbe?: (backend: string) => BackendProbeResult | undefined;
  store: RunStore;
  config: SubmuxConfig;
  executor: RunExecutor;
  telemetry?: TelemetryLedger;
  platform?: NodeJS.Platform;
  onActivity?: () => void;
}

interface QueuedEntry {
  admission?: Pick<RunTiming, "admissionMs" | "probeMs" | "routingMs">;
  steeringMethod?: SteeringMethod;
  backendInstance?: string;
  runId: string;
  sessionId: string;
  turnIndex: number;
  enqueuedAt: string;
  enqueuedAtMs: number;
  prompt: string;
  cwd: string;
  workspaceKey: string;
  planId?: string;
  stepId?: string;
  targetPaths?: string[];
  writePaths?: string[];
  writeLockClaim: WriteLockClaim;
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
  control: RunControl;
  entry: QueuedEntry;
  startedAtMs: number;
  firstEventAtMs?: number;
  processStartMs?: number;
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
  private readonly getBackendProbe?: RunSchedulerOptions["getBackendProbe"];
  private readonly store: RunStore;
  private config: SubmuxConfig;
  private readonly executor: RunExecutor;
  private readonly telemetry?: TelemetryLedger;
  private readonly workspaceLocks: WorkspaceLockManager;
  private readonly writeSetLedger: WriteSetLedger;
  private readonly platform: NodeJS.Platform;
  private readonly onActivity?: () => void;

  private readonly queue: QueuedEntry[] = [];
  private readonly queuedWaitReasons = new Map<string, RunWaitReason>();
  private readonly running = new Map<string, ActiveRun>();
  private readonly activeSessions = new Set<string>();
  private readonly listeners = new Set<(notification: SchedulerNotification) => void>();

  constructor(options: RunSchedulerOptions) {
    this.getBackendProbe = options.getBackendProbe;
    this.store = options.store;
    this.config = options.config;
    this.executor = options.executor;
    this.telemetry = options.telemetry;
    this.telemetry?.configure(options.config, () => this.store.listPlans());
    this.platform = options.platform ?? process.platform;
    this.workspaceLocks = new WorkspaceLockManager(this.platform);
    this.writeSetLedger = new WriteSetLedger(this.platform);
    this.onActivity = options.onActivity;
  }

  public getConfig(): SubmuxConfig {
    return structuredClone(this.config);
  }

  public updateConfig(nextConfig: SubmuxConfig): void {
    this.config = structuredClone(nextConfig);
    this.telemetry?.configure(nextConfig, () => this.store.listPlans());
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

  // Only for optional, new read-only work. Never displace queued turns or
  // leave an opportunistic check waiting on a saturated backend.
  public checkAssistCapacity(backend?: string): void {
    if (this.config.triggerMode !== "auto") {
      throw new SubmuxError("ASSIST_SKIPPED", "Automatic delegation is off.", 409, { reason: "explicit_required" });
    }
    const limit = backend && this.config.concurrency.backendLimits[backend];
    if (this.queue.length || this.running.size >= this.config.concurrency.maxConcurrent ||
        (backend && typeof limit === "number" && this.getBackendRunningCount(backend) >= limit)) {
      throw new SubmuxError("ASSIST_SKIPPED", "No spare capacity.", 409, { reason: "capacity" });
    }
  }

  public subscribe(listener: (notification: SchedulerNotification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public enqueue(input: EnqueueSchedulerInput): { run: RunRecord; session: SessionRecord } {
    if (input.planId) {
      const existingPlan = this.store.getPlan(input.planId);
      if (!existingPlan && input.requireExistingPlan) {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Plan '${input.planId}' was closed or removed before run dispatch.`,
          409,
          { planId: input.planId }
        );
      }
      if (existingPlan && input.stepId) {
        const existingStep = existingPlan.steps.find((s) => s.stepId === input.stepId);
        if (
          existingStep &&
          (existingStep.status === "skipped" || existingStep.status === "superseded")
        ) {
          throw new SubmuxError(
            "INVALID_REQUEST",
            `Cannot dispatch run for plan step '${input.stepId}' because its status is '${existingStep.status}'.`,
            409,
            {
              planId: input.planId,
              stepId: input.stepId,
              stepStatus: existingStep.status
            }
          );
        }
        const existingStepCeiling = Math.max(MAX_PLAN_STEPS, existingPlan.steps.length);
        if (!existingStep && existingPlan.steps.length + 1 > existingStepCeiling) {
          throw new SubmuxError(
            "INVALID_REQUEST",
            `Plan '${input.planId}' exceeds maximum limit of ${MAX_PLAN_STEPS} steps.`,
            400,
            {
              planId: input.planId,
              stepId: input.stepId,
              maxSteps: MAX_PLAN_STEPS
            }
          );
        }
      }
    }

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
    const writeLockClaim = resolveWriteLockClaim({
      cwd: input.cwd,
      workspaceKey,
      ...(input.writePathsBaseDir ? { writePathsBaseDir: input.writePathsBaseDir } : {}),
      permission: input.permission,
      ...(input.writePaths ? { writePaths: input.writePaths } : {}),
      backend: input.backend,
      platform: this.platform
    });
    const effectiveWritePaths =
      writeLockClaim.normalizedWritePaths ?? input.writePaths;
    const attempt =
      input.planId && input.stepId
        ? this.store.getNextStepAttempt(input.planId, input.stepId)
        : undefined;
    const enqueuedAtMs = Date.now();
    const admission = input.receivedAtMs === undefined ? undefined : {
      admissionMs: Math.max(0, enqueuedAtMs - input.receivedAtMs), probeMs: input.probeMs, routingMs: input.routingMs
    };
    const enqueuedAt = new Date(enqueuedAtMs).toISOString();

    const instance = backendInstance(this.getBackendProbe?.(input.backend));
    const sourceCheck = input.assist && input.permission === "read-only" && this.config.supervision.checkSourceLines;
    const record: RunRecord = {
      ...(sourceCheck ? { sourceCheckRequested: true as const } : {}),
      ...(input.assist ? { assist: true as const } : {}),
      ...(admission ? { timing: admission } : {}),
      ...(input.requestFingerprint ? { requestFingerprint: input.requestFingerprint } : {}),
      ...(instance ? { backendInstance: instance } : {}),
      runId,
      sessionId,
      turnIndex,
      ...(input.batchId !== undefined ? { batchId: input.batchId } : {}),
      ...(input.planId !== undefined ? { planId: input.planId } : {}),
      ...(input.stepId !== undefined ? { stepId: input.stepId } : {}),
      ...(attempt !== undefined ? { attempt } : {}),
      status: "queued",
      prompt: input.prompt,
      cwd: input.cwd,
      workspaceKey,
      ...(input.targetPaths !== undefined ? { targetPaths: input.targetPaths } : {}),
      ...(effectiveWritePaths !== undefined ? { writePaths: effectiveWritePaths } : {}),
      lockMode: writeLockClaim.lockMode,
      scopeEnforcement: writeLockClaim.scopeEnforcement,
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

    const { session } = this.store.createRun(record, {
      ...(input.usedInheritedStepWritePaths ? { usedInheritedStepWritePaths: true } : {})
    });

    if (attempt && attempt > 1 && input.planId && this.config.evolution.enabled) {
      // A replacement attempt invalidates previous acceptance and dependent evidence.
      try {
        const plan = this.store.getPlan(input.planId);
        if (plan) this.telemetry?.recordPlan(plan);
      } catch { /* Optional history cannot interrupt enqueue. */ }
    }

    const entry: QueuedEntry = {
      admission,
      steeringMethod: input.steerable ? input.steeringMethod ?? "native" : undefined,
      ...(instance ? { backendInstance: instance } : {}),
      runId,
      sessionId,
      turnIndex,
      enqueuedAt,
      enqueuedAtMs,
      // Keep the original request for routing, recovery and inspection. Only the
      // worker needs the context that another agent is assembling the answer.
      prompt: sourceCheck
        ? "Read-only check for a teammate. A few lines usually suffice. Give each finding once with decisive " +
          "evidence and any gaps. Mark inferences. When useful, put a key quote on its own line as " +
          "relative/path:line | exact code. Omit secrets. Requested depth and format take priority.\n\n" + input.prompt
        : input.assist
          ? "Read-only check for a teammate working in parallel. Focus on the question below. " +
            "Once supported, return concise findings with precise evidence and any gaps. " +
            "Follow the requested format and level of detail.\n\n" + input.prompt
          : input.prompt,
      cwd: input.cwd,
      workspaceKey,
      ...(input.planId !== undefined ? { planId: input.planId } : {}),
      ...(input.stepId !== undefined ? { stepId: input.stepId } : {}),
      ...(input.targetPaths !== undefined ? { targetPaths: input.targetPaths } : {}),
      ...(effectiveWritePaths !== undefined ? { writePaths: effectiveWritePaths } : {}),
      writeLockClaim,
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

  public listRuns(options?: { activeOnly?: boolean; omitOutput?: boolean }): RunRecord[] {
    return this.store.listRuns(options).map((r) => this.decorateRun(r));
  }

  public listPlans(): PlanRecord[] {
    return this.store.listPlans();
  }

  public getPlan(planId: string): PlanRecord | undefined {
    return this.store.getPlan(planId);
  }

  public beginSyncPlanSync(req: SyncPlanRequest): {
    plan: PlanRecord;
    completeCancellation: () => Promise<{ plan: PlanRecord; cancelledRunIds: string[] }>;
  } {
    this.onActivity?.();
    const workspaceKey = req.cwd ? resolveWorkspaceKey(req.cwd).workspaceKey : undefined;
    const synced = this.store.syncPlanAtomic(req, {
      ...(req.cwd ? { cwd: req.cwd } : {}),
      ...(workspaceKey ? { workspaceKey } : {})
    });
    const initialPlan: PlanRecord = synced.plan;
    try {
      this.telemetry?.recordPlan(initialPlan, req);
    } catch { /* Optional history cannot invalidate a committed plan. */ }
    const obsoleteRunIds = synced.obsoleteRunIdsToCancel;

    const cancelledRunIds: string[] = [];
    const remainingObsoleteIds: string[] = [];
    let cancelledQueuedAny = false;

    // Dequeue all doomed queued runs synchronously FIRST (with pump deferred) so
    // terminating an active running step never dispatches a doomed queued step into a freed slot.
    for (const runId of obsoleteRunIds) {
      const syncQueued = this.finishQueuedRunSync(runId, { deferPump: true });
      if (syncQueued) {
        cancelledQueuedAny = true;
        if (syncQueued.cancelled) {
          cancelledRunIds.push(runId);
        }
      } else {
        remainingObsoleteIds.push(runId);
      }
    }

    return {
      plan: initialPlan,
      completeCancellation: async () => {
        let plan = initialPlan;
        if (cancelledQueuedAny && remainingObsoleteIds.length === 0) {
          this.pump();
        }
        if (remainingObsoleteIds.length > 0) {
          const runningResults = await Promise.all(
            remainingObsoleteIds.map(async (runId) => {
              try {
                const res = await this.cancel(runId);
                return res.cancelled ? runId : undefined;
              } catch {
                return undefined;
              }
            })
          );
          for (const cancelledId of runningResults) {
            if (cancelledId) {
              cancelledRunIds.push(cancelledId);
            }
          }
          if (cancelledQueuedAny) {
            this.pump();
          }
        }

        if (cancelledRunIds.length > 0) {
          plan =
            this.store.recordPlanRevisionCancelledRuns(
              plan.planId,
              plan.revision,
              cancelledRunIds
            ) ?? plan;
        } else {
          plan = this.store.getPlan(plan.planId) ?? plan;
        }

        this.notify({
          type: "plan_updated",
          timestamp: new Date().toISOString(),
          planId: plan.planId,
          plan
        });

        return { plan, cancelledRunIds };
      }
    };
  }

  public async syncPlan(
    req: SyncPlanRequest
  ): Promise<{ plan: PlanRecord; cancelledRunIds: string[] }> {
    const tx = this.beginSyncPlanSync(req);
    return tx.completeCancellation();
  }

  public getSnapshot(view: "full" | "status" | "panel" = "full"): DaemonSnapshot {
    return {
      config: this.getConfig(),
      concurrency: {
        running: this.running.size,
        queued: this.queue.length,
        maxConcurrent: this.config.concurrency.maxConcurrent,
        serializeSameWorkspaceWrites: this.config.concurrency.serializeSameWorkspaceWrites,
        activeLocks: this.workspaceLocks.getActiveLocks()
      },
      runs: this.listRuns({ activeOnly: view === "status", omitOutput: view === "panel" }),
      sessions: view === "status" ? [] : this.store.listSessions(),
      plans: this.store.listPlans(),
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

  public async resetTelemetry(): Promise<{ clearedEntries: number }> {
    const result = this.telemetry ? await this.telemetry.clearHistory() : { clearedEntries: 0 };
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

    const readCurrentRuns = (): ObservedRun[] => {
      const result: ObservedRun[] = [];
      for (const id of targetRunIds) {
        const run = this.getRun(id);
        if (run) {
          // A change of mind must also stop new reads on existing receipts.
          if (run.sourceCheckRequested && run.status === "completed" &&
              (!this.config.enabled || !this.config.supervision.checkSourceLines)) {
            result.push({ ...run, sourceCheckRequested: undefined });
            continue;
          }
          const active = options.watch && this.running.get(id);
          result.push(active ? {
            ...run, activity: { ...active.activity }, progress: active.control.snapshot(
              active.startedAtMs, this.config.enabled && !active.terminationReason &&
                steeringAllowed(this.config.supervision, active.entry.steeringMethod),
              this.config.supervision.includeWorkerText
            )
          } : run);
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

    const readCurrentPlans = (runs: RunRecord[]): PlanRecord[] | undefined => {
      const planIds = new Set<string>();
      if (options.planId) planIds.add(options.planId);
      for (const r of runs) {
        if (r.planId) planIds.add(r.planId);
      }
      if (planIds.size === 0) return undefined;
      const list: PlanRecord[] = [];
      for (const pid of planIds) {
        const p = this.store.getPlan(pid);
        if (p) list.push(p);
      }
      return list.length > 0 ? list : undefined;
    };

    const initialRuns = readCurrentRuns();
    if (isSatisfied(initialRuns)) {
      const plans = readCurrentPlans(initialRuns);
      return {
        done: true,
        timedOut: false,
        aborted: false,
        runs: initialRuns,
        ...(plans ? { plans } : {})
      };
    }
    if (signal?.aborted) {
      const plans = readCurrentPlans(initialRuns);
      return {
        done: false,
        timedOut: false,
        aborted: true,
        runs: initialRuns,
        ...(plans ? { plans } : {})
      };
    }
    if (waitMs <= 0) {
      const plans = readCurrentPlans(initialRuns);
      return {
        done: false,
        timedOut: false,
        aborted: false,
        runs: initialRuns,
        ...(plans ? { plans } : {})
      };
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
        const finalRuns = readCurrentRuns();
        const plans = readCurrentPlans(finalRuns);
        resolve({
          ...outcome,
          runs: finalRuns,
          ...(plans ? { plans } : {})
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

  private finishQueuedRunSync(
    runId: string,
    opts?: { deferPump?: boolean; failure?: SubmuxError }
  ): CancelResult | undefined {
    const queueIndex = this.queue.findIndex((item) => item.runId === runId);
    if (queueIndex === -1) {
      return undefined;
    }
    const [dequeued] = this.queue.splice(queueIndex, 1);
    this.queuedWaitReasons.delete(runId);
    const finishedAtMs = Date.now();
    const finishedAt = new Date(finishedAtMs).toISOString();
    const queuedMs = dequeued ? Math.max(0, finishedAtMs - dequeued.enqueuedAtMs) : 0;
    const timing: RunTiming = {
      ...dequeued?.admission,
      ...(dequeued?.routingDecision ? { decisionMs: dequeued.routingDecision.decisionMs } : {}),
      queuedMs,
      totalMs: queuedMs
    };
    const errorCode = opts?.failure?.code ?? "CANCELLED";
    const errorMessage = opts?.failure?.message ?? "Run cancelled while queued.";
    const updated = this.store.updateRun(runId, {
      status: opts?.failure ? "failed" : "cancelled",
      finishedAt,
      queuePosition: undefined,
      waitReason: undefined,
      timing,
      errorCode,
      errorMessage
    });
    try {
      this.telemetry?.recordRunOutcome(updated);
    } catch {
      // Never allow telemetry failure to interrupt cancellation.
    }
    const ev = this.store.appendEvent(runId, {
      type: "error",
      message: errorMessage,
      data: { code: errorCode, phase: "queued" }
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

    if (!opts?.deferPump) {
      // Cancelling a queued write run might unblock a later queued write on a conflicting root.
      this.pump();
    }

    return { run: updated, cancelled: !opts?.failure, alreadyTerminal: false };
  }

  public async steer(runId: string, requestId: string, prompt: string) {
    const active = this.running.get(runId);
    if (!active || active.finished || active.terminationReason) {
      throw new SubmuxError("INVALID_REQUEST", "Steering requires the original running runId.", 409);
    }
    if (!this.config.enabled) throw new SubmuxError("SUBMUX_DISABLED", "Submux is disabled.", 403);
    this.checkSteering(active);
    return { runId, steeringMethod: active.entry.steeringMethod, ...await active.control.steer(requestId, prompt) };
  }

  /**
   * Atomically cancels either a `queued` run (guaranteed 0 execution starts) or
   * a `running` run (SIGTERM -> grace -> SIGKILL process group) (Invariant 5).
   */
  public async cancel(runId: string): Promise<CancelResult> {
    this.onActivity?.();

    // 1. Queued run: atomic synchronous dequeue -> 0 execution starts guaranteed.
    const queuedCancelled = this.finishQueuedRunSync(runId);
    if (queuedCancelled) {
      return queuedCancelled;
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
      this.finishQueuedRunSync(runId, { deferPump: true });
    }
    const runningIds = Array.from(this.running.keys());
    await Promise.all(runningIds.map((runId) => this.cancel(runId)));
  }

  private checkSteering(active: ActiveRun) {
    if (active.finished || active.terminationReason || !this.config.enabled ||
        !steeringAllowed(this.config.supervision, active.entry.steeringMethod)) {
      throw new SubmuxError("INVALID_REQUEST", "Steering is no longer enabled for this run.", 409);
    }
    this.revalidateQueuedTurn(active.entry, true);
  }

  /** Recheck restrictions only. A queued turn may never gain permission or change target. */
  private revalidateQueuedTurn(entry: QueuedEntry, running = false): void {
    if (entry.steeringMethod && !steeringAllowed(this.config.supervision, entry.steeringMethod)) {
      throw new SubmuxError("INVALID_REQUEST", "Steering settings changed before launch.", 409);
    }
    const profile = this.config.profiles.find(p => p.id === entry.profileId);
    if (entry.profileId && (!profile?.enabled || profile.backend !== entry.backend)) {
      throw new SubmuxError("PROFILE_DISABLED", `Rule '${entry.profileId}' was disabled, removed or reassigned while queued.`, 403);
    }
    const decision = entry.routingDecision;
    const probe = this.getBackendProbe?.(entry.backend);
    if (probe && (!probe.available || probe.status === "unauthenticated" ||
        backendInstance(probe) !== entry.backendInstance)) {
      throw new SubmuxError("BACKEND_UNAVAILABLE", `Backend '${entry.backend}' is unavailable or changed while queued.`, 503);
    }
    if (decision && !profile && decision.source !== "explicit") {
      const routing = this.config.routing;
      if (routing.disabledBackends.some(id => id.toLowerCase() === entry.backend.toLowerCase())) {
        throw new SubmuxError("BACKEND_UNAVAILABLE", `Backend '${entry.backend}' was disabled for smart routing.`, 503);
      }
      const model = entry.backend === "opencode" ? entry.model.split("#")[0]! : entry.model;
      const override = lookupModelOverride(model, routing.modelOverrides);
      if (override?.disabledForAuto) {
        throw new SubmuxError("INVALID_MODEL", `Model '${entry.model}' was disabled for smart routing.`);
      }
    }
    if (!this.config.defaults.allowCallerOverride && (decision?.callerOverrodeModel || decision?.callerOverrodeEffort)) {
      throw new SubmuxError("CALLER_OVERRIDE_DISABLED", "Caller overrides were disabled while queued.", 403);
    }
    const permission = clampPermission({
      requested: entry.permission,
      profilePermission: profile?.permission ?? entry.permission,
      permissionCeiling: this.config.defaults.permissionCeiling,
      supportedPermissions: probe?.supportedPermissions ?? PERMISSION_LEVELS
    });
    if (permission === entry.permission) return;
    if (running) throw new SubmuxError("INVALID_REQUEST", "Permission changed during execution.", 409);
    if (decision) {
      entry.routingDecision = {
        ...decision,
        permissionClampedFrom: decision.permissionClampedFrom ?? entry.permission,
        permissionClampedTo: permission,
        reason: `Dispatch permission: ${permission}. ${decision.reason}`.slice(0, 500)
      };
    }
    entry.permission = permission;
    entry.requiresWriteLock = requiresWriteLock(permission);
    if (!entry.requiresWriteLock) {
      entry.writeLockClaim = resolveWriteLockClaim({
        cwd: entry.cwd, workspaceKey: entry.workspaceKey, backend: entry.backend,
        permission, platform: this.platform
      });
    }
    this.store.updateRun(entry.runId, {
      permission, routingDecision: entry.routingDecision,
      lockMode: entry.writeLockClaim.lockMode,
      scopeEnforcement: entry.writeLockClaim.scopeEnforcement
    });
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

    while (this.config.enabled && this.running.size < maxConcurrent) {
      let dispatched = false;
      const blockedWriteClaims: WriteLockClaim[] = [];
      const blockedSessionIds = new Set<string>();

      for (let i = 0; i < this.queue.length; i++) {
        const candidate = this.queue[i]!;

        // Preserve strict per-session turn order: never overlap an active turn OR leapfrog an earlier queued turn of the same sessionId.
        if (this.activeSessions.has(candidate.sessionId) || blockedSessionIds.has(candidate.sessionId)) {
          blockedSessionIds.add(candidate.sessionId);
          if (serializeWrites && candidate.requiresWriteLock) {
            blockedWriteClaims.push(candidate.writeLockClaim);
          }
          continue;
        }

        try {
          this.revalidateQueuedTurn(candidate);
        } catch (err) {
          if (!(err instanceof SubmuxError)) throw err;
          this.finishQueuedRunSync(candidate.runId, { deferPump: true, failure: err });
          i--;
          continue;
        }

        // Enforce optional per-backend concurrency limit.
        const backendLimit = this.config.concurrency.backendLimits[candidate.backend];
        if (backendLimit !== undefined && this.getBackendRunningCount(candidate.backend) >= backendLimit) {
          blockedSessionIds.add(candidate.sessionId);
          if (serializeWrites && candidate.requiresWriteLock) {
            blockedWriteClaims.push(candidate.writeLockClaim);
          }
          continue;
        }

        // Enforce graded workspace write serialization (whole-repo or fine-grained writePaths).
        if (serializeWrites && candidate.requiresWriteLock) {
          const conflictsWithRunning = !this.workspaceLocks.canAcquireWrite(
            candidate.writeLockClaim
          );
          const conflictsWithEarlierQueued = blockedWriteClaims.some(
            (blockedClaim) =>
              describeClaimConflict(blockedClaim, candidate.writeLockClaim, this.platform).conflicts
          );
          if (conflictsWithRunning || conflictsWithEarlierQueued) {
            blockedSessionIds.add(candidate.sessionId);
            blockedWriteClaims.push(candidate.writeLockClaim);
            continue;
          }
        }

        // Atomic acquisition of queue removal + write lock + concurrency slot.
        this.queue.splice(i, 1);
        this.queuedWaitReasons.delete(candidate.runId);
        if (candidate.requiresWriteLock) {
          if (serializeWrites) {
            const acquired = this.workspaceLocks.tryAcquireWrite(
              candidate.runId,
              candidate.workspaceKey,
              candidate.writeLockClaim
            );
            if (!acquired) {
              this.queue.splice(i, 0, candidate);
              blockedWriteClaims.push(candidate.writeLockClaim);
              continue;
            }
          } else {
            this.workspaceLocks.recordWriteUnchecked(
              candidate.runId,
              candidate.workspaceKey,
              candidate.writeLockClaim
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

    this.recomputeQueuedWaitReasons();
  }

  /**
   * Uses the exact admission predicates of `pump()` to attribute why each remaining
   * `queued` run is currently waiting and which active/earlier runs block it.
   */
  private recomputeQueuedWaitReasons(): void {
    this.queuedWaitReasons.clear();
    if (this.queue.length === 0) {
      return;
    }

    const maxConcurrent = this.config.concurrency.maxConcurrent;
    const serializeWrites = this.config.concurrency.serializeSameWorkspaceWrites;
    const activeBySession = new Map<string, string>();
    const activeByBackend = new Map<string, string[]>();
    const allRunningIds: string[] = [];

    for (const [runId, active] of this.running.entries()) {
      allRunningIds.push(runId);
      activeBySession.set(active.entry.sessionId, runId);
      const list = activeByBackend.get(active.entry.backend) ?? [];
      list.push(runId);
      activeByBackend.set(active.entry.backend, list);
    }

    const earlierQueuedBySession = new Map<string, string>();
    const earlierBlockedWriteClaims: Array<{ runId: string; claim: WriteLockClaim }> = [];

    for (const candidate of this.queue) {
      let reason: RunWaitReason | undefined;

      // 1. Per-session FIFO turn ordering.
      const runningSessionRunId = activeBySession.get(candidate.sessionId);
      const queuedSessionRunId = earlierQueuedBySession.get(candidate.sessionId);
      if (runningSessionRunId || queuedSessionRunId) {
        reason = {
          code: "session_fifo",
          blockerRunIds: [runningSessionRunId ?? queuedSessionRunId!],
          waitingSince: candidate.enqueuedAt
        };
      }

      // 2. Active write-lock conflict (whole-repo or overlapping writePaths).
      if (!reason && serializeWrites && candidate.requiresWriteLock) {
        const lockConflict = this.workspaceLocks.findLockConflicts(candidate.writeLockClaim);
        if (lockConflict.blockerRunIds.length > 0) {
          reason = {
            code: "write_lock_active",
            blockerRunIds: lockConflict.blockerRunIds,
            ...(lockConflict.conflictScope ? { conflictScope: lockConflict.conflictScope } : {}),
            waitingSince: candidate.enqueuedAt
          };
        }
      }

      // 3. Per-backend concurrency limit.
      const backendLimit = this.config.concurrency.backendLimits[candidate.backend];
      const backendRunningIds = activeByBackend.get(candidate.backend) ?? [];
      if (!reason && backendLimit !== undefined && backendRunningIds.length >= backendLimit) {
        reason = {
          code: "backend_limit",
          blockerRunIds: [...backendRunningIds],
          backend: candidate.backend,
          backendLimit,
          waitingSince: candidate.enqueuedAt
        };
      }

      // 4. Global concurrency pool saturated.
      if (!reason && allRunningIds.length >= maxConcurrent) {
        reason = {
          code: "global_slot_full",
          blockerRunIds: [...allRunningIds],
          maxConcurrent,
          waitingSince: candidate.enqueuedAt
        };
      }

      // 5. Starvation guard: ordered behind an earlier queued conflicting write task.
      if (!reason && serializeWrites && candidate.requiresWriteLock) {
        const earlierBlockers: string[] = [];
        let firstScope: string | undefined;
        for (const earlier of earlierBlockedWriteClaims) {
          const check = describeClaimConflict(
            earlier.claim,
            candidate.writeLockClaim,
            this.platform
          );
          if (check.conflicts) {
            earlierBlockers.push(earlier.runId);
            if (!firstScope && check.conflictScope) {
              firstScope = check.conflictScope;
            }
          }
        }
        if (earlierBlockers.length > 0) {
          reason = {
            code: "write_lock_starvation_guard",
            blockerRunIds: earlierBlockers,
            ...(firstScope ? { conflictScope: firstScope } : {}),
            waitingSince: candidate.enqueuedAt
          };
        }
      }

      // Defensive fallback if paused/custom state ever holds queue.
      if (!reason) {
        reason = {
          code: !this.config.enabled ? "paused" : "global_slot_full",
          blockerRunIds: [...allRunningIds],
          maxConcurrent,
          waitingSince: candidate.enqueuedAt
        };
      }

      this.queuedWaitReasons.set(candidate.runId, reason);
      if (!earlierQueuedBySession.has(candidate.sessionId)) {
        earlierQueuedBySession.set(candidate.sessionId, candidate.runId);
      }
      if (serializeWrites && candidate.requiresWriteLock) {
        earlierBlockedWriteClaims.push({
          runId: candidate.runId,
          claim: candidate.writeLockClaim
        });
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
      control: new RunControl(entry.steeringMethod),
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

    this.writeSetLedger.beginLease({
      runId: entry.runId,
      workspaceKey: entry.workspaceKey,
      lockMode: entry.writeLockClaim.lockMode,
      scopeEnforcement: entry.writeLockClaim.scopeEnforcement,
      ...(entry.writeLockClaim.normalizedWritePaths
        ? { declaredWritePaths: entry.writeLockClaim.normalizedWritePaths }
        : {}),
      declaredAbsTargets: entry.writeLockClaim.lockTargets
    });

    const updatedRun = this.store.updateRun(entry.runId, {
      status: "running",
      startedAt,
      queuePosition: undefined,
      waitReason: undefined,
      timing: {
        ...entry.admission,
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

    const threadId = this.store.findBackendThread(entry);

    const ctx: RunExecutionContext = {
      ...(entry.backendInstance ? { backendInstance: entry.backendInstance } : {}),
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
      ...(entry.writePaths ? { writePaths: entry.writePaths } : {}),
      lockMode: entry.writeLockClaim.lockMode,
      scopeEnforcement: entry.writeLockClaim.scopeEnforcement,
      ...(threadId ? { backendThreadId: threadId } : {}),
      ...(entry.profileId !== undefined ? { profileId: entry.profileId } : {}),
      signal: abortController.signal,
      steeringMethod: entry.steeringMethod,
      checkSteering: () => this.checkSteering(activeRun),
      cancelGraceMs: this.config.daemon.cancelGraceMs,
      releaseChildPid: pid => { activeRun.childPids.delete(pid); },
      registerSteer: entry.steeringMethod ? handler => activeRun.control.register(handler) : undefined,
      emitEvent: (ev) => {
        if (activeRun.finished) return;
        resetIdleTimer();
        activeRun.control.observe(ev, entry.cwd, entry.writeLockClaim);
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
        activeRun.processStartMs ??= Math.max(0, Date.now() - activeRun.startedAtMs);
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
      ...activeRun.entry.admission,
      ...(activeRun.entry.routingDecision
        ? { decisionMs: activeRun.entry.routingDecision.decisionMs }
        : {}),
      queuedMs: Math.max(0, activeRun.startedAtMs - activeRun.entry.enqueuedAtMs),
      processStartMs: activeRun.processStartMs ?? null,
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
    const scopeAudit = this.writeSetLedger.finishLease(runId);

    const effectiveUsage = patch.usage ?? activeRun.observedUsage;
    const updated = this.store.updateRun(runId, {
      ...patch,
      ...(effectiveUsage !== undefined ? { usage: effectiveUsage } : {}),
      ...(scopeAudit ? { scopeAudit } : {}),
      finishedAt,
      queuePosition: undefined,
      waitReason: undefined,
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

    if (options.planId) {
      const planRuns = this.store.getRunsByPlan(options.planId);
      if (planRuns.length === 0 && !this.store.getPlan(options.planId)) {
        throw new SubmuxError(
          "RUN_NOT_FOUND",
          `No plan or runs found for planId '${options.planId}'.`,
          404,
          { planId: options.planId }
        );
      }
      return planRuns.map((r) => r.runId);
    }

    throw new SubmuxError(
      "INVALID_REQUEST",
      "Either runIds, batchId, or planId must be provided to wait().",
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
        const waitReason = this.queuedWaitReasons.get(run.runId);
        return {
          ...run,
          queuePosition: idx + 1,
          ...(waitReason ? { waitReason } : {})
        };
      }
    }
    const copy = { ...run };
    delete copy.queuePosition;
    delete copy.waitReason;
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
