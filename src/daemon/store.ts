import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PersistedStoreStateSchema,
  PlanRecordSchema,
  RunRecordSchema,
  RunStreamEventSchema,
  SubmuxConfigSchema,
  createDefaultConfig,
  migrateLegacySubmuxConfig
} from "../shared/schema.js";
import {
  SubmuxError,
  isActiveRunStatus,
  type PersistedStoreState,
  type PlanDeclarationInput,
  type PlanPatchInput,
  type PlanRecord,
  type PlanRevisionEntry,
  type PlanStatus,
  type PlanStepInput,
  type PlanStepRecord,
  type PlanStepStatus,
  type RunRecord,
  type RunStreamEvent,
  type SessionRecord,
  type SubmuxConfig,
  type SyncPlanRequest
} from "../shared/types.js";
import { resolveWriteLockClaim } from "./workspace-lock.js";

export interface RunStoreOptions {
  dataDir: string;
  /**
   * When true (default), any persisted runs still marked `queued` or `running`
   * from a prior daemon process are immediately transitioned to `stale` and
   * never auto-replayed.
   */
  recoverOnLoad?: boolean;
}

export interface GetEventsOptions {
  afterSeq?: number;
  limit?: number;
}

export interface ClearFinishedResult {
  removedRunIds: string[];
  removedSessionIds: string[];
  removedPlanIds?: string[];
}

export type RunRecordUpdate = Partial<
  Omit<RunRecord, "runId" | "sessionId" | "turnIndex" | "enqueuedAt">
>;

function ensureDirSync(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function atomicWriteFileSync(
  targetPath: string,
  content: string,
  mode = 0o600
): void {
  ensureDirSync(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Best-effort permission hardening on POSIX filesystems.
    }
  }
  fs.renameSync(tmpPath, targetPath);
}

function cloneRecord<T>(value: T): T {
  return structuredClone(value);
}

function summarizeRunOutcomeText(run: RunRecord): string | undefined {
  if (run.status === "completed") {
    const raw = run.resultText?.trim();
    if (!raw) return undefined;
    const firstMeaningful = raw
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("```"));
    if (!firstMeaningful) return undefined;
    return firstMeaningful.length > 240
      ? `${firstMeaningful.slice(0, 237)}...`
      : firstMeaningful;
  }
  if (run.errorMessage?.trim()) {
    const msg = run.errorMessage.trim();
    return msg.length > 240 ? `${msg.slice(0, 237)}...` : msg;
  }
  return undefined;
}

export const MAX_PLAN_STEPS = 256;
const MAX_REVISION_SUMMARY_CHARS = 400;
const MAX_STEP_CHANGE_NOTE_CHARS = 300;

export function resolveSingleTargetPlanId(
  req: {
    planId?: string;
    plan?: { planId?: string };
    planPatch?: { planId?: string };
  },
  fallbackGeneratedId?: string
): string | undefined {
  const candidates = [
    req.planId?.trim(),
    req.plan?.planId?.trim(),
    req.planPatch?.planId?.trim()
  ].filter((v): v is string => Boolean(v));
  const unique = [...new Set(candidates)];
  if (unique.length > 1) {
    throw new SubmuxError(
      "INVALID_REQUEST",
      `Conflicting planId values in single request (${unique.join(" vs ")}). A request can target only one plan.`,
      400,
      { planIds: unique }
    );
  }
  return unique[0] ?? (req.plan ? fallbackGeneratedId : undefined);
}

function clampRevisionSummary(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "Plan updated";
  return trimmed.length > MAX_REVISION_SUMMARY_CHARS
    ? `${trimmed.slice(0, MAX_REVISION_SUMMARY_CHARS - 3)}...`
    : trimmed;
}

function clampStepChangeNote(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_STEP_CHANGE_NOTE_CHARS
    ? `${trimmed.slice(0, MAX_STEP_CHANGE_NOTE_CHARS - 3)}...`
    : trimmed;
}

function normalizeStepWritePathsForWorkspace(
  writePaths: readonly string[],
  context?: { cwd?: string; workspaceKey?: string }
): { paths: string[]; normalized: boolean } {
  const deduped = [...new Set(writePaths)];
  if (deduped.length === 0 || !context?.cwd || !context?.workspaceKey) {
    return { paths: deduped, normalized: false };
  }
  const claim = resolveWriteLockClaim({
    cwd: context.cwd,
    workspaceKey: context.workspaceKey,
    permission: "workspace-write",
    writePaths: deduped
  });
  if (claim.normalizedWritePaths) {
    return { paths: claim.normalizedWritePaths, normalized: true };
  }
  return { paths: deduped, normalized: false };
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function arePlanStepsSemanticEqual(a: PlanStepRecord, b: PlanStepRecord): boolean {
  return (
    a.stepId === b.stepId &&
    a.title === b.title &&
    (a.stage ?? "") === (b.stage ?? "") &&
    a.wave === b.wave &&
    a.executor === b.executor &&
    (a.delegateReason ?? "") === (b.delegateReason ?? "") &&
    areStringArraysEqual(a.dependsOnSteps, b.dependsOnSteps) &&
    a.scenario === b.scenario &&
    areStringArraysEqual(a.targetPaths, b.targetPaths) &&
    areStringArraysEqual(a.writePaths, b.writePaths) &&
    a.status === b.status &&
    a.addedInRevision === b.addedInRevision &&
    a.supersededInRevision === b.supersededInRevision &&
    (a.changeNote ?? "") === (b.changeNote ?? "") &&
    (a.outcomeSummary ?? "") === (b.outcomeSummary ?? "")
  );
}

function computeAggregatePlanStatus(plan: PlanRecord): PlanStatus {
  const effectiveSteps = plan.steps.filter(
    (s) => s.status !== "skipped" && s.status !== "superseded"
  );
  if (effectiveSteps.length === 0) {
    return plan.horizon === "rolling" ? "active" : "cancelled";
  }

  const hasInProgressOrPlanned = effectiveSteps.some(
    (s) => s.status === "planned" || s.status === "queued" || s.status === "running"
  );
  if (hasInProgressOrPlanned || plan.horizon === "rolling") {
    return "active";
  }

  if (effectiveSteps.some((s) => s.status === "failed")) {
    return "failed";
  }
  if (effectiveSteps.every((s) => s.status === "completed" || s.status === "accepted")) {
    return "completed";
  }
  if (effectiveSteps.some((s) => s.status === "cancelled")) {
    return "cancelled";
  }
  return "active";
}

function toPlanStepRecord(
  input: PlanStepInput,
  revision: number,
  nowIso: string,
  existing?: PlanStepRecord,
  pathContext?: { cwd?: string; workspaceKey?: string }
): PlanStepRecord {
  const nextStatus = input.status ?? existing?.status ?? "planned";
  const normWrite = input.writePaths
    ? normalizeStepWritePathsForWorkspace(input.writePaths, pathContext)
    : undefined;
  const step: PlanStepRecord = {
    stepId: input.stepId.trim(),
    title: input.title.trim(),
    ...(input.stage !== undefined
      ? { stage: input.stage.trim() }
      : existing?.stage
        ? { stage: existing.stage }
        : {}),
    wave: input.wave ?? existing?.wave ?? 1,
    executor: input.executor ?? existing?.executor ?? "submux",
    ...(input.delegateReason !== undefined
      ? { delegateReason: input.delegateReason.trim() }
      : existing?.delegateReason
        ? { delegateReason: existing.delegateReason }
        : {}),
    dependsOnSteps: input.dependsOnSteps
      ? [...new Set(input.dependsOnSteps)]
      : existing?.dependsOnSteps ?? [],
    ...(input.scenario !== undefined
      ? { scenario: input.scenario }
      : existing?.scenario
        ? { scenario: existing.scenario }
        : {}),
    targetPaths: input.targetPaths
      ? [...new Set(input.targetPaths)]
      : existing?.targetPaths ?? [],
    writePaths: normWrite ? normWrite.paths : existing?.writePaths ?? [],
    writePathsNormalized: normWrite
      ? normWrite.normalized
      : existing?.writePathsNormalized ?? false,
    status: nextStatus,
    addedInRevision: existing?.addedInRevision ?? revision,
    ...(nextStatus === "skipped" || nextStatus === "superseded"
      ? { supersededInRevision: existing?.supersededInRevision ?? revision }
      : existing?.supersededInRevision !== undefined
        ? { supersededInRevision: existing.supersededInRevision }
        : {}),
    ...(input.changeNote !== undefined
      ? { changeNote: clampStepChangeNote(input.changeNote) }
      : existing?.changeNote
        ? { changeNote: existing.changeNote }
        : {}),
    runIds: existing ? [...existing.runIds] : [],
    ...(existing?.latestRunId ? { latestRunId: existing.latestRunId } : {}),
    ...(input.outcomeSummary !== undefined
      ? { outcomeSummary: input.outcomeSummary.trim() }
      : existing?.outcomeSummary
        ? { outcomeSummary: existing.outcomeSummary }
        : {}),
    updatedAt: nowIso
  };
  return step;
}

export class RunStore {
  public readonly dataDir: string;
  public readonly configPath: string;
  public readonly statePath: string;
  public readonly eventsDir: string;

  private readonly runs = new Map<string, RunRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly plans = new Map<string, PlanRecord>();
  private readonly recoveredStaleRunIds: string[] = [];
  private freshConfigPendingSeed = false;

  constructor(options: RunStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.statePath = path.join(this.dataDir, "state.json");
    this.eventsDir = path.join(this.dataDir, "events");

    ensureDirSync(this.dataDir);
    ensureDirSync(this.eventsDir);

    this.loadStateFromDisk();
    if (options.recoverOnLoad !== false) this.recoverStaleRuns();
  }

  public getRecoveredStaleRunIds(): string[] {
    return [...this.recoveredStaleRunIds];
  }

  public loadOrCreateConfig(): SubmuxConfig {
    if (fs.existsSync(this.configPath)) {
      this.freshConfigPendingSeed = false;
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsedJson: unknown = JSON.parse(raw);
      return SubmuxConfigSchema.parse(migrateLegacySubmuxConfig(parsedJson));
    }
    const defaults = createDefaultConfig();
    this.saveConfig(defaults, { keepFreshSeedPending: true });
    this.freshConfigPendingSeed = true;
    return defaults;
  }

  public isFreshConfigPendingSeed(): boolean {
    return this.freshConfigPendingSeed;
  }

  public markFreshConfigSeeded(): void {
    this.freshConfigPendingSeed = false;
  }

  public saveConfig(
    config: unknown,
    options?: { keepFreshSeedPending?: boolean }
  ): SubmuxConfig {
    const validated = SubmuxConfigSchema.parse(migrateLegacySubmuxConfig(config));
    atomicWriteFileSync(this.configPath, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
    if (!options?.keepFreshSeedPending) {
      this.freshConfigPendingSeed = false;
    }
    return cloneRecord(validated);
  }

  private loadStateFromDisk(): void {
    if (!fs.existsSync(this.statePath)) {
      return;
    }
    const raw = fs.readFileSync(this.statePath, "utf8");
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = PersistedStoreStateSchema.parse(parsedJson);

    this.runs.clear();
    this.sessions.clear();
    this.plans.clear();

    for (const [runId, run] of Object.entries(parsed.runs)) {
      const eventsCount = this.countEventLinesOnDisk(runId);
      this.runs.set(runId, {
        ...run,
        eventCount: Math.max(run.eventCount, eventsCount)
      });
    }
    for (const [sessionId, session] of Object.entries(parsed.sessions)) {
      this.sessions.set(sessionId, session);
    }
    for (const [planId, plan] of Object.entries(parsed.plans)) {
      const recomputedStatus = computeAggregatePlanStatus(plan);
      this.plans.set(
        planId,
        recomputedStatus === plan.status ? plan : { ...plan, status: recomputedStatus }
      );
    }
  }

  private persistStateToDisk(): void {
    const state: PersistedStoreState = {
      schemaVersion: 1,
      runs: Object.fromEntries(this.runs.entries()),
      sessions: Object.fromEntries(this.sessions.entries()),
      plans: Object.fromEntries(this.plans.entries())
    };
    atomicWriteFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  }

  private getEventFilePath(runId: string): string {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.eventsDir, `${safeRunId}.ndjson`);
  }

  private countEventLinesOnDisk(runId: string): number {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return 0;
    }
    const content = fs.readFileSync(filePath, "utf8");
    let count = 0;
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        JSON.parse(trimmed);
        count++;
      } catch {
        // Ignore partial trailing line from an abrupt crash.
      }
    }
    return count;
  }

  /**
   * Marks any leftover `queued` or `running` records from a previous daemon
   * lifecycle as `stale` so write runs are never auto-replayed after a crash.
   */
  public recoverStaleRuns(nowIso = new Date().toISOString()): RunRecord[] {
    const marked: RunRecord[] = [];

    for (const run of this.runs.values()) {
      if (run.status === "queued" || run.status === "running") {
        const updated: RunRecord = {
          ...run,
          status: "stale",
          finishedAt: nowIso,
          errorCode: "STALE_AFTER_CRASH",
          errorMessage:
            "Daemon restarted before run completed; marked stale and not replayed."
        };
        delete updated.queuePosition;
        delete updated.waitReason;
        this.runs.set(run.runId, updated);
        this.syncPlanStepFromRunInMemory(updated, nowIso);
        this.appendEvent(run.runId, {
          type: "error",
          message: updated.errorMessage,
          data: { code: "STALE_AFTER_CRASH", previousStatus: run.status }
        });
        marked.push(cloneRecord(updated));
      }
    }

    if (marked.length > 0) {
      this.persistStateToDisk();
      this.recoveredStaleRunIds.push(...marked.map((r) => r.runId));
    }

    return marked;
  }

  private syncPlanStepFromRunInMemory(
    run: RunRecord,
    nowIso = new Date().toISOString(),
    opts: { isNewRun?: boolean; usedInheritedStepWritePaths?: boolean } = {}
  ): void {
    if (!run.planId || !run.stepId) return;
    const plan = this.plans.get(run.planId);
    if (!plan) return;

    let stepIdx = plan.steps.findIndex((s) => s.stepId === run.stepId);
    let step: PlanStepRecord;
    const nextSteps = [...plan.steps];

    if (stepIdx === -1) {
      if (nextSteps.length >= Math.max(MAX_PLAN_STEPS, plan.steps.length)) {
        return;
      }
      const maxWave = nextSteps.reduce((acc, s) => Math.max(acc, s.wave), 1);
      step = {
        stepId: run.stepId,
        title: run.prompt.trim().slice(0, 120) || run.stepId,
        wave: maxWave,
        executor: "submux",
        dependsOnSteps: [],
        targetPaths: run.targetPaths ? run.targetPaths.map((p) => p.slice(0, 4096)) : [],
        writePaths: run.writePaths ? run.writePaths.map((p) => p.slice(0, 4096)) : [],
        writePathsNormalized: Boolean(run.writePaths && run.writePaths.length > 0),
        status: "queued",
        addedInRevision: plan.revision,
        runIds: [run.runId],
        latestRunId: run.runId,
        updatedAt: nowIso
      };
      nextSteps.push(step);
      stepIdx = nextSteps.length - 1;
    } else {
      const existing = nextSteps[stepIdx]!;
      const isNewToStep = !existing.runIds.includes(run.runId);
      const runIds = isNewToStep ? [...existing.runIds, run.runId] : existing.runIds;
      const isLatestAttempt =
        Boolean(opts.isNewRun) ||
        !existing.latestRunId ||
        existing.latestRunId === run.runId;
      const shouldAdoptNormalizedRunWritePaths =
        Boolean(opts.isNewRun) &&
        Boolean(run.writePaths && run.writePaths.length > 0) &&
        run.lockMode === "shared-cooperative" &&
        (existing.writePaths.length === 0 ||
          (!existing.writePathsNormalized && Boolean(opts.usedInheritedStepWritePaths)));
      step = {
        ...existing,
        runIds,
        ...(isLatestAttempt
          ? { latestRunId: run.runId }
          : existing.latestRunId
            ? { latestRunId: existing.latestRunId }
            : {}),
        ...(shouldAdoptNormalizedRunWritePaths
          ? {
              writePaths: run.writePaths!.map((p) => p.slice(0, 4096)),
              writePathsNormalized: true
            }
          : {}),
        ...(Boolean(opts.isNewRun) &&
        existing.targetPaths.length === 0 &&
        run.targetPaths &&
        run.targetPaths.length > 0
          ? { targetPaths: run.targetPaths.map((p) => p.slice(0, 4096)) }
          : {}),
        updatedAt: nowIso
      };
    }

    // Do not overwrite terminal skipped/superseded steps cancelled during replanning,
    // never let historical-attempt updates (e.g. feedback) regress newer attempt status,
    // and never downgrade an already-accepted step back to completed.
    if (
      step.latestRunId === run.runId &&
      step.status !== "skipped" &&
      step.status !== "superseded"
    ) {
      if (run.status === "queued") {
        step.status = "queued";
      } else if (run.status === "running") {
        step.status = "running";
      } else if (run.status === "completed") {
        if (step.status !== "accepted") {
          step.status = "completed";
        }
        const summary = summarizeRunOutcomeText(run);
        if (summary) {
          step.outcomeSummary = summary;
        }
      } else if (
        run.status === "failed" ||
        run.status === "timed_out" ||
        run.status === "stale"
      ) {
        step.status = "failed";
        const summary = summarizeRunOutcomeText(run);
        if (summary) {
          step.outcomeSummary = summary;
        }
      } else if (run.status === "cancelled") {
        step.status = "cancelled";
      }
    }

    nextSteps[stepIdx] = step;
    const updatedPlan: PlanRecord = {
      ...plan,
      ...(plan.workspaceKey ? {} : { workspaceKey: run.workspaceKey }),
      updatedAt: nowIso,
      steps: nextSteps
    };
    updatedPlan.status = computeAggregatePlanStatus(updatedPlan);
    this.plans.set(plan.planId, updatedPlan);
  }

  private collectActiveObsoleteRuns(
    planId: string,
    stepsMap: ReadonlyMap<string, PlanStepRecord>,
    obsoleteStepSet: ReadonlySet<string>
  ): string[] {
    if (obsoleteStepSet.size === 0) return [];
    const out: string[] = [];
    const seenRunIds = new Set<string>();
    for (const stepId of obsoleteStepSet) {
      const step = stepsMap.get(stepId);
      if (step) {
        for (const rId of step.runIds) {
          const run = this.runs.get(rId);
          if (run && isActiveRunStatus(run.status) && !seenRunIds.has(rId)) {
            seenRunIds.add(rId);
            out.push(rId);
          }
        }
      }
    }
    for (const run of this.runs.values()) {
      if (
        run.planId === planId &&
        run.stepId &&
        obsoleteStepSet.has(run.stepId) &&
        isActiveRunStatus(run.status) &&
        !seenRunIds.has(run.runId)
      ) {
        seenRunIds.add(run.runId);
        out.push(run.runId);
      }
    }
    return out;
  }

  public upsertPlanDeclaration(
    input: PlanDeclarationInput,
    context: {
      cwd?: string;
      workspaceKey?: string;
      nowIso?: string;
      skipPersist?: boolean;
      collectObsoleteOut?: string[];
    } = {}
  ): PlanRecord {
    const nowIso = context.nowIso ?? new Date().toISOString();
    const planId =
      input.planId?.trim() || `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const existing = this.plans.get(planId);
    const pathContext = {
      ...(context.cwd ? { cwd: context.cwd } : {}),
      ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {})
    };

    const seenInputIds = new Set<string>();
    for (const rawStep of input.steps) {
      const id = rawStep.stepId.trim();
      if (seenInputIds.has(id)) {
        throw new SubmuxError(
          "INVALID_REQUEST",
          `Duplicate stepId '${id}' in plan declaration.`,
          400,
          { planId, stepId: id }
        );
      }
      seenInputIds.add(id);
    }

    if (!existing) {
      // Backfill any pre-existing runs that referenced (planId, stepId) prior to declaration.
      const preRunsByStep = new Map<string, RunRecord[]>();
      for (const r of this.runs.values()) {
        if (r.planId === planId && r.stepId) {
          const arr = preRunsByStep.get(r.stepId) ?? [];
          arr.push(r);
          preRunsByStep.set(r.stepId, arr);
        }
      }
      for (const arr of preRunsByStep.values()) {
        arr.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
      }

      const steps = input.steps.map((s) => {
        const rec = toPlanStepRecord(s, 1, nowIso, undefined, pathContext);
        const preRuns = preRunsByStep.get(rec.stepId);
        if (preRuns && preRuns.length > 0) {
          const latestPreRun = preRuns[preRuns.length - 1]!;
          rec.runIds = preRuns.map((r) => r.runId);
          rec.latestRunId = latestPreRun.runId;
          if (s.writePaths === undefined && latestPreRun.writePaths && latestPreRun.writePaths.length > 0) {
            rec.writePaths = latestPreRun.writePaths.map((p) => p.slice(0, 4096));
            rec.writePathsNormalized = latestPreRun.lockMode === "shared-cooperative";
          }
          if (s.status === undefined) {
            if (latestPreRun.status === "queued") rec.status = "queued";
            else if (latestPreRun.status === "running") rec.status = "running";
            else if (latestPreRun.status === "completed") {
              rec.status = "completed";
              const summary = summarizeRunOutcomeText(latestPreRun);
              if (summary && !rec.outcomeSummary) rec.outcomeSummary = summary;
            } else if (
              latestPreRun.status === "failed" ||
              latestPreRun.status === "timed_out" ||
              latestPreRun.status === "stale"
            ) {
              rec.status = "failed";
              const summary = summarizeRunOutcomeText(latestPreRun);
              if (summary && !rec.outcomeSummary) rec.outcomeSummary = summary;
            } else if (latestPreRun.status === "cancelled") {
              rec.status = "cancelled";
            }
          }
        }
        return rec;
      });
      const initialSkipped = steps.filter((s) => s.status === "skipped").map((s) => s.stepId);
      const initialSuperseded = steps
        .filter((s) => s.status === "superseded")
        .map((s) => s.stepId);
      if (context.collectObsoleteOut && (initialSkipped.length > 0 || initialSuperseded.length > 0)) {
        const stepMap = new Map(steps.map((s) => [s.stepId, s]));
        context.collectObsoleteOut.push(
          ...this.collectActiveObsoleteRuns(
            planId,
            stepMap,
            new Set([...initialSkipped, ...initialSuperseded])
          )
        );
      }

      const initialRev: PlanRevisionEntry = {
        revision: 1,
        timestamp: nowIso,
        trigger: "initial",
        summary: clampRevisionSummary(input.rationale?.trim() || input.title.trim()),
        addedStepIds: steps.map((s) => s.stepId),
        updatedStepIds: [],
        skippedStepIds: initialSkipped,
        supersededStepIds: initialSuperseded,
        cancelledRunIds: []
      };
      const created: PlanRecord = PlanRecordSchema.parse({
        planId,
        revision: 1,
        horizon: input.horizon ?? "complete",
        status: "active",
        title: input.title.trim(),
        source: input.source?.trim() || "host",
        ...(input.externalRef ? { externalRef: input.externalRef.trim() } : {}),
        archetype: input.archetype ?? "custom",
        rationale: input.rationale?.trim() ?? "",
        ...(context.cwd ? { cwd: context.cwd } : {}),
        ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        steps,
        revisions: [initialRev]
      });
      created.status = computeAggregatePlanStatus(created);
      this.plans.set(planId, created);
      if (!context.skipPersist) {
        this.persistStateToDisk();
      }
      return cloneRecord(created);
    }

    // Idempotent re-declaration or full-state refresh: preserve existing step runIds/progress.
    const existingByStepId = new Map(existing.steps.map((s) => [s.stepId, s]));
    const addedStepIds: string[] = [];
    const updatedStepIds: string[] = [];
    const skippedStepIds: string[] = [];
    const supersededStepIds: string[] = [];
    const nextRevision = existing.revision + 1;
    const effectivePathContext = {
      ...(context.cwd ?? existing.cwd ? { cwd: context.cwd ?? existing.cwd } : {}),
      ...(context.workspaceKey ?? existing.workspaceKey
        ? { workspaceKey: context.workspaceKey ?? existing.workspaceKey }
        : {})
    };

    const mergedSteps: PlanStepRecord[] = [];
    const seenIds = new Set<string>();
    for (const stepInput of input.steps) {
      const id = stepInput.stepId.trim();
      seenIds.add(id);
      const prev = existingByStepId.get(id);
      if (!prev) {
        addedStepIds.push(id);
        const rec = toPlanStepRecord(
          stepInput,
          nextRevision,
          nowIso,
          undefined,
          effectivePathContext
        );
        if (rec.status === "skipped") skippedStepIds.push(id);
        if (rec.status === "superseded") supersededStepIds.push(id);
        mergedSteps.push(rec);
      } else {
        const merged = toPlanStepRecord(
          stepInput,
          nextRevision,
          nowIso,
          prev,
          effectivePathContext
        );
        if (merged.status === "skipped" && prev.status !== "skipped") {
          skippedStepIds.push(id);
        } else if (merged.status === "superseded" && prev.status !== "superseded") {
          supersededStepIds.push(id);
        } else if (!arePlanStepsSemanticEqual(merged, prev)) {
          updatedStepIds.push(id);
        }
        mergedSteps.push(merged);
      }
    }
    // Never silently erase prior steps omitted from a re-declaration; preserve them cleanly.
    for (const prev of existing.steps) {
      if (!seenIds.has(prev.stepId)) {
        mergedSteps.push(prev);
      }
    }

    const stepCeiling = Math.max(MAX_PLAN_STEPS, existing.steps.length);
    if (mergedSteps.length > stepCeiling) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        `Plan '${planId}' exceeds maximum limit of ${MAX_PLAN_STEPS} steps (${mergedSteps.length}).`,
        400,
        { planId, stepCount: mergedSteps.length, maxSteps: MAX_PLAN_STEPS }
      );
    }

    if (context.collectObsoleteOut && (skippedStepIds.length > 0 || supersededStepIds.length > 0)) {
      const stepMap = new Map(mergedSteps.map((s) => [s.stepId, s]));
      context.collectObsoleteOut.push(
        ...this.collectActiveObsoleteRuns(
          planId,
          stepMap,
          new Set([...skippedStepIds, ...supersededStepIds])
        )
      );
    }

    const nextSource = input.source?.trim() || existing.source;
    const nextExternalRef =
      input.externalRef !== undefined ? input.externalRef.trim() : existing.externalRef;
    const nextArchetype = input.archetype ?? existing.archetype;
    const nextCwd = context.cwd ?? existing.cwd;
    const nextWorkspaceKey = context.workspaceKey ?? existing.workspaceKey;

    const orderChanged =
      mergedSteps.length !== existing.steps.length ||
      mergedSteps.some((s, idx) => s.stepId !== existing.steps[idx]?.stepId);
    const metaChanged =
      input.title.trim() !== existing.title ||
      (input.horizon !== undefined && input.horizon !== existing.horizon) ||
      (input.rationale !== undefined && input.rationale.trim() !== existing.rationale) ||
      nextSource !== existing.source ||
      (nextExternalRef ?? "") !== (existing.externalRef ?? "") ||
      nextArchetype !== existing.archetype ||
      nextCwd !== existing.cwd ||
      nextWorkspaceKey !== existing.workspaceKey;
    const hasChanges =
      addedStepIds.length > 0 ||
      updatedStepIds.length > 0 ||
      skippedStepIds.length > 0 ||
      supersededStepIds.length > 0 ||
      orderChanged ||
      metaChanged;

    const effectiveRevision = hasChanges ? nextRevision : existing.revision;
    const revisions = hasChanges
      ? [
          ...existing.revisions,
          {
            revision: effectiveRevision,
            timestamp: nowIso,
            trigger:
              skippedStepIds.length > 0 || supersededStepIds.length > 0
                ? ("user_steer" as const)
                : ("status_sync" as const),
            summary: clampRevisionSummary(input.rationale?.trim() || input.title.trim()),
            addedStepIds,
            updatedStepIds,
            skippedStepIds,
            supersededStepIds,
            cancelledRunIds: []
          }
        ].slice(-64)
      : existing.revisions;

    const nextPlan: PlanRecord = PlanRecordSchema.parse({
      ...existing,
      revision: effectiveRevision,
      horizon: input.horizon ?? existing.horizon,
      title: input.title.trim(),
      source: input.source?.trim() || existing.source,
      ...(input.externalRef !== undefined
        ? { externalRef: input.externalRef.trim() }
        : existing.externalRef
          ? { externalRef: existing.externalRef }
          : {}),
      archetype: input.archetype ?? existing.archetype,
      rationale: input.rationale !== undefined ? input.rationale.trim() : existing.rationale,
      ...(context.cwd ? { cwd: context.cwd } : {}),
      ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
      updatedAt: hasChanges ? nowIso : existing.updatedAt,
      steps: mergedSteps,
      revisions
    });
    nextPlan.status = computeAggregatePlanStatus(nextPlan);
    this.plans.set(planId, nextPlan);
    if (hasChanges && !context.skipPersist) {
      this.persistStateToDisk();
    }
    return cloneRecord(nextPlan);
  }

  public applyPlanPatch(
    planId: string,
    patch: PlanPatchInput,
    options: { nowIso?: string; cwd?: string; workspaceKey?: string; skipPersist?: boolean } = {}
  ): { plan: PlanRecord; obsoleteRunIdsToCancel: string[] } {
    const existing = this.plans.get(planId);
    if (!existing) {
      throw new SubmuxError("INVALID_REQUEST", `Plan '${planId}' does not exist.`, 404, {
        planId
      });
    }

    const nowIso = options.nowIso ?? new Date().toISOString();
    const nextRevision = existing.revision + 1;
    const effectivePathContext = {
      ...(options.cwd ?? existing.cwd ? { cwd: options.cwd ?? existing.cwd } : {}),
      ...(options.workspaceKey ?? existing.workspaceKey
        ? { workspaceKey: options.workspaceKey ?? existing.workspaceKey }
        : {})
    };
    const stepsMap = new Map<string, PlanStepRecord>(
      existing.steps.map((s) => [s.stepId, cloneRecord(s)])
    );
    const stepOrder = existing.steps.map((s) => s.stepId);

    const addedStepIds: string[] = [];
    const updatedStepIds: string[] = [];
    const skippedStepIds: string[] = [];
    const supersededStepIds: string[] = [];

    if (patch.updateSteps) {
      for (const upd of patch.updateSteps) {
        const id = upd.stepId.trim();
        const prev = stepsMap.get(id);
        if (!prev) continue;
        const nextStatus: PlanStepStatus = upd.status ?? prev.status;
        const next: PlanStepRecord = {
          ...prev,
          ...(upd.title !== undefined ? { title: upd.title.trim() } : {}),
          ...(upd.stage !== undefined ? { stage: upd.stage.trim() } : {}),
          ...(upd.wave !== undefined ? { wave: upd.wave } : {}),
          ...(upd.executor !== undefined ? { executor: upd.executor } : {}),
          ...(upd.delegateReason !== undefined
            ? { delegateReason: upd.delegateReason.trim() }
            : {}),
          ...(upd.dependsOnSteps !== undefined
            ? { dependsOnSteps: [...new Set(upd.dependsOnSteps)] }
            : {}),
          ...(upd.scenario !== undefined ? { scenario: upd.scenario } : {}),
          ...(upd.targetPaths !== undefined
            ? { targetPaths: [...new Set(upd.targetPaths)] }
            : {}),
          ...(upd.writePaths !== undefined
            ? (() => {
                const nw = normalizeStepWritePathsForWorkspace(
                  upd.writePaths,
                  effectivePathContext
                );
                return { writePaths: nw.paths, writePathsNormalized: nw.normalized };
              })()
            : {}),
          status: nextStatus,
          ...(upd.outcomeSummary !== undefined
            ? { outcomeSummary: upd.outcomeSummary.trim() }
            : {}),
          ...(upd.changeNote !== undefined
            ? { changeNote: clampStepChangeNote(upd.changeNote) }
            : {}),
          ...(nextStatus === "skipped" || nextStatus === "superseded"
            ? { supersededInRevision: nextRevision }
            : {}),
          updatedAt: nowIso
        };
        stepsMap.set(id, next);
        if (nextStatus === "skipped" && prev.status !== "skipped") {
          skippedStepIds.push(id);
        } else if (nextStatus === "superseded" && prev.status !== "superseded") {
          supersededStepIds.push(id);
        } else {
          updatedStepIds.push(id);
        }
      }
    }

    if (patch.appendSteps) {
      for (const item of patch.appendSteps) {
        const id = item.stepId.trim();
        const prev = stepsMap.get(id);
        if (prev) {
          const merged = toPlanStepRecord(
            item,
            nextRevision,
            nowIso,
            prev,
            effectivePathContext
          );
          merged.addedInRevision = prev.addedInRevision;
          stepsMap.set(id, merged);
          if (merged.status === "skipped" && prev.status !== "skipped") {
            if (!skippedStepIds.includes(id)) skippedStepIds.push(id);
          } else if (merged.status === "superseded" && prev.status !== "superseded") {
            if (!supersededStepIds.includes(id)) supersededStepIds.push(id);
          } else {
            updatedStepIds.push(id);
          }
        } else {
          const createdStep = toPlanStepRecord(
            item,
            nextRevision,
            nowIso,
            undefined,
            effectivePathContext
          );
          stepsMap.set(id, createdStep);
          stepOrder.push(id);
          addedStepIds.push(id);
          if (createdStep.status === "skipped" && !skippedStepIds.includes(id)) {
            skippedStepIds.push(id);
          } else if (createdStep.status === "superseded" && !supersededStepIds.includes(id)) {
            supersededStepIds.push(id);
          }
        }
      }
    }

    if (patch.skipStepIds) {
      for (const rawId of patch.skipStepIds) {
        const id = rawId.trim();
        const prev = stepsMap.get(id);
        if (!prev || prev.status === "skipped") continue;
        stepsMap.set(id, {
          ...prev,
          status: "skipped",
          supersededInRevision: nextRevision,
          ...(patch.summary ? { changeNote: clampStepChangeNote(patch.summary) } : {}),
          updatedAt: nowIso
        });
        if (!skippedStepIds.includes(id)) skippedStepIds.push(id);
      }
    }

    if (patch.supersedeStepIds) {
      for (const rawId of patch.supersedeStepIds) {
        const id = rawId.trim();
        const prev = stepsMap.get(id);
        if (!prev || prev.status === "superseded") continue;
        stepsMap.set(id, {
          ...prev,
          status: "superseded",
          supersededInRevision: nextRevision,
          ...(patch.summary ? { changeNote: clampStepChangeNote(patch.summary) } : {}),
          updatedAt: nowIso
        });
        if (!supersededStepIds.includes(id)) supersededStepIds.push(id);
      }
    }

    const obsoleteStepSet = new Set<string>([...skippedStepIds, ...supersededStepIds]);
    const obsoleteRunIdsToCancel =
      patch.cancelObsoleteRuns !== false
        ? this.collectActiveObsoleteRuns(planId, stepsMap, obsoleteStepSet)
        : [];

    const nextSteps = stepOrder
      .map((id) => stepsMap.get(id))
      .filter((s): s is PlanStepRecord => s !== undefined);

    const patchStepCeiling = Math.max(MAX_PLAN_STEPS, existing.steps.length);
    if (nextSteps.length > patchStepCeiling) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        `Plan '${planId}' exceeds maximum limit of ${MAX_PLAN_STEPS} steps (${nextSteps.length}).`,
        400,
        { planId, stepCount: nextSteps.length, maxSteps: MAX_PLAN_STEPS }
      );
    }

    const trigger =
      patch.trigger ??
      (supersededStepIds.length > 0 || skippedStepIds.length > 0
        ? "user_steer"
        : addedStepIds.length > 0
          ? "discovery"
          : "status_sync");

    const defaultSummaryParts: string[] = [];
    if (addedStepIds.length > 0) defaultSummaryParts.push(`+${addedStepIds.join(",")}`);
    if (supersededStepIds.length > 0)
      defaultSummaryParts.push(`superseded ${supersededStepIds.join(",")}`);
    if (skippedStepIds.length > 0) defaultSummaryParts.push(`skipped ${skippedStepIds.join(",")}`);
    if (updatedStepIds.length > 0) defaultSummaryParts.push(`updated ${updatedStepIds.join(",")}`);
    if (patch.setHorizon) defaultSummaryParts.push(`horizon=${patch.setHorizon}`);

    const revEntry: PlanRevisionEntry = {
      revision: nextRevision,
      timestamp: nowIso,
      trigger,
      summary: clampRevisionSummary(
        patch.summary?.trim() || defaultSummaryParts.join(" · ") || `Revision ${nextRevision}`
      ),
      addedStepIds,
      updatedStepIds,
      skippedStepIds,
      supersededStepIds,
      cancelledRunIds: []
    };

    const nextPlan: PlanRecord = PlanRecordSchema.parse({
      ...existing,
      revision: nextRevision,
      horizon: patch.setHorizon ?? existing.horizon,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      rationale: patch.rationale !== undefined ? patch.rationale.trim() : existing.rationale,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.workspaceKey ? { workspaceKey: options.workspaceKey } : {}),
      updatedAt: nowIso,
      steps: nextSteps,
      revisions: [...existing.revisions, revEntry].slice(-64)
    });
    nextPlan.status = computeAggregatePlanStatus(nextPlan);

    this.plans.set(planId, nextPlan);
    if (!options.skipPersist) {
      this.persistStateToDisk();
    }

    return {
      plan: cloneRecord(nextPlan),
      obsoleteRunIdsToCancel
    };
  }

  public syncPlanAtomic(
    req: SyncPlanRequest,
    context: { cwd?: string; workspaceKey?: string; nowIso?: string } = {}
  ): { plan: PlanRecord; obsoleteRunIdsToCancel: string[] } {
    if (!req.plan && !req.planPatch) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        "Either plan or planPatch must be provided to syncPlan().",
        400
      );
    }
    const generatedId = req.plan
      ? `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`
      : undefined;
    const targetPlanId = resolveSingleTargetPlanId(req, generatedId);
    if (!targetPlanId) {
      throw new SubmuxError(
        "INVALID_REQUEST",
        "planId is required when applying planPatch without an inline plan declaration.",
        400
      );
    }
    if (!req.plan && !this.plans.has(targetPlanId)) {
      throw new SubmuxError("INVALID_REQUEST", `Plan '${targetPlanId}' does not exist.`, 404, {
        planId: targetPlanId
      });
    }

    const previousSnapshot = this.plans.get(targetPlanId)
      ? cloneRecord(this.plans.get(targetPlanId)!)
      : undefined;
    const nowIso = context.nowIso ?? new Date().toISOString();
    const collectedObsolete: string[] = [];

    try {
      let plan: PlanRecord | undefined;
      if (req.plan) {
        const declarationObsolete: string[] = [];
        plan = this.upsertPlanDeclaration(
          { ...req.plan, planId: targetPlanId },
          {
            ...(context.cwd ? { cwd: context.cwd } : {}),
            ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
            nowIso,
            skipPersist: true,
            collectObsoleteOut: declarationObsolete
          }
        );
        if (req.planPatch?.cancelObsoleteRuns !== false) {
          collectedObsolete.push(...declarationObsolete);
        }
      }
      if (req.planPatch) {
        const patched = this.applyPlanPatch(targetPlanId, req.planPatch, {
          nowIso,
          ...(context.cwd ? { cwd: context.cwd } : {}),
          ...(context.workspaceKey ? { workspaceKey: context.workspaceKey } : {}),
          skipPersist: true
        });
        plan = patched.plan;
        collectedObsolete.push(...patched.obsoleteRunIdsToCancel);
      }
      if (!plan) {
        throw new SubmuxError(
          "INVALID_REQUEST",
          "Either plan or planPatch must be provided to syncPlan().",
          400
        );
      }
      this.persistStateToDisk();
      return {
        plan,
        obsoleteRunIdsToCancel: [...new Set(collectedObsolete)]
      };
    } catch (err) {
      if (previousSnapshot) {
        this.plans.set(targetPlanId, previousSnapshot);
      } else {
        this.plans.delete(targetPlanId);
      }
      throw err;
    }
  }

  public recordPlanRevisionCancelledRuns(
    planId: string,
    revision: number,
    cancelledRunIds: string[]
  ): PlanRecord | undefined {
    const plan = this.plans.get(planId);
    if (!plan) return undefined;
    if (cancelledRunIds.length === 0) return cloneRecord(plan);

    const revisions = plan.revisions.map((entry) =>
      entry.revision === revision
        ? {
            ...entry,
            cancelledRunIds: [...new Set([...entry.cancelledRunIds, ...cancelledRunIds])]
          }
        : entry
    );
    const updated: PlanRecord = {
      ...plan,
      revisions
    };
    this.plans.set(planId, updated);
    this.persistStateToDisk();
    return cloneRecord(updated);
  }

  public getPlan(planId: string): PlanRecord | undefined {
    const plan = this.plans.get(planId);
    return plan ? cloneRecord(plan) : undefined;
  }

  public listPlans(): PlanRecord[] {
    return Array.from(this.plans.values())
      .map((p) => cloneRecord(p))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  public getRunsByPlan(planId: string): RunRecord[] {
    const result: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.planId === planId) {
        result.push(cloneRecord(run));
      }
    }
    result.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    return result;
  }

  public getNextStepAttempt(planId: string, stepId: string): number {
    const plan = this.plans.get(planId);
    const step = plan?.steps.find((s) => s.stepId === stepId);
    return (step?.runIds.length ?? 0) + 1;
  }

  public findSubmission(key: string): RunRecord | undefined {
    for (const run of this.runs.values()) {
      if (run.requestFingerprint?.key === key) return cloneRecord(run);
    }
    return undefined;
  }

  /** Queueing a different target can change session.backend before a previous turn finishes. */
  public findBackendThread(target: Pick<RunRecord, "sessionId" | "workspaceKey" | "backend" | "backendInstance">): string | undefined {
    const session = this.sessions.get(target.sessionId);
    if (!session) return undefined;
    for (let i = session.runIds.length - 1; i >= 0; i--) {
      const run = this.runs.get(session.runIds[i]!);
      if (run?.backendThreadId && run.backend === target.backend &&
          run.workspaceKey === target.workspaceKey && run.backendInstance === target.backendInstance) {
        return run.backendThreadId;
      }
    }
    return undefined;
  }

  public createRun(
    record: RunRecord,
    opts?: { usedInheritedStepWritePaths?: boolean }
  ): { run: RunRecord; session: SessionRecord } {
    const validated = RunRecordSchema.parse(record);
    if (this.runs.has(validated.runId)) {
      throw new Error(`Run already exists: ${validated.runId}`);
    }

    this.runs.set(validated.runId, validated);

    const existingSession = this.sessions.get(validated.sessionId);
    let session: SessionRecord;
    if (existingSession) {
      session = {
        ...existingSession,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        backendThreadId: validated.backendThreadId ?? this.findBackendThread(validated),
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [...existingSession.runIds, validated.runId],
        latestRunId: validated.runId
      };
    } else {
      session = {
        sessionId: validated.sessionId,
        createdAt: validated.enqueuedAt,
        updatedAt: validated.enqueuedAt,
        cwd: validated.cwd,
        workspaceKey: validated.workspaceKey,
        backend: validated.backend,
        ...(validated.backendThreadId ? { backendThreadId: validated.backendThreadId } : {}),
        ...(validated.profileId ? { profileId: validated.profileId } : {}),
        runIds: [validated.runId],
        latestRunId: validated.runId
      };
    }

    this.sessions.set(session.sessionId, session);
    this.syncPlanStepFromRunInMemory(validated, validated.enqueuedAt, {
      isNewRun: true,
      ...(opts?.usedInheritedStepWritePaths ? { usedInheritedStepWritePaths: true } : {})
    });
    this.persistStateToDisk();

    return {
      run: cloneRecord(validated),
      session: cloneRecord(session)
    };
  }

  public updateRun(runId: string, patch: RunRecordUpdate): RunRecord {
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new Error(`Run not found: ${runId}`);
    }

    // Explicitly enforce immutable identity fields (Invariant 1).
    const next: RunRecord = {
      ...existing,
      ...patch,
      runId: existing.runId,
      sessionId: existing.sessionId,
      turnIndex: existing.turnIndex,
      enqueuedAt: existing.enqueuedAt
    };

    // Strip undefined optional keys so JSON stays clean.
    if (patch.queuePosition === undefined && "queuePosition" in patch) {
      delete next.queuePosition;
    }
    if (patch.waitReason === undefined && "waitReason" in patch) {
      delete next.waitReason;
    }

    this.runs.set(runId, next);
    const nowIso = new Date().toISOString();
    // A manual rating must not undo a host's verification or replanning.
    if (!patch.feedback || patch.status !== undefined) this.syncPlanStepFromRunInMemory(next, nowIso);

    const session = this.sessions.get(existing.sessionId);
    if (session) {
      const updatedSession: SessionRecord = {
        ...session,
        updatedAt: nowIso,
        ...(patch.backendThreadId
          ? { backendThreadId: this.findBackendThread(this.runs.get(session.latestRunId) ?? next) }
          : {})
      };
      this.sessions.set(session.sessionId, updatedSession);
    }

    this.persistStateToDisk();
    return cloneRecord(next);
  }

  public appendEvent(
    runId: string,
    input: {
      type: RunStreamEvent["type"];
      message?: string;
      data?: Record<string, unknown>;
      timestamp?: string;
    }
  ): RunStreamEvent {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }

    const event: RunStreamEvent = RunStreamEventSchema.parse({
      seq: run.eventCount,
      timestamp: input.timestamp ?? new Date().toISOString(),
      // Invariant 1: always stamp immutable (runId, sessionId) from store record.
      runId: run.runId,
      sessionId: run.sessionId,
      type: input.type,
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(input.data !== undefined ? { data: input.data } : {})
    });

    const filePath = this.getEventFilePath(run.runId);
    fs.appendFileSync(filePath, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });

    run.eventCount += 1;
    return cloneRecord(event);
  }

  public getEvents(runId: string, opts: GetEventsOptions = {}): RunStreamEvent[] {
    const filePath = this.getEventFilePath(runId);
    if (!fs.existsSync(filePath)) {
      return [];
    }

    const content = fs.readFileSync(filePath, "utf8");
    const events: RunStreamEvent[] = [];

    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = RunStreamEventSchema.parse(JSON.parse(trimmed));
        if (opts.afterSeq !== undefined && parsed.seq <= opts.afterSeq) {
          continue;
        }
        events.push(parsed);
        if (opts.limit !== undefined && events.length >= opts.limit) {
          break;
        }
      } catch {
        // Ignore truncated/corrupt trailing line from an unclean shutdown.
      }
    }

    return events;
  }

  public getRun(runId: string): RunRecord | undefined {
    const run = this.runs.get(runId);
    return run ? cloneRecord(run) : undefined;
  }

  public getSession(sessionId: string): SessionRecord | undefined {
    const session = this.sessions.get(sessionId);
    return session ? cloneRecord(session) : undefined;
  }

  public getSessionRuns(sessionId: string): RunRecord[] {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return [];
    }
    const result: RunRecord[] = [];
    for (const runId of session.runIds) {
      const run = this.runs.get(runId);
      if (run) {
        result.push(cloneRecord(run));
      }
    }
    return result;
  }

  public getRunsByBatch(batchId: string): RunRecord[] {
    const result: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.batchId === batchId) {
        result.push(cloneRecord(run));
      }
    }
    result.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    return result;
  }

  public listRuns(options: { activeOnly?: boolean; omitOutput?: boolean } = {}): RunRecord[] {
    const runs = Array.from(this.runs.values());
    // Skip terminal results before cloning potentially large prompts and output.
    return (options.activeOnly ? runs.filter((r) => isActiveRunStatus(r.status)) : runs)
      .map((r) => {
        if (!options.omitOutput) return cloneRecord(r);
        // The console fetches output when a run expands. Avoid copying it
        // into every poll before HTTP serialization and MCP compaction.
        const { resultText, diffSummary, ...summary } = r;
        return cloneRecord(summary);
      })
      .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
  }

  public listSessions(): SessionRecord[] {
    return Array.from(this.sessions.values())
      .map((s) => cloneRecord(s))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * Clears terminal sessions and their runs while strictly preserving every
   * session that has an active (`queued` or `running`) run—along with its prior
   * turn history (Invariant 3).
   */
  public clearFinished(): ClearFinishedResult {
    const activeSessionIds = new Set<string>();
    for (const run of this.runs.values()) {
      if (isActiveRunStatus(run.status)) {
        activeSessionIds.add(run.sessionId);
      }
    }

    const removedRunIds: string[] = [];
    const removedSessionIds: string[] = [];

    for (const [sessionId, session] of this.sessions.entries()) {
      if (activeSessionIds.has(sessionId)) {
        continue;
      }
      removedSessionIds.push(sessionId);
      this.sessions.delete(sessionId);

      for (const runId of session.runIds) {
        if (this.runs.delete(runId)) {
          removedRunIds.push(runId);
          this.removeEventFile(runId);
        }
      }
    }

    // Defensive cleanup for any orphan terminal runs not linked to an active session.
    for (const [runId, run] of this.runs.entries()) {
      if (!isActiveRunStatus(run.status) && !activeSessionIds.has(run.sessionId)) {
        this.runs.delete(runId);
        removedRunIds.push(runId);
        this.removeEventFile(runId);
      }
    }

    // Preserve active or rolling plans (including their completed step summaries!) so UI
    // progress never regresses when intermediate finished runs are cleared. Remove only
    // completely closed plans that have zero active runs.
    const activePlanIdsWithRuns = new Set<string>();
    for (const run of this.runs.values()) {
      if (run.planId && isActiveRunStatus(run.status)) {
        activePlanIdsWithRuns.add(run.planId);
      }
    }
    const removedPlanIds: string[] = [];
    for (const [planId, plan] of this.plans.entries()) {
      if (
        plan.horizon === "complete" &&
        plan.status !== "active" &&
        !activePlanIdsWithRuns.has(planId)
      ) {
        this.plans.delete(planId);
        removedPlanIds.push(planId);
      }
    }

    if (
      removedRunIds.length > 0 ||
      removedSessionIds.length > 0 ||
      removedPlanIds.length > 0
    ) {
      this.persistStateToDisk();
    }

    return { removedRunIds, removedSessionIds, removedPlanIds };
  }

  private removeEventFile(runId: string): void {
    const filePath = this.getEventFilePath(runId);
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
